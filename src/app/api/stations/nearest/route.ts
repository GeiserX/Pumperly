import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { priceSortRates, stationPrice, stationRates } from "@/lib/exchange-rates";
import { prisma } from "@/lib/db";
import { currentSourceSql, freshFuelPriceSql } from "@/lib/price-freshness";
import { fuelTypeEnum } from "@/types/fuel";
import type { EvFees, StationsGeoJSONCollection, StationGeoJSON } from "@/types/station";

const querySchema = z.object({
  lat: z
    .string()
    .trim()
    .min(1)
    .transform(Number)
    .refine((n) => !Number.isNaN(n) && n >= -90 && n <= 90, {
      message: "lat must be a number between -90 and 90",
    }),
  lon: z
    .string()
    .trim()
    .min(1)
    .transform(Number)
    .refine((n) => !Number.isNaN(n) && n >= -180 && n <= 180, {
      message: "lon must be a number between -180 and 180",
    }),
  radius_km: z
    .string()
    .transform(Number)
    .refine((n) => !Number.isNaN(n) && n >= 0.5 && n <= 100, {
      message: "radius_km must be a number between 0.5 and 100",
    }),
  fuel: fuelTypeEnum,
  sort: z.enum(["distance", "price"]).default("distance"),
  limit: z
    .string()
    .optional()
    .default("5")
    .transform(Number)
    .refine((n) => Number.isInteger(n) && n >= 1 && n <= 50, {
      message: "limit must be an integer between 1 and 50",
    }),
});

interface NearestStationRow {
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
  distance_km: number;
  /** EV query only. */
  max_power_kw?: number | null;
  /** EV query only: fees on top of the per-kWh price. */
  ev_fees?: EvFees | null;
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;

  const parseResult = querySchema.safeParse({
    lat: searchParams.get("lat"),
    lon: searchParams.get("lon"),
    radius_km: searchParams.get("radius_km"),
    fuel: searchParams.get("fuel"),
    sort: searchParams.get("sort") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
  });

  if (!parseResult.success) {
    return NextResponse.json(
      { error: "Invalid parameters", details: parseResult.error.issues },
      { status: 400 },
    );
  }

  const { lat, lon, fuel, radius_km, limit, sort } = parseResult.data;

  try {
    const isEV = fuel === "EV";
    // Distance and radius are measured on the sphere (geography, metres), so a
    // kilometre east-west counts the same as a kilometre north-south. Planar
    // degrees * 111.32 overstated east-west distance by 1/cos(lat). The
    // filter uses the functional GiST stations_geom_geography_idx.
    const radiusM = radius_km * 1000;

    // Sort the entire radius before LIMIT. Bind the rate table as data and
    // use the same snapshot for the returned priceEur. Missing keys yield NULL.
    const sortRates = sort === "price" ? await priceSortRates() : undefined;
    const ratesParam = isEV ? "$5" : "$6";
    const orderBy = sortRates
      ? `fp.price::float / (${ratesParam}::jsonb ->> COALESCE(fp.currency, 'EUR'))::float ASC NULLS LAST, distance_km ASC`
      : "distance_km ASC";
    const rateArgs = sortRates ? [JSON.stringify(sortRates)] : [];

    // For prices following the source marker, age is GREATEST(reported_at, price_sources.confirmed_at): a
    // scraper run rewrites only the prices that changed, and confirmed_at is
    // when its source last vouched for the rest. A station with no fresh price
    // for the fuel is left out before LIMIT, so it takes nobody's place.
    const rows: NearestStationRow[] = isEV
      ? await prisma.$queryRawUnsafe(
          `
          SELECT
            s.id,
            s.external_id AS external_id,
            s.country AS country,
            s.name,
            s.brand,
            s.address,
            s.city,
            ST_X(s.geom) AS longitude,
            ST_Y(s.geom) AS latitude,
            fp.price::float AS price,
            COALESCE(fp.currency, 'EUR') AS currency,
            fp.reported_at,
            fp.ev_fees,
            s.max_power_kw::int AS max_power_kw,
            (ST_Distance(s.geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) / 1000)::float AS distance_km
          FROM stations s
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
            AND ST_DWithin(
              s.geom::geography,
              ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
              $3
            )
          ORDER BY ${orderBy}
          LIMIT $4
          `,
          lon,
          lat,
          radiusM,
          limit,
          ...rateArgs,
        )
      : await prisma.$queryRawUnsafe(
          `
          SELECT
            s.id,
            s.external_id AS external_id,
            s.country AS country,
            s.name,
            s.brand,
            s.address,
            s.city,
            ST_X(s.geom) AS longitude,
            ST_Y(s.geom) AS latitude,
            fp.price::float AS price,
            COALESCE(fp.currency, 'EUR') AS currency,
            fp.reported_at,
            (ST_Distance(s.geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) / 1000)::float AS distance_km
          FROM stations s
          JOIN LATERAL (
            SELECT p.price, p.currency, GREATEST(p.reported_at, ps.confirmed_at) AS reported_at
            FROM fuel_prices p
            LEFT JOIN price_sources ps ON ps.country = s.country AND ps.source = p.source AND p.use_source_time
            WHERE p.station_id = s.id
              AND p.fuel_type = $5
              AND ${freshFuelPriceSql("p", "ps")}
              AND ${currentSourceSql("p")}
            ORDER BY 3 DESC NULLS LAST
            LIMIT 1
          ) fp ON true
          WHERE ST_DWithin(
            s.geom::geography,
            ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
            $3
          )
          ORDER BY ${orderBy}
          LIMIT $4
          `,
          lon,
          lat,
          radiusM,
          limit,
          fuel,
          ...rateArgs,
        );

    const rates = sortRates ?? stationRates(rows);
    const features: StationGeoJSON[] = rows.map((row) => ({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [row.longitude, row.latitude] as [number, number],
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
        distanceKm: Math.round(row.distance_km * 1000) / 1000,
      },
    }));

    const collection: StationsGeoJSONCollection = {
      type: "FeatureCollection",
      features,
    };

    const withPrice = features.filter((f) => f.properties.price != null).length;
    console.log(`[stations/nearest] radius=${radius_km}km fuel=${fuel} → ${features.length} stations (${withPrice} with price)`);

    // With only the EUR fallback, LIMIT may have hidden a cheaper foreign
    // station even when every returned price has a euro value.
    const missingSortRates = sortRates && Object.keys(sortRates).length === 1;
    const missingEur = features.some(
      (f) => f.properties.price != null && f.properties.priceEur == null,
    );
    return NextResponse.json(collection, {
      headers: {
        "Cache-Control": missingSortRates || missingEur
          ? "no-store"
          : "public, s-maxage=60, stale-while-revalidate=300",
      },
    });
  } catch (err) {
    console.error("[stations/nearest] Query failed:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
