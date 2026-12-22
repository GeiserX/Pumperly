/**
 * Scrapers whose source refuses or no longer publishes per-station prices.
 * They are not scheduled, so they send no pointless requests. Their code
 * stays: PUMPERLY_SCRAPE_INTERVAL_XX=12 turns one back on, and so does
 * removing it here once the source opens up. The global interval does not.
 *
 * Reasons and what we checked: docs/data/coverage.md.
 */
export const BLOCKED_SCRAPERS: ReadonlySet<string> = new Set([
  // Fuelo.net: 403 to our User-Agent, robots.txt disallows the endpoint
  "BA", "BG", "CH", "CZ", "EE", "HU", "LV", "MK", "PL", "SK", "TR",
  "CY", // the observatory moved behind a captcha
  "IE", // Pick A Pump: Cloudflare 403, robots.txt disallows
  "NO", // DrivstoffAppen: the API needs an account
  "SE", // bensinpriser.nu: the feed no longer carries prices
]);
