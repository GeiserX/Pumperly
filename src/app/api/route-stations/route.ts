import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { stationPrice, stationRates } from "@/lib/exchange-rates";
import { buildRouteFractionConverter } from "@/lib/route-geometry";
import { prisma } from "@/lib/db";
import { currentSourceSql, freshFuelPriceSql } from "@/lib/price-freshness";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { fuelTypeEnum } from "@/types/fuel";
import type { EvFees, StationsGeoJSONCollection, StationGeoJSON } from "@/types/station";

const MAX_COORDINATES = 2000;
const MAX_RESULTS = 5000;
// 1 degree of latitude ≈ 111.32 km everywhere, but 1 degree of longitude only
// spans ~111.32·cos(lat) km — it shrinks toward the poles. So the bbox must be
// padded SEPARATELY on each axis (ST_Expand's 2-arg dx/dy form): the latitude
// pad (dy) is corridorKm/111.32, while the longitude pad (dx) is divided by
// cos(maxAbsLat) to widen it where meridians converge. Without this correction a
// uniform pad covers only ~cos(lat) of the intended km in longitude (e.g. ~50%
// at 60°N — Norway/Finland), so the && bbox prefilter would clip stations that
// ST_DWithin keeps. Over-padding longitude is harmless (geography ST_DWithin is
// the exact filter); under-padding is the bug we fix. 20% slack on dy for safety.
const KM_PER_DEGREE = 111.32;
// Clamp maxAbsLat so cos() can't approach 0 and blow up dx. The dataset is
// European/mid-latitude, so 85° is a safe ceiling well above any real route.
const MAX_ABS_LAT_DEG = 85;

// Per-IP rate limit for the corridor endpoint (single Node instance).
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

// Bounded, finite coordinate pair [lon, lat] — matches /api/route and
// /api/route-detour so garbage/Infinity coords can't reach PostGIS.
const coordSchema = z.tuple([
  z.number().finite().min(-180).max(180),
  z.number().finite().min(-90).max(90),
]);

const bodySchema = z.object({
  geometry: z.object({
    type: z.literal("LineString"),
    coordinates: z.array(coordSchema).min(2).max(MAX_COORDINATES),
  }),
  fuel: fuelTypeEnum,
  corridorKm: z.number().min(0.5).max(50).optional().default(5),
});

interface StationRow {
  id: string;
  external_id: string;
  country: string;
  name: string;
  brand: string | null;
  address: string;
  city: string;
  longitude: number;
  latitude: number;
  price: number | null;
  currency: string;
  reported_at: Date | null;
  route_fraction: number;
  /** EV query only. */
  max_power_kw?: number | null;
  /** EV query only: fees on top of the per-kWh price. */
  ev_fees?: EvFees | null;
}

export async function POST(request: NextRequest) {
  const r = rateLimit(`route-stations:${clientIp(request.headers)}`, RATE_LIMIT, RATE_WINDOW_MS);
  if (!r.ok) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((r.resetAt - Date.now()) / 1000))) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parseResult = bodySchema.safeParse(body);
  if (!parseResult.success) {
    return NextResponse.json(
      { error: "Invalid parameters", details: parseResult.error.issues },
      { status: 400 },
    );
  }

  const { geometry, fuel, corridorKm } = parseResult.data;

  const coords = geometry.coordinates;
  const corridorMeters = corridorKm * 1000;
  // Latitude pad (degrees), 20% slack — see KM_PER_DEGREE comment.
  const padLatDeg = (corridorKm / KM_PER_DEGREE) * 1.2;
  // Longitude pad (degrees): widen by 1/cos(lat) where meridians converge. Use
  // the route's max abs latitude (clamped to MAX_ABS_LAT_DEG) so cos can't → 0.
  const maxAbsLat = Math.min(
    MAX_ABS_LAT_DEG,
    coords.reduce((max, [, lat]) => Math.max(max, Math.abs(lat)), 0),
  );
  const padLonDeg = padLatDeg / Math.cos((maxAbsLat * Math.PI) / 180);
  const isEV = fuel === "EV";

  // Build the route WKT once and bind it as $1. A CTE parses the WKT a single
  // time (route.g) instead of re-running ST_GeomFromText on every reference.
  // The && bbox prefilter uses the raw-geometry GiST (stations_geom_idx) via
  // r.g::geometry; ST_DWithin on geography uses the functional GiST
  // (stations_geom_geography_idx) via r.g::geography. A single query — no
  // segment-splitting needed. LIMIT bounds the DB→app transfer; MAX_RESULTS is
  // a code constant (not user input) so inlining the integer is safe.
  const routeWkt = `LINESTRING(${coords.map(([lon, lat]) => `${lon} ${lat}`).join(",")})`;

  try {
    // For prices following the source marker, age is GREATEST(reported_at, price_sources.confirmed_at): a
    // scraper run rewrites only the prices that changed, and confirmed_at is
    // when its source last vouched for the rest. A station with no fresh price
    // for the fuel is left out, so the planner cannot pick it.
    const matches = isEV
      ? await prisma.$queryRawUnsafe<StationRow[]>(
          `
          WITH route AS (SELECT ST_GeomFromText($1, 4326) AS g)
          SELECT
            s.id, s.external_id AS external_id, s.country AS country,
            s.name, s.brand, s.address, s.city,
            ST_X(s.geom) AS longitude, ST_Y(s.geom) AS latitude,
            fp.price::float AS price, COALESCE(fp.currency, 'EUR') AS currency,
            fp.reported_at, fp.ev_fees,
            s.max_power_kw::int AS max_power_kw,
            ST_LineLocatePoint(r.g, s.geom) AS route_fraction
          FROM stations s
          CROSS JOIN route r
          LEFT JOIN LATERAL (
            SELECT p.price, p.currency, GREATEST(p.reported_at, ps.confirmed_at) AS reported_at, p.ev_fees
            FROM fuel_prices p
            LEFT JOIN price_sources ps ON ps.country = s.country AND ps.source = p.source AND p.use_source_time
            WHERE p.station_id = s.id
              AND p.fuel_type = 'EV'
            ORDER BY 3 DESC NULLS LAST
            LIMIT 1
          ) fp ON true
          WHERE s.station_type IN ('ev_charger', 'both')
            AND s.geom && ST_Expand(r.g::geometry, $2, $3)
            AND ST_DWithin(s.geom::geography, r.g::geography, $4)
          ORDER BY route_fraction
          LIMIT ${MAX_RESULTS + 1}
          `,
          routeWkt,
          padLonDeg,
          padLatDeg,
          corridorMeters,
        )
      : await prisma.$queryRawUnsafe<StationRow[]>(
          `
          WITH route AS (SELECT ST_GeomFromText($1, 4326) AS g)
          SELECT
            s.id, s.external_id AS external_id, s.country AS country,
            s.name, s.brand, s.address, s.city,
            ST_X(s.geom) AS longitude, ST_Y(s.geom) AS latitude,
            fp.price::float AS price,
            COALESCE(fp.currency, 'EUR') AS currency,
            fp.reported_at,
            ST_LineLocatePoint(r.g, s.geom) AS route_fraction
          FROM route r, stations s
          JOIN LATERAL (
            SELECT p.price, p.currency, GREATEST(p.reported_at, ps.confirmed_at) AS reported_at FROM fuel_prices p
            LEFT JOIN price_sources ps ON ps.country = s.country AND ps.source = p.source AND p.use_source_time
            WHERE p.station_id = s.id AND p.fuel_type = $5
              AND ${freshFuelPriceSql("p", "ps")}
              AND ${currentSourceSql("p")}
            ORDER BY 3 DESC NULLS LAST LIMIT 1
          ) fp ON true
          WHERE s.geom && ST_Expand(r.g::geometry, $2, $3)
            AND ST_DWithin(s.geom::geography, r.g::geography, $4)
          ORDER BY route_fraction
          LIMIT ${MAX_RESULTS + 1}
          `,
          routeWkt,
          padLonDeg,
          padLatDeg,
          corridorMeters,
          fuel,
        );

    const truncated = matches.length > MAX_RESULTS;
    const rows = truncated ? matches.slice(0, MAX_RESULTS) : matches;
    // Planar fractions preserve route order, so only convert rows that survived LIMIT.
    const distanceFraction = buildRouteFractionConverter(coords);
    const rates = stationRates(rows);
    const features: StationGeoJSON[] = rows.map((row) => ({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [row.longitude, row.latitude],
      },
      properties: {
        id: row.id,
        externalId: row.external_id,
        country: row.country,
        name: row.name,
        brand: row.brand,
        address: row.address,
        city: row.city,
        fuelType: fuel,
        currency: row.currency,
        ...stationPrice(row, rates),
        ...(row.reported_at ? { reportedAt: new Date(row.reported_at).toISOString() } : {}),
        ...(row.max_power_kw != null ? { powerKw: row.max_power_kw } : {}),
        ...(row.ev_fees ? { evFees: row.ev_fees } : {}),
        routeFraction: distanceFraction(row.route_fraction),
        // detourMin is computed later via /api/route-detour (Valhalla-based)
      },
    }));

    const collection: StationsGeoJSONCollection = {
      type: "FeatureCollection",
      features,
    };

    if (truncated) {
      collection.truncated = true;
      console.warn(`[route-stations] result truncated at ${MAX_RESULTS}`);
    }

    console.log(`[route-stations] fuel=${fuel} corridor=${corridorKm}km → ${features.length} stations`);
    return NextResponse.json(collection);
  } catch (err) {
    console.error("[route-stations] Query failed:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
