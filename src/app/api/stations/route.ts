import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { currentSourceSql, freshFuelPriceSql } from "@/lib/price-freshness";
import { fuelTypeEnum } from "@/types/fuel";
import type { EvFees, StationsGeoJSONCollection, StationGeoJSON } from "@/types/station";

const RESULT_LIMIT = 20000;

const querySchema = z.object({
  bbox: z
    .string()
    .transform((val) => val.split(",").map((part) => part.trim() === "" ? NaN : Number(part)))
    .refine(
      (arr) =>
        arr.length === 4 &&
        arr[0] <= arr[2] &&
        arr[1] <= arr[3] &&
        arr[0] >= -180 &&
        arr[0] <= 180 &&
        arr[1] >= -90 &&
        arr[1] <= 90 &&
        arr[2] >= -180 &&
        arr[2] <= 180 &&
        arr[3] >= -90 &&
        arr[3] <= 90,
      { message: "bbox must be minLon,minLat,maxLon,maxLat with valid coordinates" },
    ),
  fuel: fuelTypeEnum,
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
  /** EV query only. */
  max_power_kw?: number | null;
  /** EV query only: fees on top of the per-kWh price. */
  ev_fees?: EvFees | null;
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;

  const parseResult = querySchema.safeParse({
    bbox: searchParams.get("bbox"),
    fuel: searchParams.get("fuel"),
  });

  if (!parseResult.success) {
    return NextResponse.json(
      { error: "Invalid parameters", details: parseResult.error.issues },
      { status: 400 },
    );
  }

  const { bbox, fuel } = parseResult.data;
  const [minLon, minLat, maxLon, maxLat] = bbox;

  try {
    // EV fuel type: query by station_type instead of price join
    const isEV = fuel === "EV";

    // For prices following the source marker, age is GREATEST(reported_at, price_sources.confirmed_at): a
    // scraper run rewrites only the prices that changed, and confirmed_at is
    // when its source last vouched for the rest.
    const matches: StationRow[] = isEV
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
            s.max_power_kw::int AS max_power_kw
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
            AND ST_Within(
              s.geom,
              ST_MakeEnvelope($1, $2, $3, $4, 4326)
            )
          LIMIT ${RESULT_LIMIT + 1}
          `,
          minLon,
          minLat,
          maxLon,
          maxLat,
        )
      : // Standard fuel query with price join. A station whose newest price is
        // too old stays on the map, without that price.
        await prisma.$queryRawUnsafe(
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
            CASE WHEN fp.fresh THEN fp.price::float END AS price,
            COALESCE(fp.currency, 'EUR') AS currency,
            CASE WHEN fp.fresh THEN fp.reported_at END AS reported_at
          FROM stations s
          JOIN LATERAL (
            SELECT p.price, p.currency, GREATEST(p.reported_at, ps.confirmed_at) AS reported_at,
              ${freshFuelPriceSql("p", "ps")} AS fresh
            FROM fuel_prices p
            LEFT JOIN price_sources ps ON ps.country = s.country AND ps.source = p.source AND p.use_source_time
            WHERE p.station_id = s.id
              AND p.fuel_type = $5
              AND ${currentSourceSql("p")}
            ORDER BY 3 DESC NULLS LAST
            LIMIT 1
          ) fp ON true
          WHERE ST_Within(
            s.geom,
            ST_MakeEnvelope($1, $2, $3, $4, 4326)
          )
          LIMIT ${RESULT_LIMIT + 1}
          `,
          minLon,
          minLat,
          maxLon,
          maxLat,
          fuel,
        );

    const truncated = matches.length > RESULT_LIMIT;
    const rows = truncated ? matches.slice(0, RESULT_LIMIT) : matches;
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
        ...(row.price != null ? { price: row.price } : {}),
        ...(row.reported_at ? { reportedAt: new Date(row.reported_at).toISOString() } : {}),
        ...(row.max_power_kw != null ? { powerKw: row.max_power_kw } : {}),
        ...(row.ev_fees ? { evFees: row.ev_fees } : {}),
      },
    }));

    const collection: StationsGeoJSONCollection = {
      type: "FeatureCollection",
      features,
    };

    if (truncated) {
      collection.truncated = true;
      console.warn(`[stations] result truncated at ${RESULT_LIMIT}`);
    }

    const withPrice = features.filter((f) => f.properties.price != null).length;
    console.log(`[stations] fuel=${fuel} → ${features.length} stations (${withPrice} with price)`);

    return NextResponse.json(collection, {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    });
  } catch (err) {
    console.error("[stations] Query failed:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
