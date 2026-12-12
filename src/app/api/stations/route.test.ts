import { describe, it, expect, vi, beforeEach } from "vitest";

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
  const url = new URL("http://localhost/api/stations");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return { nextUrl: url };
}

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
};

describe("stations API", () => {
  beforeEach(() => {
    vi.mocked(prisma.$queryRawUnsafe).mockReset();
  });

  it.each([",,,", "0, ,1,1", "2,0,1,1", "0,2,1,1"])("rejects blank or reversed bounds %s", async (bbox) => {
    const req = makeRequest({ bbox, fuel: "B7" });
    expect((await GET(req as Parameters<typeof GET>[0])).status).toBe(400);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it("accepts zero and equal bounds", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);
    const req = makeRequest({ bbox: "0,0,0,0", fuel: "B7" });
    expect((await GET(req as Parameters<typeof GET>[0])).status).toBe(200);
  });

  it("omits coordinates from search logs", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);
      await GET(makeRequest({ bbox: "-4,39,-3,41", fuel: "B7" }) as Parameters<typeof GET>[0]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("fuel=B7"));
      expect(log.mock.calls.flat().join(" ")).not.toMatch(/bbox=|-4\.00|39\.00/);
    } finally {
      log.mockRestore();
    }
  });

  it("returns GeoJSON FeatureCollection for valid bbox", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([mockRow]);

    const response = (await GET(makeRequest({
      bbox: "-4,39,-3,41",
      fuel: "B7",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(200);
    expect(response.data).not.toHaveProperty("truncated");
    expect(response.data.type).toBe("FeatureCollection");
    expect(response.data.features).toHaveLength(1);
    const f = response.data.features[0];
    expect(f.type).toBe("Feature");
    expect(f.geometry.coordinates).toEqual([-3.6, 40.38]);
    expect(f.properties.id).toBe("st1");
    expect(f.properties.externalId).toBe("ESP-12345");
    expect(f.properties.country).toBe("ES");
    expect(f.properties.price).toBe(1.459);
    expect(f.properties.fuelType).toBe("B7");
    expect(f.properties.reportedAt).toBe("2026-04-20T10:00:00.000Z");
  });

  it.each([
    { count: 20000, fuel: "B7" },
    { count: 20001, fuel: "EV" },
  ])("flags only omitted matches for $count $fuel rows", async ({ count, fuel }) => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue(Array(count).fill(mockRow));
    const request = makeRequest({ bbox: "-4,39,-3,41", fuel });
    const response = await GET(request as Parameters<typeof GET>[0]);
    const { data } = response as unknown as { data: { truncated?: boolean; features: unknown[] } };
    expect(data.features).toHaveLength(20000);
    if (count > 20000) expect(data.truncated).toBe(true);
    else expect(data).not.toHaveProperty("truncated");
    expect(vi.mocked(prisma.$queryRawUnsafe).mock.calls[0][0]).toContain("LIMIT 20001");
  });

  it("sets cache-control header", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([]);

    const response = (await GET(makeRequest({
      bbox: "-4,39,-3,41",
      fuel: "B7",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.headers["Cache-Control"]).toBe("public, s-maxage=60, stale-while-revalidate=300");
  });

  it("keeps unpriced EV chargers on the map", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([{
      ...mockRow,
      price: null,
      reported_at: null,
      max_power_kw: 150,
    }]);

    const response = (await GET(makeRequest({
      bbox: "-4,39,-3,41",
      fuel: "EV",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(200);
    expect(response.data.features[0].properties.price).toBeUndefined();
    // EV query uses station_type filter; verify the SQL includes it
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
      ev_fees: { perMinute: 0.24, afterMin: 120 },
    }, {
      ...mockRow,
      id: "no-fees",
      price: 0.46,
      currency: "EUR",
      ev_fees: null,
    }]);

    const response = (await GET(makeRequest({
      bbox: "9.1,48.7,9.3,48.85",
      fuel: "EV",
    }) as any)) as any;

    const [priced, noFees] = response.data.features;
    expect(priced.properties).toMatchObject({ price: 0.79, currency: "EUR", evFees: { perMinute: 0.24, afterMin: 120 } });
    expect(noFees.properties.price).toBe(0.46);
    expect(noFees.properties).not.toHaveProperty("evFees");
    const sqlArg = vi.mocked(prisma.$queryRawUnsafe).mock.calls[0][0] as string;
    expect(sqlArg).toContain("LEFT JOIN LATERAL");
    expect(sqlArg).toContain("fuel_type = 'EV'");
    expect(sqlArg).toContain("ev_fees");
  });

  it("returns 400 when bbox is missing", async () => {
    const response = (await GET(makeRequest({
      fuel: "B7",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(400);
    expect(response.data.error).toBe("Invalid parameters");
  });

  it("returns 400 when fuel is invalid", async () => {
    const response = (await GET(makeRequest({
      bbox: "-4,39,-3,41",
      fuel: "NUCLEAR",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(400);
    expect(response.data.error).toBe("Invalid parameters");
  });

  it("returns 400 for malformed bbox", async () => {
    const response = (await GET(makeRequest({
      bbox: "not,valid,coords,here",
      fuel: "B7",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(400);
  });

  it("returns 500 when database fails", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockRejectedValue(new Error("DB error"));

    const response = (await GET(makeRequest({
      bbox: "-4,39,-3,41",
      fuel: "B7",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.status).toBe(500);
    expect(response.data.error).toBe("Internal server error");
  });

  it("omits price/reportedAt when null", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([{
      ...mockRow,
      price: null,
      reported_at: null,
    }]);

    const response = (await GET(makeRequest({
      bbox: "-4,39,-3,41",
      fuel: "B7",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any)) as any;

    expect(response.data.features[0].properties.price).toBeUndefined();
    expect(response.data.features[0].properties.reportedAt).toBeUndefined();
  });
});
