import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@prisma/adapter-pg", () => ({
  PrismaPg: vi.fn(),
}));

vi.mock("../generated/prisma/client", () => ({
  PrismaClient: vi.fn(),
}));

type Goriva = { SapSifra: string; OrfejSifra: string; NazivRobe: string };

const BMB95: Goriva = { SapSifra: "001", OrfejSifra: "01", NazivRobe: "EVRO PREMIJUM BMB-95" };
const DIZEL: Goriva = { SapSifra: "002", OrfejSifra: "02", NazivRobe: "EVRO DIZEL" };
const TNG: Goriva = { SapSifra: "003", OrfejSifra: "03", NazivRobe: " AUTOGAS TNG" };
const GDRIVE: Goriva = { SapSifra: "004", OrfejSifra: "04", NazivRobe: "G-DRIVE DIZEL" };

function station(pj: string, brand: string, lat: number, lon: number, goriva: Goriva[]) {
  return {
    CompanyCode: "1000",
    Pj: pj,
    Naziv: `${brand} ${pj}`,
    Adresa: "Test 1",
    Ptt: "11000",
    Mesto: "Beograd",
    Telefon: "",
    Brend: brand,
    Latitude: lat,
    Longitude: lon,
    Goriva: goriva,
  };
}

function mapHtml(stations: unknown[]): string {
  return `<html><script>
    var bs = ${JSON.stringify({ items: JSON.stringify(stations) })};
    var map = initMap(bs);
  </script></html>`;
}

const NOW = new Date();

function pricesJson(overrides: Record<string, unknown> = {}) {
  return {
    lastUpdated: NOW.toISOString(),
    nextUpdate: new Date(NOW.getTime() + 6 * 86_400_000).toISOString().slice(0, 10),
    currency: "RSD",
    prices: {
      bmb95: { currentPrice: 195, maxPrice: 207 },
      bmb100: { currentPrice: 217.9 },
      evrodizel: { currentPrice: 232, maxPrice: 236 },
      tng: { currentPrice: 120 },
    },
    ...overrides,
  };
}

/** Mock fetch: NIS map page + CenaGoriva.com /api/prices answer. */
function mockUpstream(stations: unknown[], prices: Response | (() => never)) {
  vi.mocked(fetch).mockImplementation(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("nisgazprom.rs")) {
      return { ok: true, text: async () => mapHtml(stations) } as Response;
    }
    if (url === "https://www.cenagoriva.com/api/prices") {
      return typeof prices === "function" ? prices() : prices;
    }
    throw new TypeError(`fetch failed: unexpected URL ${url}`);
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("SerbiaScraper", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("has correct country and source", async () => {
    const { SerbiaScraper } = await import("./serbia");
    const scraper = new SerbiaScraper();
    expect(scraper.country).toBe("RS");
    expect(scraper.source).toBe("nis_cenagoriva");
  });

  it("applies national prices to NIS and Gazprom stations by the fuels they sell", async () => {
    const { SerbiaScraper } = await import("./serbia");
    mockUpstream(
      [
        station("101", "NIS Petrol", 44.816, 20.461, [BMB95, DIZEL, TNG, GDRIVE]),
        station("202", "Gazprom Petrol", 45.254, 19.842, [BMB95, DIZEL]),
      ],
      json(pricesJson()),
    );

    const { stations, prices, complete } = await new SerbiaScraper().fetch();

    expect(complete).toBe(true);
    expect(stations.map((s) => s.externalId)).toEqual(["nis-101", "nis-202"]);
    expect(stations[0].brand).toBe("NIS Petrol");
    expect(stations[0].latitude).toBeCloseTo(44.816, 3);
    expect(stations[1].brand).toBe("Gazprom Petrol");

    const of = (id: string) =>
      Object.fromEntries(prices.filter((p) => p.stationExternalId === id).map((p) => [p.fuelType, p.price]));
    // G-Drive (B7_PREMIUM) has no published price, so it stays unpriced.
    // BMB 100 and TNG from the API are not NIS prices, so TNG stays unpriced.
    expect(of("nis-101")).toEqual({ E5: 195, B7: 232 });
    expect(of("nis-202")).toEqual({ E5: 195, B7: 232 });
    expect(prices.every((p) => p.currency === "RSD")).toBe(true);
  });

  it("filters stations outside the Serbia bounding box and with zero coordinates", async () => {
    const { SerbiaScraper } = await import("./serbia");
    mockUpstream(
      [station("999", "NIS Petrol", 35.0, 20.0, [BMB95]), station("888", "NIS Petrol", 0, 0, [BMB95])],
      json(pricesJson()),
    );

    const { stations, prices } = await new SerbiaScraper().fetch();
    expect(stations).toHaveLength(0);
    expect(prices).toHaveLength(0);
  });

  it("throws when NIS map page returns non-OK", async () => {
    const { SerbiaScraper } = await import("./serbia");
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 500, statusText: "Internal Server Error" } as Response);
    await expect(new SerbiaScraper().fetch()).rejects.toThrow("HTTP 500");
  });

  it("throws when station data is not found in NIS map page", async () => {
    const { SerbiaScraper } = await import("./serbia");
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      text: async () => "<html><script>var x = 1;</script></html>",
    } as Response);
    await expect(new SerbiaScraper().fetch()).rejects.toThrow("Could not find station data");
  });

  // Regression: cenagoriva.rs expired on 1 Dec 2026 and every price request
  // failed with "fetch failed", freezing RS prices. A dead price host must
  // keep the stations, yield no prices and mark the run incomplete.
  it("keeps stations but yields no prices when the price host is unreachable", async () => {
    const { SerbiaScraper } = await import("./serbia");
    mockUpstream([station("400", "NIS Petrol", 44.8, 20.5, [BMB95])], () => {
      throw new TypeError("fetch failed");
    });

    const { stations, prices, complete } = await new SerbiaScraper().fetch();
    expect(stations).toHaveLength(1);
    expect(prices).toHaveLength(0);
    expect(complete).toBe(false);
  });

  it("yields no prices on an HTTP error from the price API", async () => {
    const { SerbiaScraper } = await import("./serbia");
    mockUpstream([station("401", "NIS Petrol", 44.8, 20.5, [BMB95])], json({}, 503));

    const { prices, complete } = await new SerbiaScraper().fetch();
    expect(prices).toHaveLength(0);
    expect(complete).toBe(false);
  });

  it("refuses prices older than MAX_PRICE_AGE_DAYS so a stalled upstream is visible", async () => {
    const { SerbiaScraper, MAX_PRICE_AGE_DAYS } = await import("./serbia");
    const old = new Date(NOW.getTime() - (MAX_PRICE_AGE_DAYS + 1) * 86_400_000);
    mockUpstream([station("402", "NIS Petrol", 44.8, 20.5, [BMB95])], json(pricesJson({ lastUpdated: old.toISOString() })));

    const { prices, complete } = await new SerbiaScraper().fetch();
    expect(prices).toHaveLength(0);
    expect(complete).toBe(false);
  });

  it("refuses a ministry price whose announced next change is long past", async () => {
    const { SerbiaScraper, MAX_DAYS_PAST_NEXT_UPDATE } = await import("./serbia");
    const due = new Date(NOW.getTime() - (MAX_DAYS_PAST_NEXT_UPDATE + 1) * 86_400_000);
    mockUpstream(
      [station("405", "NIS Petrol", 44.8, 20.5, [BMB95])],
      json(pricesJson({ nextUpdate: due.toISOString().slice(0, 10) })),
    );

    const { prices, complete } = await new SerbiaScraper().fetch();
    expect(prices).toHaveLength(0);
    expect(complete).toBe(false);
  });

  it("refuses prices with a missing timestamp or a currency other than RSD", async () => {
    const { SerbiaScraper } = await import("./serbia");
    for (const bad of [{ lastUpdated: undefined }, { currency: "EUR" }]) {
      vi.mocked(fetch).mockReset();
      mockUpstream([station("403", "NIS Petrol", 44.8, 20.5, [BMB95])], json(pricesJson(bad)));
      const { prices } = await new SerbiaScraper().fetch();
      expect(prices).toHaveLength(0);
    }
  });

  it("skips non-numeric prices and marks the run incomplete", async () => {
    const { SerbiaScraper } = await import("./serbia");
    mockUpstream(
      [station("404", "NIS Petrol", 44.8, 20.5, [BMB95, DIZEL])],
      json(
        pricesJson({
          prices: { bmb95: { currentPrice: "195" }, evrodizel: { currentPrice: 232 } },
        }),
      ),
    );

    const { prices, complete } = await new SerbiaScraper().fetch();
    expect(prices.map((p) => [p.fuelType, p.price])).toEqual([["B7", 232]]);
    expect(complete).toBe(false);
  });
});
