import type { StationGeoJSON } from "@/types/station";

const EARTH_RADIUS_KM = 6371;

/** Great-circle distance in km between two [lng, lat] points (haversine). */
export function distanceKm(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface NearbyStation {
  station: StationGeoJSON;
  distanceKm: number;
  comparable: boolean;
}

/** A single currency for averages and differences, ignoring unpriced chargers. */
export function priceCurrency(features: StationGeoJSON[]) {
  const code = features.find((f) => f.properties.price != null)?.properties.currency;
  return features.every((f) => f.properties.price == null || f.properties.currency === code) ? code : undefined;
}

/** Rank known EUR prices first. With fewer than two, prefer a shared
 * currency if available. Never compare unmatched native amounts. */
export function priceRanking(features: StationGeoJSON[], displayCurrency: string) {
  const common = priceCurrency(features);
  const eurCount = features.filter(({ properties: p }) => p.price != null && p.priceEur != null).length;
  const useEur = eurCount >= 2 || (eurCount === 1 && common == null);
  const value = ({ properties: p }: StationGeoJSON) => {
    if (p.price == null) return Infinity;
    if (useEur) return p.priceEur ?? Infinity;
    return p.currency === (common ?? displayCurrency) ? p.price : Infinity;
  };
  return { value, comparable: eurCount >= 2 || common != null };
}

export function cheapestNearby(
  features: StationGeoJSON[],
  from: [number, number],
  n = 3,
  displayCurrency = "EUR",
  rates?: Record<string, number>,
): NearbyStation[] {
  // Normalize the displayed price with the browser snapshot, even for
  // stations already in the selected currency. Keep server EUR as fallback.
  const priced = features.flatMap((station) => {
    const { price, currency } = station.properties;
    if (price == null) return [];
    const rate = rates && (currency === "EUR" ? 1 : rates[currency]);
    if (rate == null || !Number.isFinite(rate) || rate <= 0) return [station];
    return [{ ...station, properties: { ...station.properties, priceEur: price / rate } }];
  });
  // With a browser snapshot, show only normalized rows if available.
  // Without it, keep unmatched prices visible behind the ranked rows.
  const candidates = rates && priced.some((f) => f.properties.priceEur != null)
    ? priced.filter((f) => f.properties.priceEur != null)
    : priced;
  const { value, comparable } = priceRanking(candidates, displayCurrency);
  return candidates
    .map((station) => ({ station, distanceKm: distanceKm(from, station.geometry.coordinates), comparable }))
    .sort((a, b) => value(a.station) - value(b.station) || a.distanceKm - b.distanceKm)
    .slice(0, n);
}

/** A screen rectangle in px, as getBoundingClientRect gives it. */
export interface ScreenBox {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * fitBounds padding that keeps every fitted point clear of the cards drawn
 * over the map, plus `margin` px for the marker radius.
 *
 * Each card blocks one edge strip of the map: the one that costs the least
 * share of the map. A card across a phone's full width blocks the top or the
 * bottom; a narrow card in a corner of a wide screen blocks that side.
 */
export function paddingClearOf(map: ScreenBox, overlays: ScreenBox[], margin: number): ScreenBox {
  const width = map.right - map.left;
  const height = map.bottom - map.top;
  const pad: ScreenBox = { top: 0, right: 0, bottom: 0, left: 0 };
  if (width <= 0 || height <= 0) return { top: margin, right: margin, bottom: margin, left: margin };
  for (const o of overlays) {
    const top = Math.max(o.top, map.top);
    const bottom = Math.min(o.bottom, map.bottom);
    const left = Math.max(o.left, map.left);
    const right = Math.min(o.right, map.right);
    if (bottom <= top || right <= left) continue;
    const strips: [keyof ScreenBox, number, number][] = [
      ["top", bottom - map.top, height],
      ["bottom", map.bottom - top, height],
      ["left", right - map.left, width],
      ["right", map.right - left, width],
    ];
    const [side, size] = strips.reduce((best, s) => (s[1] / s[2] < best[1] / best[2] ? s : best));
    pad[side] = Math.max(pad[side], size);
  }
  return {
    top: pad.top + margin,
    right: pad.right + margin,
    bottom: pad.bottom + margin,
    left: pad.left + margin,
  };
}
