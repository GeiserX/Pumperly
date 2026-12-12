interface RateTable {
  rates: Record<string, number>;
  source: Record<string, "ecb" | "approx">;
  date: string;
}

let cached: { data: RateTable; fetchedAt: number } | undefined;
type RateResult = (RateTable & { stale?: true }) | null;
let pending: Promise<RateResult> | undefined;
let retryAt = 0;
const RETRY_DELAY = 5 * 60 * 1000;
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

async function fetchRates(): Promise<RateTable> {
  const res = await fetch(ECB_URL, { cache: "no-store", signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`ECB returned ${res.status}`);
  const xml = await res.text();

  const date = xml.match(/<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1];
  if (!date || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error("Invalid ECB reference date");
  }

  const rates: Record<string, number> = { EUR: 1 };
  const source: RateTable["source"] = { EUR: "ecb" };
  const rateRegex = /<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g;
  for (const [, code, value] of xml.matchAll(rateRegex)) {
    const rate = Number(value);
    if (code === "EUR" || !Number.isFinite(rate) || rate <= 0) continue;
    rates[code] = rate;
    source[code] = "ecb";
  }
  if (Object.keys(rates).length === 1) throw new Error("No usable ECB rates");

  // Keep published values (including ISK) in preference to fixed estimates.
  const fallback = { BAM: 1.95583, MKD: 61.5, RSD: 117, ARS: 1200, MDL: 19.5, ISK: 140, TWD: 36 };
  for (const [code, rate] of Object.entries(fallback)) {
    if (rates[code] != null) continue;
    rates[code] = rate;
    source[code] = "approx";
  }
  return { rates, source, date };
}

function staleRates(): RateResult {
  return cached ? { ...cached.data, stale: true } : null;
}

async function refreshRates(): Promise<RateResult> {
  try {
    const data = await fetchRates();
    cached = { data, fetchedAt: Date.now() };
    retryAt = 0;
    return data;
  } catch (err) {
    retryAt = Date.now() + RETRY_DELAY;
    console.error("[exchange-rates] Failed to fetch ECB rates:", err);
    return staleRates();
  }
}

/** Share the refresh and its failure handling across all callers. */
export async function getExchangeRates(): Promise<RateResult> {
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL) return cached.data;
  if (Date.now() < retryAt) return staleRates();
  if (pending) return pending;

  const p = refreshRates();
  pending = p;
  try {
    return await p;
  } finally {
    if (pending === p) pending = undefined;
  }
}

const euroOnly = { EUR: 1 };

/** Use the last snapshot immediately and refresh in the background when needed. */
export function stationRates(rows: { price: number | null; currency: string }[]): Record<string, number> {
  if (!rows.some((row) => row.price != null && row.currency !== "EUR")) return euroOnly;
  void getExchangeRates();
  return cached?.data.rates ?? euroOnly;
}

/** Only a price sort with no snapshot needs to wait before querying the database. */
export async function priceSortRates(): Promise<Record<string, number>> {
  const refresh = getExchangeRates();
  if (cached) return cached.data.rates;
  return (await refresh)?.rates ?? euroOnly;
}

export function stationPrice(row: { price: number | null; currency: string }, rates: Record<string, number>) {
  if (row.price == null) return {};
  const rate = rates[row.currency];
  return { price: row.price, priceEur: rate ? row.price / rate : null };
}
