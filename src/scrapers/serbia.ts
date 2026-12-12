import { BaseScraper, type FetchResult, type RawFuelPrice, type RawStation } from "./base";
import type { FuelType } from "../types/station";

// ---------------------------------------------------------------------------
// Serbia — NIS Gazprom station map + national prices from CenaGoriva.com
// ---------------------------------------------------------------------------
// Station data: nisgazprom.rs/benzinske-stanice/mapa/ embeds all NIS/Gazprom
// Petrol stations inline as `var bs = { items: "[...]" }` with lat/lon, address,
// and fuel availability (Goriva array). ~327 stations as of Mar 2026.
//
// Price data: NIS does not publish its pump prices. The Ministry of Internal
// and Foreign Trade (must.gov.rs) sets a maximum retail price for Evro dizel
// and BMB 95 every Friday, and the chains sell at that maximum. CenaGoriva.com
// publishes it as free JSON (no key) at /api/prices. We apply these two prices
// to every NIS/Gazprom station that sells the fuel. The same API's BMB 100
// (cheapest chain) and TNG (national average) are not NIS prices, so they are
// not used.
//
// History: until 1 Dec 2026 prices came from HTML pages on cenagoriva.rs.
// That domain expired on 1 Dec 2026 and stopped resolving, which froze RS.
//
// NOTE: Only NIS Petrol / Gazprom Petrol stations have per-station locations.
// BMB 100, TNG and premium fuels have no published NIS price and stay unpriced.
//
// Currency: RSD (Serbian Dinar). Prices stored in RSD.
// ---------------------------------------------------------------------------

const MAP_URL = "https://www.nisgazprom.rs/benzinske-stanice/mapa/";

export const PRICES_URL = "https://www.cenagoriva.com/api/prices";

// CenaGoriva.com /api/prices keys and their harmonized mapping
const PRICE_KEYS: ReadonlyArray<{ key: string; fuelType: FuelType }> = [
  { key: "bmb95", fuelType: "E5" },
  { key: "evrodizel", fuelType: "B7" },
];

// The ministry publishes weekly; older data means the upstream stopped updating.
export const MAX_PRICE_AGE_DAYS = 10;
// The site refreshes lastUpdated itself; a ministry price whose announced
// next change is this far in the past means its ministry scrape has stalled.
export const MAX_DAYS_PAST_NEXT_UPDATE = 3;

// Map NIS Gazprom fuel names (from Goriva[].NazivRobe) to harmonized types
// Note: NazivRobe has leading space for " AUTOGAS TNG" — trimmed before lookup
const NIS_FUEL_MAP: ReadonlyMap<string, FuelType> = new Map([
  ["EVRO PREMIJUM BMB-95", "E5"],
  ["EBMB100 GDRIVE100", "E5_98"],
  ["G-DRIVE DIZEL", "B7_PREMIUM"],
  ["EVRO DIZEL", "B7"],
  ["AUTOGAS TNG", "LPG"],
  ["CNG", "CNG"],
  ["AdBlue BULK", "ADBLUE"],
]);

// Serbia bounding box
const LAT_MIN = 42.2;
const LAT_MAX = 46.2;
const LON_MIN = 18.8;
const LON_MAX = 23.0;

interface NISStation {
  CompanyCode: string;
  Pj: string;
  Naziv: string;
  Adresa: string;
  Ptt: string;
  Mesto: string;
  Telefon: string;
  Brend: string;
  Latitude: number;
  Longitude: number;
  Goriva: Array<{
    SapSifra: string;
    OrfejSifra: string;
    NazivRobe: string;
  }>;
}

interface CenaGorivaPrices {
  lastUpdated?: string;
  nextUpdate?: string;
  currency?: string;
  prices?: Record<string, { currentPrice?: unknown } | undefined>;
}

export class SerbiaScraper extends BaseScraper {
  readonly country = "RS";
  readonly source = "nis_cenagoriva";

  async fetch(): Promise<FetchResult> {
    // Step 1: Fetch station locations from NIS Gazprom map
    const nisStations = await this.fetchNISStations();
    console.log(`[${this.source}] Fetched ${nisStations.length} NIS/Gazprom stations`);

    // Step 2: Fetch national prices from CenaGoriva.com
    const nationalPrices = await this.fetchNationalPrices();
    console.log(`[${this.source}] Fetched prices for ${nationalPrices.size} fuel types`);

    // Step 3: Combine — apply national prices to stations based on fuel availability
    const stations: RawStation[] = [];
    const prices: RawFuelPrice[] = [];

    for (const s of nisStations) {
      if (s.Latitude < LAT_MIN || s.Latitude > LAT_MAX) continue;
      if (s.Longitude < LON_MIN || s.Longitude > LON_MAX) continue;

      const externalId = `nis-${s.Pj}`;
      const brand = s.Brend?.trim() || "NIS Petrol";

      stations.push({
        externalId,
        name: s.Naziv?.trim() || `NIS ${s.Mesto}`,
        brand,
        address: s.Adresa?.trim() || "",
        city: s.Mesto?.trim() || "",
        province: null,
        latitude: s.Latitude,
        longitude: s.Longitude,
        stationType: "fuel",
      });

      // Determine which fuel types this station carries
      const stationFuelTypes = new Set<FuelType>();
      for (const g of s.Goriva || []) {
        const ft = NIS_FUEL_MAP.get(g.NazivRobe.trim());
        if (ft) stationFuelTypes.add(ft);
      }

      // For each fuel type this station has, apply the national price
      for (const fuelType of Array.from(stationFuelTypes)) {
        const price = nationalPrices.get(fuelType);
        if (price == null) continue;
        prices.push({
          stationExternalId: externalId,
          fuelType,
          price,
          currency: "RSD",
        });
      }
    }

    console.log(`[${this.source}] Combined: ${stations.length} stations, ${prices.length} prices`);
    return { stations, prices, complete: nationalPrices.size === PRICE_KEYS.length };
  }

  /**
   * Fetch and parse station data from the NIS Gazprom interactive map page.
   * Station data is embedded in `var bs = { items: "[{...},{...},...]" }`.
   */
  private async fetchNISStations(): Promise<NISStation[]> {
    const res = await fetch(MAP_URL, {
      headers: {
        Accept: "text/html",
        "User-Agent": "Mozilla/5.0 (compatible; Pumperly/1.0)",
        "Accept-Language": "sr-RS,sr;q=0.9",
      },
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) throw new Error(`NIS map page HTTP ${res.status}`);
    const html = await res.text();

    // Extract the bs.items JSON string from the page
    // Format: var bs = {"items":"[{\"CompanyCode\":\"1000\",...},...]"}
    const bsMatch = html.match(/var\s+bs\s*=\s*(\{[^;]*\})\s*;/);
    if (!bsMatch) throw new Error("Could not find station data (var bs) in NIS map page");

    let bsObj: { items: string };
    try {
      bsObj = JSON.parse(bsMatch[1]);
    } catch {
      throw new Error("Failed to parse bs object from NIS map page");
    }

    if (!bsObj.items) throw new Error("bs.items is empty in NIS map page");

    let stations: NISStation[];
    try {
      stations = JSON.parse(bsObj.items);
    } catch {
      throw new Error("Failed to parse bs.items JSON array");
    }

    return stations.filter(
      (s) => s.Latitude != null && s.Longitude != null && s.Latitude !== 0 && s.Longitude !== 0,
    );
  }

  /**
   * Fetch national fuel prices from CenaGoriva.com's JSON API.
   * Returns FuelType -> RSD per litre. Any failure, a non-RSD answer or stale
   * data yields an empty map. The base class then has no priced station to
   * write and aborts the run, so the stored stations and prices stay as they are.
   */
  private async fetchNationalPrices(now: Date = new Date()): Promise<Map<FuelType, number>> {
    const result = new Map<FuelType, number>();
    let data: CenaGorivaPrices;
    try {
      const res = await fetch(PRICES_URL, {
        headers: {
          Accept: "application/json",
          "User-Agent": "Pumperly/1.0 (https://pumperly.com)",
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        console.log(`[${this.source}] Warning: ${PRICES_URL} returned HTTP ${res.status}`);
        return result;
      }
      data = (await res.json()) as CenaGorivaPrices;
    } catch (err) {
      console.log(`[${this.source}] Warning: failed to fetch prices: ${err instanceof Error ? err.message : err}`);
      return result;
    }

    if (data.currency !== "RSD") {
      console.log(`[${this.source}] Warning: unexpected currency ${data.currency}, ignoring prices`);
      return result;
    }
    const updated = data.lastUpdated ? Date.parse(data.lastUpdated) : NaN;
    const ageDays = (now.getTime() - updated) / 86_400_000;
    if (!Number.isFinite(ageDays) || ageDays > MAX_PRICE_AGE_DAYS) {
      console.log(`[${this.source}] Warning: prices last updated ${data.lastUpdated ?? "never"}, too old to use`);
      return result;
    }
    const next = data.nextUpdate ? Date.parse(data.nextUpdate) : NaN;
    if (Number.isFinite(next) && (now.getTime() - next) / 86_400_000 > MAX_DAYS_PAST_NEXT_UPDATE) {
      console.log(`[${this.source}] Warning: ministry price was due to change on ${data.nextUpdate}, too old to use`);
      return result;
    }

    for (const { key, fuelType } of PRICE_KEYS) {
      const price = data.prices?.[key]?.currentPrice;
      if (typeof price === "number" && Number.isFinite(price) && price > 0) {
        result.set(fuelType, price);
      }
    }
    console.log(
      `[${this.source}] Prices as of ${data.lastUpdated}: ${Array.from(result, ([ft, p]) => `${ft}=${p}`).join(", ")}`,
    );
    return result;
  }
}
