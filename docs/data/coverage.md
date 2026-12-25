---
title: "Fuel price and EV charger coverage by country and status"
description: "Check which countries have live fuel prices or EV chargers, which sources need a free API key, and which scrapers are blocked or down."
---

# Coverage and status

This page lists every country Pumperly supports, where its data comes from and whether that source works today. Use it to decide which countries to enable and to tell a broken source from a broken install.

Pumperly has two kinds of data. **Fuel prices** come from one scraper per country: a scraper is the piece of code that downloads a source and writes its stations and prices to the database. **EV charging locations** come from Open Charge Map for every country, plus official registries for Spain and Germany.

## Status labels {#status-labels}

Every source on this page carries one of these labels. The label describes what the scraper does on each run today.

| Status | What the scraper does |
|---|---|
| **Running** | Downloads the source and writes fresh prices on every run. |
| **Needs a key** | Works once you set an API key. Without it, every run fails and writes nothing. |
| **Running, partial** | Works, but the source covers only some of the country's stations. |
| **Blocked** | The source turns scrapers away. The scraper is not scheduled unless you [turn it on](#choosing-what-runs). |
| **Down** | The source is gone. The scraper is not scheduled unless you [turn it on](#choosing-what-runs). |
| **Down from Europe** | The source does not answer European servers. The scraper is scheduled, because it works from other places. |

A run that fails never deletes data. The prices from the last good run stay in the database, each with its date. The map shows a fuel price for up to 30 days after its last confirmation. After that the station stays on the map in grey, without a price. [What a failing source looks like](#what-a-failing-source-looks-like) explains how to spot one.

## Fuel prices {#fuel-prices}

The **key** column is the name the scheduler and the logs use for the scraper. The **every** column is the default interval between runs, from `DEFAULT_INTERVALS` in [`src/instrumentation-node.ts`](https://github.com/GeiserX/Pumperly/blob/main/src/instrumentation-node.ts). **Off** means the scraper does not run by default, because it is listed in [`src/scrapers/blocked.ts`](https://github.com/GeiserX/Pumperly/blob/main/src/scrapers/blocked.ts). The **default fuel** column is the fuel the map selects when it opens on that country, from [`src/lib/config.ts`](https://github.com/GeiserX/Pumperly/blob/main/src/lib/config.ts).

### Europe {#europe}

| Country | Key | Source | Currency | Every | Default fuel | Status |
|---|---|---|---|---|---|---|
| Austria | `AT` | [E-Control Spritpreisrechner](fuel-sources.md#austria) | EUR | 2 h | B7 | Running |
| Belgium | `BE` | [ANWB](fuel-sources.md#anwb) | EUR | 6 h | E10 | Running |
| Bosnia and Herzegovina | `BA` | [Fuelo.net](fuel-sources.md#fuelo) | BAM | Off | B7 | Blocked |
| Bulgaria | `BG` | [Fuelo.net](fuel-sources.md#fuelo) | EUR | Off | B7 | Blocked |
| Croatia | `HR` | [MZOE](fuel-sources.md#croatia) | EUR | 12 h | B7 | Running |
| Cyprus | `CY` | [Consumer Protection Service observatory](fuel-sources.md#cyprus) | EUR | Off | E5 | Blocked |
| Czech Republic | `CZ` | [Fuelo.net](fuel-sources.md#fuelo) | CZK | Off | E5 | Blocked |
| Denmark | `DK` | [FuelPrices.dk](fuel-sources.md#denmark) | DKK | 6 h | E10 | Needs a key |
| Estonia | `EE` | [Fuelo.net](fuel-sources.md#fuelo) | EUR | Off | E5 | Blocked |
| Finland | `FI` | [polttoaine.net](fuel-sources.md#finland) | EUR | 12 h | E10 | Running |
| France | `FR` | [data.economie.gouv.fr](fuel-sources.md#france) | EUR | 1 h | E10 | Running |
| Germany | `DE` | [Tankerkoenig](fuel-sources.md#germany) | EUR | 1 h | E5 | Needs a key |
| Greece | `GR` | [FuelGR](fuel-sources.md#greece) | EUR | 12 h | B7 | Running |
| Hungary | `HU` | [Fuelo.net](fuel-sources.md#fuelo) | HUF | Off | E5 | Blocked |
| Iceland | `IS` | [Gasvaktin](fuel-sources.md#iceland) | ISK | 6 h | B7 | Running |
| Ireland | `IE` | [Pick A Pump](fuel-sources.md#ireland) | EUR | Off | B7 | Blocked |
| Italy | `IT` | [MIMIT](fuel-sources.md#italy) | EUR | 12 h | B7 | Running |
| Latvia | `LV` | [Fuelo.net](fuel-sources.md#fuelo) | EUR | Off | E5 | Blocked |
| Lithuania | `LT` | [Lithuanian Energy Agency (LEA)](fuel-sources.md#lithuania) | EUR | 6 h | E5 | Running |
| Luxembourg | `LU` | [ANWB](fuel-sources.md#anwb) | EUR | 12 h | E10 | Running |
| Moldova | `MD` | [ANRE](fuel-sources.md#moldova) | MDL | 12 h | B7 | Running |
| Netherlands | `NL` | [ANWB](fuel-sources.md#anwb) | EUR | 6 h | E10 | Running |
| North Macedonia | `MK` | [Fuelo.net](fuel-sources.md#fuelo) | MKD | Off | B7 | Blocked |
| Norway | `NO` | [DrivstoffAppen](fuel-sources.md#norway) | NOK | Off | E5 | Down |
| Poland | `PL` | [Fuelo.net](fuel-sources.md#fuelo) | PLN | Off | E5 | Blocked |
| Portugal | `PT` | [DGEG](fuel-sources.md#portugal) | EUR | 12 h | B7 | Running |
| Romania | `RO` | [Peco Online](fuel-sources.md#romania) | RON | 12 h | B7 | Running |
| Serbia | `RS` | [NIS and CenaGoriva.com](fuel-sources.md#serbia) | RSD | 12 h | E5 | Running |
| Slovakia | `SK` | [Fuelo.net](fuel-sources.md#fuelo) | EUR | Off | E5 | Blocked |
| Slovenia | `SI` | [goriva.si](fuel-sources.md#slovenia) | EUR | 6 h | B7 | Running |
| Spain | `ES` | [MITECO](fuel-sources.md#spain) | EUR | 12 h | B7 | Running |
| Sweden | `SE` | [bensinpriser.nu](fuel-sources.md#sweden) | SEK | Off | E5 | Blocked |
| Switzerland | `CH` | [Fuelo.net](fuel-sources.md#fuelo) | CHF | Off | E5 | Blocked |
| Turkey | `TR` | [Fuelo.net](fuel-sources.md#fuelo) | TRY | Off | B7 | Blocked |
| United Kingdom | `GB` | [CMA open data](fuel-sources.md#united-kingdom) | GBP | 4 h | E5 | Running, partial |

For the Fuelo countries the currency column is the scraper's fallback. The Fuelo scraper reads the currency from each price label and only uses the fallback when the label shows none it recognises.

### Outside Europe {#outside-europe}

| Country | Key | Source | Currency | Every | Default fuel | Status |
|---|---|---|---|---|---|---|
| Argentina | `AR` | [Secretaría de Energía](fuel-sources.md#argentina) | ARS | 12 h | E5 | Down from Europe |
| Australia, Western Australia | `AU` | [FuelWatch](fuel-sources.md#australia-western-australia) | AUD | 12 h | E10 | Running |
| Australia, New South Wales | `AU_NSW` | [FuelCheck](fuel-sources.md#australia-new-south-wales) | AUD | 12 h | E10 | Needs a key |
| Mexico | `MX` | [CRE](fuel-sources.md#mexico) | MXN | 12 h | E5 | Running |
| Taiwan | `TW` | [CPC Corporation](fuel-sources.md#taiwan) | TWD | 12 h | E5 | Running |

The United States has no fuel prices. It has [EV charging locations only](#ev-charging).

### Notes on the statuses {#status-notes}

These statuses were last checked in December 2026.

**Blocked: the eleven Fuelo countries.** Switzerland, Poland, the Czech Republic, Hungary, Bulgaria, Slovakia, Estonia, Latvia, Bosnia and Herzegovina, North Macedonia and Turkey all come from Fuelo.net. Since 26 June 2026 Fuelo answers the station-list request with HTTP 403, and its `robots.txt` disallows the endpoint. Pumperly respects that. [What was checked instead](#alternatives-checked) lists the other sources looked at for these countries.

**Blocked: Sweden.** bensinpriser.nu changed its map feed in November 2026. The feed now holds a price level from 0 to 3 for each station, not a price. The station pages that still show prices sit behind a bot check.

**Blocked: Cyprus.** The Consumer Protection Service replaced its price form in October 2026. The [new site](https://petroleumprices.meci.gov.cy/) asks for a captcha. The service also offers an XML feed [on application](https://www.data.gov.cy/dataset/432).

**Blocked: Ireland.** Pick A Pump rejects scrapers with HTTP 403, and its `robots.txt` disallows them. No open alternative was found.

**Down: Norway.** The DrivstoffAppen public API is retired. Its old endpoints answer HTTP 404, and its successor requires authorisation Pumperly cannot obtain. Norway has no official station-level price dataset.

**Partial: United Kingdom.** The retailers' voluntary feeds are being replaced by the statutory [Fuel Finder](https://www.gov.uk/guidance/access-the-latest-fuel-prices-and-forecourt-data-via-api-or-email) scheme, and several have been switched off or no longer change. Pumperly still reads six, but only Asda, Esso and SGN were updating regularly on 22 December 2026. See [the state of each feed](fuel-sources.md#united-kingdom). Fuel Finder covers every station, but it needs a GOV.UK One Login account, and Pumperly has no scraper for it yet.

**Down from Europe: Argentina.** The government server at `datos.energia.gob.ar` drops connections from European addresses. The scraper works from a server in the Americas.

**Needs a key: Germany.** The Tankerkoenig API requires a free `TANKERKOENIG_API_KEY`. Without it, every German fuel run fails. German EV chargers need no key.

**Needs a key: Denmark.** FuelPrices.dk requires a free `FUELPRICES_DK_API_KEY`. Without the key, the scraper falls back to the DrivstoffAppen API, which is the same retired API as Norway's, so the fallback fails too.

**Needs a key: New South Wales.** FuelCheck requires both `NSW_FUEL_API_KEY` and `NSW_FUEL_API_SECRET`. Without them only Western Australian prices update. The two Australian states are separate scrapers, so one failing never touches the other's prices.

[API keys](../configuration/api-keys.md) explains how to get each key and where to set it.

### What was checked instead {#alternatives-checked}

A replacement needs current prices for each station, open access and terms that allow reuse. In December 2026 Lithuania was the only blocked country with such a source. None was found for the others:

| Country | What exists |
|---|---|
| Bosnia and Herzegovina | The Federation's price API needs a login. |
| Bulgaria | The revenue agency publishes daily averages. |
| Czech Republic | Price caps. The ministry's station data is not published. |
| Estonia | Only proposals for a register. |
| Hungary | Monthly averages from the tax authority. |
| Ireland | The consumer authority is studying a price comparison scheme. |
| Latvia | Averages per company on the open data portal. |
| North Macedonia | One national maximum price. |
| Norway | No register. Monthly national averages only. |
| Poland | National price caps. |
| Slovakia | Averages and caps. |
| Sweden | Only a proposal for a register. |
| Switzerland | Crowdsourced prices with no open licence. |
| Turkey | Prices per province and distributor, with no reuse terms found. |

If you know of an official source that is missing here, please [open an issue](https://github.com/GeiserX/Pumperly/issues).

## EV charging {#ev-charging}

EV chargers come from three sources. Every fuel country above also gets EV chargers, and so does the United States.

| Region | Key | Source | Every | Needs |
|---|---|---|---|---|
| Every supported country and the United States | `EV_<code>`, for example `EV_FR` | [Open Charge Map](ev-sources.md#open-charge-map) | 24 h | `PUMPERLY_OCM_API_KEY` |
| Spain | `EV_ES_REVE` | [Mapa REVE](ev-sources.md#mapa-reve) | 1 h | `PUMPERLY_REVE_API_KEY` |
| Germany | `EV_DE_OCPDB` | [Open ChargePoint Database](ev-sources.md#ocpdb), with prices | 6 h | nothing |
| Germany, opt-in | `EV_DE_BNETZA` | [BNetzA Ladesäulenregister](ev-sources.md#bnetza) | 24 h | nothing |

Spain and Germany each use exactly one EV source at a time:

- **Spain** uses Mapa REVE when `PUMPERLY_REVE_API_KEY` is set, and Open Charge Map otherwise.
- **Germany** uses OCPDB by default. Set `PUMPERLY_DE_EV_SOURCE=bnetza` for the BNetzA register, or `ocm` for Open Charge Map.

Without `PUMPERLY_OCM_API_KEY`, the Open Charge Map scrapers still run on schedule but write nothing. German chargers from OCPDB or BNetzA still load, because those sources need no key.

Only German chargers from OCPDB have prices: the cheapest ad-hoc tariff per kWh, with any session and per-minute fees. Chargers from every other source have none. [EV charging sources](ev-sources.md) covers each source in detail.

## Community datasets {#community-datasets}

Places with no source to scrape can be added as committed data files under [`src/scrapers/data/`](https://github.com/GeiserX/Pumperly/tree/main/src/scrapers/data). Each dataset registers its own scraper, keyed `STATIC_<SOURCE>`, and writes only its own rows. The repository ships with no datasets registered yet. [`src/scrapers/data/README.md`](https://github.com/GeiserX/Pumperly/blob/main/src/scrapers/data/README.md) explains the format, and [Adding a country](adding-a-country.md) covers the wider process.

## Choosing what runs {#choosing-what-runs}

By default every fuel scraper runs, including both Australian states, except the Blocked and Down ones. Each country also gets one EV source: Open Charge Map everywhere, including the United States, except that Germany uses OCPDB and Spain uses Mapa REVE when its key is set. These settings narrow that down:

| Setting | Effect |
|---|---|
| `PUMPERLY_ENABLED_COUNTRIES` | Comma-separated country codes. Each code enables its fuel scraper and its EV scraper. `US` enables EV chargers for the United States. |
| `PUMPERLY_EV_ENABLED=0` | Turns off every EV scraper, including Mapa REVE, OCPDB and BNetzA. |
| `PUMPERLY_SCRAPE_INTERVAL_<KEY>` | Sets one scraper's interval in hours, using the key from the tables above. `0` stops that scraper. A positive value also turns on a Blocked or Down scraper. |
| `PUMPERLY_SCRAPE_INTERVAL_HOURS` | Sets the interval for every scraper that has no per-key override. `0` stops all automatic scraping. It does not turn on a Blocked or Down scraper. |

!!! warning "Listing `AU` does not enable New South Wales"
    `PUMPERLY_ENABLED_COUNTRIES` matches scraper keys exactly. `AU` enables the Western Australia scraper only. To keep New South Wales, list `AU_NSW` as well, for example `PUMPERLY_ENABLED_COUNTRIES=AU,AU_NSW`.

!!! tip "Turn a blocked source back on"
    When a source opens again, set its interval. For example, `PUMPERLY_SCRAPE_INTERVAL_NO=6` runs the Norwegian scraper every 6 hours.

!!! tip "Stop requests that cannot work for you"
    A scraper with a missing key or an unreachable source still runs and fails each time. `PUMPERLY_SCRAPE_INTERVAL_AU_NSW=0` stops New South Wales if you have no key, and `PUMPERLY_SCRAPE_INTERVAL_AR=0` stops Argentina if your server is in Europe. The last prices those scrapers wrote stay in the database.

[Countries and scrape schedule](../configuration/countries-and-schedule.md) covers these settings in full, and [Environment variables](../reference/environment-variables.md) lists their defaults.

## What a failing source looks like {#what-a-failing-source-looks-like}

After every run the scheduler logs one summary line per scraper. A healthy run reports `OK`:

```text
[scraper] FR: OK — 1234 stations, 5678 prices in 12.3s
```

A failing run reports its error count instead, and the scraper's own lines above it say why:

```text
[scraper] AR: 1 error(s) — 0 stations, 0 prices in 12.3s
```

The flow below shows what each outcome does to the data.

```mermaid
flowchart TD
    A[Scheduled run starts] --> B{Source answers<br>with usable data?}
    B -- No --> C[Run fails, error logged]
    C --> D[Nothing written.<br>Last prices stay in the database]
    B -- Yes --> E[Prices checked against<br>plausible ranges]
    E --> F[Stations upserted.<br>This source's prices synced in one transaction]
```

A source that returns an answer with no stations in it is treated as a failure too, so an empty reply can never wipe a country. [How scrapers work](how-scrapers-work.md) explains the full run, and [Monitoring and troubleshooting](../operations/troubleshooting.md) covers reading the logs.
