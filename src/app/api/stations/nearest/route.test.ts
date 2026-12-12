import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (data: unknown, init?: { headers?: Record<string, string>; status?: number }) => ({
      data,
      status: init?.status ?? 200,
      headers: init?.headers ?? {},
    }),
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRawUnsafe: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import { GET } from "./route";

function makeRequest(params: Record<string, string>) {
  const url = new URL("http://localhost/api/stations/nearest");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return { nextUrl: url };
}

const validParams = {
  lat: "40.4",
  lon: "-3.7",
  radius_km: "10",
  fuel: "B7",
};

const mockRow = {
  id: "st1",
  external_id: "ESP-12345",
  country: "ES",
  name: "Repsol Madrid",
  brand: "Repsol",
  address: "Calle Test 1",
  city: "Madrid",
  longitude: -3.6,
  latitude: 40.38,
  price: 1.459,
  currency: "EUR",
  reported_at: new Date("2026-04-20T10:00:00Z"),
  distance_km: 2.345,
};

describe("stations/nearest API", () => {
  beforeEach(() => {
    vi.mocked(prisma.$queryRawUnsafe).mockReset();
  });

  afterEach(() => vi.unstubAllGlobals());

  it("omits coordinates from search logs", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);
      await GET(makeRequest(validParams) as Parameters<typeof GET>[0]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("fuel=B7"));
      expect(log.mock.calls.flat().join(" ")).not.toMatch(/lat=|lon=|40\.4|-3\.7/);
    } finally {
      log.mockRestore();
    }
  });

  it.each(["B7", "EV"])("orders %s prices in euros before limiting by count", async (fuel) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<Cube time='2026-01-02'><Cube currency='CHF' rate='0.93'/></Cube>")));
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([
      { ...mockRow, price: 1.8 },
      { ...mockRow, price: 1.75, currency: "CHF" },
      { ...mockRow, price: 1, currency: "XXX" },
    ]);
    const req = makeRequest({ ...validParams, fuel, sort: "price", limit: "50" });
    const response = await GET(req as Parameters<typeof GET>[0]);
    const [sql, ...params] = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0];
    expect(sql).toMatch(/ORDER BY fp\.price::float \/ .*::jsonb.* ASC NULLS LAST, distance_km ASC\s+LIMIT \$4/);
    expect(JSON.parse(String(params.at(-1)))).toMatchObject({ EUR: 1, CHF: 0.93 });
    expect(response).toMatchObject({ data: { features: [
      { properties: { price: 1.8, priceEur: 1.8 } },
      { properties: { price: 1.75, currency: "CHF", priceEur: 1.75 / 0.93 } },
      { properties: { price: 1, priceEur: null } },
    ] } });
    // A price without a euro value must not stay in a shared cache.
    expect((response as unknown as { headers: Record<string, string> }).headers["Cache-Control"]).toBe("no-store");
  });

  it.each([{ lat: "" }, { lon: "  " }])("rejects blank coordinates %o", async (params) => {
    const req = makeRequest({ ...validParams, ...params });
    expect((await GET(req as Parameters<typeof GET>[0])).status).toBe(400);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it("rejects an unknown sort", async () => {
    const req = makeRequest({ ...validParams, sort: "unsupported" });
    expect((await GET(req as Parameters<typeof GET>[0])).status).toBe(400);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it("returns nearest stations as GeoJSON", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([mockRow]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await GET(makeRequest(validParams) as any)) as any;

    expect(response.status).toBe(200);
    expect(response.data.type).toBe("FeatureCollection");
    expect(response.data.features).toHaveLength(1);
    const f = response.data.features[0];
    expect(f.properties.id).toBe("st1");
    expect(f.properties.externalId).toBe("ESP-12345");
    expect(f.properties.country).toBe("ES");
    expect(f.properties.distanceKm).toBe(2.345);
    expect(f.properties.price).toBe(1.459);
    expect(f.properties.priceEur).toBe(1.459);
    expect(vi.mocked(prisma.$queryRawUnsafe).mock.calls[0][0]).toContain("ORDER BY distance_km ASC");
    expect(f.properties.fuelType).toBe("B7");
  });

  it("rounds distanceKm to 3 decimal places", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([
      { ...mockRow, distance_km: 1.23456789 },
    ]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await GET(makeRequest(validParams) as any)) as any;

    expect(response.data.features[0].properties.distanceKm).toBe(1.235);
  });

  it("uses default limit of 5", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await GET(makeRequest(validParams) as any);

    const callArgs = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0];
    // Non-EV query: (sql, lon, lat, radiusM, limit, fuel)
    expect(callArgs[4]).toBe(5);
  });

  it.each(["B7", "EV"])("measures %s distance and radius on the sphere, in metres", async (fuel) => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await GET(makeRequest({ ...validParams, fuel }) as any);

    const [sql, , , radius] = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0] as [string, ...unknown[]];
    expect(radius).toBe(10000);
    expect(sql).toContain("ST_Distance(s.geom::geography");
    expect(sql).toMatch(/ST_DWithin\(\s*s\.geom::geography,/);
    expect(sql).not.toContain("111.32");
  });

  it("accepts custom limit parameter", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await GET(makeRequest({ ...validParams, limit: "10" }) as any);

    const callArgs = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0];
    expect(callArgs[4]).toBe(10);
  });

  it("keeps unpriced EV chargers in the results", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([{
      ...mockRow,
      price: null,
      reported_at: null,
      max_power_kw: 150,
    }]);

    const response = (await GET(makeRequest({
      ...validParams,
      fuel: "EV",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(200);
    const sqlArg = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0][0] as string;
    expect(sqlArg).toContain("station_type");
    expect(sqlArg).toContain("s.max_power_kw::int AS max_power_kw");
    expect(response.data.features[0].properties.powerKw).toBe(150);
  });

  it("returns an EV charger's price and fees from an outer price join", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([{
      ...mockRow,
      price: 0.79,
      currency: "EUR",
      max_power_kw: 22,
      ev_fees: { sessionFee: 1.5 },
    }]);

    const response = (await GET(makeRequest({
      ...validParams,
      fuel: "EV",
    }) as any)) as any;

    expect(response.data.features[0].properties).toMatchObject({ price: 0.79, evFees: { sessionFee: 1.5 } });
    const sqlArg = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0][0] as string;
    expect(sqlArg).toContain("LEFT JOIN LATERAL");
    expect(sqlArg).toContain("fuel_type = 'EV'");
  });

  it("sets cache-control header", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await GET(makeRequest(validParams) as any)) as any;

    expect(response.headers["Cache-Control"]).toBe("public, s-maxage=60, stale-while-revalidate=300");
  });

  it("returns 400 when lat is missing", async () => {
    const { lat: _, ...noLat } = validParams;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await GET(makeRequest(noLat) as any)) as any;

    expect(response.status).toBe(400);
    expect(response.data.error).toBe("Invalid parameters");
  });

  it("returns 400 when radius_km is out of range", async () => {
    const response = (await GET(makeRequest({
      ...validParams,
      radius_km: "200",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(400);
    expect(response.data.error).toBe("Invalid parameters");
  });

  it("returns 400 for invalid fuel type", async () => {
    const response = (await GET(makeRequest({
      ...validParams,
      fuel: "NUCLEAR",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(400);
    expect(response.data.error).toBe("Invalid parameters");
  });

  it("returns 500 when database fails", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockRejectedValue(new Error("DB error"));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await GET(makeRequest(validParams) as any)) as any;

    expect(response.status).toBe(500);
    expect(response.data.error).toBe("Internal server error");
  });

  it("omits price/reportedAt when null", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([{
      ...mockRow,
      price: null,
      reported_at: null,
    }]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await GET(makeRequest(validParams) as any)) as any;

    const props = response.data.features[0].properties;
    expect(props.price).toBeUndefined();
    expect(props).not.toHaveProperty("priceEur");
    expect(props.reportedAt).toBeUndefined();
  });
});
