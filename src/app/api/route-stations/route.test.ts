import { describe, it, expect, vi, beforeEach } from "vitest";

// PARITY GATE: EXPLAIN ANALYZE + result-count parity vs the old segment-split must be verified against postgis/postgis:17-3.4 before this ships.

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

// A unique IP per request keeps the in-memory rate limiter from carrying state
// across tests (30/min/IP). Headers expose only .get() — all clientIp uses.
function makeHeaders(ip: string): Headers {
  return { get: (name: string) => (name.toLowerCase() === "x-forwarded-for" ? ip : null) } as unknown as Headers;
}

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.0.0.${ipCounter}`;
}

function makeRequest(body: unknown) {
  return {
    headers: makeHeaders(nextIp()),
    json: async () => body,
  };
}

function makeBadJsonRequest() {
  return {
    headers: makeHeaders(nextIp()),
    json: async () => { throw new SyntaxError("Unexpected token"); },
  };
}

const validBody = {
  geometry: {
    type: "LineString" as const,
    coordinates: [[-3.7, 40.4], [-2.0, 40.0], [-0.37, 39.47]],
  },
  fuel: "B7",
  corridorKm: 5,
};

const mockStationRow = {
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
  route_fraction: 0.5,
};

describe("route-stations API", () => {
  beforeEach(() => {
    vi.resetModules();
    // The $queryRawUnsafe mock is a module-level singleton; clear call history
    // (and any per-test mockResolvedValueOnce chains) between tests so
    // toHaveBeenCalledTimes assertions reflect only the current test.
    vi.clearAllMocks();
  });

  it("returns GeoJSON FeatureCollection for valid request", async () => {
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValueOnce([mockStationRow]);

    const { POST } = await import("./route");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await POST(makeRequest({
      ...validBody,
      geometry: { type: "LineString", coordinates: [[0, 59], [0, 60], [1, 60]] },
    }) as any)) as any;

    expect(response.status).toBe(200);
    expect(response.data).not.toHaveProperty("truncated");
    expect(response.data.type).toBe("FeatureCollection");
    expect(response.data.features).toHaveLength(1);
    const feature = response.data.features[0];
    expect(feature.type).toBe("Feature");
    expect(feature.geometry.type).toBe("Point");
    expect(feature.properties.id).toBe("st1");
    expect(feature.properties.externalId).toBe("ESP-12345");
    expect(feature.properties.country).toBe("ES");
    expect(feature.properties.name).toBe("Repsol Madrid");
    expect(feature.properties.price).toBe(1.459);
    expect(feature.properties.fuelType).toBe("B7");
    expect(feature.properties.routeFraction).toBeCloseTo(2 / 3, 5);

    // Exactly ONE query — no segment-split, no separate positioning query.
    expect(vi.mocked(prisma.$queryRawUnsafe)).toHaveBeenCalledTimes(1);
    const sql = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0][0] as string;
    // WKT is parsed once in a CTE (route.g), then referenced as r.g everywhere.
    expect(sql).toContain("WITH route AS (SELECT ST_GeomFromText($1, 4326) AS g)");
    // Durable station identity is selected for shareable deep-links.
    expect(sql).toContain("s.external_id AS external_id");
    expect(sql).toContain("s.country AS country");
    // 2-arg ST_Expand(dx, dy) — longitude/latitude padded separately so the
    // bbox prefilter doesn't clip valid stations at high latitudes.
    expect(sql).toContain("s.geom && ST_Expand(r.g::geometry, $2, $3)");
    expect(sql).toContain("ST_DWithin(s.geom::geography, r.g::geography, $4)");
    expect(sql).not.toContain("ST_Distance(");
    expect(sql).toContain("ST_LineLocatePoint(r.g, s.geom) AS route_fraction");
    expect(sql).not.toContain("ST_LineSubstring");
    expect(sql).not.toContain("ST_Length");
    expect(sql).toContain("ORDER BY route_fraction");
    expect(sql).toContain("JOIN LATERAL");
    // Fuel branch binds: WKT=$1, dx=$2, dy=$3, meters=$4, fuel=$5.
    expect(sql).toContain("fuel_type = $5");
    // The WKT must be parsed exactly once — no leftover inline ST_GeomFromText.
    expect(sql).not.toContain("ST_GeomFromText($1, 4326)::geometry");
    expect(sql).not.toContain("ST_GeomFromText($1, 4326)::geography");
  });

  it.each([
    { count: 5000, fuel: "B7" },
    { count: 5001, fuel: "EV" },
  ])("flags only omitted matches for $count $fuel rows", async ({ count, fuel }) => {
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValueOnce(Array(count).fill(mockStationRow));
    const { POST } = await import("./route");
    const response = await POST(makeRequest({ ...validBody, fuel }) as Parameters<typeof POST>[0]);
    const { data } = response as unknown as { data: { truncated?: boolean; features: unknown[] } };
    expect(data.features).toHaveLength(5000);
    if (count > 5000) expect(data.truncated).toBe(true);
    else expect(data).not.toHaveProperty("truncated");
    expect(vi.mocked(prisma.$queryRawUnsafe).mock.calls[0][0]).toContain("LIMIT 5001");
  });

  it("retains native prices when the feed is unavailable", async () => {
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValueOnce([
      mockStationRow, { ...mockStationRow, currency: "CHF" },
    ]);
    const { POST } = await import("./route");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    try {
      const res = await POST(makeRequest(validBody) as Parameters<typeof POST>[0]);
      expect(res).toMatchObject({ status: 200, data: { features: [
        { properties: { priceEur: 1.459 } },
        { properties: { currency: "CHF", price: 1.459, priceEur: null } },
      ] } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps unpriced EV chargers along the route", async () => {
    const { prisma } = await import("@/lib/db");
    const evRow = { ...mockStationRow, price: null, reported_at: null, max_power_kw: 150 };
    const unknownKw = { ...evRow, id: "unknown-kw", max_power_kw: null };
    const priced = { ...evRow, id: "priced", price: 0.79, currency: "EUR", ev_fees: { perMinute: 0.24, afterMin: 30 } };
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValueOnce([evRow, unknownKw, priced]);

    const { POST } = await import("./route");
    const response = (await POST(makeRequest({
      ...validBody,
      fuel: "EV",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(200);
    expect(response.data.features).toHaveLength(3);
    // Unpriced charger rows (price NULL) carry no price
    expect(response.data.features[0].properties.price).toBeUndefined();
    expect(response.data.features[0].properties).not.toHaveProperty("priceEur");
    expect(response.data.features[0].properties).not.toHaveProperty("evFees");
    // Priced chargers carry the €/kWh and the fee note.
    expect(response.data.features[2].properties).toMatchObject({
      price: 0.79,
      priceEur: 0.79,
      evFees: { perMinute: 0.24, afterMin: 30 },
    });
    // Charger power passes through; unknown power is omitted, not null.
    expect(response.data.features[0].properties.powerKw).toBe(150);
    expect(response.data.features[1].properties).not.toHaveProperty("powerKw");

    expect(vi.mocked(prisma.$queryRawUnsafe)).toHaveBeenCalledTimes(1);
    const sql = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0][0] as string;
    // EV branch: type filter, same CTE-based spatial WHERE, and an OUTER price
    // join so unpriced chargers stay on the map.
    expect(sql).toContain("WITH route AS (SELECT ST_GeomFromText($1, 4326) AS g)");
    expect(sql).toContain("s.station_type IN ('ev_charger', 'both')");
    // EV branch binds: WKT=$1, dx=$2, dy=$3, meters=$4 (no fuel param).
    expect(sql).toContain("s.geom && ST_Expand(r.g::geometry, $2, $3)");
    expect(sql).toContain("ST_DWithin(s.geom::geography, r.g::geography, $4)");
    expect(sql).not.toContain("ST_Distance(");
    expect(sql).toContain("ST_LineLocatePoint(r.g, s.geom) AS route_fraction");
    expect(sql).not.toContain("ST_LineSubstring");
    expect(sql).not.toContain("ST_Length");
    expect(sql).toContain("LEFT JOIN LATERAL");
    expect(sql).toContain("fuel_type = 'EV'");
    expect(sql).toContain("s.max_power_kw::int AS max_power_kw");
  });

  it("pads longitude wider than latitude for a high-latitude route (cos-lat correction)", async () => {
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValueOnce([mockStationRow]);

    // A route around 60°N (Norway/Finland): cos(60°) ≈ 0.5, so the longitude
    // pad (dx) must be ~2× the latitude pad (dy) or the bbox clips valid stations.
    const corridorKm = 5;
    const highLatBody = {
      ...validBody,
      corridorKm,
      geometry: {
        type: "LineString" as const,
        coordinates: [[10.7, 59.9], [10.0, 60.4], [11.0, 60.0]],
      },
    };

    const { POST } = await import("./route");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await POST(makeRequest(highLatBody) as any)) as any;
    expect(response.status).toBe(200);

    const call = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0];
    const sql = call[0] as string;
    // 3-arg ST_Expand(dx, dy) form must be present.
    expect(sql).toContain("ST_Expand(r.g::geometry, $2, $3)");

    // Bound params: $1=WKT, $2=dx (lon pad), $3=dy (lat pad), $4=meters, $5=fuel.
    const dx = call[2] as number;
    const dy = call[3] as number;
    const meters = call[4] as number;

    const KM_PER_DEGREE = 111.32;
    const expectedDy = (corridorKm / KM_PER_DEGREE) * 1.2;
    const maxAbsLat = 60.4; // max abs latitude across the route coords
    const expectedDx = expectedDy / Math.cos((maxAbsLat * Math.PI) / 180);

    expect(dy).toBeCloseTo(expectedDy, 10);
    expect(dx).toBeCloseTo(expectedDx, 10);
    // The whole point of the fix: longitude pad is wider than latitude pad.
    expect(dx).toBeGreaterThan(dy);
    // At ~60°N the ratio is ~1/cos(60°) ≈ 2.
    expect(dx / dy).toBeCloseTo(1 / Math.cos((maxAbsLat * Math.PI) / 180), 10);
    expect(meters).toBe(corridorKm * 1000);
  });

  it("issues a single query for a >200-coordinate LineString (no segment-split)", async () => {
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValueOnce([mockStationRow]);

    // 250 points: under the old SEGMENT_SIZE=200 logic this fanned out into
    // multiple segment queries. The single-query rewrite must issue exactly one.
    const coordinates = Array.from({ length: 250 }, (_, i) => [
      -3.7 + i * 0.01,
      40.4 - i * 0.005,
    ]);
    const bigBody = { ...validBody, geometry: { type: "LineString" as const, coordinates } };

    const { POST } = await import("./route");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await POST(makeRequest(bigBody) as any)) as any;

    expect(response.status).toBe(200);
    expect(response.data.features).toHaveLength(1);
    expect(response.data.features[0].properties.id).toBe("st1");
    expect(vi.mocked(prisma.$queryRawUnsafe)).toHaveBeenCalledTimes(1);
  });

  it("returns 429 when the per-IP rate limit is exceeded", async () => {
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);

    const { POST } = await import("./route");
    const ip = nextIp();
    // Reuse one request shape so all 31 calls share the same IP bucket.
    const req = { headers: makeHeaders(ip), json: async () => validBody };

    let last: { status: number; data: { error?: string }; headers: Record<string, string> } | undefined;
    for (let i = 0; i < 31; i++) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      last = (await POST(req as any)) as any;
    }

    expect(last?.status).toBe(429);
    expect(last?.data.error).toBe("Too many requests");
    expect(last?.headers["Retry-After"]).toBeDefined();
  });

  it("returns empty FeatureCollection when no stations found", async () => {
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);

    const { POST } = await import("./route");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await POST(makeRequest(validBody) as any)) as any;

    expect(response.status).toBe(200);
    expect(response.data.type).toBe("FeatureCollection");
    expect(response.data.features).toHaveLength(0);
  });

  it("returns 400 for invalid JSON", async () => {
    const { POST } = await import("./route");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await POST(makeBadJsonRequest() as any)) as any;

    expect(response.status).toBe(400);
    expect(response.data.error).toBe("Invalid JSON");
  });

  it("returns 400 for invalid fuel type", async () => {
    const { POST } = await import("./route");
    const response = (await POST(makeRequest({
      ...validBody,
      fuel: "INVALID",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(400);
    expect(response.data.error).toBe("Invalid parameters");
  });

  it("returns 400 when coordinates have fewer than 2 points", async () => {
    const { POST } = await import("./route");
    const body = { ...validBody, geometry: { type: "LineString", coordinates: [[-3.7, 40.4]] } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await POST(makeRequest(body) as any)) as any;

    expect(response.status).toBe(400);
    expect(response.data.error).toBe("Invalid parameters");
  });

  it("returns 500 when database query fails", async () => {
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.$queryRawUnsafe).mockRejectedValue(new Error("DB connection lost"));

    const { POST } = await import("./route");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await POST(makeRequest(validBody) as any)) as any;

    expect(response.status).toBe(500);
    expect(response.data.error).toBe("Internal server error");
  });

  it("omits reportedAt when reported_at is null", async () => {
    const { prisma } = await import("@/lib/db");
    const rowNoDate = { ...mockStationRow, reported_at: null };
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValueOnce([rowNoDate]);

    const { POST } = await import("./route");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = (await POST(makeRequest(validBody) as any)) as any;

    expect(response.data.features[0].properties.reportedAt).toBeUndefined();
  });
});
