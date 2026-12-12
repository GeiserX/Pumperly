import { PrismaPg } from "@prisma/adapter-pg";
import type { PoolClient } from "pg";
import { z } from "zod";
import { BaseScraper, maxSanePowerKw, type FetchResult, type RawStation, type ScraperResult } from "./base";

// ---------------------------------------------------------------------------
// OpenChargeMap (OCM) — EV charging station scraper
// ---------------------------------------------------------------------------
// API: https://api.openchargemap.io/v3/poi/
// Covers all countries. Used as the universal EV data source.
// API key required, passed as X-API-Key header.
// License: Open Data Commons Open Database License (ODbL)
//
// The API truncates every request at `maxresults` — silently. Small countries
// fit in one request; large ones (US ~50k operational POIs, DE/GB/FR >5k) do
// not. When the root query comes back at the cap we quadtree-tile: split the
// bounding box into 4 and refetch each tile (still filtered by countrycode),
// recursing on tiles that hit the cap again. Tiles share edges, so results
// are deduped by POI ID.
// ---------------------------------------------------------------------------

const BASE_URL = "https://api.openchargemap.io/v3/poi/";
const API_KEY = process.env.PUMPERLY_OCM_API_KEY ?? "";
const MAX_RESULTS = 5000; // OCM truncates each request at this size
// OCM's boundingbox count is only trustworthy for SMALL boxes. A box wider
// than ~2° silently under-reports — a whole-hemisphere box can return ~200
// when it truly holds thousands (and worse for boxes touching the antimeridian
// / poles). So an under-cap count on a large box must NOT be treated as
// "complete": force-subdivide any non-empty box wider than this threshold.
const rawTrustSpan = Number(process.env.PUMPERLY_OCM_TRUST_SPAN_DEG ?? "2");
const TRUST_SPAN_DEG = Number.isFinite(rawTrustSpan) && rawTrustSpan > 0 ? rawTrustSpan : 2;
const MIN_SPAN_DEG = 0.05; // ~5km floor: stop subdividing a still-capped box here
// Hard request budget per country per scrape run (env-tunable for ops/tests).
const rawMaxRequests = Number(process.env.PUMPERLY_OCM_MAX_REQUESTS ?? "800");
const MAX_REQUESTS = Number.isFinite(rawMaxRequests) && rawMaxRequests > 0 ? rawMaxRequests : 800;
// Per-country budget on ACTIVE fetch time (time actually spent requesting OCM,
// excluding time blocked on the shared concurrency gate below). Wall-clock
// would wrongly penalise a country for waiting its turn under serialisation.
const MAX_SCRAPE_MS = 15 * 60 * 1000;
const MAX_RETRIES_429 = 4; // retries on HTTP 429 (rate limit) before giving up
// Politeness delay between tile requests (ms); tests set it to 0. NaN or
// negative values (typos) fall back to the default instead of silently
// disabling throttling. OCM rate-limits (HTTP 429), so keep this well above 0.
const rawTileDelay = Number(process.env.PUMPERLY_OCM_TILE_DELAY_MS ?? "600");
const TILE_DELAY_MS = Number.isFinite(rawTileDelay) && rawTileDelay >= 0 ? rawTileDelay : 600;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Global concurrency gate shared across ALL OCM scrapers (every country uses
// this module). Every big country tiling at once floods OCM's shared rate
// limit and triggers an escalating 429 storm, so serialise OCM requests by
// default (concurrency 1). Tunable for ops. During a request's 429 backoff the
// slot is held on purpose — that pauses all OCM traffic and lets the shared
// limit recover instead of firing the next country straight into another 429.
const rawConcurrency = Number(process.env.PUMPERLY_OCM_MAX_CONCURRENCY ?? "1");
const OCM_MAX_CONCURRENCY =
  Number.isFinite(rawConcurrency) && rawConcurrency >= 1 ? Math.floor(rawConcurrency) : 1;

let ocmActive = 0;
const ocmWaiters: Array<() => void> = [];
function acquireOcmSlot(): Promise<void> {
  if (ocmActive < OCM_MAX_CONCURRENCY) {
    ocmActive++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => ocmWaiters.push(resolve));
}
function releaseOcmSlot(): void {
  const next = ocmWaiters.shift();
  if (next) {
    next(); // hand the slot straight to the next waiter (keeps ocmActive steady)
  } else {
    ocmActive--;
  }
}

interface BBox {
  latMin: number;
  lonMin: number;
  latMax: number;
  lonMax: number;
}

// Whole world as the tiling root — countrycode filtering makes off-country
// quadrants cheap near-empty responses, and it avoids per-country bbox data.
const WORLD: BBox = { latMin: -90, lonMin: -180, latMax: 90, lonMax: 180 };

function splitBox(b: BBox): BBox[] {
  const latMid = (b.latMin + b.latMax) / 2;
  const lonMid = (b.lonMin + b.lonMax) / 2;
  return [
    { latMin: b.latMin, lonMin: b.lonMin, latMax: latMid, lonMax: lonMid },
    { latMin: b.latMin, lonMin: lonMid, latMax: latMid, lonMax: b.lonMax },
    { latMin: latMid, lonMin: b.lonMin, latMax: b.latMax, lonMax: lonMid },
    { latMin: latMid, lonMin: lonMid, latMax: b.latMax, lonMax: b.lonMax },
  ];
}

// Widest side of a box in degrees — used to decide whether OCM's count for it
// can be trusted (small boxes) or must be subdivided further (large boxes).
function maxSpan(b: BBox): number {
  return Math.max(b.latMax - b.latMin, b.lonMax - b.lonMin);
}

// Minimal schema for the fields we actually consume. OCM payloads are messy
// (null/missing fields are common), so validate at the response boundary and
// drop malformed entries instead of crashing mid-tiling.
const PoiId = z.object({ ID: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]) });
const OCMPOISchema = z.object({
  ID: z.number(),
  OperatorInfo: z.object({ Title: z.string().nullish() }).nullish(),
  AddressInfo: z
    .object({
      Title: z.string().nullish(),
      AddressLine1: z.string().nullish(),
      Town: z.string().nullish(),
      StateOrProvince: z.string().nullish(),
      Postcode: z.string().nullish(),
      Latitude: z.number().nullish(),
      Longitude: z.number().nullish(),
    })
    .nullish(),
  // Power is a nice-to-have: a malformed Connections entry must not drop the POI.
  Connections: z.array(z.object({ PowerKW: z.number().nullish().catch(null) })).nullish().catch(null),
});

type OCMPOI = z.infer<typeof OCMPOISchema>;

interface OCMPage {
  pois: OCMPOI[];
  rawCount: number;
}

export class OCMScraper extends BaseScraper {
  readonly country: string;
  readonly source = "ocm";
  // Active fetch time for the current run (excludes time blocked on the gate),
  // measured against MAX_SCRAPE_MS. Reset at the start of each fetch().
  private activeMs = 0;

  constructor(country: string) {
    super();
    this.country = country;
  }

  // Gate every OCM request through the shared concurrency limiter and account
  // its active time (used by the per-country time budget). The slot is held for
  // the whole call, including any 429 backoff, so backpressure is global.
  private async fetchPage(bbox?: BBox): Promise<OCMPage> {
    await acquireOcmSlot();
    const activeStart = Date.now();
    try {
      return await this.fetchPageUngated(bbox);
    } finally {
      this.activeMs += Date.now() - activeStart;
      releaseOcmSlot();
    }
  }

  private async fetchPageUngated(bbox?: BBox): Promise<OCMPage> {
    const url = new URL(BASE_URL);
    url.searchParams.set("output", "json");
    url.searchParams.set("countrycode", this.country);
    url.searchParams.set("maxresults", String(MAX_RESULTS));
    url.searchParams.set("compact", "true");
    url.searchParams.set("verbose", "false");
    // Only include operational stations (StatusTypeID 50 = Operational)
    url.searchParams.set("statustypeid", "50");
    if (bbox) {
      // OCM bounding box format: (lat1,lon1),(lat2,lon2)
      url.searchParams.set(
        "boundingbox",
        `(${bbox.latMin},${bbox.lonMin}),(${bbox.latMax},${bbox.lonMax})`,
      );
    }

    // OCM rate-limits with HTTP 429. Retry the same request with backoff
    // (honouring Retry-After when present) so a transient limit doesn't abort
    // the whole country mid-tiling.
    let res: Response;
    for (let attempt = 0; ; attempt++) {
      res = await fetch(url.toString(), {
        headers: {
          "X-API-Key": API_KEY,
          Accept: "application/json",
          "User-Agent": "Pumperly/1.0",
        },
        signal: AbortSignal.timeout(120_000),
      });
      if (res.status !== 429) break;
      if (attempt >= MAX_RETRIES_429) {
        throw new Error(`OCM HTTP 429: rate limited after ${MAX_RETRIES_429} retries`);
      }
      const retryAfter = Number(res.headers.get("retry-after"));
      const waitMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : Math.min(30_000, 1000 * 2 ** attempt);
      console.warn(
        `[${this.source}] ${this.country}: HTTP 429 — backing off ${waitMs}ms (retry ${attempt + 1}/${MAX_RETRIES_429})`,
      );
      await sleep(waitMs);
    }

    if (!res.ok) {
      throw new Error(`OCM HTTP ${res.status}: ${await res.text().catch(() => "")}`);
    }

    // Validate at the boundary: reject non-array payloads outright (e.g. an
    // error object) and drop individual malformed POIs instead of letting
    // them crash the tiling/dedupe path downstream.
    const raw: unknown = await res.json();
    if (!Array.isArray(raw)) {
      throw new Error(`OCM: expected a JSON array, got ${typeof raw}`);
    }
    const pois: OCMPOI[] = [];
    let dropped = 0;
    for (const entry of raw) {
      const parsed = OCMPOISchema.safeParse(entry);
      if (parsed.success) {
        pois.push(parsed.data);
      } else {
        // Carry identifiable records through tiling, even when only
        // their ID is usable. An unreadable ID still blocks a sweep.
        const id = PoiId.safeParse(entry);
        if (id.success) pois.push(id.data);
        dropped++;
      }
    }
    if (dropped > 0) {
      console.warn(`[${this.source}] ${this.country}: dropped ${dropped} malformed POI(s)`);
    }
    return { pois, rawCount: raw.length };
  }

  async fetch(): Promise<FetchResult> {
    if (!API_KEY) {
      console.warn(`[${this.source}] PUMPERLY_OCM_API_KEY not set, skipping`);
      return { stations: [], prices: [], complete: false };
    }

    this.activeMs = 0; // reset the active-time budget for this run
    let requests = 1;
    const { pois: rootPois, rawCount: rootCount } = await this.fetchPage();
    let complete = rootPois.length === rootCount;
    const byId = new Map<number, OCMPOI>();
    for (const poi of rootPois) byId.set(poi.ID, poi);

    // Root query at the cap → the country is silently truncated. Tile it.
    if (rootCount >= MAX_RESULTS) {
      console.warn(
        `[${this.source}] ${this.country}: root query hit the ${MAX_RESULTS}-result cap — tiling`,
      );
      // Breadth-first so the request budget refines coverage evenly. Capped
      // tiles are merged anyway (dedupe makes the re-covering children
      // harmless) so budget exhaustion degrades to partial-but-kept data.
      const queue: BBox[] = splitBox(WORLD);
      // Empty child tiles are only credible if the final tiles collectively
      // account for every charger we saw in their parents.
      const leafIds = new Set<number>();
      let truncated = false;
      while (queue.length > 0) {
        // Bound by request count AND active fetch time — a large budget with
        // slow 120s responses would otherwise stall a scrape cycle for hours.
        // Active time (not wall-clock) so serialisation waits don't count.
        if (requests >= MAX_REQUESTS || this.activeMs > MAX_SCRAPE_MS) {
          truncated = true;
          break;
        }
        const box = queue.shift()!;
        if (TILE_DELAY_MS > 0) {
          await sleep(TILE_DELAY_MS);
        }
        requests++;
        const { pois, rawCount } = await this.fetchPage(box);
        if (pois.length !== rawCount) complete = false;
        for (const poi of pois) {
          if (poi.AddressInfo || !byId.has(poi.ID)) byId.set(poi.ID, poi);
        }
        // Subdivide when the box is capped (definitely more to find) OR when it
        // is non-empty and still too wide to trust its under-cap count — OCM
        // under-reports large boxes, so "< cap" only means "complete" once the
        // box is small. Stop at the min-span floor so a genuinely dense point
        // can't recurse forever.
        const capped = rawCount >= MAX_RESULTS;
        const tooWideToTrust = rawCount > 0 && maxSpan(box) > TRUST_SPAN_DEG;
        if (capped || tooWideToTrust) {
          if (maxSpan(box) / 2 >= MIN_SPAN_DEG) {
            queue.push(...splitBox(box));
          } else {
            truncated = true; // tiny box still capped — accept partial coverage
          }
        } else {
          for (const poi of pois) leafIds.add(poi.ID);
        }
      }
      if (truncated || leafIds.size !== byId.size) complete = false;
      if (truncated) {
        console.warn(
          `[${this.source}] ${this.country}: coverage may be partial — request budget (${MAX_REQUESTS}), time budget (${MAX_SCRAPE_MS / 60000}min) or min tile size reached`,
        );
      }
    }

    const stations: RawStation[] = [];
    const keepExternalIds: string[] = [];

    for (const poi of byId.values()) {
      const addr = poi.AddressInfo;
      const externalId = `ocm-${poi.ID}`;
      if (addr?.Latitude == null || addr.Longitude == null ||
          !Number.isFinite(addr.Latitude) || !Number.isFinite(addr.Longitude) ||
          Math.abs(addr.Latitude) > 90 || Math.abs(addr.Longitude) > 180) {
        keepExternalIds.push(externalId);
        continue;
      }
      const brand = poi.OperatorInfo?.Title?.trim() || null;
      const name =
        addr.Title?.trim() ||
        (brand ? `${brand} Charging` : `EV Charger ${poi.ID}`);

      const addressParts = [addr.AddressLine1, addr.Postcode].filter(Boolean);
      const address = addressParts.join(", ") || name;

      stations.push({
        externalId,
        name,
        brand,
        address,
        city: addr.Town?.trim() || "",
        province: addr.StateOrProvince?.trim() || null,
        latitude: addr.Latitude,
        longitude: addr.Longitude,
        stationType: "ev_charger",
        maxPowerKw: maxSanePowerKw((poi.Connections ?? []).map((c) => c.PowerKW)),
      });
    }

    console.log(
      `[${this.source}] ${this.country}: ${requests} request(s) → ${byId.size} POIs → ${stations.length} valid stations`,
    );

    // EV chargers don't have fuel prices — return empty prices array
    return { stations, prices: [], complete, keepExternalIds };
  }

  async run(): Promise<ScraperResult> {
    // The CLI and scheduler can overlap across processes. A confirmation of
    // an unchanged charger leaves no timestamp for an older sweep to see.
    // Hold a session lock through cleanup without keeping a transaction open
    // during the fetch. Sweep on that session so a lost lock cannot delete.
    const start = Date.now();
    const adapter = await new PrismaPg({ connectionString: process.env.DATABASE_URL! }).connect();
    let session: PoolClient | undefined;
    try {
      session = await adapter.underlyingDriver().connect();
      session.on("error", (err) => console.error(`[ocm] ${this.country}: lost refresh session`, err.message));
      await session.query("SELECT pg_advisory_lock(hashtext('pumperly:ocm'), hashtext($1))", [this.country]);
      return await this.runLocked(session);
    } catch (err) {
      return {
        country: this.country, source: this.source, stationsUpserted: 0, pricesUpserted: 0,
        durationMs: Date.now() - start, errors: [`Refresh: ${err instanceof Error ? err.message : String(err)}`],
      };
    } finally {
      session?.release(true); // Closing the connection releases its advisory lock.
      await adapter.dispose();
    }
  }

  private async runLocked(session: PoolClient): Promise<ScraperResult> {
    const result = await super.run();
    if (result.incomplete || result.errors.length) return result;

    try {
      const swept = await this.sweepEvRows({
        ownPrefix: "ocm-",
        retirePrefixes: [],
        minStations: 1,
        // Spread a large loss across runs so a brief omission has limited impact.
        maxRemovalShare: 0.05,
        runDurationMs: result.durationMs,
        label: "OpenChargeMap",
      }, session);
      result.incomplete = !swept;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push("Cleanup: " + message);
    }
    return result;
  }
}
