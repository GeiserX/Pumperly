"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FuelType, StationGeoJSON, StationsGeoJSONCollection } from "@/types/station";
import type { MapRef } from "react-map-gl/maplibre";
import type { Route } from "@/components/map/route-layer";
import type { RouteState, DetourBasis } from "@/types/route";
import type { Dictionary } from "@/lib/dictionaries";
import { I18nProvider, useI18n, type Locale } from "@/lib/i18n";
import { CurrencyProvider } from "@/lib/currency";
import { ThemeProvider } from "@/lib/theme";
import { Navbar } from "@/components/nav/navbar";
import { MapView } from "@/components/map/map-view";
import { SearchPanel } from "@/components/search/search-panel";
import type { PlannedStopMarker } from "@/components/search/refuel-planner";
import { useDetourStream } from "@/lib/use-detour-stream";
import { paddingClearOf, type ScreenBox } from "@/lib/geo";
import { parseStationParams, parseRouteParams, buildStationQuery, deepLinkFuel } from "@/lib/share-url";
import { bareFuel as readBareFuel, notifyNativeFuel, readFuelCookie, writeFuelCookie } from "@/lib/fuel-preference";

interface Props {
  defaultFuel: string;
  center: [number, number];
  zoom: number;
  clusterStations: boolean;
  locale?: Locale;
  dictionary?: Dictionary;
  contentLocale?: Locale;
}

type GeoState = "idle" | "loading" | "active" | "denied";
type GeoNotice = "denied" | "unavailable";

/**
 * Says why the map is not on the user: location is off, or no fix came in time.
 * It stays until closed or until a position arrives. Inside the iOS app it also
 * links to Pumperly's page in iOS Settings (the app opens non-https links
 * outside the web view); a browser has no such link.
 */
function GeoNoticeBar({ notice, onClose }: { notice: GeoNotice; onClose: () => void }) {
  const { t } = useI18n();
  const inIosApp = typeof window !== "undefined"
    && !!(window as unknown as { webkit?: { messageHandlers?: { pumperlyGeolocation?: unknown } } })
      .webkit?.messageHandlers?.pumperlyGeolocation;
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-3 border-b border-black/10 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900 dark:border-white/10 dark:bg-amber-950 dark:text-amber-100"
    >
      <span className="min-w-0 flex-1">{notice === "denied" ? t("geo.deniedHelp") : t("geo.unavailable")}</span>
      {notice === "denied" && inIosApp && (
        <a
          href="app-settings:"
          className="shrink-0 rounded-full bg-emerald-700 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-800"
        >
          {t("geo.openSettings")}
        </a>
      )}
      <button
        type="button"
        onClick={onClose}
        aria-label={t("common.close")}
        className="grid size-11 shrink-0 place-items-center rounded p-1 hover:bg-black/5 sm:size-auto dark:hover:bg-white/10"
      >
        <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
          <path fillRule="evenodd" d="M4.3 4.3a1 1 0 011.4 0L10 8.6l4.3-4.3a1 1 0 111.4 1.4L11.4 10l4.3 4.3a1 1 0 01-1.4 1.4L10 11.4l-4.3 4.3a1 1 0 01-1.4-1.4L8.6 10 4.3 5.7a1 1 0 010-1.4z" clipRule="evenodd" />
        </svg>
      </button>
    </div>
  );
}

interface InitialRoute { from: [number, number]; to: [number, number]; via: [number, number][] }
interface DeepLinkStation { country: string | null; externalId: string | null; lat: number | null; lng: number | null }

/**
 * Parse the shareable deep-link from the current URL exactly once, at mount. Read
 * straight from `window.location.search` (not `useSearchParams()`) so a single
 * one-shot read needs no Suspense boundary. Route params win over station params
 * (they are mutually exclusive by construction). SSR-safe: returns empty on the
 * server. Consumed by lazy `useState` initializers so no setState-in-effect is
 * needed — keeping this purely additive to the normal (no-params) flow.
 */
function readDeepLink(): { fuel: FuelType | null; bareFuel: FuelType | null; route: InitialRoute | null; station: DeepLinkStation | null } {
  if (typeof window === "undefined") return { fuel: null, bareFuel: null, route: null, station: null };
  const sp = new URLSearchParams(window.location.search);
  const fuel = deepLinkFuel(sp);
  // A bare ?fuel= (no route, no station) is the visitor's own choice, usually
  // handed over by the iOS app: open on it and remember it.
  const empty = { fuel: null, bareFuel: readBareFuel(sp), route: null, station: null };

  const route = parseRouteParams(sp);
  if (route) {
    return {
      fuel,
      bareFuel: null,
      route: {
        from: [route.from.lng, route.from.lat],
        to: [route.to.lng, route.to.lat],
        via: route.via.map((v) => [v.lng, v.lat] as [number, number]),
      },
      station: null,
    };
  }

  const station = parseStationParams(sp);
  if (station && station.lat != null && station.lng != null) return { fuel, bareFuel: null, route: null, station };
  return empty;
}

// Room kept around each fitted point for the marker drawn on it, in px.
const NEARBY_FIT_MARGIN_PX = 24;
// Below this free map height between the cards, frame only the cheapest station.
const NEARBY_FIT_MIN_FREE_PX = 200;

/** Screen box of a card over the map; a `display: contents` wrapper has none, so use its children. */
function overlayBox(el: HTMLElement): ScreenBox {
  const r = el.getBoundingClientRect();
  if (r.width > 0 && r.height > 0) return r;
  const kids = Array.from(el.children, (c) => c.getBoundingClientRect()).filter((c) => c.width > 0 && c.height > 0);
  if (kids.length === 0) return r;
  return {
    top: Math.min(...kids.map((c) => c.top)),
    right: Math.max(...kids.map((c) => c.right)),
    bottom: Math.max(...kids.map((c) => c.bottom)),
    left: Math.min(...kids.map((c) => c.left)),
  };
}

export function HomeClient({ defaultFuel, center, zoom, clusterStations, locale, dictionary, contentLocale }: Props) {
  // One-shot deep-link parse (mount only). Lazy initializer keeps it off re-renders.
  const [deepLink] = useState(readDeepLink);
  const [selectedFuel, setSelectedFuel] = useState<FuelType>(deepLink.fuel ?? deepLink.bareFuel ?? (defaultFuel as FuelType));
  const [corridorKm, setCorridorKm] = useState(5);
  const [routeState, setRouteState] = useState<RouteState | null>(null);
  // Station-leg routes: when a user clicks a station, we recalculate the route
  // through that station but DON'T re-fetch corridor stations. The base routes
  // in routeState still control corridor fetching.
  const [stationLegRoutes, setStationLegRoutes] = useState<Route[] | null>(null);
  const [isRouteLoading, setIsRouteLoading] = useState(false);
  const [primaryStations, setPrimaryStations] = useState<StationsGeoJSONCollection>({ type: "FeatureCollection", features: [] });
  const [plannedStops, setPlannedStops] = useState<PlannedStopMarker[]>([]);
  const mapRef = useRef<MapRef | null>(null);

  const routeAbortRef = useRef<AbortController | null>(null);
  const stationLegAbortRef = useRef<AbortController | null>(null);
  const [mapCenter, setMapCenter] = useState<[number, number]>(center);
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null);
  const selectedStationCoordsRef = useRef<[number, number] | null>(null);

  // Deep-link route is handed to SearchPanel, which replicates its normal route
  // calculation. The pending station (if any) is held in a ref and selected once
  // matching features load.
  const initialRoute = deepLink.route;
  const deepLinkStationRef = useRef<DeepLinkStation | null>(deepLink.station);
  const deepLinkResolvedRef = useRef(false);
  // True while a station deep-link is still pending resolution. The station-WRITE
  // effect checks this so it does NOT strip ?station off the URL on mount before
  // the resolve effect has matched the deep-linked station against loaded features.
  const stationDeepLinkPendingRef = useRef(deepLink.station != null);
  // True while an initial route deep-link is still resolving (route fetch is
  // async, and may fail). Suppresses the bare-URL strip so ?from&to&via&fuel
  // survive mount until either the route settles or the user changes endpoints.
  const routeDeepLinkPendingRef = useRef(deepLink.route != null);
  // A deep link was present at load — used to suppress auto-geolocation so the
  // shared target (station or route) wins the initial camera, not the user's
  // current location.
  const hasDeepLink = deepLink.route != null || deepLink.station != null;
  // Holds a route bbox to fit once the map is ready. A deep-link route fetch can
  // resolve BEFORE MapLibre's onLoad assigns mapRef, so fitBounds would no-op and
  // the map would stay at the default view. We stash the bbox and apply it from
  // handleMapReady when the ref is live.
  const pendingRouteFitRef = useRef<[number, number, number, number] | null>(null);
  const [priceFilterTarget, setPriceFilterTarget] = useState<HTMLDivElement | null>(null);
  const [maxPrice, setMaxPrice] = useState<number | null>(null);
  // Default to a 5-minute max detour so users see only worthwhile stops; they
  // can widen it (up to "no limit") via the slider.
  const [maxDetour, setMaxDetour] = useState<number | null>(5);
  const [detourBasis, setDetourBasis] = useState<DetourBasis>("selected");
  const [stationsLoading, setStationsLoading] = useState(false);
  const [stationsError, setStationsError] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);

  // Geolocation state (lifted so navbar has the button, map has the marker)
  const [geoState, setGeoState] = useState<GeoState>("idle");
  const [geoNotice, setGeoNotice] = useState<GeoNotice | null>(null);
  const [userLocation, setUserLocation] = useState<[number, number] | null>(null);
  // Set by the first successful locate: until then, frame the map on the user
  // plus the cheapest stations nearby once that list loads (a bare zoom-14
  // view of the user often holds no station at all).
  const locatedOnceRef = useRef(false);
  const fitNearbyUntilRef = useRef(0);
  const provisionalIdsRef = useRef<string[]>([]);
  // The map area (map plus the cards drawn over it) and the nearby list waiting
  // to be framed. The fit runs in an effect after the list is on screen, so the
  // search card is measured at its real height.
  const mapAreaRef = useRef<HTMLDivElement>(null);
  const pendingNearbyFitRef = useRef<StationGeoJSON[] | null>(null);
  const [nearbyFitRequest, setNearbyFitRequest] = useState(0);

  // Watch position when active
  useEffect(() => {
    if (geoState !== "active" || !navigator.geolocation) return;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => setUserLocation([pos.coords.longitude, pos.coords.latitude]),
      () => {},
      { enableHighAccuracy: true, maximumAge: 30000 },
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [geoState]);

  // Deep-link camera move. NOTE: mapRef is only assigned inside MapView's
  // MapLibre `onLoad` (which runs AFTER this parent mounts), so a bare mount
  // effect would flyTo a still-null ref and silently no-op. Instead we fly from
  // the map-ready path (handleMapReady), which fires once the map ref exists.
  // The actual popup selection happens later, when matching features load.

  const handleGeolocate = useCallback(() => {
    if (!navigator.geolocation) { setGeoState("denied"); setGeoNotice("unavailable"); return; }
    setGeoState("loading");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords: [number, number] = [pos.coords.longitude, pos.coords.latitude];
        setUserLocation(coords);
        setGeoState("active");
        setGeoNotice(null);
        if (!locatedOnceRef.current) {
          locatedOnceRef.current = true;
          fitNearbyUntilRef.current = Date.now() + 15000;
        }
        mapRef.current?.flyTo({ center: coords, zoom: 14, duration: 1500 });
      },
      (err) => {
        // Code 1 is PERMISSION_DENIED. Codes 2 (no position) and 3 (timeout)
        // are not a denial: the user can simply try again.
        if (err.code === 1) {
          setGeoState("denied");
          setGeoNotice("denied");
          setTimeout(() => setGeoState("idle"), 3000);
        } else {
          setGeoState("idle");
          setGeoNotice("unavailable");
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  }, []);

  // Called once the map ref is live (MapLibre onLoad). A deep link always wins
  // the initial camera, so we move there and skip auto-geolocation entirely:
  //   - station deep-link: flyTo the shared coords here (the popup opens later,
  //     once matching features stream in and the resolve effect matches);
  //   - route deep-link: the route fetch may have resolved before the map was
  //     ready, leaving its fitBounds a no-op; apply the stashed bbox now so the
  //     camera frames the shared route instead of the default country view.
  // Without a deep link, auto-geolocate as before (prompts if not yet decided).
  const handleMapReady = useCallback(() => {
    if (hasDeepLink) {
      const pendingFit = pendingRouteFitRef.current;
      if (pendingFit) {
        pendingRouteFitRef.current = null;
        mapRef.current?.fitBounds(
          [[pendingFit[0], pendingFit[1]], [pendingFit[2], pendingFit[3]]],
          { padding: 60, duration: 1000 },
        );
      }
      const target = deepLinkStationRef.current;
      if (target && target.lat != null && target.lng != null) {
        mapRef.current?.flyTo({ center: [target.lng, target.lat], zoom: 14, duration: 1500 });
      }
      return;
    }
    if (!navigator.geolocation) return;
    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: "geolocation" }).then((perm) => {
        if (perm.state !== "denied") {
          handleGeolocate();
        } else {
          setGeoNotice("denied");
        }
      }).catch(() => {});
    } else {
      handleGeolocate();
    }
  }, [handleGeolocate, hasDeepLink]);

  // A bare ?fuel= is an explicit choice: remember it. It came from the app (or a
  // link the visitor typed), so it is not echoed back to the app. Without a
  // shared link, the stored fuel is re-written on every visit too: Safari caps a
  // cookie set from script at 7 days, so this keeps it alive while the visitor
  // keeps coming back.
  useEffect(() => {
    if (deepLink.fuel) return;
    const fuel = deepLink.bareFuel ?? readFuelCookie();
    if (fuel) writeFuelCookie(fuel);
  }, [deepLink.fuel, deepLink.bareFuel]);

  const handleFuelChange = useCallback((fuel: FuelType) => {
    setSelectedFuel(fuel);
    writeFuelCookie(fuel);
    notifyNativeFuel(fuel);
    setMaxPrice(null);
    setMaxDetour(5);
  }, []);

  const handleMapMove = useCallback((newCenter: [number, number]) => {
    setMapCenter(newCenter);
  }, []);

  const handleRoute = useCallback(
    async (origin: [number, number], destination: [number, number], waypoints?: [number, number][], options?: { isStationLeg?: boolean }) => {
      const isStationLeg = options?.isStationLeg ?? false;
      // Use separate abort refs so clearing a station-leg doesn't cancel a normal route and vice versa
      const abortRef = isStationLeg ? stationLegAbortRef : routeAbortRef;
      if (abortRef.current) abortRef.current.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      // A normal route supersedes any pending station-leg preview
      if (!isStationLeg && stationLegAbortRef.current) {
        stationLegAbortRef.current.abort();
        stationLegAbortRef.current = null;
      }

      setIsRouteLoading(true);
      setRouteError(null);
      try {
        const res = await fetch("/api/route", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ origin, destination, waypoints }),
          signal: controller.signal,
        });
        if (!res.ok) {
          if (abortRef.current === controller) {
            if (!isStationLeg) setRouteState(null);
            else setSelectedStationId(null);
            setStationLegRoutes(null);
            setRouteError("route.error");
          }
          return;
        }
        const data: { routes: Route[] } = await res.json();
        if (data.routes.length === 0) {
          if (abortRef.current === controller) {
            if (!isStationLeg) setRouteState(null);
            else setSelectedStationId(null);
            setStationLegRoutes(null);
            setRouteError("route.noRoute");
          }
          return;
        }
        // Only write state if this is still the active request
        if (abortRef.current !== controller) return;

        if (isStationLeg) {
          // Station-leg: only update the display route, keep base routes
          // and corridor stations untouched
          setStationLegRoutes(data.routes);
        } else {
          // Normal route: update base routes and trigger corridor fetch
          setRouteState({ routes: data.routes, primaryIndex: 0 });
          setStationLegRoutes(null);
          // Clear stale corridor data so the detour effect doesn't pair
          // the new route geometry with the previous corridor's stations
          setPrimaryStations({ type: "FeatureCollection", features: [] });
        }

        if (isStationLeg) {
          // Re-center on the station after route calculation completes.
          // The initial flyTo may have been interrupted by the render cycle.
          if (selectedStationCoordsRef.current) {
            mapRef.current?.flyTo({ center: selectedStationCoordsRef.current, zoom: 14, duration: 500 });
          }
        } else {
          const primary = data.routes[0];
          if (mapRef.current) {
            mapRef.current.fitBounds(
              [
                [primary.bbox[0], primary.bbox[1]],
                [primary.bbox[2], primary.bbox[3]],
              ],
              { padding: 60, duration: 1000 },
            );
          } else {
            // Map not loaded yet (deep-link route resolved first) — fit once ready.
            pendingRouteFitRef.current = primary.bbox;
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        console.error("Route calculation failed:", err);
        if (abortRef.current === controller) {
          if (!isStationLeg) setRouteState(null);
          else setSelectedStationId(null);
          setStationLegRoutes(null);
          setRouteError("route.error");
        }
      } finally {
        // Null out the ref so clear handlers know no request is in flight
        if (abortRef.current === controller) abortRef.current = null;
        if (!controller.signal.aborted) setIsRouteLoading(false);
      }
    },
    [],
  );

  const handleSelectRoute = useCallback((index: number) => {
    setSelectedStationId(null);
    if (stationLegAbortRef.current) { stationLegAbortRef.current.abort(); stationLegAbortRef.current = null; }
    setStationLegRoutes(null);
    // Clear stale corridor so detour effect doesn't pair new primary route
    // with previous route's stations while MapView lifts the update
    setPrimaryStations({ type: "FeatureCollection", features: [] });
    setRouteState((prev) => {
      if (!prev) return prev;
      const route = prev.routes[index];
      if (!route) return prev;

      mapRef.current?.fitBounds(
        [
          [route.bbox[0], route.bbox[1]],
          [route.bbox[2], route.bbox[3]],
        ],
        { padding: 60, duration: 800 },
      );

      return { ...prev, primaryIndex: index };
    });
  }, []);

  const handleClearRoute = useCallback(() => {
    if (routeAbortRef.current) routeAbortRef.current.abort();
    if (stationLegAbortRef.current) stationLegAbortRef.current.abort();
    // A clear is a user action that changes origin/destination — the initial
    // route deep-link no longer owns the URL, so stop suppressing the strip.
    routeDeepLinkPendingRef.current = false;
    setRouteState(null);
    setStationLegRoutes(null);
    setIsRouteLoading(false);
    setRouteError(null);
    setPrimaryStations({ type: "FeatureCollection", features: [] });
    setSelectedStationId(null);
  }, []);

  const handleSelectStation = useCallback((id: string | null) => {
    setSelectedStationId(id);
    // Map dot clicks only carry the id. Resolve its coordinates so the station
    // leg re-centres on this station rather than the previous selection.
    selectedStationCoordsRef.current = id == null
      ? null
      : primaryStations.features.find((f) => f.properties.id === id)?.geometry.coordinates ?? null;
    // Deselect clears station-leg preview — search-panel's effect handles waypoint cleanup
    if (id == null) {
      if (stationLegAbortRef.current) { stationLegAbortRef.current.abort(); stationLegAbortRef.current = null; }
      setStationLegRoutes(null);
      // Only clear loading if no normal route request is in flight
      if (!routeAbortRef.current) setIsRouteLoading(false);
      // Restore map to full route view
      const route = routeState?.routes[routeState.primaryIndex];
      if (route) {
        mapRef.current?.fitBounds(
          [[route.bbox[0], route.bbox[1]], [route.bbox[2], route.bbox[3]]],
          { padding: 60, duration: 800 },
        );
      }
    }
  }, [routeState, primaryStations]);

  const handleClearStationLeg = useCallback(() => {
    if (stationLegAbortRef.current) { stationLegAbortRef.current.abort(); stationLegAbortRef.current = null; }
    setStationLegRoutes(null);
    setSelectedStationId(null);
    if (!routeAbortRef.current) setIsRouteLoading(false);
    // Restore map to full route view
    const route = routeState?.routes[routeState.primaryIndex];
    if (route) {
      mapRef.current?.fitBounds(
        [[route.bbox[0], route.bbox[1]], [route.bbox[2], route.bbox[3]]],
        { padding: 60, duration: 800 },
      );
    }
  }, [routeState]);

  const handleFlyTo = useCallback((coords: [number, number], stationId?: string) => {
    mapRef.current?.flyTo({ center: coords, zoom: 14, duration: 1500 });
    if (stationId) {
      selectedStationCoordsRef.current = coords;
      setSelectedStationId(stationId);
    }
  }, []);

  // Keep the original location window open for late rates. Avoid moving
  // the map again if the provisional list was already in the right order.
  const handleNearbyLoaded = useCallback((stations: StationGeoJSON[], provisional = false) => {
    if (Date.now() > fitNearbyUntilRef.current) return;
    if (!provisional) fitNearbyUntilRef.current = 0;
    if (stations.length === 0) return;
    const previous = provisionalIdsRef.current;
    if (previous.length === stations.length && stations.every((s, i) => s.properties.id === previous[i])) return;
    if (provisional) provisionalIdsRef.current = stations.map((s) => s.properties.id);
    pendingNearbyFitRef.current = stations;
    setNearbyFitRequest((n) => n + 1);
  }, []);

  // Runs after the commit that shows the nearby list (its state update lands in
  // the same render), so the cards over the map are measured as drawn: the
  // search card with the list, and the price legend. The fit keeps every point
  // clear of them. When the free band between the cards is short (a small
  // phone), only the cheapest station and the user are framed, so the fit does
  // not zoom out until the stations merge into clusters.
  useEffect(() => {
    const stations = pendingNearbyFitRef.current;
    const map = mapRef.current;
    const area = mapAreaRef.current;
    if (!stations) return;
    pendingNearbyFitRef.current = null;
    if (!map || !area || !userLocation) return;
    const box = area.getBoundingClientRect();
    const overlays = Array.from(area.querySelectorAll<HTMLElement>("[data-map-overlay]"), overlayBox);
    const padding = paddingClearOf(box, overlays, NEARBY_FIT_MARGIN_PX);
    const freeHeight = box.height - padding.top - padding.bottom;
    const freeWidth = box.width - padding.left - padding.right;
    // No room to fit anything: keep the locate view.
    if (freeHeight < 1 || freeWidth < 1) return;
    const framed = freeHeight < NEARBY_FIT_MIN_FREE_PX ? stations.slice(0, 1) : stations;
    const points = [userLocation, ...framed.map((s) => s.geometry.coordinates)];
    const lngs = points.map((p) => p[0]);
    const lats = points.map((p) => p[1]);
    map.fitBounds(
      [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
      { padding, maxZoom: 15, duration: 1000 },
    );
  }, [nearbyFitRequest, userLocation]);

  const handlePrimaryStationsChange = useCallback((stations: StationsGeoJSONCollection) => {
    setPrimaryStations(stations);
  }, []);

  // Resolve a pending deep-link station once matching features are present.
  // Match priority: externalId+country (durable identity), else nearest feature
  // within ~50m of the shared lat/lng. Runs at most once (deepLinkResolvedRef).
  // Note: station-only deep links open without an active route, so the candidate
  // features come from whatever station collection is lifted here; we always
  // flyTo on mount regardless, so the user lands on the spot even if no feature
  // matches yet.
  useEffect(() => {
    if (deepLinkResolvedRef.current) return;
    const target = deepLinkStationRef.current;
    if (!target) return;
    const features = primaryStations.features;
    if (features.length === 0) return;

    let match: StationGeoJSON | undefined;
    if (target.externalId != null && target.country != null) {
      const wantCountry = target.country.toUpperCase();
      match = features.find(
        (f) => f.properties.externalId === target.externalId && (f.properties.country ?? "").toUpperCase() === wantCountry,
      );
    }
    if (!match && target.lat != null && target.lng != null) {
      // Nearest within ~50m. Equirectangular approximation is fine at this scale.
      const R = 6371000;
      const latRad = (target.lat * Math.PI) / 180;
      let bestDist = Infinity;
      for (const f of features) {
        const [lng, lat] = f.geometry.coordinates;
        const dx = ((lng - target.lng) * Math.PI / 180) * Math.cos(latRad) * R;
        const dy = ((lat - target.lat) * Math.PI / 180) * R;
        const dist = Math.hypot(dx, dy);
        if (dist < bestDist) { bestDist = dist; match = f; }
      }
      if (bestDist > 50) match = undefined;
    }

    if (match) {
      deepLinkResolvedRef.current = true;
      deepLinkStationRef.current = null;
      // NOTE: do NOT clear stationDeepLinkPendingRef here. Effects run top-to-
      // bottom within a commit, so the station-WRITE effect below would see the
      // not-yet-applied selectedStationId as null AND the just-cleared flag, and
      // strip the URL. Instead, the WRITE effect clears the flag in its
      // station-selected branch once setSelectedStationId has actually applied.
      selectedStationCoordsRef.current = match.geometry.coordinates;
      setSelectedStationId(match.properties.id);
    }
  }, [primaryStations]);

  // Once an initial route deep-link resolves to a real route, SearchPanel's
  // route-write effect takes over the URL and the station-WRITE effect's
  // `if (routeState) return` guard prevents any strip — so we can stop
  // suppressing. If routing FAILS (routeState stays null), the suppression
  // stays in place and the route params survive until the user changes
  // origin/destination (which routes through handleClearRoute).
  useEffect(() => {
    if (routeState) routeDeepLinkPendingRef.current = false;
  }, [routeState]);

  // ---------------------------------------------------------------------------
  // Deep-link write — station param
  // ---------------------------------------------------------------------------
  // Route and station params are MUTUALLY EXCLUSIVE in the URL: while a route is
  // active the SearchPanel owns the URL (writes from/to/via/fuel), so this writer
  // stands down (routeState != null). With no route:
  //   - a resolvable selected station -> ?station=CC:extId&lat&lng
  //   - nothing selected               -> strip params back to the bare path
  // We only write the station param when the selected feature is resolvable here
  // (it carries externalId+country); otherwise we leave the URL untouched rather
  // than emit a partial link. The flyTo/selection UX is unaffected either way.
  //
  // CRITICAL — do NOT strip params on mount before a deep-link resolves: on the
  // first render selectedStationId is null and routeState is null (both resolve
  // asynchronously — station via on-screen features, route via /api/route), so an
  // unguarded strip would wipe ?station / ?from&to&via&fuel before they ever take
  // effect (and lose them forever if /api/route fails). We only strip once neither
  // a station nor a route deep-link is still pending — i.e. on a genuine user
  // deselect after the initial resolve, not on mount.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (routeState) return; // route owns the URL
    const { pathname, search } = window.location;

    if (!selectedStationId) {
      const deepLinkPending = stationDeepLinkPendingRef.current || routeDeepLinkPendingRef.current;
      if (search && !deepLinkPending) window.history.replaceState(null, "", pathname);
      return;
    }
    // A station got selected — the station deep-link (if any) is now moot.
    stationDeepLinkPendingRef.current = false;

    const feature = primaryStations.features.find((f) => f.properties.id === selectedStationId);
    const extId = feature?.properties.externalId;
    const country = feature?.properties.country;
    if (feature && extId != null && country != null) {
      const [lng, lat] = feature.geometry.coordinates;
      const qs = buildStationQuery({ country, externalId: extId, lat, lng, fuel: selectedFuel }).toString();
      // Even a same-URL write can trigger progress events in Android WebView.
      const nextUrl = `${pathname}?${qs}`;
      if (nextUrl !== pathname + search) window.history.replaceState(null, "", nextUrl);
    }
  }, [selectedStationId, routeState, primaryStations, selectedFuel]);

  // Streaming Valhalla-based detour calculation — results appear per-station
  const { detourMap, detoursLoading } = useDetourStream({ primaryStations, routeState, detourBasis });

  // Enrich primary stations with real detour values
  const enrichedStations: StationsGeoJSONCollection = useMemo(() => {
    if (Object.keys(detourMap).length === 0) return primaryStations;
    return {
      type: "FeatureCollection",
      features: primaryStations.features.map((f): StationGeoJSON => {
        const real = detourMap[f.properties.id];
        if (real == null) return f;
        return { ...f, properties: { ...f.properties, detourMin: real } };
      }),
    };
  }, [primaryStations, detourMap]);

  return (
    <ThemeProvider>
    <I18nProvider defaultLocale={locale} dictionary={dictionary} contentLocale={contentLocale}>
    <CurrencyProvider>
    <main className="flex h-dvh w-screen flex-col overflow-hidden">
      <Navbar
        selectedFuel={selectedFuel}
        onFuelChange={handleFuelChange}
        geoState={geoState}
        onGeolocate={handleGeolocate}
      />
      {geoNotice && <GeoNoticeBar notice={geoNotice} onClose={() => setGeoNotice(null)} />}
      <div ref={mapAreaRef} className="relative flex-1">
        <MapView
          ref={mapRef}
          selectedFuel={selectedFuel}
          center={center}
          zoom={zoom}
          clusterStations={clusterStations}
          corridorKm={corridorKm}
          routes={routeState?.routes ?? null}
          // Only a real station-leg preview should put the map in "pinned"
          // mode (highlight index 0, route-click disabled). Falling back to
          // routeState.routes here made displayRoutes truthy for EVERY active
          // route, so the map always highlighted route 0 and ignored clicks /
          // the selected alternative. Pass the leg (or null), like SearchPanel.
          displayRoutes={stationLegRoutes}
          primaryRouteIndex={routeState?.primaryIndex ?? 0}
          selectedStationId={selectedStationId}
          onSelectStation={handleSelectStation}
          maxPrice={maxPrice}
          priceFilterTarget={priceFilterTarget}
          onMaxPriceChange={setMaxPrice}
          maxDetour={maxDetour}
          onMapMove={handleMapMove}
          onSelectRoute={handleSelectRoute}
          onPrimaryStationsChange={handlePrimaryStationsChange}
          onStationsLoadingChange={setStationsLoading}
          onStationsErrorChange={setStationsError}
          detourMap={detourMap}
          userLocation={userLocation}
          plannedStops={plannedStops}
          onSelectPlannedStop={handleFlyTo}
          initialStationMove={deepLink.station?.lat != null && deepLink.station.lng != null}
          onMapReady={handleMapReady}
        />
        <SearchPanel
          mapCenter={mapCenter}
          onFlyTo={handleFlyTo}
          onRoute={handleRoute}
          onClearRoute={handleClearRoute}
          onClearStationLeg={handleClearStationLeg}
          onSelectRoute={handleSelectRoute}
          selectedStationId={selectedStationId}
          routeError={routeError}
          routes={routeState?.routes ?? null}
          displayRoutes={stationLegRoutes}
          primaryRouteIndex={routeState?.primaryIndex ?? 0}
          isLoading={isRouteLoading}
          primaryStations={enrichedStations}
          stationsLoading={stationsLoading}
          stationsError={stationsError}
          priceFilterRef={setPriceFilterTarget}
          detoursLoading={detoursLoading}
          maxPrice={maxPrice}
          maxDetour={maxDetour}
          onMaxDetourChange={setMaxDetour}
          detourBasis={detourBasis}
          onDetourBasisChange={setDetourBasis}
          corridorKm={corridorKm}
          onCorridorKmChange={setCorridorKm}
          initialRoute={initialRoute}
          selectedFuel={selectedFuel}
          userLocation={userLocation}
          onPlannedStopsChange={setPlannedStops}
          onNearbyLoaded={handleNearbyLoaded}
        />
      </div>
    </main>
    </CurrencyProvider>
    </I18nProvider>
    </ThemeProvider>
  );
}
