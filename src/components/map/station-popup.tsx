"use client";

import { useEffect, useRef, useState } from "react";
import { Popup } from "react-map-gl/maplibre";
import type { MapLibreEvent, Popup as MapLibrePopup } from "maplibre-gl";
import type { SessionFeeRule, StationGeoJSON } from "@/types/station";
import { FUEL_TYPE_MAP, fuelUnit } from "@/types/fuel";
import { useI18n } from "@/lib/i18n";
import { useCurrency, CURRENCIES } from "@/lib/currency";
import { shareOrCopy, copyToClipboard } from "@/lib/share";
import { buildStationQuery } from "@/lib/share-url";
import { formatDistance } from "@/lib/format";
import { overlayRects, panToFit } from "@/lib/popup-fit";

interface StationPopupProps {
  station: StationGeoJSON;
  /** How far the station is from the user, when their position is known. */
  distanceKm?: number | null;
  onClose: () => void;
}

function timeAgo(iso: string, t: (key: string) => string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return t("popup.updatedNow");
  if (mins < 60) return `${t("popup.updated")} ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${t("popup.updated")} ${hours}h`;
  const days = Math.floor(hours / 24);
  return `${t("popup.updated")} ${days}d`;
}

/** "06:00–22:00, Mon–Fri" for a session fee that only applies sometimes. */
function feeRuleText(rule: SessionFeeRule, locale: string, t: (key: string) => string): string {
  const parts: string[] = [];
  if (rule.from || rule.to) parts.push(`${rule.from ?? "00:00"}–${rule.to ?? "24:00"}`);
  if (rule.days?.length) {
    // 2024-01-01 was a Monday, so day n of that week is ISO weekday n.
    const fmt = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
    const name = (d: number) => fmt.format(new Date(Date.UTC(2024, 0, d)));
    const d = rule.days;
    const run = d.length > 2 && d.every((v, i) => i === 0 || v === d[i - 1] + 1);
    parts.push(run ? `${name(d[0])}–${name(d[d.length - 1])}` : d.map(name).join(", "));
  }
  if (rule.other) parts.push(t("popup.feeConditions"));
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

function symbolFor(code: string): string {
  return CURRENCIES.find((c) => c.code === code)?.symbol ?? code;
}

export function StationPopup({ station, distanceKm, onClose }: StationPopupProps) {
  const { t, locale } = useI18n();
  const { decimals: userDecimals, rateInfo } = useCurrency();
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const popupRef = useRef<MapLibrePopup>(null);
  const { properties, geometry } = station;

  // Keep the card clear of the cards over the map (search box, price legend,
  // route sheet) and of the map's edges. Fit once it opens, or once the map
  // stops when it opens mid-flight (a list pick flies to the station), and
  // again after any later move the app makes (the station-leg re-centre). A
  // move the person made (originalEvent) or our own pan is left alone.
  useEffect(() => {
    const popup = popupRef.current;
    const map = popup?._map;
    if (!popup || !map) return;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // A move that started since (the station-leg re-centre right after a
        // cut-short fly) would be cancelled by a pan; its own moveend refits.
        if (map.isMoving()) return;
        const container = map.getContainer();
        const box = popup.getElement().getBoundingClientRect();
        const view = container.getBoundingClientRect();
        // The map went elsewhere with the card still open (a cluster or
        // country tap, a place search): don't drag it back to the station.
        if (box.right <= view.left || box.left >= view.right || box.bottom <= view.top || box.top >= view.bottom) return;
        const [dx, dy] = panToFit(box, view, overlayRects(container.parentElement ?? container));
        if (dx !== 0 || dy !== 0) map.panBy([-dx, -dy], { duration: 300 }, { popupFit: true });
      });
    };
    const onMoveEnd = (e: MapLibreEvent<unknown> & { popupFit?: boolean }) => {
      if (!e.originalEvent && !e.popupFit) fit();
    };
    if (!map.isMoving()) fit();
    map.on("moveend", onMoveEnd);
    // A late conversion can grow the bottom-anchored card without changing its id.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(popup.getElement());
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      map.off("moveend", onMoveEnd);
    };
  }, [properties.id]);
  // `properties.fuelType` is a raw string: a known code is named in the
  // interface language, an unknown one is shown as it came.
  const fuelName = FUEL_TYPE_MAP.has(properties.fuelType as Parameters<typeof FUEL_TYPE_MAP.has>[0])
    ? t(`fuel.${properties.fuelType}`)
    : properties.fuelType;

  const isConverted = properties.originalCurrency != null;
  const conversionNote = isConverted ? rateInfo(properties.originalCurrency!) : null;

  // Derive display symbol & decimals from station's actual currency (post-conversion or native)
  const stationCurrency = CURRENCIES.find((c) => c.code === properties.currency);
  const displaySymbol = stationCurrency?.symbol ?? properties.currency;
  const displayDecimals = isConverted ? userDecimals : (stationCurrency?.decimals ?? 3);

  const isEV = properties.fuelType === "EV";
  const unit = fuelUnit(properties.fuelType);
  // Fees stay in the tariff's own currency: they are not converted.
  const feeSymbol = symbolFor(properties.originalCurrency ?? properties.currency);
  const fees = properties.evFees;
  const feeParts = [
    fees?.perMinute != null &&
      // Under a cent a minute would round to +0.00, so show it per hour.
      (fees.perMinute < 0.01
        ? `+${(fees.perMinute * 60).toFixed(2)} ${feeSymbol}/h`
        : `+${fees.perMinute.toFixed(2)} ${feeSymbol}/min`) +
        (fees.afterMin ? ` ${t("popup.feeAfter").replace("{n}", String(fees.afterMin))}` : ""),
    // A fee that varies lists every option; the single number is the highest.
    ...(fees?.sessionFeeRules ?? (fees?.sessionFee != null ? [{ fee: fees.sessionFee }] : [])).map(
      (rule) => `+${rule.fee.toFixed(2)} ${feeSymbol} ${t("popup.perSession")}${feeRuleText(rule, locale, t)}`,
    ),
  ].filter(Boolean);

  const lat = geometry.coordinates[1];
  const lng = geometry.coordinates[0];

  // Absolute deep-link to this station (?station=CC:extId&lat&lng&fuel on the
  // current locale path) — shared and copied by the action buttons below. The
  // fuel is the layer this popup was opened from; without it an EV charger
  // link would open on the default fuel and never load the charger (#129).
  function shareUrl(): string {
    const sp = buildStationQuery({
      country: properties.country ?? "",
      externalId: properties.externalId ?? "",
      lat,
      lng,
      fuel: properties.fuelType,
    });
    return `${window.location.origin}${window.location.pathname}?${sp}`;
  }

  async function handleShare() {
    // Share only { title, url }: a `text` field gets prepended to the URL by
    // many native share targets, cluttering the shared link.
    const outcome = await shareOrCopy({ title: properties.brand ?? "Pumperly", url: shareUrl() });
    if (outcome === "copied") {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
    // "shared" needs no UI; "dismissed"/"failed" are swallowed silently.
  }

  async function handleCopyLink() {
    if (await copyToClipboard(shareUrl())) {
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    }
  }

  return (
    <Popup
      ref={popupRef}
      longitude={geometry.coordinates[0]}
      latitude={geometry.coordinates[1]}
      anchor="bottom"
      onClose={onClose}
      closeOnClick={false}
      className="station-popup"
      maxWidth="280px"
    >
      <div className="px-3 pt-2.5 pb-2">
        {/* Brand */}
        {properties.brand && (
          <p className="text-[13px] font-bold text-gray-900 leading-tight dark:text-gray-100">
            {properties.brand}
          </p>
        )}

        {/* Address + city */}
        <p className="mt-0.5 text-[11px] text-gray-500 leading-snug dark:text-gray-400">
          {properties.address}
        </p>
        <p className="text-[11px] text-gray-500 dark:text-gray-400">
          {properties.city}
          {distanceKm != null && (
            <>
              {" · "}
              <span className="font-medium text-gray-700 dark:text-gray-200">{formatDistance(distanceKm)}</span>
            </>
          )}
        </p>

        {/* Price block */}
        {properties.price != null ? (
          <div className="mt-2 rounded-lg bg-gray-50 px-3 py-2 dark:bg-gray-800">
            <div className="flex items-baseline gap-1">
              {isConverted && (
                <span className="text-[15px] font-medium text-gray-500 dark:text-gray-400">≈</span>
              )}
              <span className="text-[22px] font-bold tabular-nums leading-none text-gray-900 dark:text-gray-100">
                {properties.price.toFixed(displayDecimals)}
              </span>
              <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                {displaySymbol}{unit}
              </span>
            </div>
            <p className="mt-1 text-[10px] text-gray-500 dark:text-gray-400">
              {fuelName}
              {isEV && properties.powerKw != null && <span> · {properties.powerKw} kW</span>}
              {properties.reportedAt && (
                <span className="ml-1.5 text-gray-600 dark:text-gray-400">
                  · {timeAgo(properties.reportedAt, t)}
                </span>
              )}
            </p>
            {feeParts.length > 0 && (
              <p className="mt-1 text-[10px] text-gray-500 dark:text-gray-400">{feeParts.join(" · ")}</p>
            )}
            {/* Conversion info */}
            {isConverted && properties.originalPrice != null && (
              <p className="mt-1.5 border-t border-gray-200/60 pt-1.5 text-[9px] leading-tight text-gray-500 dark:border-gray-700 dark:text-gray-300">
                {properties.originalPrice.toFixed(CURRENCIES.find((c) => c.code === properties.originalCurrency)?.decimals ?? 3)} {symbolFor(properties.originalCurrency!)}{unit}
                {conversionNote && (
                  <span className="ml-1">· {conversionNote}</span>
                )}
              </p>
            )}
          </div>
        ) : properties.fuelType === "EV" ? (
          // An unpriced charger: its power is what tells it apart.
          <div className="mt-2 rounded-lg bg-gray-50 px-3 py-2 dark:bg-gray-800">
            {properties.powerKw != null ? (
              <div className="flex items-baseline gap-1">
                <span className="text-[22px] font-bold tabular-nums leading-none text-gray-900 dark:text-gray-100">
                  {properties.powerKw}
                </span>
                <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400">kW</span>
              </div>
            ) : (
              <p className="text-[13px] font-semibold text-gray-700 dark:text-gray-200">{t("popup.powerUnknown")}</p>
            )}
            <p className="mt-1 text-[10px] text-gray-500 dark:text-gray-400">
              {/* Chargers the feeds list but no feed prices: say so, so a blank price doesn't read as a bug. */}
              {t("popup.maxPower")} · {t("popup.priceNotPublished")}
            </p>
          </div>
        ) : (
          <div className="mt-2 rounded-lg bg-gray-50 px-3 py-2.5 text-center dark:bg-gray-800">
            <span className="text-[11px] text-gray-500 dark:text-gray-400">
              {t("popup.noPrice")} {fuelName}
            </span>
          </div>
        )}

        {/* Action row — primary Navigate keeps its label; the two secondary
            actions are icon-only (label moved to aria-label/title) so nothing
            wraps or clips inside the 280px popup across locales. */}
        <div className="mt-2 flex items-stretch gap-1.5">
          {/* Navigate — Google Maps directions; prefer address for better routing */}
          <a
            href={`https://www.google.com/maps/dir/?api=1&destination=${
              properties.address
                ? encodeURIComponent(`${properties.address}, ${properties.city}`)
                : `${lat},${lng}`
            }`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-2 py-2 text-[11px] font-medium text-white transition-colors hover:bg-blue-700"
          >
            <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 12 3.269 3.125A59.769 59.769 0 0 1 21.485 12 59.768 59.768 0 0 1 3.27 20.875L5.999 12Zm0 0h7.5" />
            </svg>
            {t("popup.navigate")}
          </a>

          {/* Show on map — Google Maps pin (search), not directions */}
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("popup.showOnMap")}
            title={t("popup.showOnMap")}
            className="flex shrink-0 items-center justify-center rounded-lg bg-gray-100 px-3 py-2 text-gray-700 transition-colors hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 10.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1 1 15 0Z" />
            </svg>
          </a>

          {/* Copy link — copies the station deep-link directly to the clipboard
              (no share sheet); icon swaps to a checkmark on success. */}
          <button
            type="button"
            onClick={handleCopyLink}
            aria-label={linkCopied ? t("popup.copied") : t("popup.copyLink")}
            title={linkCopied ? t("popup.copied") : t("popup.copyLink")}
            className="flex shrink-0 items-center justify-center rounded-lg bg-gray-100 px-3 py-2 text-gray-700 transition-colors hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
          >
            {linkCopied ? (
              <svg className="h-4 w-4 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
              </svg>
            ) : (
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15.666 3.888A2.25 2.25 0 0 0 13.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 0 1-.75.75H9a.75.75 0 0 1-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 0 1-2.25 2.25H6.75A2.25 2.25 0 0 1 4.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 0 1 1.927-.184" />
              </svg>
            )}
          </button>

          {/* Share — Web Share API with clipboard fallback; copied state swaps
              the icon to a checkmark and is announced via aria-label/title. */}
          <button
            type="button"
            onClick={handleShare}
            aria-label={copied ? t("popup.copied") : t("popup.share")}
            title={copied ? t("popup.copied") : t("popup.share")}
            className="flex shrink-0 items-center justify-center rounded-lg bg-gray-100 px-3 py-2 text-gray-700 transition-colors hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
          >
            {copied ? (
              <svg className="h-4 w-4 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
              </svg>
            ) : (
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 1 0 0 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186 9.566-5.314m-9.566 7.5 9.566 5.314m0 0a2.25 2.25 0 1 0 3.935 2.186 2.25 2.25 0 0 0-3.935-2.186Zm0-12.814a2.25 2.25 0 1 0 3.933-2.185 2.25 2.25 0 0 0-3.933 2.185Z" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </Popup>
  );
}
