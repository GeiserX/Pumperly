import { BaseScraper, type RawFuelPrice, type RawStation } from "./base";
import type { FuelType } from "../types/station";

// ---------------------------------------------------------------------------
// Lithuania — Lietuvos energetikos agentūra (LEA, the state energy agency)
// ---------------------------------------------------------------------------
// Since April 2026 every fuel retailer must report its pump prices to LEA each
// working day at 10:00. LEA's own map (degalukainos.ena.lt) reads them from a
// public endpoint: one request, no key, about 760 stations with coordinates.
//
// Terms (https://www.ena.lt/eda/, "Dėl duomenų naudojimo"): any use must name
// LEA as the source, link to www.ena.lt and name the primary sources, here the
// station operators. robots.txt on the API host allows everything.
//
// Traps, all verified on the live feed on 2026-12-22:
// - There is no station id. Stations are keyed on their coordinates, rounded
//   to 5 decimals (~1 m); no two stations share one.
// - `submitted_at` is Vilnius wall time without an offset.
// - A fuel the station does not sell can be listed with a null price.
//
// This replaced Fuelo.net, which refuses our requests since June 2026.
// ---------------------------------------------------------------------------

const PRICES_URL = "https://api-degalukainos.ena.lt/api/v1/public/prices/latest";

const FUEL_MAP: ReadonlyMap<string, FuelType> = new Map([
  ["benzinas_95", "E5"], // 95; stored as E5 to match LT.defaultFuel
  ["dyzelinas", "B7"],
  ["snd", "LPG"], // suskystintos naftos dujos
]);

// Lithuania bounding box
const LAT_MIN = 53.8;
const LAT_MAX = 56.5;
const LON_MIN = 20.9;
const LON_MAX = 26.9;

interface LeaStation {
  gas_station_name?: string | null;
  company?: { name?: string | null } | null;
  municipality?: string | null;
  address?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  prices?: Record<string, { price?: number | string | null; submitted_at?: string | null } | null> | null;
}

const vilnius = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Vilnius", dateStyle: "short", timeStyle: "medium",
});

/** "2026-12-22 10:00:00" in Vilnius as an instant, or null when it is not a real time there. */
export function vilniusTime(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return null;
  const wall = Date.parse(`${value.replace(" ", "T")}Z`);
  if (!Number.isFinite(wall)) return null;
  // Summer time first, so the repeated autumn hour gives the earlier instant.
  for (const offsetHours of [3, 2]) {
    const candidate = new Date(wall - offsetHours * 3_600_000);
    if (vilnius.format(candidate) === value) return candidate;
  }
  return null;
}

const clean = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");
const number = (v: unknown) => (typeof v === "string" && v.trim() ? Number(v) : typeof v === "number" ? v : NaN);

export class LithuaniaScraper extends BaseScraper {
  readonly country = "LT";
  readonly source = "lea_lt";

  async fetch(): Promise<{ complete: boolean; stations: RawStation[]; prices: RawFuelPrice[] }> {
    const res = await fetch(PRICES_URL, {
      headers: { Accept: "application/json", "User-Agent": "Pumperly/1.0" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`LEA price API returned HTTP ${res.status}`);

    const data = ((await res.json()) as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) throw new Error("LEA price API did not return a station list");

    const stations = new Map<string, RawStation>();
    const prices: RawFuelPrice[] = [];
    // Rows LEA lists but we cannot read. They are not gone, so a run with any
    // of them must not remove what is missing from it.
    let unreadable = 0;

    for (const s of data as Array<LeaStation | null>) {
      if (!s || typeof s !== "object") {
        unreadable++;
        continue;
      }
      const lat = number(s.latitude);
      const lon = number(s.longitude);
      if (!(lat >= LAT_MIN && lat <= LAT_MAX && lon >= LON_MIN && lon <= LON_MAX)) {
        unreadable++;
        continue;
      }

      const externalId = `lt-lea-${lat.toFixed(5)},${lon.toFixed(5)}`;
      if (stations.has(externalId)) continue;

      // "Alytus, Kauno g. 73, 62107": the town comes first.
      const address = clean(s.address);
      const city = address.includes(",") ? address.split(",")[0].trim() : clean(s.municipality);
      const brand = clean(s.gas_station_name) || clean(s.company?.name) || null;
      stations.set(externalId, {
        externalId,
        name: [brand, city].filter(Boolean).join(" ") || externalId,
        brand,
        address,
        city,
        province: clean(s.municipality) || null,
        latitude: lat,
        longitude: lon,
        stationType: "fuel",
      });

      if (s.prices != null && (typeof s.prices !== "object" || Array.isArray(s.prices))) {
        unreadable++;
        continue;
      }
      for (const [code, entry] of Object.entries(s.prices ?? {})) {
        const fuelType = FUEL_MAP.get(code);
        if (!fuelType || entry === null) continue; // not a fuel we show, or not sold here
        if (typeof entry !== "object" || !("price" in entry)) {
          unreadable++;
          continue;
        }
        if (entry.price === null) continue; // not sold here
        const price = number(entry.price);
        // Without a report time we cannot say how old the price is.
        const reportedAt = vilniusTime(entry.submitted_at);
        if (!(price > 0) || !reportedAt) {
          unreadable++;
          continue;
        }
        prices.push({
          stationExternalId: externalId,
          fuelType,
          price,
          currency: "EUR",
          reportedAt: new Date(Math.min(reportedAt.getTime(), Date.now())),
        });
      }
    }

    console.log(`[${this.source}] Processed ${stations.size} stations, ${prices.length} prices, ${unreadable} unreadable`);
    return { complete: unreadable === 0, stations: [...stations.values()], prices };
  }
}
