import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LithuaniaScraper, vilniusTime } from "./lithuania";

vi.mock("@prisma/adapter-pg", () => ({ PrismaPg: vi.fn() }));
vi.mock("../generated/prisma/client", () => ({ PrismaClient: vi.fn() }));

// Shape copied from the live feed on 2026-12-22.
function station(overrides: Record<string, unknown> = {}) {
  return {
    company: { name: "AB Orlen Baltics Retail" },
    gas_station_name: "Orlen",
    municipality: "Alytaus m. sav.",
    address: "Alytus,\u00a0Kauno g. 73, 62107",
    latitude: 54.40333915,
    longitude: 24.03722399,
    prices: {
      benzinas_95: { price: 1.599, submitted_at: "2026-12-22 10:00:00" },
      dyzelinas: { price: 1.999, submitted_at: "2026-12-21 10:00:00" },
      snd: { price: null, submitted_at: "2026-12-22 10:00:00" },
    },
    ...overrides,
  };
}

describe("LithuaniaScraper", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-22T12:00:00Z"));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const run = (data: unknown) => {
    vi.mocked(fetch).mockResolvedValue(Response.json(data));
    return new LithuaniaScraper().fetch();
  };

  it("maps stations and dates each price with its own report time", async () => {
    const { stations, prices } = await run({ data: [station()] });

    expect(stations).toEqual([{
      externalId: "lt-lea-54.40334,24.03722",
      name: "Orlen Alytus",
      brand: "Orlen",
      address: "Alytus, Kauno g. 73, 62107",
      city: "Alytus",
      province: "Alytaus m. sav.",
      latitude: 54.40333915,
      longitude: 24.03722399,
      stationType: "fuel",
    }]);
    // The null LPG price is a fuel this station does not sell.
    expect(prices).toEqual([
      { stationExternalId: "lt-lea-54.40334,24.03722", fuelType: "E5", price: 1.599, currency: "EUR", reportedAt: new Date("2026-12-22T08:00:00Z") },
      { stationExternalId: "lt-lea-54.40334,24.03722", fuelType: "B7", price: 1.999, currency: "EUR", reportedAt: new Date("2026-12-21T08:00:00Z") },
    ]);
  });

  it("skips bad rows without losing the rest, and prices with no usable time", async () => {
    const { stations, prices } = await run({ data: [
      null,
      station({ latitude: null }),
      station({ latitude: 40.4, longitude: -3.7 }),
      station({ prices: { benzinas_95: { price: 1.6, submitted_at: null } } }),
      station({ latitude: 55, prices: null }),
    ] });
    expect(stations.map((s) => s.externalId)).toEqual(["lt-lea-54.40334,24.03722", "lt-lea-55.00000,24.03722"]);
    expect(prices).toEqual([]);
  });

  it("fails loudly on an HTTP error or a changed payload", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 429 }));
    await expect(new LithuaniaScraper().fetch()).rejects.toThrow("HTTP 429");
    await expect(run({ stations: [] })).rejects.toThrow("did not return a station list");
  });

  it("reads Vilnius wall time in both offsets", () => {
    expect(vilniusTime("2026-07-01 10:00:00")?.toISOString()).toBe("2026-07-01T07:00:00.000Z");
    expect(vilniusTime("2026-12-01 10:00:00")?.toISOString()).toBe("2026-12-01T08:00:00.000Z");
    expect(vilniusTime("2026-03-29 03:30:00")).toBeNull(); // skipped spring hour
    expect(vilniusTime("2026-02-30 10:00:00")).toBeNull();
    expect(vilniusTime("22/12/2026")).toBeNull();
  });
});
