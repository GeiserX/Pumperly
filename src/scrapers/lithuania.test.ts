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
    const { complete, stations, prices } = await run({ data: [station()] });
    expect(complete).toBe(true);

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

  it.each([
    ["a row that is not a station", null],
    ["a station with no usable position", station({ latitude: "x" })],
    ["a price with no usable time", station({ latitude: 55, prices: { dyzelinas: { price: 1.6, submitted_at: "soon" } } })],
    ["a price entry that is not an object", station({ latitude: 55, prices: { dyzelinas: "unavailable" } })],
    ["a price entry with no price field", station({ latitude: 55, prices: { dyzelinas: {} } })],
    ["a price list that is not an object", station({ latitude: 55, prices: "unavailable" })],
    ["a price that is not a number", station({ latitude: 55, prices: { snd: { price: "?", submitted_at: "2026-12-22 10:00:00" } } })],
  ])("does not claim a complete listing with %s", async (_name, bad) => {
    const { complete, prices } = await run({ data: [station(), bad] });
    expect(complete).toBe(false);
    expect(prices).toHaveLength(2);
  });

  it("reads a station whose text fields are not text", async () => {
    const { complete, stations } = await run({ data: [station({ address: 123, gas_station_name: {}, municipality: 5 })] });
    expect(complete).toBe(true);
    expect(stations).toMatchObject([{ brand: "AB Orlen Baltics Retail", address: "", city: "" }]);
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
