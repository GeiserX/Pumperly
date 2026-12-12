import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRawUnsafe: vi.fn().mockResolvedValue([{
      currency: "CHF", price: 1, distance_km: 1, route_fraction: 0.5,
      longitude: 0, latitude: 0,
    }]),
  },
}));

function feed(rate: number) {
  return new Response(`<Cube time='2026-01-02'><Cube currency='CHF' rate='${rate}'/></Cube>`);
}

describe("exchange rate refresh", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([true, false])("backs off for five minutes after failure (cached: %s)", async (cached) => {
    const { getExchangeRates, priceSortRates, stationRates } = await import("./exchange-rates");
    if (cached) {
      vi.mocked(fetch).mockResolvedValueOnce(feed(0.9));
      await getExchangeRates();
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    }
    vi.mocked(fetch).mockClear().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(feed(1));
    const failed = await getExchangeRates();
    if (cached) expect(failed).toMatchObject({ stale: true, rates: { CHF: 0.9 } });
    else expect(failed).toBeNull();
    vi.advanceTimersByTime(300_000 - 1);
    const expected = failed?.rates ?? { EUR: 1 };
    expect(stationRates([{ price: 1, currency: "CHF" }])).toEqual(expected);
    expect(await priceSortRates()).toEqual(expected);
    expect(await getExchangeRates()).toEqual(failed);
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(await getExchangeRates()).toMatchObject({ rates: { CHF: 1 } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("only caches a price-limited EUR result when a sorting snapshot exists", async () => {
    const { prisma } = await import("@/lib/db");
    const { GET } = await import("@/app/api/stations/nearest/route");
    const searchParams = new URLSearchParams({
      lat: "0", lon: "0", fuel: "B7", radius_km: "1", sort: "price", limit: "1",
    });
    const request = async () => {
      vi.mocked(prisma.$queryRawUnsafe).mockResolvedValueOnce([
        { currency: "EUR", price: 2, distance_km: 1, longitude: 0, latitude: 0 },
      ]);
      const response = await GET({ nextUrl: { searchParams } } as Parameters<typeof GET>[0]);
      return response.headers.get("Cache-Control");
    };
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(feed(0.93));
    expect(await request()).toBe("no-store");
    vi.advanceTimersByTime(300_000);
    expect(await request()).toContain("public");
  });

  it.each([true, false])("only a cold price sort waits for the shared feed (cached: %s)", async (cached) => {
    const { getExchangeRates } = await import("./exchange-rates");
    const { GET } = await import("@/app/api/stations/nearest/route");
    const { POST } = await import("@/app/api/route-stations/route");
    if (cached) {
      vi.mocked(fetch).mockResolvedValueOnce(feed(0.5));
      await getExchangeRates();
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    }
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockClear().mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const nearest = (sort: string) => {
      const searchParams = new URLSearchParams({ lat: "0", lon: "0", fuel: "B7", radius_km: "1", sort });
      return GET({ nextUrl: { searchParams } } as Parameters<typeof GET>[0]);
    };
    const corridor = POST({
      headers: new Headers(),
      json: async () => ({ fuel: "B7", geometry: { type: "LineString", coordinates: [[0, 0], [1, 0]] } }),
    } as Parameters<typeof POST>[0]);
    const readPrice = async (response: Response) => (await response.json()).features[0].properties.priceEur;
    const results = vi.fn();
    const requests = [corridor, nearest("distance"), nearest("price")].map(
      (request) => request.then(readPrice).then(results),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(results.mock.calls).toEqual(cached ? [[2], [2], [2]] : [[null], [null]]);
    finish(feed(1));
    await Promise.all([...requests, getExchangeRates()]);
    if (!cached) expect(results).toHaveBeenLastCalledWith(1);
    expect(await readPrice(await nearest("distance"))).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
