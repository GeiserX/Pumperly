import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SearchPanel } from "./search-panel";
import type { PhotonResult } from "@/lib/photon";

// Echo keys, except the templates, so their filled-in values show.
vi.mock("@/lib/i18n", () => {
  const templates: Record<string, string> = {
    "stations.cheapestSummary": "cheapest {name} {price}",
    "search.stopPosition": "{name}, stop {n} of {total}",
    "search.stopMoved": "{name} moved to stop {n} of {total}",
  };
  return { useI18n: () => ({ t: (k: string) => templates[k] ?? k }) };
});
let browserRates: { rates: Record<string, number> } | null = null;
vi.mock("@/lib/currency", () => ({
  useCurrency: () => ({
    currency: "EUR", rates: browserRates, symbol: "€", decimals: 3,
    formatPrice: (n: number) => n.toFixed(3), convert: (n: number) => n,
  }),
  CURRENCIES: [{ code: "EUR", symbol: "€", decimals: 3 }],
}));
// Dumb children — not under test here.
vi.mock("./route-alternatives", () => ({ RouteAlternatives: () => null }));
vi.mock("./station-results", () => ({
  StationResults: ({ balancedId, stationList }: React.ComponentProps<typeof import("./station-results").StationResults>) => (
    <>
      <span data-testid="balanced">{balancedId}</span>
      <span data-testid="order">{stationList.map((s) => s.properties.id).join(",")}</span>
    </>
  ),
}));

const MADRID: PhotonResult = {
  name: "Madrid", city: "Madrid", state: "Comunidad de Madrid", coordinates: [-3.7, 40.4],
} as PhotonResult;

// A resolved route so deep-link prefill / route-phase render paths engage.
const ROUTE_FOR_SEED = {
  geometry: { type: "LineString" as const, coordinates: [[-1.0, 38.0], [-0.37, 39.47]] },
  distance: 120000,
  duration: 4800,
  bbox: [-1.0, 38.0, -0.37, 39.47] as [number, number, number, number],
};

function renderPanel(props: Partial<React.ComponentProps<typeof SearchPanel>> = {}) {
  const panel = (updates: typeof props = {}) => (
    <SearchPanel
      mapCenter={[-3.7, 40.4]}
      onFlyTo={() => {}}
      onRoute={() => {}}
      onClearRoute={() => {}}
      routes={null}
      primaryRouteIndex={0}
      isLoading={false}
      {...props}
      {...updates}
    />
  );
  const { rerender } = render(panel());
  return (updates: typeof props) => rerender(panel(updates));
}

describe("SearchPanel — autocomplete dropdown closes on selection", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [MADRID] }));
  });
  afterEach(() => vi.restoreAllMocks());

  // Destination-first flow: the single box on open is the DESTINATION
  // (placeholder "search.whereTo"). Picking a suggestion must close the list.
  it("closes the destination suggestion list after picking a result", async () => {
    const user = userEvent.setup();
    renderPanel();

    const dest = screen.getByPlaceholderText("search.whereTo");
    await user.type(dest, "Mad");

    const option = await screen.findByText("Madrid", {}, { timeout: 2000 });
    await user.click(option);

    // After selection the suggestion list (the geocoded row's secondary text)
    // must be gone.
    await waitFor(() => {
      expect(screen.queryByText("Comunidad de Madrid")).not.toBeInTheDocument();
    });
  });
});

describe("SearchPanel — destination-first flow", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [MADRID] }));
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows a single destination box on open (origin section collapsed)", () => {
    renderPanel();
    expect(screen.getByPlaceholderText("search.whereTo")).toHaveClass("dark:placeholder-gray-300");
    // Primary box uses the "where to?" placeholder (the destination).
    expect(screen.getByPlaceholderText("search.whereTo")).toBeInTheDocument();
    // The origin input exists in the DOM (kept mounted for the slide animation)
    // but its wrapper is collapsed (max-h-0 opacity-0) — not visible on open.
    const originInput = screen.getByPlaceholderText("search.origin");
    const slideWrapper = originInput.closest("div.transition-all");
    expect(slideWrapper).not.toBeNull();
    expect(slideWrapper!.className).toContain("max-h-0");
    expect(slideWrapper!.className).toContain("opacity-0");
    expect(slideWrapper).toHaveAttribute("inert");
  });

  it("routes straight from userLocation when a destination is picked", async () => {
    const user = userEvent.setup();
    const onRoute = vi.fn();
    // Location already shared → origin auto-seeds; picking a destination routes.
    renderPanel({ onRoute, userLocation: [-3.70, 40.42] });

    const dest = screen.getByPlaceholderText("search.whereTo");
    await user.type(dest, "Mad");
    const option = await screen.findByText("Madrid", {}, { timeout: 2000 });
    await user.click(option);

    await waitFor(() => expect(onRoute).toHaveBeenCalledTimes(1));
    // origin = userLocation, destination = Madrid coords.
    expect(onRoute).toHaveBeenCalledWith([-3.70, 40.42], [-3.7, 40.4], undefined, undefined);
  });

  it("routes once when the first location arrives after destination selection", async () => {
    const user = userEvent.setup();
    const onRoute = vi.fn();
    const rerender = renderPanel({ onRoute });
    await user.type(screen.getByPlaceholderText("search.whereTo"), "Mad");
    await user.click(await screen.findByText("Madrid"));
    expect(onRoute).not.toHaveBeenCalled();

    rerender({ userLocation: [1, 2] });
    expect(onRoute).toHaveBeenCalledWith([1, 2], MADRID.coordinates, undefined, undefined);
    rerender({ userLocation: [2, 3] });
    expect(onRoute).toHaveBeenCalledTimes(1);
  });

  it("keeps a picked origin when the first location fix arrives later", async () => {
    const user = userEvent.setup();
    const onRoute = vi.fn();
    const rerender = renderPanel({ onRoute });
    await user.type(screen.getByPlaceholderText("search.whereTo"), "Mad");
    await user.click(await screen.findByText("Madrid"));
    const origin = screen.getByPlaceholderText("search.origin");
    await user.type(origin, "Mad");
    await user.click(await screen.findByText("Madrid"));
    await waitFor(() => expect(onRoute).toHaveBeenCalledTimes(1));
    const originText = (origin as HTMLInputElement).value;

    rerender({ userLocation: [1, 2] });
    expect(onRoute).toHaveBeenCalledTimes(1);
    expect((origin as HTMLInputElement).value).toBe(originText);
  });

  it("reveals the origin box (no route yet) when location is unavailable", async () => {
    const user = userEvent.setup();
    const onRoute = vi.fn();
    // No userLocation → after picking a destination we must prompt for origin.
    renderPanel({ onRoute });

    const dest = screen.getByPlaceholderText("search.whereTo");
    await user.type(dest, "Mad");
    const option = await screen.findByText("Madrid", {}, { timeout: 2000 });
    await user.click(option);

    // The origin input is always mounted (for the slide animation), so assert
    // the REVEAL: its slide wrapper must flip from collapsed (max-h-0) to
    // expanded (max-h-[500px]/opacity-100) after the destination is picked.
    const originInput = screen.getByPlaceholderText("search.origin");
    const slideWrapper = originInput.closest("div.transition-all");
    expect(slideWrapper).not.toBeNull();
    await waitFor(() => {
      expect(slideWrapper!.className).toContain("max-h-[500px]");
      expect(slideWrapper!.className).toContain("opacity-100");
    });
    expect(slideWrapper!.className).not.toContain("max-h-0");
    // NO route was computed (origin still unknown).
    expect(onRoute).not.toHaveBeenCalled();
  });
});

describe("SearchPanel — mobile bottom sheet", () => {
  const ROUTE = {
    geometry: { type: "LineString" as const, coordinates: [[-3.7, 40.4], [-0.37, 39.47]] },
    distance: 6400,
    duration: 480,
    bbox: [-3.7, 39.47, -0.37, 40.4] as [number, number, number, number],
  };

  // Stub matchMedia so the (max-width: 639px) query reports a match → isMobile.
  function stubViewport(isMobile: boolean) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((q: string) => ({
        matches: q.includes("max-width: 639px") ? isMobile : false,
        media: q,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
  }

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
  });
  afterEach(() => vi.restoreAllMocks());

  it("renders the route in a bottom sheet (role=region) on a mobile viewport", async () => {
    stubViewport(true);
    renderPanel({ routes: [ROUTE], initialRoute: { from: [-3.7, 40.4], to: [-0.37, 39.47], via: [] } });
    // The sheet is a labelled region landmark; it appears once a route is active.
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "sheet.routeAndStations" })).toBeInTheDocument(),
    );
  });

  it("does NOT render a bottom sheet on desktop (side-card layout)", async () => {
    stubViewport(false);
    renderPanel({ routes: [ROUTE], initialRoute: { from: [-3.7, 40.4], to: [-0.37, 39.47], via: [] } });
    // Give effects a tick; the sheet region must never appear on desktop.
    await waitFor(() => expect(screen.getByText("share.shareRoute")).toBeInTheDocument());
    expect(screen.queryByRole("region", { name: "sheet.routeAndStations" })).not.toBeInTheDocument();
  });
});

describe("SearchPanel — refuel planner", () => {
  const ROUTE = {
    geometry: { type: "LineString" as const, coordinates: [[-3.7, 40.4], [-0.37, 39.47]] },
    distance: 400,
    duration: 14400,
    bbox: [-3.7, 39.47, -0.37, 40.4] as [number, number, number, number],
  };
  const STATIONS = {
    type: "FeatureCollection" as const,
    features: [{
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: [-2.5, 40.0] as [number, number] },
      properties: {
        id: "a", name: "A", brand: "Repsol", address: "", city: "", price: 1.4, reportedAt: null,
        fuelType: "B7", currency: "EUR", routeFraction: 0.25, detourMin: 2,
      },
    }],
  };

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    vi.stubGlobal("matchMedia", vi.fn().mockImplementation((q: string) => ({
      matches: false, media: q,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })));
  });
  afterEach(() => vi.restoreAllMocks());

  it("keeps the planned stops on the map when the desktop panel is collapsed", async () => {
    const user = userEvent.setup();
    const onPlannedStopsChange = vi.fn();
    renderPanel({
      routes: [ROUTE],
      initialRoute: { from: [-3.7, 40.4], to: [-0.37, 39.47], via: [] },
      primaryStations: STATIONS,
      selectedFuel: "B7",
      onPlannedStopsChange,
    });
    await user.click(await screen.findByText("planner.title"));
    await waitFor(() => expect(onPlannedStopsChange).toHaveBeenLastCalledWith([{ id: "a", coordinates: [-2.5, 40.0] }]));

    await user.click(screen.getByText("400.0 km").closest("button")!);
    expect(screen.queryByText("share.shareRoute")).not.toBeInTheDocument();
    expect(onPlannedStopsChange).toHaveBeenLastCalledWith([{ id: "a", coordinates: [-2.5, 40.0] }]);
    expect(screen.getByText("planner.title").closest(".hidden")).not.toBeNull();

    // Expanding shows the same planner again, still open.
    await user.click(screen.getByText("400.0 km").closest("button")!);
    expect(screen.getByText("planner.title").closest(".hidden")).toBeNull();
    expect(screen.getByText("Repsol")).toBeInTheDocument();
  });
});

describe("SearchPanel — geolocation & auto-seed", () => {
  afterEach(() => vi.restoreAllMocks());

  function stubGeo(impl: Parameters<typeof vi.fn>[0]) {
    vi.stubGlobal("navigator", {
      ...navigator,
      geolocation: { getCurrentPosition: vi.fn(impl), watchPosition: vi.fn(), clearWatch: vi.fn() },
    });
  }

  it("shows a transient error and does not strand the user when 'My location' is denied", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [MADRID] }));
    // getCurrentPosition invokes the ERROR callback (2nd arg).
    stubGeo((_ok: PositionCallback, err: PositionErrorCallback) =>
      err({ code: 1, message: "denied" } as GeolocationPositionError),
    );
    const onRoute = vi.fn();
    renderPanel({ onRoute });

    // Pick a destination → no userLocation → origin box reveals with "My location".
    const dest = screen.getByPlaceholderText("search.whereTo");
    await user.type(dest, "Mad");
    await user.click(await screen.findByText("Madrid", {}, { timeout: 2000 }));
    const myLocation = await screen.findByText("geo.myLocation", {}, { timeout: 2000 });
    await user.click(myLocation);

    // Failure surfaces feedback (geo.denied toast) and never computes a route.
    await waitFor(() => expect(screen.getByText("geo.denied")).toBeInTheDocument());
    expect(onRoute).not.toHaveBeenCalled();
  });

  it("auto-seeds origin from userLocation but does NOT clobber a deep-link origin", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    // Deep-link route present AND userLocation present → deep-link owns the origin.
    renderPanel({
      userLocation: [-3.70, 40.42],
      initialRoute: { from: [-1.0, 38.0], to: [-0.37, 39.47], via: [] },
      routes: [ROUTE_FOR_SEED],
    });
    // Origin label is the deep-link "share.point", not "geo.myLocation".
    const origin = screen.getByPlaceholderText("search.origin") as HTMLInputElement;
    await waitFor(() => expect(origin.value).toBe("share.point"));
    expect(origin.value).not.toBe("geo.myLocation");
  });
});

describe("SearchPanel — searched place and clear buttons", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [MADRID] }));
  });
  afterEach(() => vi.restoreAllMocks());

  it("moves the map to a picked place when there is no origin yet", async () => {
    const user = userEvent.setup();
    const onFlyTo = vi.fn();
    // Location off: no userLocation, so the pick cannot route.
    renderPanel({ onFlyTo });

    await user.type(screen.getByPlaceholderText("search.whereTo"), "Mad");
    await user.click(await screen.findByText("Madrid", {}, { timeout: 2000 }));

    await waitFor(() => expect(onFlyTo).toHaveBeenCalledWith([-3.7, 40.4]));
  });

  it("keeps a manual stop when the destination is cleared", async () => {
    const user = userEvent.setup();
    renderPanel({
      routes: [ROUTE_FOR_SEED],
      initialRoute: { from: [-1.0, 38.0], to: [-0.37, 39.47], via: [[-0.7, 38.7]] },
    });
    expect(screen.getByPlaceholderText("search.waypoint...")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "search.clearDestination" }));

    expect(screen.getByPlaceholderText("search.waypoint...")).toBeInTheDocument();
    expect((screen.getByPlaceholderText("search.destination...") as HTMLInputElement).value).toBe("");
  });

  it("names the clear and remove buttons for screen readers", async () => {
    renderPanel({
      routes: [ROUTE_FOR_SEED],
      initialRoute: { from: [-1.0, 38.0], to: [-0.37, 39.47], via: [[-0.7, 38.7]] },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "search.clearOrigin" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "search.removeWaypoint" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "search.clearDestination" })).toBeInTheDocument();
  });
});

describe("SearchPanel — route sheet summary and retry", () => {
  const ROUTE = {
    geometry: { type: "LineString" as const, coordinates: [[-3.7, 40.4], [-0.37, 39.47]] },
    distance: 6400,
    duration: 480,
    bbox: [-3.7, 39.47, -0.37, 40.4] as [number, number, number, number],
  };
  const INITIAL = { from: [-3.7, 40.4] as [number, number], to: [-0.37, 39.47] as [number, number], via: [] };
  const EMPTY = { type: "FeatureCollection" as const, features: [] };
  function station(id: string, brand: string, price: number) {
    return {
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: [-2.5, 40.0] as [number, number] },
      properties: {
        id, name: `Station ${id}`, brand, address: "", city: "", price, reportedAt: null,
        fuelType: "B7", currency: "EUR", routeFraction: 0.5, detourMin: 2,
      },
    };
  }

  function stubViewport(isMobile: boolean) {
    vi.stubGlobal("matchMedia", vi.fn().mockImplementation((q: string) => ({
      matches: q.includes("max-width: 639px") ? isMobile : false, media: q,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })));
  }

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    browserRates = null;
  });

  it("reverses only manual stops when swapping a route with a station preview", async () => {
    stubViewport(false);
    const user = userEvent.setup();
    const onRoute = vi.fn();
    const onClearStationLeg = vi.fn();
    const via: [number, number][] = [[-3, 40], [-1, 39.5]];
    const rerender = renderPanel({
      routes: [ROUTE], initialRoute: { ...INITIAL, via }, onRoute, onClearStationLeg,
      primaryStations: { ...EMPTY, features: [station("a", "Station A", 1.5)] },
    });
    onClearStationLeg.mockClear();
    rerender({ selectedStationId: "a" });
    expect(screen.getByDisplayValue("Station A")).toBeInTheDocument();

    await user.click(screen.getByTitle("search.swap"));
    expect(onRoute).toHaveBeenLastCalledWith(INITIAL.to, INITIAL.from, [...via].reverse(), undefined);
    expect(onClearStationLeg).toHaveBeenCalled();
    expect(screen.queryByDisplayValue("Station A")).not.toBeInTheDocument();
    rerender({ selectedStationId: null });
    expect(onRoute).toHaveBeenCalledTimes(3);
  });

  it("shows results when swapping endpoints succeeds after a route error", async () => {
    stubViewport(true);
    const user = userEvent.setup();
    const rerender = renderPanel({ initialRoute: INITIAL });
    rerender({ routeError: "route.error" });
    expect(screen.getByText("route.error")).toBeInTheDocument();
    rerender({ routeError: null });
    await user.click(screen.getByTitle("search.swap"));
    rerender({ routes: [ROUTE] });
    expect(screen.getByRole("region", { name: "sheet.routeAndStations" })).toBeInTheDocument();
  });

  it.each([true, false])("shows progress before the first route arrives (mobile %s)", (mobile) => {
    stubViewport(mobile);
    const rerender = renderPanel({ isLoading: true, initialRoute: INITIAL });
    const panel = mobile ? within(screen.getByRole("region", { name: "sheet.routeAndStations" })) : screen;
    expect(panel.getByRole("status")).toHaveTextContent("route.loading");
    rerender({ isLoading: false, routes: [ROUTE] });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText("share.shareRoute")).toBeInTheDocument();
  });

  it("names chargers when an EV route has no results", () => {
    stubViewport(true);
    renderPanel({ routes: [ROUTE], initialRoute: INITIAL, primaryStations: EMPTY, selectedFuel: "EV" });
    expect(screen.getByText("stations.noStationsEv")).toBeInTheDocument();
  });

  it("lets users widen an empty corridor", () => {
    stubViewport(true);
    const onCorridorKmChange = vi.fn();
    renderPanel({
      routes: [ROUTE], initialRoute: INITIAL, primaryStations: EMPTY, corridorKm: 3, onCorridorKmChange,
    });
    expect(screen.getByText("stations.noStations")).toBeInTheDocument();
    const slider = screen.getByRole("slider", { name: "stations.corridor" });
    expect(slider).toHaveValue("3");
    fireEvent.change(slider, { target: { value: "8" } });
    expect(onCorridorKmChange).toHaveBeenCalledWith(8);
  });

  it("makes collapsed fields inert and reopens them when the destination is cleared", async () => {
    stubViewport(false);
    const user = userEvent.setup();
    renderPanel({ routes: [ROUTE], initialRoute: { ...INITIAL, via: [[1, 2]] } });
    const origin = screen.getByPlaceholderText("search.origin");
    await user.click(screen.getByText("8 min"));
    expect(origin.closest("[inert]")).not.toBeNull();
    expect(screen.getByPlaceholderText("search.waypoint...").closest("[inert]")).not.toBeNull();

    await user.click(screen.getByLabelText("search.clearDestination"));
    expect(origin.closest("[inert]")).toBeNull();
    expect(screen.getByText("search.addWaypoint")).toBeInTheDocument();
  });

  it("reopens the fields when switching to mobile and back", async () => {
    stubViewport(false);
    const user = userEvent.setup();
    const rerender = renderPanel({ routes: [ROUTE], initialRoute: INITIAL });
    await user.click(screen.getByText("8 min"));
    for (const mobile of [true, false]) {
      stubViewport(mobile);
      rerender({});
      expect(screen.getByText("search.addWaypoint")).toBeInTheDocument();
    }
  });

  it("says it is searching while stations load, never a count of 0", async () => {
    stubViewport(true);
    renderPanel({ routes: [ROUTE], initialRoute: INITIAL, primaryStations: EMPTY, stationsLoading: true });
    const sheet = await screen.findByRole("region", { name: "sheet.routeAndStations" });
    expect(sheet).not.toHaveTextContent("(0)");
    // Once in the summary, once in the card under it.
    expect(within(sheet).getAllByText("stations.loading")).toHaveLength(2);
  });

  it("uses browser rates for converted route rows and keeps valid server comparisons for the rest", async () => {
    stubViewport(true);
    const rows = [1, 1.1].map((price, i) => {
      const row = station(String(i), `Station ${i}`, price);
      return { ...row, properties: { ...row.properties, priceEur: price } };
    });
    const converted = station("b", "Station B", 0.9);
    const native = station("c", "Station C", 0.2);
    const features = [
      ...rows,
      { ...converted, properties: { ...converted.properties, originalCurrency: "PLN", originalPrice: 3.6, priceEur: null } },
      { ...native, properties: { ...native.properties, currency: "CHF", priceEur: 1.05 } },
    ];
    browserRates = { rates: { PLN: 4, CHF: 0 } };
    renderPanel({ routes: [ROUTE], initialRoute: INITIAL, primaryStations: { ...EMPTY, features } });
    const sheet = await screen.findByRole("region", { name: "sheet.routeAndStations" });
    expect(within(sheet).getByTestId("order")).toHaveTextContent("b,0,c,1");
    expect(sheet).toHaveTextContent("cheapest Station B ≈ 0.900 €");
  });

  it("omits the cheapest summary when native prices cannot be compared", async () => {
    stubViewport(true);
    const foreign = station("b", "Station B", 6.5);
    foreign.properties.currency = "PLN";
    renderPanel({
      routes: [ROUTE], initialRoute: INITIAL, maxPrice: 2,
      primaryStations: { ...EMPTY, features: [station("a", "Station A", 1.5), foreign] },
    });
    const sheet = await screen.findByRole("region", { name: "sheet.routeAndStations" });
    expect(sheet).not.toHaveTextContent("cheapest Station");
  });

  it("excludes missing EUR values from route badges even when filters hide all ranked rows", async () => {
    stubViewport(true);
    const features = [1, 1.1, 2].map((price, i) => {
      const row = station(String(i), `Station ${i}`, price);
      return { ...row, properties: { ...row.properties, priceEur: price, detourMin: [10, 2, 0][i] } };
    });
    const foreign = station("d", "Station D", 0.2);
    foreign.properties.currency = "CHF";
    const rerender = renderPanel({
      routes: [ROUTE], initialRoute: INITIAL,
      primaryStations: { ...EMPTY, features: [...features, foreign] },
    });
    const sheet = await screen.findByRole("region", { name: "sheet.routeAndStations" });
    expect(sheet).toHaveTextContent("cheapest Station 0 1.000 €");
    expect(within(sheet).getByTestId("balanced")).toHaveTextContent("1");

    rerender({ maxPrice: 0.5 });
    expect(sheet).not.toHaveTextContent("cheapest Station");
    expect(within(sheet).getByTestId("balanced")).toBeEmptyDOMElement();
  });

  it("shows the cheapest station's name and price in the summary", async () => {
    stubViewport(true);
    renderPanel({
      routes: [ROUTE], initialRoute: INITIAL,
      primaryStations: { type: "FeatureCollection", features: [station("a", "Brand A", 1.5), station("b", "Brand B", 1.4)] },
    });
    const sheet = await screen.findByRole("region", { name: "sheet.routeAndStations" });
    const summary = within(sheet).getByText("cheapest Brand B 1.400 €");
    expect(sheet).not.toHaveTextContent("(2)");
    // Its own line under the distance and duration, so a narrow phone keeps both name and price.
    expect(summary.tagName).toBe("P");
    expect(summary.parentElement).not.toHaveClass("flex");
  });

  it("drops the preview from the fields and shared route when retrying a failed fuel change", async () => {
    stubViewport(false);
    const user = userEvent.setup();
    const onRoute = vi.fn();
    const onClearStationLeg = vi.fn();
    const via: [number, number][] = [[-3, 40]];
    const rerender = renderPanel({
      routes: [ROUTE], initialRoute: { ...INITIAL, via }, onRoute, onClearStationLeg, selectedFuel: "B7",
      primaryStations: { ...EMPTY, features: [station("a", "Station A", 1.5)] },
    });
    rerender({ selectedStationId: "a" });
    rerender({ selectedStationId: "a", selectedFuel: "E5", primaryStations: EMPTY, stationsError: true });
    expect(screen.getByDisplayValue("Station A")).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).getAll("via")).toHaveLength(2);
    onClearStationLeg.mockClear();

    await user.click(screen.getByRole("button", { name: "common.retry" }));
    expect(onRoute).toHaveBeenLastCalledWith(INITIAL.from, INITIAL.to, via, undefined);
    expect(screen.queryByDisplayValue("Station A")).not.toBeInTheDocument();
    expect(onClearStationLeg).toHaveBeenCalled();
    expect(screen.getAllByPlaceholderText("search.waypoint...")).toHaveLength(1);
    expect(new URLSearchParams(window.location.search).getAll("via")).toEqual(["40,-3"]);
    await user.click(screen.getByText("popup.copyLink"));
    expect(await navigator.clipboard.readText()).toBe(window.location.href);
  });

  it("offers Retry after stations fail to load, and Retry routes again", async () => {
    const user = userEvent.setup();
    stubViewport(true);
    const onRoute = vi.fn();
    renderPanel({ onRoute, routes: [ROUTE], initialRoute: INITIAL, primaryStations: EMPTY, stationsError: true });
    const sheet = await screen.findByRole("region", { name: "sheet.routeAndStations" });
    expect(sheet).not.toHaveTextContent("(0)");
    await waitFor(() => expect(onRoute).toHaveBeenCalledTimes(1));

    await user.click(within(sheet).getByRole("button", { name: "common.retry" }));
    expect(onRoute).toHaveBeenCalledTimes(2);
    expect(onRoute).toHaveBeenLastCalledWith([-3.7, 40.4], [-0.37, 39.47], undefined, undefined);
  });

  it("says the connection is the problem when stations fail offline", async () => {
    stubViewport(true);
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    renderPanel({ routes: [ROUTE], initialRoute: INITIAL, primaryStations: EMPTY, stationsError: true });
    const sheet = await screen.findByRole("region", { name: "sheet.routeAndStations" });
    expect(within(sheet).getAllByText("route.offline").length).toBeGreaterThan(0);
  });

  it("offers Retry on a failed route, and says when the cause is being offline", async () => {
    const user = userEvent.setup();
    stubViewport(false);
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const onRoute = vi.fn();
    renderPanel({ onRoute, routes: null, initialRoute: INITIAL, routeError: "route.error" });
    await waitFor(() => expect(onRoute).toHaveBeenCalledTimes(1));
    expect(screen.getByText("route.offline")).toBeInTheDocument();

    const retry = screen.getByRole("button", { name: "common.retry" });
    expect(retry).toHaveClass("text-white", "bg-red-700", "hover:bg-red-800");
    await user.click(retry);
    expect(onRoute).toHaveBeenCalledTimes(2);
  });

  it("offers no Retry when the server found no route", async () => {
    stubViewport(false);
    renderPanel({ routes: null, initialRoute: INITIAL, routeError: "route.noRoute" });
    await waitFor(() => expect(screen.getByText("route.noRoute")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "common.retry" })).not.toBeInTheDocument();
  });
});

describe("SearchPanel — reorder stops", () => {
  const A: [number, number] = [-1.0, 38.0];
  const B: [number, number] = [-0.7, 38.7];
  const C: [number, number] = [-0.37, 39.47];
  const STATION = {
    type: "Feature" as const,
    geometry: { type: "Point" as const, coordinates: [-0.5, 39.0] as [number, number] },
    properties: {
      id: "a", name: "Station a", brand: "Station A", address: "", city: "", price: 1.5, reportedAt: null,
      fuelType: "B7", currency: "EUR", routeFraction: 0.8, detourMin: 2,
    },
  };

  // A → [B] → C with an active route.
  function setup(props: Partial<React.ComponentProps<typeof SearchPanel>> = {}) {
    const onRoute = vi.fn();
    const rerender = renderPanel({ routes: [ROUTE_FOR_SEED], initialRoute: { from: A, to: C, via: [B] }, onRoute, ...props });
    const handles = () => screen.getAllByRole("button", { description: "search.dragOrArrowKeysToReorder" });
    return { onRoute, rerender, handles };
  }

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("moves the destination up one row with the keyboard", async () => {
    const user = userEvent.setup();
    const { onRoute, handles } = setup();
    expect(handles()).toHaveLength(3);

    handles()[2].focus();
    await user.keyboard("{ArrowUp}");

    expect(onRoute).toHaveBeenLastCalledWith(A, B, [C], undefined);
  });

  it("keeps focus on the moved stop so it can move again", async () => {
    const user = userEvent.setup();
    const { onRoute, handles } = setup();

    handles()[2].focus();
    await user.keyboard("{ArrowUp}{ArrowUp}");

    expect(onRoute).toHaveBeenLastCalledWith(C, B, [A], undefined);
    expect(handles()[0]).toHaveFocus();
  });

  it("offers no destination handle while the desktop panel is collapsed", async () => {
    vi.stubGlobal("matchMedia", vi.fn().mockImplementation((q: string) => ({
      matches: false, media: q,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })));
    const user = userEvent.setup();
    setup();
    const destRow = () => screen.getByPlaceholderText("search.destination...").closest("[data-stop]");
    expect(destRow()).not.toBeNull();

    await user.click(screen.getByRole("button", { expanded: true }));

    expect(destRow()).toBeNull();
  });

  it("drags the origin onto the destination row", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientY: 100 });
    expect(rows[0]).toHaveAttribute("data-drag", "source");
    expect(rows[2]).toHaveAttribute("data-drag", "target");
    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientY: 100 });

    expect(onRoute).toHaveBeenLastCalledWith(B, A, [C], undefined);
    expect(rows[0]).not.toHaveAttribute("data-drag");
  });

  it("drops on the row under the pointer when release follows a move before a render", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientY: 20 });
    // One act: the move's state update is not committed before the release.
    act(() => {
      fireEvent.pointerMove(handles()[0], { pointerId: 1, clientY: 100 });
      fireEvent.pointerUp(handles()[0], { pointerId: 1, clientY: 100 });
    });

    expect(onRoute).toHaveBeenLastCalledWith(B, A, [C], undefined);
  });

  it("ignores a second finger while a drag is active", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    // jsdom only tracks pointer 1; a browser captures any active pointer.
    handles().forEach((h) => {
      h.setPointerCapture = () => {};
      h.releasePointerCapture = () => {};
    });
    const routeCalls = onRoute.mock.calls.length;

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientY: 20 });
    // A second finger lands on the waypoint handle, moves and lifts.
    fireEvent.pointerDown(handles()[1], { pointerId: 2, clientY: 60 });
    fireEvent.pointerMove(handles()[1], { pointerId: 2, clientY: 20 });
    fireEvent.pointerUp(handles()[1], { pointerId: 2, clientY: 20 });
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
    expect(rows[0]).toHaveAttribute("data-drag", "source");

    // The first finger still drives its own drag.
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientY: 100 });
    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientY: 100 });
    expect(onRoute).toHaveBeenLastCalledWith(B, A, [C], undefined);
  });

  it("ends the drag when the handle loses pointer capture", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    const routeCalls = onRoute.mock.calls.length;

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientY: 20 });
    fireEvent.lostPointerCapture(handles()[0], { pointerId: 1 });
    expect(rows[0]).not.toHaveAttribute("data-drag");

    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientY: 100 });
    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientY: 100 });
    expect(rows[2]).not.toHaveAttribute("data-drag");
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("ends the drag without a drop on pointercancel", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    const routeCalls = onRoute.mock.calls.length;

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientY: 100 });
    fireEvent.pointerCancel(handles()[0], { pointerId: 1 });
    expect(rows[0]).not.toHaveAttribute("data-drag");

    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientY: 100 });
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("keeps the first finger's drag through every event of a second finger", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    handles().forEach((h) => {
      h.setPointerCapture = () => {};
      h.releasePointerCapture = () => {};
    });

    // Finger 1 drags the origin to the destination row first.
    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientY: 100 });
    // Then finger 2 presses, moves, lifts, loses capture and cancels.
    fireEvent.pointerDown(handles()[1], { pointerId: 2, clientY: 60 });
    fireEvent.pointerMove(handles()[1], { pointerId: 2, clientY: 20 });
    fireEvent.pointerUp(handles()[1], { pointerId: 2, clientY: 20 });
    fireEvent.lostPointerCapture(handles()[1], { pointerId: 2 });
    fireEvent.pointerCancel(handles()[1], { pointerId: 2 });
    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientY: 100 });

    expect(onRoute).toHaveBeenLastCalledWith(B, A, [C], undefined);
  });

  it("does not lock the handles when a waypoint is removed mid-drag", async () => {
    const user = userEvent.setup();
    const { onRoute, handles } = setup();
    handles().forEach((h) => {
      h.setPointerCapture = () => {};
      h.releasePointerCapture = () => {};
    });

    // A touch holds the waypoint handle; its row is then removed, so the
    // handle never gets its release.
    fireEvent.pointerDown(handles()[1], { pointerId: 7, clientY: 60 });
    await user.click(screen.getByRole("button", { name: "search.removeWaypoint" }));

    // A new touch drags the origin onto the destination row: A → C becomes C → A.
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    handles().forEach((h) => {
      h.setPointerCapture = () => {};
      h.releasePointerCapture = () => {};
    });
    expect(rows.some((row) => row.hasAttribute("data-drag"))).toBe(false);
    fireEvent.pointerDown(handles()[0], { pointerId: 8, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 8, clientY: 60 });
    fireEvent.pointerUp(handles()[0], { pointerId: 8, clientY: 60 });

    expect(onRoute).toHaveBeenLastCalledWith(C, A, undefined, undefined);
  });

  it("cancels a pointer drag when the keyboard moves a stop", async () => {
    const user = userEvent.setup();
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientY: 100 });
    // The keyboard moves the origin down mid-drag: B → A → C.
    handles()[0].focus();
    await user.keyboard("{ArrowDown}");
    expect(onRoute).toHaveBeenLastCalledWith(B, C, [A], undefined);
    const routeCalls = onRoute.mock.calls.length;

    // The old drag index would now move B, not A. The release must do nothing.
    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientY: 100 });
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("drops a place lookup that started before a reorder", async () => {
    let answer: (v: unknown) => void = () => {};
    const user = userEvent.setup();
    const { onRoute, handles } = setup();
    // Retype the origin, so it waits on a lookup.
    const originInput = screen.getByPlaceholderText("search.origin");
    await user.clear(originInput);
    await user.type(originInput, "Madrid");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => new Promise((r) => { answer = r; })));
    await user.keyboard("{Enter}");
    const routeCalls = onRoute.mock.calls.length;

    // While the lookup waits, move the destination above the waypoint.
    handles()[2].focus();
    await user.keyboard("{ArrowUp}");

    await act(async () => answer({ ok: true, json: async () => [MADRID] }));
    // The old order (origin → [B] → C) must not be sent.
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("drops a destination lookup that started before a reorder", async () => {
    let answer: (v: unknown) => void = () => {};
    const user = userEvent.setup();
    const { onRoute, handles } = setup();
    // Retype the destination, so it waits on a lookup.
    const destInput = screen.getByPlaceholderText("search.destination...");
    await user.clear(destInput);
    await user.type(destInput, "Madrid");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => new Promise((r) => { answer = r; })));
    await user.keyboard("{Enter}");
    const routeCalls = onRoute.mock.calls.length;

    // While the lookup waits, move the origin below the waypoint.
    handles()[0].focus();
    await user.keyboard("{ArrowDown}");

    await act(async () => answer({ ok: true, json: async () => [MADRID] }));
    // The old order (A → [B] → destination) must not be sent.
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("cancels a pointer drag when the stops are swapped", async () => {
    const user = userEvent.setup();
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientY: 100 });
    // Another finger taps swap: A → [B] → C becomes C → [B] → A.
    await user.click(screen.getByTitle("search.swap"));
    expect(onRoute).toHaveBeenLastCalledWith(C, A, [B], undefined);
    const routeCalls = onRoute.mock.calls.length;

    // The old drag index would now move C, not A. The release must do nothing.
    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientY: 100 });
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("cancels a pointer drag when a stop is added", async () => {
    const user = userEvent.setup();
    const onClearRoute = vi.fn();
    const { onRoute, handles } = setup({ onClearRoute });
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    const destHandle = handles()[2];
    const routeCalls = onRoute.mock.calls.length;

    fireEvent.pointerDown(destHandle, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(destHandle, { pointerId: 1, clientY: 20 });
    // Another finger adds a stop, so index 2 is now the new empty stop.
    await user.click(screen.getByRole("button", { name: /search\.addWaypoint/ }));
    expect(handles()).toHaveLength(4);

    // The old drag index would move the empty stop to the origin. The release must do nothing.
    fireEvent.pointerUp(destHandle, { pointerId: 1, clientY: 20 });
    expect(onClearRoute).not.toHaveBeenCalled();
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("clears the route when an empty stop becomes the destination", async () => {
    const user = userEvent.setup();
    const onClearRoute = vi.fn();
    const { onRoute, handles } = setup({ onClearRoute });
    await user.click(screen.getByRole("button", { name: "search.addWaypoint" }));
    const routeCalls = onRoute.mock.calls.length;

    // Rows: A, B, (empty), C — move the empty stop to the end.
    handles()[2].focus();
    await user.keyboard("{ArrowDown}");

    expect(onClearRoute).toHaveBeenCalled();
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
    expect(screen.getByPlaceholderText("search.destination...")).toHaveValue("");
  });

  it("clears a failed route's error when an empty stop becomes the destination", async () => {
    const user = userEvent.setup();
    const onClearRoute = vi.fn();
    const { onRoute, handles } = setup({ routes: null, routeError: "route.error", onClearRoute });
    await waitFor(() => expect(screen.getByText("route.error")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "search.addWaypoint" }));
    const routeCalls = onRoute.mock.calls.length;

    handles()[2].focus();
    await user.keyboard("{ArrowDown}");

    expect(onClearRoute).toHaveBeenCalled();
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("drops the station preview when stops are reordered", async () => {
    const user = userEvent.setup();
    const onClearStationLeg = vi.fn();
    const { onRoute, rerender, handles } = setup({
      onClearStationLeg,
      primaryStations: { type: "FeatureCollection", features: [STATION] },
    });
    onClearStationLeg.mockClear();
    rerender({ selectedStationId: "a" });
    expect(screen.getByDisplayValue("Station A")).toBeInTheDocument();
    expect(handles()).toHaveLength(3); // the preview row has no handle

    handles()[0].focus();
    await user.keyboard("{ArrowDown}");

    expect(onClearStationLeg).toHaveBeenCalled();
    expect(screen.queryByDisplayValue("Station A")).not.toBeInTheDocument();
    expect(onRoute).toHaveBeenLastCalledWith(B, C, [A], undefined);
  });

  it("does not drop a stop released beside the rows, over the map", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    const routeCalls = onRoute.mock.calls.length;

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientX: 10, clientY: 100 });
    expect(rows[2]).toHaveAttribute("data-drag", "target");
    // The pointer leaves the panel sideways at the destination row's height.
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientX: 500, clientY: 100 });
    expect(rows[2]).not.toHaveAttribute("data-drag");
    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientX: 500, clientY: 100 });

    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("does not drop a stop released below the last row", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    const routeCalls = onRoute.mock.calls.length;

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientX: 10, clientY: 100 });
    // One act: the release comes before the move off the rows is rendered.
    act(() => {
      fireEvent.pointerMove(handles()[0], { pointerId: 1, clientX: 10, clientY: 400 });
      fireEvent.pointerUp(handles()[0], { pointerId: 1, clientX: 10, clientY: 400 });
    });

    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("cancels a pointer drag on Escape", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    const routeCalls = onRoute.mock.calls.length;

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientX: 10, clientY: 100 });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(rows[0]).not.toHaveAttribute("data-drag");
    expect(rows[2]).not.toHaveAttribute("data-drag");

    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientX: 10, clientY: 100 });
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("drops a 'My location' answer that arrives after a reorder", async () => {
    let locate: PositionCallback = () => {};
    vi.stubGlobal("navigator", {
      ...navigator,
      geolocation: {
        getCurrentPosition: vi.fn((ok: PositionCallback) => { locate = ok; }),
        watchPosition: vi.fn(), clearWatch: vi.fn(),
      },
    });
    const user = userEvent.setup();
    const { onRoute, handles } = setup();
    // Clear the origin, then ask for the current location.
    await user.clear(screen.getByPlaceholderText("search.origin"));
    await user.click(await screen.findByText("geo.myLocation"));
    const routeCalls = onRoute.mock.calls.length;

    // While the location is pending, move the destination above the waypoint.
    handles()[2].focus();
    await user.keyboard("{ArrowUp}");

    act(() => locate({ coords: { longitude: 1, latitude: 2 } } as GeolocationPosition));
    // The old order (location → [B] → C) must not be sent.
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });

  it("ends a pointer drag when the desktop panel collapses", async () => {
    vi.stubGlobal("matchMedia", vi.fn().mockImplementation((q: string) => ({
      matches: false, media: q,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })));
    const user = userEvent.setup();
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    handles().forEach((h) => {
      h.setPointerCapture = () => {};
      h.releasePointerCapture = () => {};
    });
    const origin = handles()[0];
    const routeCalls = onRoute.mock.calls.length;

    fireEvent.pointerDown(origin, { pointerId: 1, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(origin, { pointerId: 1, clientX: 10, clientY: 100 });
    // A second finger collapses the panel, then opens it again.
    await user.click(screen.getByRole("button", { expanded: true }));
    expect(rows[0]).not.toHaveAttribute("data-drag");
    await user.click(screen.getByRole("button", { expanded: false }));

    // The first finger's late release must not drop, and a new drag must start.
    fireEvent.pointerUp(origin, { pointerId: 1, clientX: 10, clientY: 100 });
    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
    fireEvent.pointerDown(handles()[2], { pointerId: 2, clientX: 10, clientY: 100 });
    expect(rows[2]).toHaveAttribute("data-drag", "source");
  });

  it("names each handle by its stop and its position", async () => {
    const user = userEvent.setup();
    const { handles } = setup();
    await user.click(screen.getByRole("button", { name: "search.addWaypoint" }));

    // An empty stop is named by its role.
    expect(handles().map((h) => h.getAttribute("aria-label"))).toEqual([
      "share.point, stop 1 of 4",
      "share.point, stop 2 of 4",
      "search.waypoint, stop 3 of 4",
      "share.point, stop 4 of 4",
    ]);
  });

  it("announces a keyboard move in a polite live region", async () => {
    const user = userEvent.setup();
    const { handles } = setup();
    const live = document.querySelector('[aria-live="polite"]');
    expect(live).toHaveTextContent("");

    handles()[0].focus();
    await user.keyboard("{ArrowDown}");

    expect(live).toHaveTextContent("share.point moved to stop 2 of 3");
    expect(handles()[1]).toHaveFocus();
    expect(handles()[1]).toHaveAccessibleName("share.point, stop 2 of 3");

    // The same message again is a new node, so it is read again.
    const first = live!.firstChild;
    handles()[0].focus();
    await user.keyboard("{ArrowDown}");
    expect(live).toHaveTextContent("share.point moved to stop 2 of 3");
    expect(live!.firstChild).not.toBe(first);
  });

  it("names a moved stop the same way in its announcement and its handle", async () => {
    const user = userEvent.setup();
    const { handles } = setup();
    await user.clear(screen.getByPlaceholderText("search.origin"));

    // The empty origin moves into the waypoint slot and takes that slot's name.
    handles()[0].focus();
    await user.keyboard("{ArrowDown}");

    expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent("search.waypoint moved to stop 2 of 3");
    expect(handles()[1]).toHaveAccessibleName("search.waypoint, stop 2 of 3");
    expect(handles()[0]).toHaveAccessibleName("share.point, stop 1 of 3");
  });

  it("drops nothing when the release is off the rows after a move onto one", () => {
    const { onRoute, handles } = setup();
    const rows = handles().map((h) => h.parentElement!);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300 }) as DOMRect;
    });
    const routeCalls = onRoute.mock.calls.length;

    fireEvent.pointerDown(handles()[0], { pointerId: 1, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(handles()[0], { pointerId: 1, clientX: 10, clientY: 100 });
    expect(rows[2]).toHaveAttribute("data-drag", "target");
    // No move reports the exit: only the release point is off the rows.
    fireEvent.pointerUp(handles()[0], { pointerId: 1, clientX: 500, clientY: 100 });

    expect(onRoute).toHaveBeenCalledTimes(routeCalls);
  });
});
