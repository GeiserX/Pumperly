"use client";

import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import type { StationGeoJSON } from "@/types/station";
import { useI18n } from "@/lib/i18n";
import { useCurrency } from "@/lib/currency";
import { maxStopsFor, planRefuel, type PlanResult } from "@/lib/refuel-planner";
import { DEFAULT_EV, DEFAULT_VEHICLE, evProfileSchema, minutesPerPct, useEvProfile, useVehicleProfile, vehicleProfileSchema } from "@/lib/vehicle-profile";
import { formatDuration } from "@/lib/format";

export interface PlannedStopMarker {
  id: string;
  coordinates: [number, number];
}

/** Fill-level cap for EV stops: charging slows sharply above ~80 %. */
const EV_MAX_CHARGE_PCT = 80;
/** "Min charger power" choices, kW; 0 = any (including chargers with unknown power). */
const MIN_CHARGER_KW_OPTIONS = [0, 50, 150] as const;
/** Allowed [min, max] of the vehicle fields, as in the profile schemas. */
const RANGES = {
  fuel: { capacity: [5, 500], consumption: [1, 50] },
  ev: { capacity: [10, 200], consumption: [5, 50] },
} as const;
/** 16 px on phones: iOS zooms the page into any smaller field it focuses, and the app's web view keeps that zoom. */
const FIELD_CLASS = "rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-base font-semibold text-gray-800 dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-gray-100";

/** Whether a charger passes the detour and power filters; a detour still loading passes. */
function evEligible(p: StationGeoJSON["properties"], maxDetour: number | null | undefined, minChargerKw: number): boolean {
  if (p.detourMin != null && (p.detourMin < 0 || (maxDetour != null && p.detourMin > maxDetour))) return false;
  // A power filter can't vouch for a charger whose power is unknown.
  return !(minChargerKw > 0 && !((p.powerKw ?? 0) >= minChargerKw));
}

interface RefuelPlannerProps {
  /** `ev` plans in kWh, by price when chargers on the route have one, else by time only. */
  mode?: "fuel" | "ev";
  /** Corridor stations (with routeFraction and, once streamed, detourMin). */
  stations: StationGeoJSON[];
  routeKm: number;
  detoursLoading?: boolean;
  /** Map/list filters: stops outside them would have no dot, row or popup. */
  maxPrice?: number | null;
  maxDetour?: number | null;
  selectedStationId?: string | null;
  onStopSelect: (coords: [number, number], stationId: string) => void;
  onStopToggleOff: () => void;
  /** Reports recommended stops (in route order) for the map markers; [] when none. */
  onPlanChange?: (stops: PlannedStopMarker[]) => void;
  /** Owned by the parent so they survive the planner unmounting while the corridor refetches. */
  settings: PlannerSettings;
  onSettingsChange: (settings: PlannerSettings) => void;
  /** Hide without unmounting (collapsed desktop panel), so the map markers stay. */
  hidden?: boolean;
}

export interface PlannerSettings {
  open: boolean;
  startPct: number;
  arrivalPct: number;
  reservePct: number;
  /** EV keeps its own reserve: a charger can be far or busy, so it needs a larger buffer. */
  evReservePct: number;
  /** Stored in EUR so the default means the same everywhere; shown and planned in the display currency. */
  timeValueEur: number;
  /** EV only: skip chargers below this power (kW); 0 = any. */
  minChargerKw: number;
}

export const DEFAULT_PLANNER_SETTINGS: PlannerSettings = {
  open: false,
  startPct: 50,
  arrivalPct: 20,
  reservePct: 10,
  evReservePct: 20,
  timeValueEur: 15,
  minChargerKw: 0,
};

export function RefuelPlanner({
  mode = "fuel",
  stations,
  routeKm,
  detoursLoading,
  maxPrice,
  maxDetour,
  selectedStationId,
  onStopSelect,
  onStopToggleOff,
  onPlanChange,
  settings,
  onSettingsChange,
  hidden = false,
}: RefuelPlannerProps) {
  const { t } = useI18n();
  const { currency, symbol, decimals, formatPrice, convert, rates } = useCurrency();
  const ev = mode === "ev";
  const [fuelProfile, setFuelProfile, fuelStored] = useVehicleProfile();
  const [evProfile, setEvProfile, evStored] = useEvProfile();
  // No figures of the person's own yet: the defaults are an example car, and say so.
  const profileDefault = ev ? evStored.isDefault : fuelStored.isDefault;
  const range = RANGES[ev ? "ev" : "fuel"];
  // Capacity is litres or kWh; the planner works in % of it either way.
  const capacity = ev ? evProfile.batteryKwh : fuelProfile.tankL;
  const consumption = ev ? evProfile.consumptionKwh100 : fuelProfile.consumptionL100;
  const maxChargePct = ev ? EV_MAX_CHARGE_PCT : 100;
  const { open, startPct, arrivalPct, timeValueEur, minChargerKw } = settings;
  const reservePct = ev ? settings.evReservePct : settings.reservePct;
  // Settings are shared with fuel mode, where arrival may be set above the EV charge cap.
  const arrival = Math.min(arrivalPct, maxChargePct);
  const update = (patch: Partial<PlannerSettings>) => onSettingsChange({ ...settings, ...patch });
  // Drafts so a half-typed number ("6.") doesn't get rejected mid-edit.
  const [tankDraft, setTankDraft] = useState(String(capacity));
  const [consDraft, setConsDraft] = useState(String(consumption));
  const [maxKwDraft, setMaxKwDraft] = useState(String(evProfile.maxChargeKw));
  // Same for the value of time; null shows the saved (and planned) value.
  const [timeDraft, setTimeDraft] = useState<string | null>(null);
  // Fields whose last typed value was refused; the plan keeps the saved value meanwhile.
  const [invalid, setInvalid] = useState<{ capacity?: boolean; consumption?: boolean }>({});
  const capacityErrorId = useId();
  const consumptionErrorId = useId();

  // EV plans use money only when some charger the filters leave has a price in
  // the display currency. Chargers without a price still compete: most
  // countries publish none, and dropping them could leave a cross-border route
  // with no plan. They are costed at the median of the priced ones, so they
  // are neither free (and picked everywhere) nor penalised. With no such
  // priced charger, only detour and charging time count.
  const evMedianPrice = useMemo(() => {
    if (!ev) return null;
    const prices = stations
      .map(({ properties: p }) => p)
      // Only chargers the plan can use: a detour still unknown keeps one out.
      .filter((p) => p.detourMin != null && evEligible(p, maxDetour, minChargerKw) && p.price != null && p.price > 0 && p.currency === currency && (maxPrice == null || p.price <= maxPrice))
      .map((p) => p.price as number)
      .sort((a, b) => a - b);
    if (prices.length === 0) return null;
    const mid = Math.floor(prices.length / 2);
    return prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
  }, [ev, stations, maxDetour, minChargerKw, currency, maxPrice]);
  const evPriced = evMedianPrice != null;

  // Fuel for the whole trip is priced at the corridor's average, so the
  // estimate covers what the starting tank burns too, not only what is bought.
  const avgFuelPrice = useMemo(() => {
    if (ev) return null;
    const prices = stations
      .map(({ properties: p }) => p)
      .filter((p) => p.price != null && p.price > 0 && p.currency === currency)
      .map((p) => p.price as number);
    return prices.length > 0 ? prices.reduce((sum, p) => sum + p, 0) / prices.length : null;
  }, [ev, stations, currency]);
  const usesMoney = !ev || evPriced;

  // The time value is stored in EUR: without a rate for the display currency it
  // can't be converted, and `convert` would silently treat it as 1:1.
  // Plans that ignore money don't need rates.
  const ratesMissing = usesMoney && currency !== "EUR" && !rates?.rates[currency];
  const eurRate = convert(1, "EUR");
  const timeValue = Number((timeValueEur * eurRate).toFixed(Math.min(decimals, 2)));

  // Detours stream in after the corridor: until the first one lands (all still
  // null), it is loading, not "no usable station".
  const detoursPending = detoursLoading || (stations.length > 0 && stations.every((s) => s.properties.detourMin == null));

  const byId = useMemo(() => new Map(stations.map((s) => [s.properties.id, s])), [stations]);

  // Usable stations exist but every detour request failed: filters are not the cause.
  const detoursFailed = useMemo(() => {
    const usable = ev ? stations : stations.filter((s) => s.properties.price != null);
    return usable.length > 0 && usable.every((s) => s.properties.detourMin != null && s.properties.detourMin < 0);
  }, [ev, stations]);

  const plan: PlanResult | null = useMemo(() => {
    if (!open || ratesMissing || detoursPending || routeKm <= 0) return null;
    const candidates = stations.flatMap((s) => {
      const p = s.properties;
      if (ev) {
        if (p.detourMin == null || !evEligible(p, maxDetour, minChargerKw)) return [];
        if (maxPrice != null && p.price != null && p.price > maxPrice && p.currency === currency) return [];
        const base = { id: p.id, km: (p.routeFraction ?? 0) * routeKm, detourMin: p.detourMin, minutesPerPct: minutesPerPct(evProfile, p.powerKw) };
        if (!evPriced) return [{ ...base, price: 0 }];
        if (p.price == null || p.price <= 0) return [{ ...base, price: evMedianPrice }];
        if (p.currency !== currency) return [];
        // The session fee is in the tariff's own currency; the price is already converted.
        const fee = p.evFees?.sessionFee;
        return [{ ...base, price: p.price, ...(fee != null ? { stopFee: convert(fee, p.originalCurrency ?? p.currency) } : {}) }];
      }
      // Mixed currencies can't be compared; only use prices in the display currency.
      if (p.price == null || p.price <= 0 || p.detourMin == null || p.detourMin < 0 || p.currency !== currency) return [];
      if ((maxPrice != null && p.price > maxPrice) || (maxDetour != null && p.detourMin > maxDetour)) return [];
      return [{ id: p.id, km: (p.routeFraction ?? 0) * routeKm, price: p.price, detourMin: p.detourMin }];
    });
    return planRefuel({
      routeKm,
      stations: candidates,
      tankL: capacity,
      consumptionL100: consumption,
      startPct,
      arrivalPct: arrival,
      reservePct,
      // With no price the cost is all time, so any positive value gives the same plan.
      timeValuePerHour: usesMoney ? timeValue : 1,
      maxStops: maxStopsFor(routeKm, capacity, consumption, reservePct, maxChargePct),
      maxChargePct,
    });
  }, [open, ratesMissing, detoursPending, routeKm, stations, ev, evPriced, evMedianPrice, usesMoney, evProfile, minChargerKw, maxPrice, maxDetour, currency, convert, capacity, consumption, maxChargePct, startPct, arrival, reservePct, timeValue]);

  useEffect(() => {
    const stops = plan?.status === "ok"
      ? plan.stops.flatMap((s) => {
          const f = byId.get(s.id);
          return f ? [{ id: s.id, coordinates: f.geometry.coordinates }] : [];
        })
      : [];
    onPlanChange?.(stops);
  }, [plan, byId, onPlanChange]);

  // Clear map markers when the planner unmounts (route cleared, planner no longer applies).
  useEffect(() => () => onPlanChange?.([]), [onPlanChange]);

  // Commit on blur/Enter: saving on every keystroke would store "8" and "80"
  // on the way to an invalid "800". Invalid input stays on screen with a
  // message naming the allowed range; the plan keeps the saved value.
  const commitField = (field: "capacity" | "consumption", raw: string) => {
    const v = parseFloat(raw.replace(",", "."));
    // Tabbing through the example is not an explicit profile save.
    if (v === (field === "capacity" ? capacity : consumption)) {
      if (invalid[field]) setInvalid((prev) => ({ ...prev, [field]: false }));
      return;
    }
    const ok = ev
      ? commitProfile(evProfileSchema, { ...evProfile, [field === "capacity" ? "batteryKwh" : "consumptionKwh100"]: v }, setEvProfile)
      : commitProfile(vehicleProfileSchema, { ...fuelProfile, [field === "capacity" ? "tankL" : "consumptionL100"]: v }, setFuelProfile);
    setInvalid((prev) => ({ ...prev, [field]: !ok }));
  };
  const commitMaxKw = (raw: string) => {
    const next = { ...evProfile, maxChargeKw: parseFloat(raw.replace(",", ".")) };
    if (next.maxChargeKw === evProfile.maxChargeKw) return;
    if (!commitProfile(evProfileSchema, next, setEvProfile)) setMaxKwDraft(String(evProfile.maxChargeKw));
  };
  const commitTimeValue = (raw: string) => {
    const v = parseFloat(raw.replace(",", "."));
    if (!ratesMissing && Number.isFinite(v) && v >= 0) update({ timeValueEur: v / eurRate });
    setTimeDraft(null);
  };
  const blurOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") e.currentTarget.blur();
  };

  const settingsChanged = (Object.keys(DEFAULT_PLANNER_SETTINGS) as (keyof PlannerSettings)[])
    .some((k) => k !== "open" && settings[k] !== DEFAULT_PLANNER_SETTINGS[k]);
  const showReset = !profileDefault || settingsChanged;
  // Back to the example car and the default trip settings; the panel stays open.
  const resetAll = () => {
    (ev ? evStored : fuelStored).reset();
    setTankDraft(String(ev ? DEFAULT_EV.batteryKwh : DEFAULT_VEHICLE.tankL));
    setConsDraft(String(ev ? DEFAULT_EV.consumptionKwh100 : DEFAULT_VEHICLE.consumptionL100));
    if (ev) setMaxKwDraft(String(DEFAULT_EV.maxChargeKw));
    setTimeDraft(null);
    setInvalid({});
    onSettingsChange({ ...DEFAULT_PLANNER_SETTINGS, open: true });
  };
  const rangeText = (key: string, [min, max]: readonly [number, number]) =>
    t(key).replace("{min}", String(min)).replace("{max}", String(max));

  const kwh = (v: number) => `${v.toFixed(1)} kWh`;
  const minutes = (m: number) => formatDuration(m * 60);
  const money = (v: number) => `${v.toFixed(Math.min(decimals, 2))} ${symbol}`;

  const infeasibleText = (p: PlanResult) => {
    switch (p.reason) {
      case "arrival":
        return t(ev ? "planner.infeasibleArrivalEv" : "planner.infeasibleArrival").replace("{pct}", String(Math.max(arrival, reservePct)));
      case "reserve":
        return t("planner.infeasibleReserve").replace("{pct}", String(reservePct));
      case "stops":
        return t(ev ? "planner.infeasibleStopsEv" : "planner.infeasibleStops");
      case "no-candidates":
        if (detoursFailed) return t("planner.noDetours");
        if (!ev) return t("planner.infeasibleNoCandidates");
        return t(minChargerKw > 0 ? "planner.infeasibleNoChargersPower" : "planner.infeasibleNoChargers");
      default:
        return t(ev ? "planner.infeasibleEv" : "planner.infeasible").replace("{km}", String(Math.round(p.gapKm ?? 0)));
    }
  };

  return (
    <div className={`${hidden ? "hidden " : ""}mt-2 shrink-0 overflow-hidden rounded-2xl border border-black/[0.06] bg-white/90 shadow-xl shadow-black/[0.08] ring-1 ring-black/[0.03] backdrop-blur-xl dark:border-white/[0.07] dark:bg-gray-900/90 dark:shadow-black/40 dark:ring-white/[0.04]`}>
      <button
        onClick={() => update({ open: !open })}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-4 py-2.5 text-left"
      >
        <span className="text-xs font-bold uppercase tracking-wide text-gray-700 dark:text-gray-200">{t(ev ? "planner.titleEv" : "planner.title")}</span>
        <svg className={`h-3.5 w-3.5 text-gray-500 transition-transform dark:text-gray-400 ${open ? "rotate-180" : ""}`} fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
        </svg>
      </button>
      {open && (
        <div className="border-t border-black/[0.05] dark:border-white/[0.06]">
          {/* Vehicle + trip controls */}
          <div className="px-4 py-2.5">
            {profileDefault && (
              <p className="mb-2 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                {ev
                  ? t("planner.exampleValuesEv").replace("{battery}", String(DEFAULT_EV.batteryKwh)).replace("{cons}", String(DEFAULT_EV.consumptionKwh100))
                  : t("planner.exampleValues").replace("{tank}", String(DEFAULT_VEHICLE.tankL)).replace("{cons}", String(DEFAULT_VEHICLE.consumptionL100))}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                {t(ev ? "planner.battery" : "planner.tank")}
                <input
                  type="number"
                  inputMode="decimal"
                  min={range.capacity[0]}
                  max={range.capacity[1]}
                  value={tankDraft}
                  aria-invalid={invalid.capacity || undefined}
                  aria-describedby={invalid.capacity ? capacityErrorId : undefined}
                  onChange={(e) => setTankDraft(e.target.value)}
                  onBlur={(e) => commitField("capacity", e.target.value)}
                  onKeyDown={blurOnEnter}
                  className={`mt-1 w-full ${FIELD_CLASS}`}
                />
                {invalid.capacity && (
                  <span id={capacityErrorId} className="mt-1 block text-[11px] font-medium text-red-600 dark:text-red-400">
                    {rangeText(ev ? "planner.invalidBattery" : "planner.invalidTank", range.capacity)}
                  </span>
                )}
              </label>
              <label className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                {t(ev ? "planner.consumptionEv" : "planner.consumption")}
                <input
                  type="number"
                  inputMode="decimal"
                  min={range.consumption[0]}
                  max={range.consumption[1]}
                  step={0.1}
                  value={consDraft}
                  aria-invalid={invalid.consumption || undefined}
                  aria-describedby={invalid.consumption ? consumptionErrorId : undefined}
                  onChange={(e) => setConsDraft(e.target.value)}
                  onBlur={(e) => commitField("consumption", e.target.value)}
                  onKeyDown={blurOnEnter}
                  className={`mt-1 w-full ${FIELD_CLASS}`}
                />
                {invalid.consumption && (
                  <span id={consumptionErrorId} className="mt-1 block text-[11px] font-medium text-red-600 dark:text-red-400">
                    {rangeText("planner.invalidConsumption", range.consumption)}
                  </span>
                )}
              </label>
            </div>
            {ev && (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                  {t("planner.maxChargeKw")}
                  <input
                    type="number"
                    inputMode="decimal"
                    min={10}
                    max={500}
                    value={maxKwDraft}
                    onChange={(e) => setMaxKwDraft(e.target.value)}
                    onBlur={(e) => commitMaxKw(e.target.value)}
                    onKeyDown={blurOnEnter}
                    className={`mt-1 w-full ${FIELD_CLASS}`}
                  />
                </label>
                <label className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                  {t("planner.minChargerKw")}
                  <select
                    value={minChargerKw}
                    onChange={(e) => update({ minChargerKw: Number(e.target.value) })}
                    className={`mt-1 w-full ${FIELD_CLASS}`}
                  >
                    {MIN_CHARGER_KW_OPTIONS.map((kw) => (
                      <option key={kw} value={kw}>{kw === 0 ? t("planner.anyPower") : `≥ ${kw} kW`}</option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            <PctSlider label={t(ev ? "planner.startEv" : "planner.start")} value={startPct} min={1} onChange={(v) => update({ startPct: v })} />
            <PctSlider label={t(ev ? "planner.arrivalEv" : "planner.arrival")} value={arrival} min={0} max={maxChargePct} onChange={(v) => update({ arrivalPct: v })} />
            <PctSlider label={t("planner.reserve")} value={reservePct} min={0} max={50} onChange={(v) => update(ev ? { evReservePct: v } : { reservePct: v })} />
            {usesMoney && <label className="mt-2.5 flex items-center justify-between text-[11px] font-medium text-gray-500 dark:text-gray-400">
              {t("planner.timeValue").replace("{cur}", symbol)}
              <input
                type="number"
                inputMode="decimal"
                min={0}
                value={timeDraft ?? String(timeValue)}
                disabled={ratesMissing}
                onChange={(e) => setTimeDraft(e.target.value)}
                onBlur={(e) => commitTimeValue(e.target.value)}
                onKeyDown={blurOnEnter}
                className={`w-16 text-right disabled:opacity-50 ${FIELD_CLASS}`}
              />
            </label>}
            {showReset && (
              <div className="mt-2.5 flex justify-end">
                <button
                  type="button"
                  onClick={resetAll}
                  className="rounded-md px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-white/[0.06]"
                >
                  {t("planner.reset")}
                </button>
              </div>
            )}
          </div>

          {/* Result */}
          <div role="status" aria-live="polite" className="border-t border-black/[0.05] dark:border-white/[0.06]">
            {profileDefault && plan && (
              <p className="px-4 pt-2 text-[11px] font-semibold text-amber-700 dark:text-amber-300">{t("planner.exampleVerdict")}</p>
            )}
            {!ev && routeKm > 0 && avgFuelPrice != null && (
              <p className="px-4 pt-2 text-[11px] font-medium text-gray-500 dark:text-gray-400">
                {t("planner.tripFuel")
                  .replace("{l}", ((routeKm * consumption) / 100).toFixed(1))
                  .replace("{cost}", money(((routeKm * consumption) / 100) * avgFuelPrice))}
              </p>
            )}
            {ev && routeKm > 0 && (
              <p className="px-4 pt-2 text-[11px] font-medium text-gray-500 dark:text-gray-400">
                {t("planner.tripEnergy").replace("{kwh}", kwh((routeKm * consumption) / 100))}
              </p>
            )}
            {ratesMissing ? (
              <p className="px-4 py-3 text-center text-xs font-medium text-amber-700 dark:text-amber-300">{t("planner.noRates")}</p>
            ) : detoursPending ? (
              <p className="px-4 py-3 text-center text-xs font-medium text-gray-500 dark:text-gray-400">{t("planner.calculating")}</p>
            ) : plan?.status === "no-stop-needed" ? (
              <p className="px-4 py-3 text-center text-xs font-medium text-emerald-700 dark:text-emerald-300">
                {t("planner.noStop").replace("{pct}", String(Math.round(plan.endPct)))}
              </p>
            ) : plan?.status === "infeasible" ? (
              <p className="px-4 py-3 text-center text-xs font-medium text-amber-700 dark:text-amber-300">{infeasibleText(plan)}</p>
            ) : plan?.status === "ok" ? (
              <>
                {plan.stops.map((stop, i) => {
                  const f = byId.get(stop.id);
                  if (!f) return null;
                  const active = stop.id === selectedStationId;
                  return (
                    <button
                      key={stop.id}
                      aria-pressed={active}
                      onClick={() => (active ? onStopToggleOff() : onStopSelect(f.geometry.coordinates, stop.id))}
                      className={`flex w-full items-center gap-2.5 border-b border-black/[0.04] px-4 py-2 text-left transition-colors dark:border-white/[0.05] ${
                        active ? "bg-blue-100/80 dark:bg-blue-500/20" : "hover:bg-gray-100/70 dark:hover:bg-white/[0.04]"
                      }`}
                    >
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-[10px] font-bold text-white">{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-gray-800 dark:text-gray-100">{f.properties.brand ?? f.properties.name}</p>
                        <p className="truncate text-[11px] text-gray-500 dark:text-gray-400">
                          {t("route.distance")} {Math.round(stop.km)} · {Math.round(stop.arrivePct)}% → {Math.round(stop.departPct)}% · +{Math.round(stop.detourMin)} {t("route.duration")}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        {ev ? (
                          <>
                            <p className="text-xs font-bold tabular-nums text-gray-900 dark:text-gray-50">
                              {evPriced && (f.properties.price ?? 0) > 0 ? `${money(stop.cost)} · ` : ""}+{kwh(stop.litres)}
                            </p>
                            <p className="text-[10px] tabular-nums text-gray-500 dark:text-gray-400">
                              {minutes(stop.chargeMin)} · {f.properties.powerKw != null ? `${f.properties.powerKw} kW` : t("popup.powerUnknown")}
                            </p>
                          </>
                        ) : (
                          <>
                            <p className="text-xs font-bold tabular-nums text-gray-900 dark:text-gray-50">{money(stop.cost)}</p>
                            <p className="text-[10px] tabular-nums text-gray-500 dark:text-gray-400">
                              {stop.litres.toFixed(1)} L · {formatPrice(f.properties.price ?? 0)} {symbol}/L
                            </p>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })}
                <div className="flex items-center justify-between px-4 py-2 text-[11px]">
                  <span className="font-medium text-gray-500 dark:text-gray-400">
                    {t(ev ? "planner.energyTotal" : "planner.paidAtStops")} · {t("planner.atDestination")} {Math.round(plan.endPct)}%
                  </span>
                  <span className="font-bold tabular-nums text-gray-900 dark:text-gray-50">
                    {ev
                      ? `${kwh(plan.stops.reduce((sum, s) => sum + s.litres, 0))} · ${minutes(plan.totalChargeMin)}` +
                        // An unpriced stop is costed at an estimate, so no total is shown then.
                        (evPriced && plan.stops.every((s) => (byId.get(s.id)?.properties.price ?? 0) > 0)
                          ? ` · ${money(plan.totalFuelCost)}`
                          : "")
                      : money(plan.totalFuelCost)}
                  </span>
                </div>
                <FuelGauge plan={plan} routeKm={routeKm} reservePct={reservePct} />
                {plan.dipsBelowReserve && (
                  <p className="px-4 pb-2 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    {t("planner.dipsReserve").replace("{pct}", String(reservePct))}
                  </p>
                )}
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

function PctSlider({ label, value, min, max = 100, onChange }: { label: string; value: number; min: number; max?: number; onChange: (v: number) => void }) {
  return (
    <>
      <div className="mt-2.5 flex items-center justify-between">
        <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400">{label}</span>
        <span className="text-[11px] font-semibold text-gray-700 dark:text-gray-200">{value}%</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        aria-label={label}
        aria-valuetext={`${value}%`}
        onChange={(e) => onChange(parseInt(e.target.value))}
        className="mt-1.5 h-1.5 w-full cursor-pointer touch-none rounded-full bg-gray-200 accent-emerald-500 dark:bg-white/10"
      />
    </>
  );
}

/** Fuel level along the route: drops while driving, jumps at each stop. */
function FuelGauge({ plan, routeKm, reservePct }: { plan: PlanResult; routeKm: number; reservePct: number }) {
  const W = 300;
  const H = 48;
  const x = (km: number) => (routeKm > 0 ? (km / routeKm) * W : 0);
  const y = (pct: number) => H - (Math.max(0, Math.min(100, pct)) / 100) * H;
  const points = plan.profile.map((p) => `${x(p.km).toFixed(1)},${y(p.pct).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-12 w-full px-4 pb-2" preserveAspectRatio="none" aria-hidden="true">
      <line x1={0} x2={W} y1={y(reservePct)} y2={y(reservePct)} className="stroke-red-400/70" strokeWidth={1} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
      <polyline points={points} fill="none" className="stroke-emerald-500" strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Saves `next` when it passes `schema`; false means the input was rejected. */
function commitProfile<T>(schema: { safeParse: (v: unknown) => { success: boolean } }, next: T, save: (p: T) => void): boolean {
  if (!schema.safeParse(next).success) return false;
  save(next);
  return true;
}
