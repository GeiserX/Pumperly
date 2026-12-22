import { BaseScraper, type FetchResult, type RawFuelPrice, type RawStation } from "./base";
import type { FuelType } from "../types/station";

// ---------------------------------------------------------------------------
// United Kingdom — CMA Open Data Scheme
// ---------------------------------------------------------------------------
// One JSON endpoint per retailer. All follow the same schema:
// { last_updated, stations: [{ site_id, brand, address, postcode, location, prices }] }
// Prices in pence per litre. Open Government Licence v3.0.
//
// The statutory Fuel Finder service replaced this voluntary scheme in February
// 2026, and retailers are switching their old feeds off. Dropped on 2026-12-22:
// - Tesco and Rontec still answer, but with prices from April and May 2026.
// - BP and MFG answer 403; Sainsbury's refuses the connection.
// - Ascona and Karan serve an invalid TLS certificate.
// Fuel Finder needs a GOV.UK One Login registration and refuses other clients:
// https://www.gov.uk/guidance/access-the-latest-fuel-prices-and-forecourt-data-via-api-or-email
// ---------------------------------------------------------------------------

const RETAILER_URLS: ReadonlyArray<{ name: string; url: string }> = [
  { name: "Asda", url: "https://storelocator.asda.com/fuel_prices_data.json" },
  { name: "Esso", url: "https://fuelprices.esso.co.uk/latestdata.json" },
  { name: "Morrisons", url: "https://www.morrisons.com/fuel-prices/fuel.json" },
  { name: "SGN", url: "https://www.sgnretail.uk/files/data/SGN_daily_fuel_prices.json" },
  { name: "JET", url: "https://jetlocal.co.uk/fuel_prices_data.json" },
  { name: "Moto", url: "https://moto-way.com/fuel-price/fuel_prices.json" },
];

const FUEL_TYPE_MAP: ReadonlyMap<string, FuelType> = new Map([
  ["E10", "E10"],
  ["E5", "E5"],
  ["B7", "B7"],
  ["SDV", "B7_PREMIUM"],
]);

interface CMAStation {
  site_id: string;
  brand: string;
  address: string;
  postcode: string;
  location: {
    latitude: number | string;
    longitude: number | string;
  };
  prices: Record<string, number>;
}

interface CMAResponse {
  last_updated: string;
  stations: CMAStation[];
}

const london = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", dateStyle: "short", timeStyle: "medium", hourCycle: "h23",
});

function retailerTime(value: unknown): Date | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;
  // ISO dates without a time and UK dates both mean London midnight.
  const dayOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dayOnly) return retailerTime(`${dayOnly[3]}/${dayOnly[2]}/${dayOnly[1]}`);
  // Some retailers send an explicit offset instead.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) {
    const day = raw.slice(0, 10);
    const midnight = new Date(day);
    if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(day)) return null;
    const date = new Date(raw);
    return Number.isFinite(date.getTime()) ? date : null;
  }

  const local = raw.length === 10 ? raw + " 00:00:00" : raw;
  const match = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(local);
  if (!match) return null;
  const [, day, month, year, hour, minute, second] = match.map(Number);
  const wallTime = Date.UTC(year, month - 1, day, hour, minute, second);
  // Round-trip both UK offsets. Reject impossible dates and the spring
  // gap, and prefer the earlier instant during the repeated autumn hour.
  for (const offset of [3_600_000, 0]) {
    const candidate = new Date(wallTime - offset);
    if (london.format(candidate).replace(/\D/g, "") === local.replace(/\D/g, "")) return candidate;
  }
  return null;
}

export class UKScraper extends BaseScraper {
  readonly country = "GB";
  readonly source = "cma";

  async fetch(): Promise<FetchResult> {
    const answeredPartitions: string[] = [];
    const stationMap = new Map<string, RawStation>();
    const prices: RawFuelPrice[] = [];
    let totalFetched = 0;

    for (const retailer of RETAILER_URLS) {
      try {
        const res = await fetch(retailer.url, {
          headers: { Accept: "application/json", "User-Agent": "Pumperly/1.0" },
          signal: AbortSignal.timeout(30_000),
        });

        if (!res.ok) {
          console.warn(`[${this.source}] ${retailer.name}: HTTP ${res.status}`);
          continue;
        }

        const data: CMAResponse = await res.json();
        if (!data.stations?.length) {
          console.warn(`[${this.source}] ${retailer.name}: no stations`);
          continue;
        }

        const timestamp = retailerTime(data.last_updated);
        const reportedAt = timestamp ? new Date(Math.min(timestamp.getTime(), Date.now())) : undefined;
        if (!reportedAt) {
          console.warn(`[${this.source}] ${retailer.name}: invalid last_updated, using scrape time`);
        }
        const before = prices.length;
        for (const s of data.stations) {
          const lat = typeof s.location.latitude === "string"
            ? parseFloat(s.location.latitude)
            : s.location.latitude;
          const lon = typeof s.location.longitude === "string"
            ? parseFloat(s.location.longitude)
            : s.location.longitude;

          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          // UK bounding box (including Channel Islands, Gibraltar excluded)
          if (lat < 49 || lat > 61 || lon < -11 || lon > 2.5) continue;

          const externalId = s.site_id;

          if (!stationMap.has(externalId)) {
            stationMap.set(externalId, {
              externalId,
              name: `${s.brand?.trim() || retailer.name} ${s.address?.trim() || ""}`.trim(),
              brand: s.brand?.trim() || retailer.name,
              address: s.address?.trim() || "",
              city: "",
              province: null,
              latitude: lat,
              longitude: lon,
              stationType: "fuel",
            });
          }

          for (const [fuelCode, pence] of Object.entries(s.prices)) {
            const fuelType = FUEL_TYPE_MAP.get(fuelCode);
            if (!fuelType) continue;
            // Sentinel values: skip prices >= 900 or <= 1 (pence)
            if (pence >= 900 || pence <= 1) continue;
            prices.push({
              stationExternalId: externalId,
              fuelType,
              price: pence / 100, // convert pence to pounds per litre
              currency: "GBP",
              reportedAt,
              partition: retailer.name,
            });
          }
        }

        if (prices.length > before) answeredPartitions.push(retailer.name);
        totalFetched += data.stations.length;
        console.log(`[${this.source}] ${retailer.name}: ${data.stations.length} stations`);
      } catch (err) {
        console.warn(`[${this.source}] ${retailer.name}: error —`, err instanceof Error ? err.message : err);
      }
    }

    console.log(`[${this.source}] Total fetched: ${totalFetched}, unique: ${stationMap.size}`);
    return {
      // Never the whole country: the retailers dropped above keep their last
      // rows, and a complete listing would delete them.
      complete: false,
      answeredPartitions, stations: Array.from(stationMap.values()), prices,
    };
  }
}
