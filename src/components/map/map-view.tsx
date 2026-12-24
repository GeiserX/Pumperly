"use client";

import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Map from "react-map-gl/maplibre";
import type { MapRef, ViewStateChangeEvent } from "react-map-gl/maplibre";
import { getVersion, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

import type { FuelType, StationsGeoJSONCollection } from "@/types/station";
import type { Route } from "./route-layer";
import { Marker } from "react-map-gl/maplibre";
import { StationLayer } from "./station-layer";
import { PriceFilter } from "./price-filter";
import { RouteLayer } from "./route-layer";
import { CountryMarkers } from "./country-markers";
import { MapStatus, type MapStationsStatus } from "./map-status";
import { useI18n } from "@/lib/i18n";
import { maplibreWorkerDir } from "@/lib/legacy-js-polyfill.mjs";
import { useConvertedStations, useCurrency } from "@/lib/currency";
import { useTheme } from "@/lib/theme";
import type { PlannedStopMarker } from "@/components/search/refuel-planner";
// Serve MapLibre's module worker ourselves. Before maplibre-gl 6.13 the bundler
// emitted the worker as a static asset whose relative `./maplibre-gl-shared.mjs`
// import was NOT rewritten to the content-hashed filename, so it 404'd, the
// worker never booted and the map painted only its background — with a green
// build and no console error loud enough to notice. 6.13 made the worker
// self-contained again; `public/maplibre/` holds the ES2019-downleveled copy
// under a compat-suffixed version directory (see scripts/copy-maplibre-worker.mjs)
// so immutable caches never serve an older ES2022 worker. Module scope,
// browser-only: it must be set before the first Map mounts, and there is no
// worker to configure during SSR.
if (typeof window !== "undefined") {
  setWorkerUrl(`/maplibre/${maplibreWorkerDir(getVersion())}/maplibre-gl-worker.mjs`);
}

const DEBOUNCE_MS = 100;
// A quick reply draws the dots before the loading cue would flash.
const LOADING_CUE_MS = 400;

const EMPTY_COLLECTION: StationsGeoJSONCollection = {
  type: "FeatureCollection",
  features: [],
};

interface MapViewProps {
  selectedFuel: FuelType;
  center: [number, number];
  zoom: number;
  clusterStations: boolean;
  corridorKm: number;
  routes: Route[] | null;
  /** Routes to render on the map (may differ from `routes` during station-leg preview). */
  displayRoutes?: Route[] | null;
  primaryRouteIndex: number;
  selectedStationId?: string | null;
  onSelectStation?: (id: string | null) => void;
  priceFilterTarget?: HTMLDivElement | null;
  maxPrice: number | null;
  onMaxPriceChange: (price: number | null) => void;
  maxDetour: number | null;
  onMapMove?: (center: [number, number]) => void;
  onSelectRoute?: (index: number) => void;
  onPrimaryStationsChange?: (stations: StationsGeoJSONCollection) => void;
  onStationsLoadingChange?: (loading: boolean) => void;
  onStationsErrorChange?: (error: boolean) => void;
  detourMap?: Record<string, number>;
  userLocation?: [number, number] | null;
  /** Refuel planner stops, drawn as numbered markers in route order. */
  plannedStops?: PlannedStopMarker[];
  /** Planner marker click; carries the coordinates so the leg route re-centres on this stop. */
  onSelectPlannedStop?: (coords: [number, number], stationId: string) => void;
  initialStationMove?: boolean;
  onMapReady?: () => void;
}

export const MapView = forwardRef<MapRef, MapViewProps>(function MapView(
  { selectedFuel, center, zoom, clusterStations, corridorKm, routes, displayRoutes, primaryRouteIndex, selectedStationId, onSelectStation, priceFilterTarget, maxPrice, onMaxPriceChange, maxDetour, onMapMove, onSelectRoute, onPrimaryStationsChange, onStationsLoadingChange, onStationsErrorChange, detourMap, userLocation, plannedStops, onSelectPlannedStop, initialStationMove, onMapReady },
  ref,
) {
  const { mapStyle } = useTheme();
  const { t } = useI18n();
  const mapRef = useRef<MapRef | null>(null);
  // Both the mount effect and onLoad can request the default bounds. Wait
  // for the shared station flight to finish before reading them.
  const pendingStationMove = useRef<"waiting" | "flying" | null>(initialStationMove ? "waiting" : null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bboxAbortRef = useRef<AbortController | null>(null);
  const bboxFuelRef = useRef(selectedFuel);
  const loadingCueRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const routesRef = useRef(routes);
  routesRef.current = routes;
  const selectedFuelRef = useRef(selectedFuel);
  selectedFuelRef.current = selectedFuel;

  // Completed corridors are reusable only for the same route list, fuel and width.
  const [corridors, setCorridors] = useState<{
    routes: Route[];
    fuel: FuelType;
    km: number;
    stations: Record<number, StationsGeoJSONCollection>;
  } | null>(null);
  const currentCorridors = corridors?.routes === routes && corridors?.fuel === selectedFuel
    ? corridors : null;
  const primaryStations = currentCorridors?.stations[primaryRouteIndex];
  const cached = currentCorridors?.km === corridorKm && primaryStations != null;
  const previousQuery = useRef({ routes, selectedFuel, primaryRouteIndex, corridorKm });
  // Bbox stations (no route active)
  const [bboxStations, setBboxStations] = useState<StationsGeoJSONCollection>(EMPTY_COLLECTION);
  // What the no-route fetch shows on the map: loading, failed, or nothing here.
  const [bboxStatus, setBboxStatus] = useState<MapStationsStatus>("idle");

  // Track current zoom to toggle between country markers and station dots
  const [currentZoom, setCurrentZoom] = useState(zoom);
  const showCountryMarkers = currentZoom < 5 && !routes;

  const [legendRange, setLegendRange] = useState<{ min: number | null; max: number | null }>({ min: null, max: null });

  const handlePriceRange = useCallback((min: number | null, max: number | null) => {
    setLegendRange({ min, max });
  }, []);

  // Choose which stations to display: primary route corridor when routes active, bbox otherwise.
  // Previously this merged all routes' stations, but that caused stations found only by
  // alternative routes to appear on the map without being in the sidebar station list.
  const rawDisplayStations = routes
    ? (primaryStations || EMPTY_COLLECTION)
    : bboxStations;
  // Convert all prices to the user's selected currency
  const { currency } = useCurrency();
  const displayStations = useConvertedStations(rawDisplayStations);

  const filteredStations: StationsGeoJSONCollection = useMemo(() => {
    // Enrich with detour data so map filtering matches the sidebar
    let features = displayStations.features.map((f) => {
      const real = detourMap?.[f.properties.id];
      return real != null ? { ...f, properties: { ...f.properties, detourMin: real } } : f;
    });
    if (maxPrice != null) {
      features = features.filter((f) => f.properties.currency !== currency || f.properties.price == null || f.properties.price <= maxPrice);
    }
    if (maxDetour != null && routes) {
      features = features.filter((f) => f.properties.detourMin == null || (f.properties.detourMin >= 0 && f.properties.detourMin <= maxDetour));
    }
    return { type: "FeatureCollection", features };
  }, [displayStations, currency, detourMap, maxPrice, maxDetour, routes]);

  // Convert primary corridor stations for the station list panel
  const rawPrimaryStations = (routes && primaryStations) || EMPTY_COLLECTION;
  const convertedPrimaryStations = useConvertedStations(rawPrimaryStations);

  // Report stations to parent. With a route active, lift the primary corridor
  // stations (consumed for the sidebar list + detour stream). With NO route,
  // lift the on-screen bbox stations so the parent can resolve a station-only
  // deep-link (?station=CC:extId&lat&lng) against what's actually loaded.
  // Bbox features carry no `routeFraction`, so the detour stream and the
  // SearchPanel station list (both gated on `routeFraction != null` / an active
  // route) ignore them — this stays a no-op for the normal no-deep-link flow.
  useEffect(() => {
    onPrimaryStationsChange?.(routes ? convertedPrimaryStations : displayStations);
  }, [convertedPrimaryStations, displayStations, routes, onPrimaryStationsChange]);

  const fetchStations = useCallback(
    async (fuel: FuelType) => {
      // Skip bbox fetch if routes are active — corridor fetch handles it
      if (routesRef.current || pendingStationMove.current) return;

      // Supersede the previous request even at country zoom, where no new
      // request will replace it. Only reuse markers for the same fuel.
      bboxAbortRef.current?.abort();
      bboxAbortRef.current = null;
      if (loadingCueRef.current) { clearTimeout(loadingCueRef.current); loadingCueRef.current = null; }
      if (bboxFuelRef.current !== fuel) {
        bboxFuelRef.current = fuel;
        setBboxStations(EMPTY_COLLECTION);
      }

      const map = mapRef.current;
      const bounds = map?.getBounds();
      if (!map || !bounds || map.getZoom() < 5) {
        setBboxStatus("idle");
        return;
      }

      const bbox = [
        bounds.getWest(),
        bounds.getSouth(),
        bounds.getEast(),
        bounds.getNorth(),
      ].join(",");

      const controller = new AbortController();
      bboxAbortRef.current = controller;
      loadingCueRef.current = setTimeout(() => {
        if (bboxAbortRef.current === controller) setBboxStatus("loading");
      }, LOADING_CUE_MS);
      const settle = (status: MapStationsStatus) => {
        if (loadingCueRef.current) { clearTimeout(loadingCueRef.current); loadingCueRef.current = null; }
        setBboxStatus(status);
      };

      try {
        const url = `/api/stations?bbox=${bbox}&fuel=${fuel}`;
        const res = await fetch(url, { signal: controller.signal });
        if (bboxAbortRef.current !== controller) return;
        if (!res.ok) {
          console.warn(`[map] Bbox fetch failed: ${res.status}`);
          setBboxStations(EMPTY_COLLECTION);
          settle("error");
          onStationsErrorChange?.(true);
          return;
        }
        const data: StationsGeoJSONCollection = await res.json();
        if (bboxAbortRef.current !== controller) return;
        console.log(`[map] Bbox fetch: ${data.features.length} stations for ${fuel}`);
        setBboxStations(data);
        settle(data.features.length === 0 ? "empty" : "idle");
        onStationsErrorChange?.(false);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (bboxAbortRef.current === controller) {
          console.error("[map] Failed to fetch stations:", err);
          setBboxStations(EMPTY_COLLECTION);
          settle("error");
          onStationsErrorChange?.(true);
        }
      }
    },
    [onStationsErrorChange],
  );

  const debouncedFetch = useCallback(
    () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => fetchStations(selectedFuelRef.current), DEBOUNCE_MS);
    },
    [fetchStations],
  );

  const handleMoveEnd = useCallback(
    (_e: ViewStateChangeEvent) => {
      if (pendingStationMove.current === "flying") pendingStationMove.current = null;
      const map = mapRef.current;
      if (map) {
        setCurrentZoom(map.getZoom());
        const c = map.getCenter();
        onMapMove?.([c.lng, c.lat]);
      }
      if (!routes) {
        debouncedFetch();
      }
    },
    [debouncedFetch, routes, onMapMove],
  );

  const handleLoad = useCallback(() => {
    if (typeof ref === "function") ref(mapRef.current);
    else if (ref) (ref as React.MutableRefObject<MapRef | null>).current = mapRef.current;

    if (pendingStationMove.current) pendingStationMove.current = "flying";
    else fetchStations(selectedFuelRef.current);
    onMapReady?.();
  }, [fetchStations, ref, onMapReady]);

  useEffect(() => {
    // A fuel or route change supersedes any pan still waiting to fetch.
    if (debounceRef.current) { clearTimeout(debounceRef.current); debounceRef.current = null; }
    onStationsErrorChange?.(false);
    if (routes?.length) {
      bboxAbortRef.current?.abort();
      bboxAbortRef.current = null;
      if (loadingCueRef.current) { clearTimeout(loadingCueRef.current); loadingCueRef.current = null; }
      setBboxStatus("idle");
    } else {
      setCorridors(null);
      onStationsLoadingChange?.(false);
      fetchStations(selectedFuel);
    }
  }, [fetchStations, selectedFuel, routes, onStationsLoadingChange, onStationsErrorChange]);

  useEffect(() => {
    const previous = previousQuery.current;
    previousQuery.current = { routes, selectedFuel, primaryRouteIndex, corridorKm };
    const route = routes?.[primaryRouteIndex];
    if (!routes || !route) return;
    onStationsErrorChange?.(false);
    if (cached) {
      onStationsLoadingChange?.(false);
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const loadCorridor = async () => {
      onStationsLoadingChange?.(true);
      setCorridors((prev) => prev?.routes === routes && prev?.fuel === selectedFuel && prev.km === corridorKm ? prev : null);
      try {
        const res = await fetch("/api/route-stations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ geometry: route.geometry, fuel: selectedFuel, corridorKm }),
          signal,
        });
        if (!res.ok) throw new Error(`Route stations fetch failed: ${res.status}`);
        const data: StationsGeoJSONCollection = await res.json();
        if (signal.aborted) return;
        setCorridors((prev) => ({
          routes, fuel: selectedFuel, km: corridorKm,
          stations: { ...prev?.stations, [primaryRouteIndex]: data },
        }));
      } catch (err) {
        if (signal.aborted) return;
        onStationsErrorChange?.(true);
        console.error("[map] Failed to fetch route stations:", err);
      } finally {
        if (!signal.aborted) onStationsLoadingChange?.(false);
      }
    };

    // Only slider changes wait. Mounts and route or fuel selections load immediately.
    const widthChanged = previous.routes === routes && previous.selectedFuel === selectedFuel &&
      previous.primaryRouteIndex === primaryRouteIndex && previous.corridorKm !== corridorKm;
    const timer = widthChanged ? setTimeout(loadCorridor, 300) : null;
    if (!widthChanged) void loadCorridor();
    return () => {
      if (timer) clearTimeout(timer);
      controller.abort();
    };
  }, [routes, primaryRouteIndex, selectedFuel, corridorKm, cached, onStationsLoadingChange, onStationsErrorChange]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (loadingCueRef.current) clearTimeout(loadingCueRef.current);
      if (bboxAbortRef.current) bboxAbortRef.current.abort();
    };
  }, []);

  // Disable clustering when routes are active — individual stations matter for corridor view
  const effectiveCluster = clusterStations && !routes;
  const stationBeforeId = effectiveCluster ? "clusters" : "unclustered-point";

  const handleRetry = useCallback(() => {
    setBboxStatus("loading");
    fetchStations(selectedFuel);
  }, [fetchStations, selectedFuel]);

  const priceFilter = (
    <PriceFilter
      stations={showCountryMarkers ? EMPTY_COLLECTION : displayStations}
      drawnStations={showCountryMarkers ? EMPTY_COLLECTION : filteredStations}
      maxPrice={maxPrice}
      onMaxPriceChange={onMaxPriceChange}
      legendMin={showCountryMarkers ? null : legendRange.min}
      legendMax={showCountryMarkers ? null : legendRange.max}
    />
  );

  return (
    <Map
      ref={mapRef}
      initialViewState={{
        longitude: center[0],
        latitude: center[1],
        zoom,
      }}
      minZoom={2}
      mapStyle={mapStyle}
      onLoad={handleLoad}
      onMoveEnd={handleMoveEnd}
      interactiveLayerIds={effectiveCluster ? ["clusters", "unclustered-point"] : ["unclustered-point"]}
      attributionControl={{ compact: true }}
      // MapLibre's own controls (the popup close button) speak the page language.
      locale={{ "Popup.Close": t("common.close") }}
      style={{ width: "100%", height: "100%" }}
    >
      {showCountryMarkers && <CountryMarkers />}
      {(displayRoutes ?? routes) && (displayRoutes ?? routes)!.length > 0 && (
        <RouteLayer
          routes={(displayRoutes ?? routes)!}
          primaryIndex={displayRoutes ? 0 : primaryRouteIndex}
          onSelectRoute={displayRoutes ? undefined : onSelectRoute}
          beforeLayerId={stationBeforeId}
        />
      )}
      {!showCountryMarkers && (
        <StationLayer stations={filteredStations} onPriceRange={handlePriceRange} cluster={effectiveCluster} selectedStationId={selectedStationId} onSelectStation={onSelectStation} userLocation={userLocation} />
      )}
      {userLocation && (
        <Marker longitude={userLocation[0]} latitude={userLocation[1]} anchor="center">
          <div className="relative flex items-center justify-center">
            <div className="absolute h-6 w-6 animate-ping rounded-full bg-blue-400/30" />
            <div className="h-3.5 w-3.5 rounded-full border-2 border-white bg-blue-500 shadow-md" />
          </div>
        </Marker>
      )}
      {routes && plannedStops?.map((stop, i) => (
        <Marker
          key={stop.id}
          longitude={stop.coordinates[0]}
          latitude={stop.coordinates[1]}
          anchor="bottom"
          offset={[0, -6]}
          onClick={(e) => {
            e.originalEvent.stopPropagation();
            onSelectPlannedStop?.(stop.coordinates, stop.id);
          }}
        >
          <div className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-2 border-white bg-emerald-500 text-[11px] font-bold text-white shadow-md">
            {i + 1}
          </div>
        </Marker>
      ))}
      {(!showCountryMarkers || maxPrice != null) && (
        // Marked so the first-locate fit keeps stations clear of the legend card.
        // The status card stacks above the legend at the bottom of the map: at
        // the top the search card, its nearby list and its toasts would cover
        // it. Mobile routes provide a slot in the sheet instead.
        <div
          data-map-overlay
          className="pointer-events-none absolute bottom-[calc(1.5rem+env(safe-area-inset-bottom))] left-3 z-10 flex max-w-[calc(100%-4rem)] flex-col items-start gap-2 [&>*]:pointer-events-auto"
        >
          {!showCountryMarkers && !routes && <MapStatus status={bboxStatus} onRetry={handleRetry} />}
          {priceFilterTarget ? createPortal(priceFilter, priceFilterTarget) : priceFilter}
        </div>
      )}
    </Map>
  );
});
