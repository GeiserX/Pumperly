import { PrismaPg } from "@prisma/adapter-pg";
import { z } from "zod";
import { PrismaClient } from "../generated/prisma/client";
import type { EvFees, SessionFeeRule } from "../types/station";
import {
  BaseScraper,
  isPlausibleEvPrice,
  maxSanePowerKw,
  type FetchResult,
  type RawFuelPrice,
  type RawStation,
  type ScraperResult,
} from "./base";
import { otherGermanyEvPrefixes } from "./germany-ev-source";

// ---------------------------------------------------------------------------
// OCPDB (Open ChargePoint Database) via MobiData BW — German EV chargers + prices
// ---------------------------------------------------------------------------
// API:     https://api.mobidata-bw.de/ocpdb/api/ocpi/3.0/{locations,tariffs,tariff-associations}
//          (the central api.ocpdb.de only serves the map UI; its OCPI paths 404)
// Sources: the BNetzA register (`bnetza_api`) merged with the operators' own
//          DATEX II feeds from Mobilithek (EnBW, EcoMovement, Chargecloud,
//          Wirelane, e-clearing.net, Tesla, ...). Freshness per source:
//          /ocpdb/api/public/v1/sources
// Licence: the bundle is dl-de/by-2-0 (MobiData BW); within it BNetzA and
//          EnBW are CC BY 4.0. Not every feed declares a licence of its own,
//          so the bundle's is the one credited (see
//          components/nav/legal-modal.tsx). No API key, no signup.
//
// Replaces the BNetzA scraper as Germany's default EV source: same register,
// plus ad-hoc tariffs for ~97k EVSEs, which BNetzA does not publish.
//
// THREE THINGS SHAPE THIS FILE.
//
// 1. The feeds overlap. A charger the operator reports over DATEX II is often
//    also in the register, under a different operator name (site owner vs
//    CPO) and with coordinates a few metres off. Measured on 2026-10-22:
//    ~4.7k EcoMovement and ~4.9k Chargecloud locations sit within 25 m of a
//    register location, many at 0 m. Hence mergeLocations(): a 25 m greedy
//    merge of feeds onto the register, register first so its coordinates
//    anchor the pins. Register sites only merge with each other at 5 dp, as
//    in bnetza.ts: 25 m would fold ~9k distinct register sites together,
//    ~850 of them run by another operator.
//
// 2. VAT is inconsistent across feeds. EcoMovement and EnBW publish net
//    prices with `taxes: [VAT 19%]` and `tax_included: false`, Wirelane
//    publishes gross, Chargecloud publishes no tax data at all. Ad-hoc
//    charging is a consumer price and PAngV requires it gross, so "no tax
//    data" is read as gross. A price marked net with no rate, or a rate of
//    0, gets German VAT. Some EcoMovement tariffs (TotalEnergies) give the
//    rate as a fraction ("0.19"), which is read as 19 %. See grossPrice().
//
// 3. TIME components read as per minute here, not OCPI's per hour. Every
//    one seen is a blocking fee starting 30-240 min in (EnBW 0.2017 net
//    after 30 min, Wirelane 0.20 after 45 min, Chargecloud 0.06 after
//    4 h). Those match the per-minute blocking fees operators advertise.
//    Per hour they would be too small to block anyone. Two feed errors are
//    dropped: a TIME price equal to the tariff's ENERGY price (Chargecloud
//    repeats the kWh rate as an always-on TIME component), and anything
//    above MAX_PER_MINUTE (EcoMovement 133247 publishes 14.28/min).
//
// Like bnetza.ts, run() sweeps afterwards, because base.run() never
// garbage-collects EV rows.
// ---------------------------------------------------------------------------

const BASE_URL = "https://api.mobidata-bw.de/ocpdb/api/ocpi/3.0";

// Hard upstream cap: a larger limit is a 400.
const PAGE_SIZE = 1000;
const PAGE_TIMEOUT_MS = 120_000;

// Since 2026-11-17 MobiData BW limits "bulk" requests (any `offset`, or a
// `limit` of 500 or more) per client IP: 3 in flight, 60 a minute with a
// burst of 120. Anything over that is a 429 at once, and their changelog asks
// full-dataset clients to fetch pages one at a time and to retry a 429 after
// a delay. Every page here is a bulk request, so fetch() reads one page at a
// time across all collections (~110 pages, a few seconds each), and a 429
// waits and retries instead of failing the run. Parallel paging got a 429 on
// every run from 2026-11-17 on, which froze Germany's charger prices.
const RATE_LIMIT_RETRIES = 5;
// The per-minute bucket refills at one request a second, so 30 s buys 30
// requests. Grows with each retry: 30, 60, 90, 120, 150 s.
const RATE_LIMIT_WAIT_MS = 30_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET a JSON document and parse it. A 429 waits and retries up to
 * RATE_LIMIT_RETRIES times, then fails. Any other failure (network, timeout,
 * 5xx, a body `parse` rejects) is retried once, so a single slow page does not
 * cost the whole run.
 */
async function getJson<T>(url: string, what: string, parse: (body: unknown) => T): Promise<T> {
  let limited = 0;
  let failures = 0;
  for (;;) {
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "Pumperly/1.0 (+https://pumperly.com)" },
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      });
      if (res.status !== 429) {
        if (!res.ok) throw new Error(`OCPDB HTTP ${res.status} for ${what}`);
        return parse(await res.json());
      }
    } catch (err) {
      if (++failures >= 2) throw err;
      continue;
    }
    // Best effort: a body that already errored must not skip the retry.
    await res.body?.cancel().catch(() => {});
    if (limited === RATE_LIMIT_RETRIES) throw new Error(`OCPDB HTTP 429 for ${what}`);
    limited++;
    console.warn(`[ocpdb] DE: HTTP 429 for ${what}, retrying in ${(RATE_LIMIT_WAIT_MS * limited) / 1000} s`);
    await sleep(RATE_LIMIT_WAIT_MS * limited);
  }
}

// Germany's bounding box, padded. Same as bnetza.ts.
const DE_BBOX = { latMin: 47, latMax: 56, lonMin: 5.5, lonMax: 15.5 };

/** Feed locations closer than this to a pin fold into it. */
const MERGE_RADIUS_M = 25;
// ST_DWithin measures on the spheroid. Within DE_BBOX its scale differs
// from distanceM by less than 1%, so include the margin only for protection.
const PROTECTION_RADIUS_M = MERGE_RADIUS_M * 1.01;
// Grid cell for the merge lookup, in degrees. ~111 m of latitude, so a 3×3
// neighbourhood always covers the merge radius.
const GRID_DEG = 0.001;

// Baked into every externalId. Changing it re-mints every row.
const COORD_PRECISION = 5;

const REGISTER_SOURCE = "bnetza_api";

// Lower rank wins the anchor. The register first: its coordinates are the
// official ones and it covers every operator. Then the feeds that carry
// prices, so a priced pin keeps the operator's own name when the register has
// no entry nearby.
const SOURCE_RANK: Record<string, number> = {
  [REGISTER_SOURCE]: 0,
  datex2_enbw: 1,
  datex2_ecomovement: 2,
  datex2_chargecloud: 3,
  datex2_wirelane: 4,
};
const DEFAULT_RANK = 9;

// EVSEs in these states are not a charger anyone can drive to.
const DEAD_EVSE_STATUSES = new Set(["REMOVED", "PLANNED"]);

// German standard VAT, for prices marked net that don't say at what rate.
const DE_VAT_PCT = 19;

// Highest believable per-minute fee. Blocking fees seen run 0.05-0.24/min.
// Above this the value is a unit or feed error (0.40/min from minute 0,
// 0.60/min after 5 min, 14.28/min), and showing it would scare drivers off
// a charger for a fee nobody charges.
const MAX_PER_MINUTE = 0.3;

// Share of a collection that may fail to parse before the run gives up.
// Below it the odd record is skipped (one bad location must not freeze the
// country); above it the schema or the feed changed, and the current rows
// stay until someone looks.
const MAX_INVALID_SHARE = 0.005;

// Session size used to fold a session fee into a per-kWh figure when ranking
// tariffs: a typical fast-charge top-up.
const REF_SESSION_KWH = 30;

// A feed whose static data hasn't refreshed in this long, or that OCPDB marks
// as failed, has its tariffs ignored: its last prices would otherwise stay on
// the map indefinitely. Per-source, not per-tariff: a tariff's last_updated is
// when its price last changed, and most valid ones are months old.
const rawMaxFeedAge = Number(process.env.PUMPERLY_OCPDB_MAX_FEED_AGE_DAYS ?? "3");
const MAX_FEED_AGE_DAYS = Number.isFinite(rawMaxFeedAge) && rawMaxFeedAge > 0 ? rawMaxFeedAge : 3;

// Same floor as bnetza.ts, for the same reasons: a degraded fetch
// must not be able to bulk-delete yesterday's map or retire the other sources.
const rawMinStations = Number(process.env.PUMPERLY_OCPDB_MIN_STATIONS ?? "10000");
const MIN_STATIONS =
  Number.isFinite(rawMinStations) && rawMinStations >= 1 ? Math.floor(rawMinStations) : 10_000;

// ---------------------------------------------------------------------------
// Upstream shapes. Only the fields used; everything else passes through.
// ---------------------------------------------------------------------------

const TaxSchema = z.object({ percentage: z.coerce.number() });

const PriceComponentSchema = z.object({
  type: z.string(),
  price: z.number(),
  taxes: z.array(TaxSchema).optional(),
  tax_included: z.boolean().optional(),
});

const TariffSchema = z.object({
  id: z.string(),
  source: z.string(),
  currency: z.string(),
  tax_included: z.string().nullish(),
  elements: z.array(
    z.object({
      price_components: z.array(PriceComponentSchema),
      restrictions: z
        .object({
          min_duration: z.number().nullish(),
          // Only shown as text, so an odd value drops the detail, not the tariff.
          start_time: z.string().nullish().catch(null),
          end_time: z.string().nullish().catch(null),
          day_of_week: z.array(z.string()).nullish().catch(null),
        })
        .passthrough()
        .nullish(),
    }),
  ),
});

const LinkedEvsesSchema = z.array(z.object({ evse_uid: z.string().min(1) }));

const AssociationSchema = z.object({
  tariff_id: z.string(),
  audience: z.string().nullish(),
  evses: LinkedEvsesSchema.default([]),
});

const LocationSchema = z.object({
  source: z.string(),
  country: z.string(),
  name: z.string().nullish(),
  address: z.string().nullish(),
  postal_code: z.string().nullish(),
  city: z.string().nullish(),
  state: z.string().nullish(),
  coordinates: z.object({ latitude: z.number(), longitude: z.number() }),
  operator: z.object({ name: z.string().nullish() }).nullish(),
  charging_pool: z
    .array(
      z.object({
        evses: z
          .array(
            z.object({
              uid: z.string(),
              status: z.string().nullish(),
              connectors: z
                .array(z.object({ max_electric_power: z.number().nullish() }))
                .default([]),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

const SourceSchema = z.object({
  uid: z.string(),
  static_status: z.string().nullish(),
  static_data_updated_at: z.string().nullish(),
});

export type OcpdbSource = z.infer<typeof SourceSchema>;
export type OcpdbTariff = z.infer<typeof TariffSchema>;
export type OcpdbAssociation = z.infer<typeof AssociationSchema>;
export type OcpdbLocation = z.infer<typeof LocationSchema>;
type PriceComponent = z.infer<typeof PriceComponentSchema>;

// ---------------------------------------------------------------------------
// Tariffs
// ---------------------------------------------------------------------------

export interface TariffSummary {
  /** Gross price per kWh. */
  energy: number;
  currency: string;
  fees: EvFees;
  /** When the tariff's feed last refreshed, if known. */
  reportedAt?: Date;
}

/** A component's price with VAT, rounded to 4 dp. See header note 2. */
export function grossPrice(component: PriceComponent, tariff: Pick<OcpdbTariff, "tax_included">): number {
  const included = component.tax_included ?? (tariff.tax_included === "NO" ? false : true);
  // A rate below 1 is a fraction ("0.19"), not a fraction of a percent.
  const rate = (component.taxes ?? []).reduce((sum, t) => sum + (t.percentage < 1 ? t.percentage * 100 : t.percentage), 0);
  // Marked net but no rate (or 0) given: the price is still net, so add German VAT.
  const vat = included ? 0 : rate > 0 ? rate : DE_VAT_PCT;
  return Math.round(component.price * (1 + vat / 100) * 10_000) / 10_000;
}

/**
 * What ranks tariffs against each other: €/kWh with the session fee spread
 * over a typical session, so a low rate can't hide a large fee.
 */
export function effectivePerKwh(s: TariffSummary): number {
  return s.energy + (s.fees.sessionFee ?? 0) / REF_SESSION_KWH;
}

function cheaper(a: TariffSummary, b: TariffSummary | null | undefined): boolean {
  return !b || effectivePerKwh(a) < effectivePerKwh(b);
}

/**
 * Reduce a tariff to what a pin can show: gross €/kWh plus the fees on top.
 * Null when the tariff has no per-kWh price (a flat- or time-only tariff
 * cannot be ranked against the rest), or more than one unrestricted one.
 */
export function summarizeTariff(tariff: OcpdbTariff): TariffSummary | null {
  let energy: number | null = null;
  // FLAT fees in unrestricted elements always apply, so they add up. Restricted
  // ones (by time of day, weekday...) are alternatives: each becomes a rule the
  // popup lists, and the highest fee is the one cost estimates use.
  let sessionFee = 0;
  const rules: SessionFeeRule[] = [];
  let perMinute: { price: number; afterSec: number } | null = null;
  // OCPI takes the first element that matches, per dimension: after one
  // always-on TIME component (even a free one), later always-on ones can never
  // apply. Chargecloud lists TIME 0.00, then the real fee after 4 h, then
  // always-on copies of the fee or the kWh rate (133380, 133462).
  let unrestrictedTimeSeen = false;
  const unrestrictedEnergy = new Set<number>();
  const energyPrices = new Set(
    tariff.elements.flatMap((e) => e.price_components.filter((c) => c.type === "ENERGY").map((c) => grossPrice(c, tariff))),
  );

  for (const element of tariff.elements) {
    const afterSec = element.restrictions?.min_duration ?? 0;
    const restricted = Object.values(element.restrictions ?? {}).some((v) => v != null);
    for (const c of element.price_components) {
      const price = grossPrice(c, tariff);
      if (c.type === "ENERGY") {
        // Restricted energy prices (by duration, power...) are the exception;
        // the first one listed is the headline rate.
        if (energy == null) energy = price;
        if (!restricted) unrestrictedEnergy.add(price);
      } else if (c.type === "FLAT") {
        if (!restricted) sessionFee += price;
        else rules.push(feeRule(price, element.restrictions ?? {}));
      } else if (c.type === "TIME") {
        if (!restricted) {
          if (unrestrictedTimeSeen) continue;
          unrestrictedTimeSeen = true;
        }
        if (price <= 0 || price > MAX_PER_MINUTE || energyPrices.has(price)) continue;
        // Several TIME steps: the first one that costs anything is the fee
        // a driver will actually meet.
        if (perMinute == null || afterSec < perMinute.afterSec) perMinute = { price, afterSec };
      }
    }
  }

  // Several always-on kWh rates that disagree (132894 lists 1.6, 0.412 and
  // 0.16 net) can't say which one a driver pays: leave the tariff unpriced.
  if (energy == null || unrestrictedEnergy.size > 1) return null;
  const fees: EvFees = {};
  const highest = Math.max(sessionFee, ...rules.map((r) => r.fee));
  if (highest > 0) {
    fees.sessionFee = round4(highest);
    // A restricted fee equal to the always-on one changes nothing (some feeds
    // repeat their elements under a min_duration), so it isn't listed.
    const always = round4(sessionFee);
    const varying = rules.filter((r) => r.fee !== always);
    if (varying.length > 0) fees.sessionFeeRules = always > 0 ? [{ fee: always }, ...varying] : varying;
  }
  if (perMinute) {
    fees.perMinute = perMinute.price;
    fees.afterMin = Math.round(perMinute.afterSec / 60);
  }
  return { energy, currency: tariff.currency, fees };
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

const ISO_DAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
const SHOWN_RESTRICTIONS = new Set(["start_time", "end_time", "day_of_week"]);

/** When a restricted session fee applies, in the shape the popup prints. */
function feeRule(price: number, r: NonNullable<OcpdbTariff["elements"][number]["restrictions"]>): SessionFeeRule {
  const rule: SessionFeeRule = { fee: round4(price) };
  if (r.start_time) rule.from = r.start_time;
  if (r.end_time) rule.to = r.end_time;
  const days = (r.day_of_week ?? []).map((d) => ISO_DAYS.indexOf(d) + 1).filter((d) => d > 0);
  if (days.length > 0) rule.days = days;
  if (Object.entries(r).some(([k, v]) => v != null && !SHOWN_RESTRICTIONS.has(k))) rule.other = true;
  return rule;
}

/**
 * The feeds whose tariffs can be trusted, each with when it last refreshed:
 * OCPDB reports them ACTIVE and their static data (which carries the tariffs)
 * refreshed within `maxAgeDays`.
 */
export function liveSources(sources: OcpdbSource[], now: Date, maxAgeDays: number): Map<string, Date> {
  const cutoff = now.getTime() - maxAgeDays * 86_400_000;
  const live = new Map<string, Date>();
  for (const s of sources) {
    const updated = Date.parse(s.static_data_updated_at ?? "");
    if (s.static_status === "ACTIVE" && updated >= cutoff) live.set(s.uid, new Date(updated));
  }
  return live;
}

/**
 * EVSE uid → cheapest ad-hoc tariff on it. Only AD_HOC_PAYMENT counts (an
 * association with no audience doesn't): that is the price a driver without a
 * contract pays, the only one comparable across operators. Tariffs the map
 * would reject (see isPlausibleEvPrice) are dropped before ranking, so a bogus
 * 0.00 can't hide a valid price. With `live`, tariffs from any other feed are
 * dropped too, and the rest carry their feed's refresh time.
 */
export function evseTariffs(
  tariffs: OcpdbTariff[],
  associations: OcpdbAssociation[],
  live?: Map<string, Date>,
): Map<string, TariffSummary> {
  const byId = new Map<string, TariffSummary>();
  for (const t of tariffs) {
    if (live && !live.has(t.source)) continue;
    const s = summarizeTariff(t);
    if (!s || !isPlausibleEvPrice(s.energy, s.currency)) continue;
    const reportedAt = live?.get(t.source);
    byId.set(t.id, reportedAt ? { ...s, reportedAt } : s);
  }
  const byEvse = new Map<string, TariffSummary>();
  for (const a of associations) {
    if (a.audience !== "AD_HOC_PAYMENT") continue;
    const s = byId.get(a.tariff_id);
    if (!s) continue;
    for (const { evse_uid } of a.evses) {
      if (cheaper(s, byEvse.get(evse_uid))) byEvse.set(evse_uid, s);
    }
  }
  return byEvse;
}

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

/** The merge anchor's key, which is also the externalId. */
export function stationKey(latitude: number, longitude: number): string {
  return `ocpdb-${latitude.toFixed(COORD_PRECISION)}_${longitude.toFixed(COORD_PRECISION)}`;
}

function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * 111_320;
  const dLon = (lon2 - lon1) * 111_320 * Math.cos((lat1 * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

export interface OcpdbParseStats {
  locations: number;
  notGermany: number;
  noLiveEvse: number;
  merged: number;
  priced: number;
}

/** A tariff and the operator of the location it came from. */
interface Offer {
  tariff: TariffSummary;
  operator: string | null;
}

// From here a charger counts as fast (DC). A fallback price must come from an
// EVSE of the same class as the pin's power, or a 150 kW pin shows a 22 kW rate.
const FAST_KW = 50;

interface Pin {
  station: RawStation;
  /** Cheapest tariff on the EVSEs at the pin's top power. */
  top: Offer | null;
  /** Keep a fallback for each power class until the final pin power is known. */
  anyFast: Offer | null;
  anySlow: Offer | null;
  /** The location's own name or street, which the pin's name is built from. */
  site: string;
}

function cheaperOffer(a: Offer | null, b: Offer | null): Offer | null {
  if (!a) return b;
  return cheaper(a.tariff, b?.tariff) ? a : b;
}

/** "Operator — site", falling back to whichever part exists, then the key. */
function pinName(operator: string | null, site: string, key: string): string {
  return [operator, site].filter(Boolean).join(" — ") || key;
}

/**
 * Turn OCPDB locations into deduplicated pins, each with one ad-hoc tariff:
 * the cheapest on the EVSEs at the pin's top power, so the price shown is the
 * one paid at the kW shown next to it (a 22 kW rate must not pass for the
 * 150 kW one). Only when none of those EVSEs is priced does the cheapest
 * tariff in the same class stand in. A pin is labelled with the operator whose
 * tariff it shows, so a driver never sees one operator's name next to
 * another's price. Pure: the merge, the filters and the derived externalId
 * all live here, so this is what the tests cover.
 */
export function mergeLocations(
  locations: OcpdbLocation[],
  tariffsByEvse: Map<string, TariffSummary>,
): { stations: RawStation[]; prices: RawFuelPrice[]; stats: OcpdbParseStats } {
  const stats: OcpdbParseStats = { locations: locations.length, notGermany: 0, noLiveEvse: 0, merged: 0, priced: 0 };

  // Equal ranks go by coordinates, not upstream order, which the API does not
  // promise: the anchors (and so the externalIds) must not shuffle between runs.
  const ordered = locations
    .map((loc, i) => ({ loc, i, rank: SOURCE_RANK[loc.source] ?? DEFAULT_RANK }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.loc.coordinates.latitude - b.loc.coordinates.latitude ||
        a.loc.coordinates.longitude - b.loc.coordinates.longitude ||
        a.i - b.i,
    )
    .map((x) => x.loc);

  const grid = new Map<string, Pin[]>();
  const byKey = new Map<string, Pin>();
  const pins: Pin[] = [];
  const cell = (lat: number, lon: number) => `${Math.floor(lat / GRID_DEG)}:${Math.floor(lon / GRID_DEG)}`;

  for (const loc of ordered) {
    const { latitude, longitude } = loc.coordinates;
    if (
      loc.country !== "DEU" ||
      latitude < DE_BBOX.latMin ||
      latitude > DE_BBOX.latMax ||
      longitude < DE_BBOX.lonMin ||
      longitude > DE_BBOX.lonMax
    ) {
      stats.notGermany++;
      continue;
    }

    const evses = loc.charging_pool
      .flatMap((p) => p.evses)
      .filter((e) => !DEAD_EVSE_STATUSES.has(e.status ?? ""));
    if (evses.length === 0) {
      stats.noLiveEvse++;
      continue;
    }

    const operator = loc.operator?.name?.trim() || null;
    // max_electric_power is in W.
    const evsePower = evses.map((e) => maxSanePowerKw(e.connectors.map((c) => (c.max_electric_power ?? 0) / 1000)));
    const powerKw = maxSanePowerKw(evsePower);
    let top: Offer | null = null;
    let anyFast: Offer | null = null;
    let anySlow: Offer | null = null;
    for (let i = 0; i < evses.length; i++) {
      const t = tariffsByEvse.get(evses[i].uid);
      if (!t) continue;
      const offer = { tariff: t, operator };
      if ((evsePower[i] ?? 0) >= FAST_KW) anyFast = cheaperOffer(offer, anyFast);
      else anySlow = cheaperOffer(offer, anySlow);
      if (powerKw != null && evsePower[i] === powerKw) top = cheaperOffer(offer, top);
    }

    // Fold into an existing pin: a register site only into one at the same
    // 5 dp key, a feed into the nearest within the merge radius.
    const key = stationKey(latitude, longitude);
    const gy = Math.floor(latitude / GRID_DEG);
    const gx = Math.floor(longitude / GRID_DEG);
    let target: Pin | null = loc.source === REGISTER_SOURCE ? (byKey.get(key) ?? null) : null;
    let best = MERGE_RADIUS_M;
    for (let dy = -1; dy <= 1 && loc.source !== REGISTER_SOURCE; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const pin of grid.get(`${gy + dy}:${gx + dx}`) ?? []) {
          const d = distanceM(pin.station.latitude, pin.station.longitude, latitude, longitude);
          if (d <= best) {
            best = d;
            target = pin;
          }
        }
      }
    }

    if (target) {
      stats.merged++;
      // Same rule as within a location: a faster location brings its own
      // top-power price; an equally fast one competes on price.
      if (powerKw != null && powerKw > (target.station.maxPowerKw ?? 0)) {
        target.station.maxPowerKw = powerKw;
        target.top = top;
      } else if (powerKw != null && powerKw === target.station.maxPowerKw) {
        target.top = cheaperOffer(top, target.top);
      }
      target.anyFast = cheaperOffer(anyFast, target.anyFast);
      target.anySlow = cheaperOffer(anySlow, target.anySlow);
      continue;
    }

    const street = loc.address?.trim() ?? "";
    const postcode = loc.postal_code?.trim() ?? "";
    const site = loc.name?.trim() || street;
    const name = pinName(operator, site, key);
    const pin: Pin = {
      station: {
        externalId: key,
        name,
        brand: operator,
        address: [street, postcode].filter(Boolean).join(", ") || name,
        city: loc.city?.trim() ?? "",
        province: loc.state?.trim() || null,
        latitude,
        longitude,
        stationType: "ev_charger",
        maxPowerKw: powerKw,
      },
      top,
      anyFast,
      anySlow,
      site,
    };
    pins.push(pin);
    byKey.set(key, pin);
    const k = cell(latitude, longitude);
    const bucket = grid.get(k);
    if (bucket) bucket.push(pin);
    else grid.set(k, [pin]);
  }

  const prices: RawFuelPrice[] = [];
  for (const { station, top, anyFast, anySlow, site } of pins) {
    // No priced EVSE at the top power: a cheaper one of the same class may
    // stand in, never an AC rate on a DC pin (or the other way round).
    const offer = top ?? ((station.maxPowerKw ?? 0) >= FAST_KW ? anyFast : anySlow);
    if (!offer) continue;
    const { tariff, operator } = offer;
    if (operator !== station.brand) {
      station.brand = operator;
      station.name = pinName(operator, site, station.externalId);
    }
    stats.priced++;
    prices.push({
      stationExternalId: station.externalId,
      fuelType: "EV",
      price: tariff.energy,
      currency: tariff.currency,
      ...(Object.keys(tariff.fees).length > 0 ? { evFees: tariff.fees } : {}),
      ...(tariff.reportedAt ? { reportedAt: tariff.reportedAt } : {}),
    });
  }

  return { stations: pins.map((p) => p.station), prices, stats };
}

// ---------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------

const PageSchema = z.object({
  items: z.array(z.unknown()),
  total_count: z.number().int().nonnegative(),
});

async function fetchPage(path: string, offset: number): Promise<z.infer<typeof PageSchema>> {
  const sep = path.includes("?") ? "&" : "?";
  const url = `${BASE_URL}/${path}${sep}limit=${PAGE_SIZE}&offset=${offset}`;
  return getJson(url, `${path} @${offset}`, (body) => PageSchema.parse(body));
}

/**
 * Every item of a paginated collection, each parsed with `schema`. Items that
 * fail to parse retain just enough information to protect their stored rows.
 * If even that fails, save the good records without deleting anything.
 */
async function fetchAll<T, K>(path: string, schema: z.ZodType<T>, identity: z.ZodType<K>) {
  const items: T[] = [];
  const rejected: K[] = [];
  let invalid = 0;
  let complete = true;
  // Parse each page as it lands and let the raw JSON go: holding all ~100
  // location pages until the end peaked at ~800 MB RSS.
  const keep = (page: unknown[]) => {
    for (const raw of page) {
      const r = schema.safeParse(raw);
      if (r.success) items.push(r.data);
      else {
        invalid++;
        const key = identity.safeParse(raw);
        if (key.success) rejected.push(key.data);
        else complete = false;
      }
    }
  };

  // One page at a time: see RATE_LIMIT_RETRIES.
  const first = await fetchPage(path, 0);
  if (!first.total_count) throw new Error("Empty " + path);
  for (let offset = 0; offset < first.total_count; offset += PAGE_SIZE) {
    const page = offset === 0 ? first : await fetchPage(path, offset);
    const expected = Math.min(PAGE_SIZE, first.total_count - offset);
    if (page.total_count !== first.total_count || page.items.length !== expected) {
      complete = false;
      console.warn("Incomplete " + path + " at offset " + offset);
    }
    keep(page.items);
  }
  if (!items.length && !invalid) throw new Error("Empty " + path);
  return { items, rejected, invalid, complete, total: items.length + invalid };
}

/**
 * Feed health from OCPDB's own status endpoint (not paginated, ~15 rows).
 * Retried like a page: a failure here costs the whole run.
 */
async function fetchSources(): Promise<OcpdbSource[]> {
  return getJson("https://api.mobidata-bw.de/ocpdb/api/public/v1/sources", "sources", (body) =>
    z.object({ items: z.array(SourceSchema) }).parse(body).items,
  );
}

// Upstream IDs are not stored. A malformed location may have merged into
// any nearby register pin, so protect all matching anchors, including those
// missing from the current snapshot. The geography index bounds the search.
async function nearbyStationIds(points: OcpdbLocation["coordinates"][]): Promise<string[]> {
  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
  const prisma = new PrismaClient({ adapter });
  try {
    const rows = await prisma.$queryRawUnsafe<{ external_id: string }[]>(
      `SELECT DISTINCT s.external_id
       FROM jsonb_to_recordset($1::jsonb) AS p(latitude float8, longitude float8)
       JOIN stations s ON ST_DWithin(
         s.geom::geography, ST_SetSRID(ST_MakePoint(p.longitude, p.latitude), 4326)::geography, $2
       )
       WHERE s.country = 'DE' AND s.station_type = 'ev_charger' AND s.external_id LIKE 'ocpdb-%'`,
      JSON.stringify(points), PROTECTION_RADIUS_M,
    );
    return rows.map((row) => row.external_id);
  } finally {
    await prisma.$disconnect();
  }
}

export class OcpdbScraper extends BaseScraper {
  readonly country = "DE";
  readonly source = "ocpdb";

  async fetch(): Promise<FetchResult> {
    // Without feed health no tariff can be vouched for, and a run without
    // prices would wipe the current ones: failing here keeps them.
    const sources = await fetchSources();
    if (!sources.length) throw new Error("Empty sources");
    // In turn, not in parallel: every page is a bulk request (see RATE_LIMIT_RETRIES).
    const tariffs = await fetchAll("tariffs", TariffSchema, z.object({ id: z.string().min(1) }));
    const associations = await fetchAll("tariff-associations", AssociationSchema, z.object({ evses: LinkedEvsesSchema.min(1) }));
    const locations = await fetchAll("locations?country=DEU", LocationSchema, z.object({
      coordinates: z.object({
        latitude: z.coerce.number().min(DE_BBOX.latMin).max(DE_BBOX.latMax),
        longitude: z.coerce.number().min(DE_BBOX.lonMin).max(DE_BBOX.lonMax),
      }),
    }));
    // Tolerate isolated bad records. Many suggest a schema
    // change, in which case leave the current snapshot alone.
    const collections = { tariffs, associations, locations };
    for (const [name, c] of Object.entries(collections)) {
      if (c.invalid > c.total * MAX_INVALID_SHARE) {
        throw new Error(`[${this.source}] DE: ${c.invalid} of ${c.total} ${name} unparseable`);
      }
    }
    const invalid = tariffs.invalid + associations.invalid + locations.invalid;
    const live = liveSources(sources, new Date(), MAX_FEED_AGE_DAYS);
    const stale = [...new Set(tariffs.items.map((t) => t.source))].filter((s) => !live.has(s));
    if (stale.length > 0) {
      console.warn(
        `[${this.source}] DE: ignoring tariffs from ${stale.join(", ")} ` +
          `(failed, or no refresh in ${MAX_FEED_AGE_DAYS} days)`,
      );
    }
    const tariffsByEvse = evseTariffs(tariffs.items, associations.items, live);
    const { stations, prices, stats } = mergeLocations(locations.items, tariffsByEvse);

    console.log(
      `[${this.source}] DE: ${tariffs.items.length} tariffs → ${tariffsByEvse.size} priced EVSEs; ` +
        `${stats.locations} locations → ${stations.length} stations, ${stats.priced} priced ` +
        `(merged ${stats.merged}, skipped ${stats.noLiveEvse} without live EVSE, ${stats.notGermany} outside DE, ${invalid} unparseable)`,
    );

    // A missing health record differs from a feed explicitly marked stale.
    const knownSources = new Set(sources.map((s) => s.uid));
    const complete = Object.values(collections).every((c) => c.complete) &&
      stale.every((uid) => knownSources.has(uid));
    // failedStationIds implies an otherwise complete listing in BaseScraper.
    // Never send it on a short page, missing health record or unknown identity.
    if (!complete || !invalid) return { stations, prices, complete };

    const points = locations.rejected.map((loc) => loc.coordinates);
    const badTariffs = new Set(tariffs.rejected.map((t) => t.id));
    const badEvses = new Set(associations.rejected.flatMap((a) => a.evses.map((e) => e.evse_uid)));
    if (badTariffs.size) {
      for (const a of associations.items) {
        if (!badTariffs.has(a.tariff_id)) continue;
        for (const e of a.evses) badEvses.add(e.evse_uid);
      }
    }
    if (badEvses.size) {
      for (const loc of locations.items) {
        if (loc.charging_pool.some((pool) => pool.evses.some((e) => badEvses.has(e.uid)))) {
          points.push(loc.coordinates);
        }
      }
    }
    const protectedIds = points.length ? await nearbyStationIds(points) : [];
    return { stations, prices, complete, keepExternalIds: protectedIds, failedStationIds: protectedIds };
  }

  /**
   * Run the normal pipeline, then sweep (see BaseScraper.sweepEvRows): stale
   * `ocpdb-` rows, and the other German EV sources' rows this one replaces.
   * Germany has exactly one EV source at a time (germany-ev-source.ts), so
   * once OCPDB has landed those are pure duplicates.
   */
  async run(): Promise<ScraperResult> {
    const result = await super.run();
    if (result.incomplete || result.errors.length > 0) return result;

    try {
      const swept = await this.sweepEvRows({
        ownPrefix: "ocpdb-",
        retirePrefixes: otherGermanyEvPrefixes("ocpdb-"),
        minStations: MIN_STATIONS,
        runDurationMs: result.durationMs,
        label: "OCPDB",
      });
      result.incomplete = !swept;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[${this.source}] Cleanup failed: ${msg}`);
      result.errors.push(`Cleanup: ${msg}`);
    }
    return result;
  }
}
