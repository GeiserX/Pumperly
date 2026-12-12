"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { FuelType, StationGeoJSON, StationsGeoJSONCollection } from "@/types/station";
import { fuelUnit } from "@/types/fuel";
import { useI18n } from "@/lib/i18n";
import { useConvertedStations, useCurrency, CURRENCIES } from "@/lib/currency";
import { cheapestNearby } from "@/lib/geo";
import { formatDistance } from "@/lib/format";

const RADIUS_KM = 10;
// Leave room for the map to fit within its 15-second location window.
const RATE_WAIT_MS = 3000;
const FETCH_LIMIT = 50;
const SHOWN = 3;

const EMPTY: StationsGeoJSONCollection = { type: "FeatureCollection", features: [] };

interface NearbyCheapestProps {
  /** The user's position, [lng, lat]. */
  userLocation: [number, number];
  selectedFuel: FuelType;
  /** Tap on a row: fly there and open the station's card. */
  onFlyTo: (coords: [number, number], stationId: string) => void;
  /** The listed stations, cheapest first, once a fetch settles (empty on failure). */
  onLoaded?: (stations: StationGeoJSON[]) => void;
}

/**
 * The cheapest stations around the user for the chosen fuel, without a route.
 * Each row names the station, its town, how far it is and its price.
 */
export function NearbyCheapest(props: NearbyCheapestProps) {
  // A new fuel starts with no rows, error or pending map report.
  return <NearbyResults key={props.selectedFuel} {...props} />;
}

function NearbyResults({ userLocation, selectedFuel, onFlyTo, onLoaded }: NearbyCheapestProps) {
  const { t } = useI18n();
  const { formatPrice, currency, rates, ratesSettled } = useCurrency();
  const [loaded, setLoaded] = useState<StationsGeoJSONCollection | null>();
  // Latest callback for the fetch callback and the report below, without
  // making it a dependency of either.
  const onLoadedRef = useRef(onLoaded);
  useEffect(() => {
    onLoadedRef.current = onLoaded;
  });

  // Query around the position rounded to ~1 km, so a moving GPS fix does not
  // refetch on every update. Distances shown below use the exact position.
  const lat = userLocation[1].toFixed(2);
  const lon = userLocation[0].toFixed(2);

  const rateDeadline = useRef(0);
  useEffect(() => {
    rateDeadline.current = Date.now() + RATE_WAIT_MS;
    const controller = new AbortController();
    const params = new URLSearchParams({ lat, lon, radius_km: String(RADIUS_KM), fuel: selectedFuel, sort: "price", limit: String(FETCH_LIMIT) });
    fetch(`/api/stations/nearest?${params}`, { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<StationsGeoJSONCollection>) : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (!controller.signal.aborted) setLoaded(data);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setLoaded(null);
        onLoadedRef.current?.([]);
      });
    return () => controller.abort();
  }, [lat, lon, selectedFuel]);

  const converted = useConvertedStations(loaded ?? EMPTY);
  const rows = useMemo(
    () => cheapestNearby(converted.features, userLocation, SHOWN, currency, rates?.rates),
    [converted, userLocation, currency, rates],
  );

  // Report the ranked rows once per fetch so the map frames the list.
  // A station in another currency waits for the rate request to finish.
  const needsRates = useMemo(
    () => (loaded?.features ?? []).some((f) => f.properties.price != null && f.properties.currency !== currency),
    [loaded, currency],
  );
  const reportedRef = useRef<StationsGeoJSONCollection | null>(null);
  useEffect(() => {
    if (!loaded || reportedRef.current === loaded) return;
    const report = () => {
      reportedRef.current = loaded;
      onLoadedRef.current?.(rows.map((s) => s.station));
    };
    const remaining = rateDeadline.current - Date.now();
    if (needsRates && !ratesSettled && remaining > 0) {
      const timer = setTimeout(report, remaining);
      return () => clearTimeout(timer);
    }
    report();
  }, [loaded, rows, needsRates, ratesSettled]);

  if (loaded === null) {
    return <p role="alert" className="mt-2 rounded-xl bg-white px-4 py-2 text-xs text-red-700 dark:bg-gray-900 dark:text-red-300">{t("map.loadError")}</p>;
  }
  if (!loaded) return null;

  return (
    <div className="mt-2 shrink-0 overflow-hidden rounded-2xl border border-black/[0.06] bg-white/90 shadow-xl shadow-black/[0.08] ring-1 ring-black/[0.03] backdrop-blur-xl dark:border-white/[0.07] dark:bg-gray-900/90 dark:shadow-black/40 dark:ring-white/[0.04]">
      <p className="border-b border-black/[0.05] px-4 py-2 text-xs font-bold uppercase tracking-wide text-gray-700 dark:border-white/[0.06] dark:text-gray-200">
        {t("nearby.title")}
      </p>
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-center text-xs font-medium text-gray-500 dark:text-gray-400">{t("nearby.empty")}</p>
      ) : (
        rows.map(({ station, distanceKm, comparable }, i) => {
          const p = station.properties;
          const sc = CURRENCIES.find((c) => c.code === p.currency);
          const price = p.originalCurrency || sc == null ? formatPrice(p.price!) : p.price!.toFixed(sc.decimals);
          const unit = fuelUnit(p.fuelType);
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onFlyTo(station.geometry.coordinates, p.id)}
              className={`flex w-full items-center justify-between border-b border-black/[0.04] px-4 py-2 text-left transition-colors last:border-b-0 hover:bg-gray-100/70 dark:border-white/[0.05] dark:hover:bg-white/[0.04] ${
                comparable && i === 0 ? "bg-emerald-50/80 dark:bg-emerald-500/[0.08]" : ""
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-semibold text-gray-800 dark:text-gray-100">{p.brand ?? p.name}</span>
                  {comparable && i === 0 && (
                    <span className="shrink-0 rounded-md bg-emerald-500 px-1.5 py-0.5 text-[9px] font-bold uppercase leading-none tracking-wide text-emerald-950">
                      {t("nearby.cheapest")}
                    </span>
                  )}
                </div>
                <p className="truncate text-xs text-gray-500 dark:text-gray-400">
                  {p.city} · {formatDistance(distanceKm)}
                </p>
              </div>
              <span className="ml-3 shrink-0 text-sm font-bold tabular-nums text-gray-900 dark:text-gray-50">
                {p.originalCurrency && <span className="font-normal text-gray-500 dark:text-gray-400">≈ </span>}
                {price} {sc?.symbol ?? p.currency}{unit}
              </span>
            </button>
          );
        })
      )}
    </div>
  );
}
