// A fuel price nobody has confirmed for this long is no longer a price to act
// on. The row stays in the database, but no API answer shows it as current.
export const FUEL_PRICE_MAX_AGE_DAYS = 30;

// Sources that another source replaced under different station ids. Their
// stations would sit on the map a second time, next to the new ones.
const REPLACED_SOURCES = ["fuelo_lt"]; // Lithuania reads LEA since December 2026

/**
 * SQL condition: this fuel price was confirmed recently enough to show.
 * `price` and `source` are the aliases of fuel_prices and price_sources, the
 * latter joined only for rows with use_source_time. GREATEST skips NULL, so a
 * source without a marker counts by the date of the row.
 *
 * EV queries do not use this: charger tariffs change rarely, and the EV
 * scrapers remove what their source no longer lists.
 */
export function freshFuelPriceSql(price: string, source: string): string {
  return `GREATEST(${price}.reported_at, ${source}.confirmed_at) >= now() - interval '${FUEL_PRICE_MAX_AGE_DAYS} days'`;
}

/** SQL condition: this price does not come from a replaced source. */
export function currentSourceSql(price: string): string {
  return `${price}.source NOT IN (${REPLACED_SOURCES.map((s) => `'${s}'`).join(", ")})`;
}
