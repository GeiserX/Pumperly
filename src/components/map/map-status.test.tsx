import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { useState, forwardRef, useEffect, useImperativeHandle, type ReactNode } from "react";
import { MapStatus } from "./map-status";
import { BottomSheet, type SheetSnap } from "../search/bottom-sheet";
import { MapView } from "./map-view";
import { maplibreWorkerDir } from "@/lib/legacy-js-polyfill.mjs";
import type { StationsGeoJSONCollection } from "@/types/station";
import type { Route } from "./route-layer";

vi.mock("@/lib/i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

// MapView needs MapLibre (WebGL), which jsdom lacks: replace <Map> with a box
// that renders its children, exposes the few map calls the station fetch
// makes, and fires onLoad once, as the real map does.
const fakeMap = {
  getBounds: () => ({ getWest: () => -3.71, getSouth: () => 40.41, getEast: () => -3.69, getNorth: () => 40.42 }),
  getZoom: () => 14,
  getCenter: () => ({ lng: -3.7, lat: 40.415 }),
};
vi.mock("react-map-gl/maplibre", () => ({
  default: forwardRef(function FakeMap({ children, onLoad, onMoveEnd }: { onMoveEnd?: () => void; children?: ReactNode; onLoad?: () => void }, ref) {
    useImperativeHandle(ref, () => fakeMap);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { onLoad?.(); }, []);
    return <div data-testid="map" onClick={onMoveEnd}>{children}</div>;
  }),
  Marker: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
const worker = vi.hoisted(() => ({ url: "" }));
vi.mock("maplibre-gl", () => ({
  getVersion: () => "1.2.3",
  setWorkerUrl: (url: string) => { worker.url = url; },
}));
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));
vi.mock("./station-layer", () => ({
  StationLayer: ({ stations }: { stations: StationsGeoJSONCollection }) => (
    <div data-testid="stations">{stations.features.map((s) => s.properties.fuelType).join(",")}</div>
  ),
}));
vi.mock("./route-layer", () => ({ RouteLayer: () => null }));
vi.mock("./country-markers", () => ({ CountryMarkers: () => null }));
vi.mock("./price-filter", () => ({ PriceFilter: () => <div data-testid="legend" /> }));
vi.mock("@/lib/currency", () => ({ useCurrency: () => ({ currency: "EUR" }), useConvertedStations: <T,>(s: T) => s }));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ mapStyle: "" }) }));

it("uses the versioned worker on the first map load", () => {
  expect(worker.url).toBe(`/maplibre/${maplibreWorkerDir("1.2.3")}/maplibre-gl-worker.mjs`);
});

describe("MapStatus", () => {
  // A failed station fetch with no route used to leave a bare street map that
  // looked the same as an empty area. The map must say so and offer a retry.
  it("says the stations could not be loaded and retries on click", () => {
    const onRetry = vi.fn();
    render(<MapStatus status="error" onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("map.loadError");
    const retry = screen.getByRole("button", { name: "common.retry" });
    expect(retry).toHaveClass("text-white", "bg-emerald-700", "hover:bg-emerald-800");
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows a loading cue while the stations are on their way", () => {
    render(<MapStatus status="loading" onRetry={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("map.loading");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says no station sells this fuel in the visible area", () => {
    render(<MapStatus status="empty" onRetry={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("map.noStationsHere");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders nothing when the stations loaded", () => {
    const { container } = render(<MapStatus status="idle" onRetry={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("MapView station status", () => {
  const route = {
    geometry: { type: "LineString", coordinates: [[-3.7, 40.41], [-3.6, 40.5]] },
    distance: 10000,
    duration: 600,
    bbox: [-3.7, 40.41, -3.6, 40.5],
  } as Route;

  function mapView(
    routes: Route[] | null,
    priceFilterTarget?: HTMLDivElement | null,
    fuel: "B7" | "E5" = "B7",
    { initialStationMove = false, primaryRouteIndex = 0, corridorKm = 5 } = {},
  ) {
    return (
      <MapView
        priceFilterTarget={priceFilterTarget}
        initialStationMove={initialStationMove}
        selectedFuel={fuel}
        center={[-3.7, 40.415]}
        zoom={14}
        clusterStations={false}
        corridorKm={corridorKm}
        routes={routes}
        primaryRouteIndex={primaryRouteIndex}
        maxPrice={null}
        onMaxPriceChange={() => {}}
        maxDetour={null}
      />
    );
  }

  const failed = () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) } as Response);
  const empty = () => Promise.resolve({ ok: true, status: 200, json: async () => ({ type: "FeatureCollection", features: [] }) } as Response);
  const pending = () => new Promise<Response>(() => {});

  const diesel = () => Response.json({
    type: "FeatureCollection",
    features: [{ properties: { id: "a", fuelType: "B7", price: 1.5 } }],
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("requests only the destination bounds when flying to a shared station", () => {
    vi.useFakeTimers();
    const request = vi.fn<typeof fetch>(pending);
    vi.stubGlobal("fetch", request);
    render(mapView(null, null, "B7", { initialStationMove: true }));
    vi.spyOn(fakeMap, "getBounds").mockReturnValue({
      getWest: () => 1, getSouth: () => 2, getEast: () => 3, getNorth: () => 4,
    });
    fireEvent.click(screen.getByTestId("map"));
    act(() => { vi.advanceTimersByTime(150); });
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/stations?bbox=1,2,3,4&fuel=B7"]);
  });

  const routes = [0, 1, 2].map((i): Route => ({
    ...route, geometry: { type: "LineString", coordinates: [[0, 0], [i + 1, 1]] },
  }));

  it("loads only the selected corridor, reuses it and invalidates it on width and fuel changes", async () => {
    vi.useFakeTimers();
    const request = vi.fn<typeof fetch>(empty);
    vi.stubGlobal("fetch", request);
    const view = (index: number, width = 5, fuel: "B7" | "E5" = "B7") =>
      mapView(routes, null, fuel, { primaryRouteIndex: index, corridorKm: width });
    const { rerender } = render(view(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).geometry).toEqual(routes[1].geometry);
    await act(async () => { rerender(view(2)); });
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => { rerender(view(1)); });
    expect(request).toHaveBeenCalledTimes(2);
    rerender(view(1, 6));
    rerender(view(1, 7));
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(request).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(request.mock.lastCall![1]?.body)).corridorKm).toBe(7);
    await act(async () => { rerender(view(1, 7, "E5")); });
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("aborts a deselected corridor and ignores a late response", async () => {
    let finish!: (r: Response) => void;
    const request = vi.fn<typeof fetch>(pending).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    vi.stubGlobal("fetch", request);
    const { rerender } = render(mapView(routes));
    rerender(mapView(routes, null, "B7", { primaryRouteIndex: 1 }));
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => { finish(diesel()); });
    expect(screen.getByTestId("stations")).toBeEmptyDOMElement();
  });

  it("drops the previous fuel's markers when switching at country zoom", async () => {
    const zoom = vi.spyOn(fakeMap, "getZoom").mockReturnValue(6);
    vi.stubGlobal("fetch", vi.fn(async () => diesel()));
    const { rerender } = render(mapView(null));
    expect(await screen.findByText("B7")).toBeInTheDocument();

    zoom.mockReturnValue(4);
    fireEvent.click(screen.getByTestId("map"));
    rerender(mapView(null, null, "E5"));
    zoom.mockReturnValue(6);
    fireEvent.click(screen.getByTestId("map"));
    expect(screen.getByTestId("stations")).toBeEmptyDOMElement();
  });

  it("aborts a slow pan and ignores its late answer after zooming out and switching fuel", async () => {
    vi.useFakeTimers();
    const zoom = vi.spyOn(fakeMap, "getZoom").mockReturnValue(6);
    const request = vi.fn<typeof fetch>(pending);
    vi.stubGlobal("fetch", request);
    const { rerender } = render(mapView(null));
    let resolvePan!: (response: Response) => void;
    request.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolvePan = resolve; }));
    fireEvent.click(screen.getByTestId("map"));
    act(() => { vi.advanceTimersByTime(150); });
    const signal = request.mock.lastCall![1]!.signal!;
    expect(signal.aborted).toBe(false);

    zoom.mockReturnValue(4);
    fireEvent.click(screen.getByTestId("map"));
    rerender(mapView(null, null, "E5"));
    await act(async () => { resolvePan(diesel()); });
    zoom.mockReturnValue(6);
    fireEvent.click(screen.getByTestId("map"));
    expect(screen.getByTestId("stations")).toBeEmptyDOMElement();
    expect(signal.aborted).toBe(true);
  });

  it("cancels a pending pan when switching fuel", () => {
    vi.useFakeTimers();
    try {
      const request = vi.fn<(url: string) => Promise<Response>>(pending);
      vi.stubGlobal("fetch", request);
      const { rerender } = render(mapView(null));
      fireEvent.click(screen.getByTestId("map"));
      request.mockClear();
      rerender(mapView(null, null, "E5"));
      act(() => { vi.advanceTimersByTime(1000); });
      expect(request.mock.calls.map(([url]) => url)).toEqual([expect.stringContaining("fuel=E5")]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("places the price filter above peek and in the scroll area when expanded", () => {
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 844);
    vi.stubGlobal("fetch", vi.fn(pending));
    const routes = [route];
    function MobileRoute({ snap }: { snap: SheetSnap }) {
      const [target, setTarget] = useState<HTMLDivElement | null>(null);
      return (
        <>
          {mapView(routes, target)}
          <BottomSheet snap={snap} onSnapChange={() => {}} priceFilterRef={setTarget}>
            <div>results</div>
          </BottomSheet>
        </>
      );
    }
    const { rerender } = render(<MobileRoute snap="peek" />);
    const filter = screen.getByTestId("legend");
    expect(screen.getByRole("region")).toContainElement(filter);
    expect(filter.parentElement).toHaveClass("absolute", "bottom-full", "[&>*]:bg-white", "dark:[&>*]:bg-gray-900");
    for (const snap of ["half", "full"] as const) {
      rerender(<MobileRoute snap={snap} />);
      expect(screen.getByText("results").parentElement).toContainElement(screen.getByTestId("legend"));
    }
  });

  // The search card, its nearby list and its toasts cover the top of the map,
  // so the status stacks above the price legend at the bottom instead.
  it("shows a failed load above the price legend, in the same overlay column", async () => {
    vi.stubGlobal("fetch", vi.fn(failed));
    render(mapView(null));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("map.loadError");
    const column = alert.closest("[data-map-overlay]");
    const legend = screen.getByTestId("legend");
    expect(column).not.toBeNull();
    expect(column).toContainElement(legend);
    expect(alert.compareDocumentPosition(legend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says when no station sells this fuel in the visible area", async () => {
    vi.stubGlobal("fetch", vi.fn(empty));
    render(mapView(null));
    expect(await screen.findByRole("status")).toHaveTextContent("map.noStationsHere");
  });

  // An error from before a route must not come back the moment the route is
  // cleared, before the new fetch has answered.
  it("does not flash an old error when a route is cleared", async () => {
    const fetchMock = vi.fn(failed);
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(mapView(null));
    await screen.findByRole("alert");

    fetchMock.mockImplementation(pending);
    await act(async () => { rerender(mapView([route])); });
    expect(screen.queryByRole("alert")).toBeNull();

    await act(async () => { rerender(mapView(null)); });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
