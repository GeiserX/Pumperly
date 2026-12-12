import { BaseScraper, type FetchResult, type RawFuelPrice, type RawStation } from "./base";
import type { FuelType } from "../types/station";

// ---------------------------------------------------------------------------
// United Kingdom — CMA Open Data Scheme
// ---------------------------------------------------------------------------
// 13 separate JSON endpoints, one per retailer. All follow the same schema:
// { last_updated, stations: [{ site_id, brand, address, postcode, location, prices }] }
// Prices in pence per litre. Open Government Licence v3.0.
// Shell provides HTML (not JSON) — excluded.
// ---------------------------------------------------------------------------

const RETAILER_URLS: ReadonlyArray<{ name: string; url: string }> = [
  { name: "Asda", url: "https://storelocator.asda.com/fuel_prices_data.json" },
  { name: "BP", url: "https://www.bp.com/en_gb/united-kingdom/home/fuelprices/fuel_prices_data.json" },
  { name: "Esso", url: "https://fuelprices.esso.co.uk/latestdata.json" },
  { name: "Tesco", url: "https://www.tesco.com/fuel_prices/fuel_prices_data.json" },
  { name: "Morrisons", url: "https://www.morrisons.com/fuel-prices/fuel.json" },
  { name: "Sainsburys", url: "https://api.sainsburys.co.uk/v1/exports/latest/fuel_prices_data.json" },
  { name: "MFG", url: "https://fuel.motorfuelgroup.com/fuel_prices_data.json" },
  { name: "SGN", url: "https://www.sgnretail.uk/files/data/SGN_daily_fuel_prices.json" },
  { name: "JET", url: "https://jetlocal.co.uk/fuel_prices_data.json" },
  { name: "Moto", url: "https://moto-way.com/fuel-price/fuel_prices.json" },
  { name: "Rontec", url: "https://www.rontec-servicestations.co.uk/fuel-prices/data/fuel_prices_data.json" },
  { name: "Ascona", url: "https://fuelprices.asconagroup.co.uk/newfuel.json" },
  { name: "Karan", url: "https://devapi.krlpos.com/integration/live_price/krl" },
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
      complete: answeredPartitions.length === RETAILER_URLS.length,
      answeredPartitions, stations: Array.from(stationMap.values()), prices,
    };
  }
}
