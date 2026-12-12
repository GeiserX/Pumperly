import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { StationGeoJSON, StationsGeoJSONCollection } from "@/types/station";

// i18n: echo the key back so we can assert on stable identifiers.
vi.mock("@/lib/i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "en" }),
}));

import { CurrencyProvider } from "@/lib/currency";
import { NearbyCheapest } from "./nearby-cheapest";

const ME: [number, number] = [-3.7, 40.4];
// A point `km` due north of ME (1° of latitude ≈ 111.195 km on the haversine sphere).
const north = (km: number): [number, number] => [ME[0], ME[1] + km / 111.195];

function station(id: string, brand: string, coordinates: [number, number], price: number, currency = "EUR"): StationGeoJSON {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates },
    properties: { id, name: brand, brand, address: "Street 1", city: "Town", price, reportedAt: null, fuelType: "B7", currency },
  };
}

const NEAREST: StationsGeoJSONCollection = {
  type: "FeatureCollection",
  features: [
    station("a", "Station A", north(0.4), 1.85),
    station("b", "Station B", north(1.3), 1.799),
    station("c", "Station C", north(2.1), 1.799),
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify(NEAREST), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("NearbyCheapest", () => {
  it("shows CNG prices per kilogram", async () => {
    const gas = station("a", "Station A", north(1), 1.75);
    gas.properties.fuelType = "CNG";
    fetchMock.mockResolvedValue(Response.json({ type: "FeatureCollection", features: [gas] }));
    render(<NearbyCheapest userLocation={ME} selectedFuel="CNG" onFlyTo={() => {}} />);
    expect(await screen.findByRole("button")).toHaveTextContent("1.750 €/kg");
  });

  it("drops the previous fuel while fetching and reports a failed refresh", async () => {
    const onLoaded = vi.fn();
    const props = { userLocation: ME, onFlyTo: vi.fn(), onLoaded };
    const { rerender } = render(<NearbyCheapest {...props} selectedFuel="B7" />);
    await screen.findByText("Station A");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    rerender(<NearbyCheapest {...props} selectedFuel="E5" />);
    expect(screen.queryByText("Station A")).toBeNull();
    expect(await screen.findByRole("alert")).toHaveTextContent("map.loadError");
    expect(onLoaded).toHaveBeenLastCalledWith([]);
  });

  it("asks the nearest-stations API around the user for the chosen fuel", async () => {
    render(<NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} />);
    await screen.findByText(/Station B/);
    const url = new URL(String(fetchMock.mock.calls[0][0]), "http://localhost");
    expect(url.searchParams.get("sort")).toBe("price");
    expect(url.pathname).toBe("/api/stations/nearest");
    expect(url.searchParams.get("fuel")).toBe("B7");
    expect(Number(url.searchParams.get("lat"))).toBeCloseTo(ME[1], 1);
    expect(Number(url.searchParams.get("lon"))).toBeCloseTo(ME[0], 1);
  });

  it("uses server EUR prices even before display conversion", async () => {
    const a = station("a", "Station A", north(1), 1.8);
    const b = station("b", "Station B", north(2), 1.75, "CHF");
    a.properties.priceEur = 1.8;
    b.properties.priceEur = 1.75 / 0.93;
    fetchMock.mockResolvedValue(Response.json({ type: "FeatureCollection", features: [a, b] }));
    render(<NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} />);
    const rows = await screen.findAllByRole("button");
    expect(rows[0]).toHaveTextContent("Station A");
    expect(rows[1]).toHaveTextContent("Station B");
  });

  it.each([
    ["EUR", 1.01 / 0.93],
    ["CHF", 1.01 / 0.93],
    ["EUR", null],
    ["CHF", null],
  ] as const)("ranks the list and map in %s with browser rates when server EUR is %s", async (currency, priceEur) => {
    localStorage.setItem("pumperly-currency", currency);
    const a = station("a", "Station A", north(1), 1.08);
    const b = station("b", "Station B", north(2), 1.01, "CHF");
    const c = station("c", "Station C", north(3), 0.1, "XXX");
    a.properties.priceEur = 1.08;
    b.properties.priceEur = priceEur;
    c.properties.priceEur = null;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => Response.json(
      String(input).includes("/api/exchange-rates")
        ? { base: "EUR", rates: { CHF: 0.94, XXX: 0 }, date: "2026-01-02" }
        : { type: "FeatureCollection", features: [a, b, c] },
    ));
    const onLoaded = vi.fn();
    render(
      <CurrencyProvider>
        <NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} onLoaded={onLoaded} />
      </CurrencyProvider>,
    );
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));
    expect(onLoaded.mock.calls[0][0].map((s: StationGeoJSON) => s.properties.id)).toEqual(["b", "a"]);
    expect(screen.getAllByRole("button")[0]).toHaveTextContent("Station B");
  });

  it("lists the cheapest first, ties broken by distance, and tags the first row", async () => {
    render(<NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} />);
    await screen.findByText(/Station B/);
    const rows = screen.getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Station B"),
      expect.stringContaining("Station C"),
      expect.stringContaining("Station A"),
    ]);
    expect(rows[0]).toHaveTextContent("nearby.cheapest");
    expect(rows[0]).toHaveTextContent("1.3 km");
    expect(rows[0]).toHaveTextContent("1.799 €/L");
    expect(rows[1]).not.toHaveTextContent("nearby.cheapest");
  });

  it("flies to the station and opens it when a row is tapped", async () => {
    const onFlyTo = vi.fn();
    render(<NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={onFlyTo} />);
    fireEvent.click(await screen.findByRole("button", { name: /Station B/ }));
    expect(onFlyTo).toHaveBeenCalledWith(north(1.3), "b");
  });

  it("reports the listed stations so the map can frame them", async () => {
    const onLoaded = vi.fn();
    render(<NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} onLoaded={onLoaded} />);
    await waitFor(() => expect(onLoaded).toHaveBeenCalled());
    expect(onLoaded.mock.calls[0][0].map((s: StationGeoJSON) => s.properties.id)).toEqual(["b", "c", "a"]);
  });

  it("says so when no station nearby has a price", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ type: "FeatureCollection", features: [] }), { status: 200 }));
    render(<NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} />);
    expect(await screen.findByText("nearby.empty")).toBeInTheDocument();
  });

  it("ranks what it shows: the converted prices, for the list and for the map", async () => {
    localStorage.setItem("pumperly-currency", "EUR");
    const mixed: StationsGeoJSONCollection = {
      type: "FeatureCollection",
      features: [station("a", "Station A", north(1), 1.8), station("b", "Station B", [ME[0], ME[1] - 1 / 111.195], 1.75, "CHF")],
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/exchange-rates")) {
        return new Response(JSON.stringify({ base: "EUR", rates: { CHF: 0.93 }, date: "2026-01-02" }), { status: 200 });
      }
      // Answer after the rates, as on a page that has been open a moment.
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify(mixed), { status: 200 });
    });
    const onLoaded = vi.fn();
    render(
      <CurrencyProvider>
        <NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} onLoaded={onLoaded} />
      </CurrencyProvider>,
    );
    await waitFor(() => expect(onLoaded).toHaveBeenCalled());
    const rows = screen.getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("Station A"), expect.stringContaining("Station B")]);
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(onLoaded.mock.calls[0][0].map((s: StationGeoJSON) => s.properties.id)).toEqual(["a", "b"]);
  });

  it("waits for exchange rates that answer after the stations before reporting", async () => {
    localStorage.setItem("pumperly-currency", "EUR");
    const mixed: StationsGeoJSONCollection = {
      type: "FeatureCollection",
      features: [station("a", "Station A", north(1), 1.8), station("b", "Station B", [ME[0], ME[1] - 1 / 111.195], 1.75, "CHF")],
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/exchange-rates")) {
        await new Promise((r) => setTimeout(r, 50));
        return new Response(JSON.stringify({ base: "EUR", rates: { CHF: 0.93 }, date: "2026-01-02" }), { status: 200 });
      }
      return new Response(JSON.stringify(mixed), { status: 200 });
    });
    const onLoaded = vi.fn();
    render(
      <CurrencyProvider>
        <NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} onLoaded={onLoaded} />
      </CurrencyProvider>,
    );
    await screen.findByText(/Station A/);
    expect(onLoaded).not.toHaveBeenCalled();
    await waitFor(() => expect(onLoaded).toHaveBeenCalled());
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(onLoaded.mock.calls[0][0].map((s: StationGeoJSON) => s.properties.id)).toEqual(["a", "b"]);
  });

  it("compares only like currencies on older servers when exchange rates fail", async () => {
    localStorage.setItem("pumperly-currency", "EUR");
    const mixed: StationsGeoJSONCollection = {
      type: "FeatureCollection",
      features: [station("a", "Station A", north(1), 1.8), station("b", "Station B", [ME[0], ME[1] - 1 / 111.195], 1.75, "CHF")],
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/exchange-rates")) {
        await new Promise((r) => setTimeout(r, 20));
        return new Response("", { status: 503 });
      }
      return new Response(JSON.stringify(mixed), { status: 200 });
    });
    const onLoaded = vi.fn();
    render(
      <CurrencyProvider>
        <NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} onLoaded={onLoaded} />
      </CurrencyProvider>,
    );
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));
    expect(onLoaded.mock.calls[0][0].map((s: StationGeoJSON) => s.properties.id)).toEqual(["a", "b"]);
    expect(screen.queryByText("nearby.cheapest")).toBeNull();
    expect(screen.getByText(/CHF/)).toBeInTheDocument();
  });

  it("discards the old location while the next query and rates are pending", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("pumperly-currency", "EUR");
      const next = Promise.withResolvers<Response>();
      const first = [station("a", "Station A", north(1), 1.75, "CHF")];
      const second = [station("b", "Station B", north(2), 1.65, "CHF")];
      const nearest = vi.fn().mockResolvedValueOnce(Response.json({ features: first })).mockReturnValue(next.promise);
      fetchMock.mockImplementation((url: string) => url.includes("exchange-rates") ? new Promise(() => {}) : nearest());
      const onLoaded = vi.fn();
      const view = (location: [number, number]) => (
        <CurrencyProvider>
          <NearbyCheapest userLocation={location} selectedFuel="B7" onFlyTo={() => {}} onLoaded={onLoaded} />
        </CurrencyProvider>
      );
      const { rerender } = render(view(ME));
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(screen.getByText("Station A")).toBeInTheDocument();
      rerender(view(north(0.1)));
      expect(nearest).toHaveBeenCalledTimes(1);
      rerender(view(north(2)));
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(onLoaded).not.toHaveBeenCalled();
      expect(screen.queryByText("Station A")).toBeNull();
      await act(async () => { next.resolve(Response.json({ features: second })); });
      expect(onLoaded).toHaveBeenCalledTimes(1);
      expect(onLoaded.mock.calls[0][0]).toEqual(second);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the new winner when rates arrive after the provisional fit", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("pumperly-currency", "EUR");
      const rates = Promise.withResolvers<Response>();
      const a = station("a", "Station A", north(1), 1.08);
      const b = station("b", "Station B", north(2), 1.01, "CHF");
      a.properties.priceEur = 1.08;
      b.properties.priceEur = 1.01 / 0.93;
      fetchMock.mockImplementation(async (url: string) => url.includes("exchange-rates")
        ? rates.promise : Response.json({ features: [a, b] }));
      const onLoaded = vi.fn();
      render(<CurrencyProvider>
        <NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} onLoaded={onLoaded} />
      </CurrencyProvider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(onLoaded).toHaveBeenCalledTimes(1);
      expect(onLoaded.mock.calls[0][0][0].properties.id).toBe("a");
      await act(async () => {
        rates.resolve(Response.json({ base: "EUR", rates: { CHF: 0.94 }, date: "2026-01-02" }));
      });
      expect(screen.getAllByRole("button")[0]).toHaveTextContent("Station B");
      expect(onLoaded).toHaveBeenCalledTimes(2);
      expect(onLoaded.mock.calls[0][1]).toBe(true);
      expect(onLoaded.mock.calls[1][0][0].properties.id).toBe("b");
      expect(onLoaded.mock.calls[1][1]).toBeFalsy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports fallback rows before the map deadline even if rates hang", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("pumperly-currency", "EUR");
      const features = [station("a", "Station A", north(1), 1.75, "CHF")];
      fetchMock.mockImplementation(async (url: string) => url.includes("exchange-rates")
        ? new Promise(() => {}) : Response.json({ type: "FeatureCollection", features }));
      const onLoaded = vi.fn();
      render(<CurrencyProvider>
        <NearbyCheapest userLocation={ME} selectedFuel="B7" onFlyTo={() => {}} onLoaded={onLoaded} />
      </CurrencyProvider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(onLoaded).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
      expect(onLoaded).toHaveBeenCalledWith(features, true);
    } finally {
      vi.useRealTimers();
    }
  });
});
