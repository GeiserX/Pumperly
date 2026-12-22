# Countries and scrape schedule

This page covers which scrapers run, how often they run, and what the map shows when it first opens. All of it is set with environment variables. The full list, with every default, is in [Environment variables](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md>).

## How scraping is scheduled

A scraper is the code that downloads one source's stations and prices and writes them to the database. Pumperly has no separate scraper container. The scrapers run inside the app process, started by [`src/instrumentation.ts`](<https://github.com/GeiserX/Pumperly/blob/main/src/instrumentation.ts>) when the server boots.

```
flowchart TD
    A[App starts] --> B{PUMPERLY_SCRAPE_INTERVAL_HOURS = 0?}
    B -- yes --> Z[No scraping at all]
    B -- no --> C[Build the list of scraper keys<br>from PUMPERLY_ENABLED_COUNTRIES]
    C --> D[Keep one EV source for Spain<br>and one for Germany]
    D --> E[For each key, work out its interval]
    E --> F{Interval above 0?}
    F -- no --> G[Key is skipped]
    F -- yes --> H[First run after 10 s plus 5 s<br>per earlier key in the list]
    H --> I[Repeat every interval]
```

Some details matter in practice:

- **Start-up is staggered.** The first scraper starts 10 seconds after boot, and each following one 5 seconds later. With every scraper enabled, the last one starts several minutes after boot. This keeps the database from being hit by all of them at once.
- **Runs never overlap.** If a run is still going when its next turn comes, that turn is skipped and the log says `previous run still in progress — skipping this tick`.
- **One process, one scheduler.** Run a single app replica. Two replicas would each run every scraper. The Helm chart defaults to one replica and the `Recreate` update strategy for this reason.
- **A failed run changes nothing.** A scraper that fails, or that gets an empty answer, stops before it replaces any rows. The last good data stays on the map. See [How scrapers work](<https://geiserx.github.io/Pumperly/data/how-scrapers-work/index.md>).

## Scraper keys

Each scheduled scraper has a key. You use keys in [`PUMPERLY_ENABLED_COUNTRIES`](<#choosing-countries>) and in [per-scraper intervals](<#how-often-scrapers-run>).

| Key | What it scrapes | Example |
| --- | --- | --- |
| `<CC>` | Fuel prices for one country, from that country's source | `ES`, `FR`, `AU` |
| `AU_NSW` | Fuel prices for New South Wales. `AU` covers Western Australia only. | `AU_NSW` |
| `EV_<CC>` | EV chargers for one country from Open Charge Map | `EV_FR`, `EV_US` |
| `EV_ES_REVE` | Spain's chargers from Mapa REVE, the official registry | `EV_ES_REVE` |
| `EV_DE_BNETZA` | Germany's chargers from the BNetzA Ladesäulenregister | `EV_DE_BNETZA` |
| `EV_DE_OCPDB` | Germany's chargers and their prices from the Open ChargePoint Database | `EV_DE_OCPDB` |
| `STATIC_<SOURCE>` | A community dataset committed to the repository | none ship today |

`<CC>` is an [ISO 3166-1 alpha-2](<https://en.wikipedia.org/wiki/ISO_3166-1_alpha-2>) country code. The 39 fuel-price countries are listed in [the country table](<#default-country-and-fuel>). The United States has chargers only, under `EV_US`, because it has no national fuel price source.

Static datasets are registered from [`src/scrapers/data/index.ts`](<https://github.com/GeiserX/Pumperly/blob/main/src/scrapers/data/index.ts>). The list is empty in the shipped code. [`src/scrapers/data/README.md`](<https://github.com/GeiserX/Pumperly/blob/main/src/scrapers/data/README.md>) explains how one is added.

## Choosing countries

[`PUMPERLY_ENABLED_COUNTRIES`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_enabled_countries>) picks which scraper keys run.

When it is **unset or empty**, every scraper key runs. That is every fuel country except the [blocked ones](<#blocked-sources>), `AU_NSW`, every `EV_` key including `EV_US`, and any static dataset.

When it is **set**, the value is a comma-separated list. These rules apply:

1. Case and surrounding spaces do not matter. `es, fr` is the same as `ES,FR`.
2. Each entry that matches a scraper key enables it.
3. A plain code such as `FR` also enables `EV_FR`, if that key exists. This is how `US` works: it has no fuel scraper, but it enables `EV_US`.
4. `EV_` keys can be listed on their own. `EV_FR` without `FR` gives French chargers and no French fuel prices.
5. Entries that match nothing are ignored, and nothing is logged. Check the spelling: `UK` is not a key, `GB` is.
6. `AU` does not include New South Wales. Add `AU_NSW` to the list for it.
7. If no entry matches, no scraper runs at all.

With [`PUMPERLY_EV_ENABLED=0`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_ev_enabled>), rule 3 is off and every `EV_` key is dropped, even one you listed.

| `PUMPERLY_ENABLED_COUNTRIES` | Scrapers that run |
| --- | --- |
| unset | All of them |
| `ES` | Spain's fuel prices and Spain's chargers |
| `ES,PT,FR` | Fuel prices and chargers for the three countries |
| `AU,AU_NSW` | Fuel prices for Western Australia and New South Wales, and Australia's chargers |
| `US` | Chargers in the United States only |
| `EV_DE` | Germany's chargers only, from OCPDB by default |
| `ES,XX` | Same as `ES`. `XX` is ignored. |

The value also sets the `enabledCountries` list that [`/api/config`](<https://geiserx.github.io/Pumperly/reference/api/index.md>) and `/api/stats` report. That list only holds the 39 fuel-price country codes, so `US`, `AU_NSW` and `EV_` entries never appear in it.

> [!WARNING]
>
> **Removing a country does not remove its stations**
>
> The map reads stations straight from the database and does not filter them by country. Taking a country out of the list stops its scrapers, but its stations stay visible, and so do its fuel prices until they are 30 days old. To remove them, delete the rows. Prices are deleted with their stations.
>
> ```
> DELETE FROM stations WHERE country = 'XX';
> ```
>
> Replace `XX` with the country code. Back up first: see [Backing up the database](<https://geiserx.github.io/Pumperly/operations/backup-and-restore/index.md>).

Some sources are blocked upstream, so a country can be enabled and still get no fresh prices. [Coverage and status](<https://geiserx.github.io/Pumperly/data/coverage/index.md>) lists them.

## Spain and Germany: one EV source each

Spain and Germany each have more than one possible charger source: Open Charge Map, which is crowdsourced, and an official one. Germany has two official ones, the BNetzA register and OCPDB, which contains that register. The sources overlap heavily, so running two would put two pins on most chargers. The scheduler always keeps exactly one per country. Listing several keys does not change that.

| Country | Official source | Picked when | Otherwise |
| --- | --- | --- | --- |
| Spain | Mapa REVE (`EV_ES_REVE`) | [`PUMPERLY_REVE_API_KEY`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_reve_api_key>) is set | Open Charge Map (`EV_ES`) |
| Germany | Open ChargePoint Database (`EV_DE_OCPDB`) | Always, unless the next column applies | The BNetzA register (`EV_DE_BNETZA`) when [`PUMPERLY_DE_EV_SOURCE=bnetza`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_de_ev_source>), Open Charge Map (`EV_DE`) when it is `ocm` |

The log shows the choice at start-up:

```
[scraper] Spain EV: using Mapa REVE (official registry) instead of OpenChargeMap
[scraper] Germany EV: using OCPDB (BNetzA register + operator feeds, with prices)
```

Each official source deletes the other sources' rows for its country once it has taken over:

- **OCPDB** is read in full every 6 hours. Its first healthy run replaces the whole country and deletes the Open Charge Map and BNetzA rows. "Healthy" means it listed at least [`PUMPERLY_OCPDB_MIN_STATIONS`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_ocpdb_min_stations>) stations.
- **BNetzA** arrives as one daily file. Its first healthy run replaces the whole country and deletes the Open Charge Map and OCPDB rows. "Healthy" means it listed at least [`PUMPERLY_BNETZA_MIN_STATIONS`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_bnetza_min_stations>) stations.
- **REVE** fills in over many hourly runs. Open Charge Map's Spanish rows stay on the map until REVE holds [`PUMPERLY_REVE_CUTOVER_RATIO`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_reve_cutover_ratio>) of the registry, 95% by default. Until then, expect two pins on many Spanish chargers. [API keys](<https://geiserx.github.io/Pumperly/configuration/api-keys/index.md#mapa-reve-spain>) has the timing.

> [!WARNING]
>
> **Switching back leaves the official rows behind**
>
> Open Charge Map deletes nothing when you switch back to it. It adds its own rows, and most chargers get two pins. After switching Germany to `ocm`, or removing the REVE key, delete the official rows yourself. Switching between `ocpdb` and `bnetza` needs nothing: each deletes the other's rows.
>
> ```
> -- Germany, after PUMPERLY_DE_EV_SOURCE=ocm
> DELETE FROM stations
> WHERE country = 'DE' AND station_type = 'ev_charger'
>   AND (external_id LIKE 'ocpdb-%' OR external_id LIKE 'bnetza-%');
>
> -- Spain, after removing PUMPERLY_REVE_API_KEY
> DELETE FROM stations
> WHERE country = 'ES' AND station_type = 'ev_charger' AND external_id LIKE 'reve-%';
> ```

## How often scrapers run

Each scraper key gets an interval in hours. The first rule that applies wins:

1. [`PUMPERLY_SCRAPE_INTERVAL_<KEY>`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_scrape_interval_key>) for that key, for example `PUMPERLY_SCRAPE_INTERVAL_FR`.
2. Off, for a key whose source is [blocked](<#blocked-sources>).
3. [`PUMPERLY_SCRAPE_INTERVAL_HOURS`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_scrape_interval_hours>), if it is above 0.
4. The key's default, from `DEFAULT_INTERVALS` in [`src/instrumentation-node.ts`](<https://github.com/GeiserX/Pumperly/blob/main/src/instrumentation-node.ts>).
5. 12 hours, for a key with no default, such as a static dataset.

The defaults follow how often each source changes:

| Default | Scraper keys |
| --- | --- |
| 1 hour | `FR`, `DE`, `EV_ES_REVE` |
| 2 hours | `AT` |
| 4 hours | `GB` |
| 6 hours | `SI`, `NL`, `BE`, `DK`, `LT`, `IS`, `EV_DE_OCPDB` |
| Off | `BA`, `BG`, `CH`, `CY`, `CZ`, `EE`, `HU`, `IE`, `LV`, `MK`, `NO`, `PL`, `SE`, `SK`, `TR` |
| 12 hours | every other fuel key, including `AU_NSW` |
| 24 hours | every `EV_<CC>` key and `EV_DE_BNETZA` |

### Blocked sources

Some sources refuse scrapers or no longer exist. Their scrapers are listed in [`src/scrapers/blocked.ts`](<https://github.com/GeiserX/Pumperly/blob/main/src/scrapers/blocked.ts>), and the scheduler leaves them out so that it does not send requests that cannot work. [Coverage and status](<https://geiserx.github.io/Pumperly/data/coverage/index.md#status-notes>) gives the reason for each one.

To turn one back on, give its key an interval, for example `PUMPERLY_SCRAPE_INTERVAL_NO=6`. The global interval does not turn them on.

### Turning scraping off

| Setting | Effect |
| --- | --- |
| `PUMPERLY_SCRAPE_INTERVAL_HOURS=0` | No scraper runs, not even ones with their own interval. The log says `automatic scraping disabled`. |
| `PUMPERLY_SCRAPE_INTERVAL_<KEY>=0` | That key does not run. A negative value does the same. |
| `PUMPERLY_EV_ENABLED=0` | No EV charger scraper runs. Fuel scrapers are unaffected. |

Turning scraping off is useful for a read-only copy of the database, or while you restore a backup.

### Changing intervals

Intervals are in hours and may be decimals. `0.5` is every 30 minutes.

```
services:
  app:
    environment:
      PUMPERLY_SCRAPE_INTERVAL_HOURS: "6"      # every running scraper every 6 h
      PUMPERLY_SCRAPE_INTERVAL_FR: "0.5"       # France every 30 min
      PUMPERLY_SCRAPE_INTERVAL_EV_ES_REVE: "1" # keep REVE hourly
      PUMPERLY_SCRAPE_INTERVAL_AR: "0"         # never scrape Argentina
```

```
config:
  scrapeIntervalHours: "6"
extraEnv:
  - name: PUMPERLY_SCRAPE_INTERVAL_FR
    value: "0.5"
  - name: PUMPERLY_SCRAPE_INTERVAL_EV_ES_REVE
    value: "1"
  - name: PUMPERLY_SCRAPE_INTERVAL_AR
    value: "0"
```

> [!WARNING]
>
> **A global interval also moves REVE**
>
> `PUMPERLY_SCRAPE_INTERVAL_HOURS` applies to every running key, including `EV_ES_REVE`. REVE's API allows five requests an hour, so its scraper is built to run hourly. The page window advances once per configured interval. Longer intervals slow the backfill. Shorter intervals can hit the hourly rate limit. If you set a global interval and use REVE, add `PUMPERLY_SCRAPE_INTERVAL_EV_ES_REVE=1`.

> [!NOTE]
>
> **Interval limits**
>
> Positive intervals must be at least 1 minute and at most about 596 hours. The scheduler warns and ignores empty, malformed or out-of-range overrides. It then uses the next setting in order of priority.

### Running a scraper by hand

In a source checkout, the scraper CLI runs one or more scrapers once and exits. It reads `.env` from the repository root.

```
npm run scraper:run -- --country=ES
npm run scraper:run -- --country=ES,EV_ES
npm run scraper:run -- --country=all
```

The CLI differs from the scheduler in these ways:

- It ignores `PUMPERLY_ENABLED_COUNTRIES` and every interval.
- An unknown key stops it with an error that lists the valid keys.
- `AU` runs both Australian scrapers, Western Australia and New South Wales.
- It has no `AU_NSW` key and does not run `STATIC_` datasets.
- `all` keeps one EV source each for Spain and Germany, as the scheduler does. Naming `EV_ES` or `EV_DE` directly runs it anyway.
- `all` leaves out the [blocked sources](<#blocked-sources>). Naming one directly runs it.

The Docker image ships the built app only, not the scraper CLI. See [Run from source](<https://geiserx.github.io/Pumperly/development/index.md#run-from-source>).

## Default country and fuel

[`PUMPERLY_DEFAULT_COUNTRY`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_default_country>) sets where the map opens. It uses the centre and zoom from `COUNTRIES` in [`src/lib/config.ts`](<https://github.com/GeiserX/Pumperly/blob/main/src/lib/config.ts>). The default is `ES`.

- Use an upper-case code from the table below. The value is not upper-cased for you.
- An unknown code opens the map on Spain, with Spain's default fuel.
- The default country does not need to be in `PUMPERLY_ENABLED_COUNTRIES`, and it does not limit what the map shows.

[`PUMPERLY_DEFAULT_FUEL`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_default_fuel>) sets the fuel selected when the map opens. Without it, the default country's fuel is used. Visitors can change the fuel at any time, and a [share link](<https://geiserx.github.io/Pumperly/using/links/index.md>) that names a fuel wins over the default. The value is not checked, so copy a code from [Fuel types](<https://geiserx.github.io/Pumperly/reference/fuel-types/index.md>). `EV` opens on the charger layer.

> [!NOTE]
>
> **Countries, default fuel and default fuel scrape interval**
>
> | Code | Country | Default fuel | Fuel scrape interval |
> | --- | --- | --- | --- |
> | `ES` | Spain | `B7` | 12 h |
> | `FR` | France | `E10` | 1 h |
> | `DE` | Germany | `E5` | 1 h |
> | `IT` | Italy | `B7` | 12 h |
> | `GB` | United Kingdom | `E5` | 4 h |
> | `AT` | Austria | `B7` | 2 h |
> | `PT` | Portugal | `B7` | 12 h |
> | `SI` | Slovenia | `B7` | 6 h |
> | `NL` | Netherlands | `E10` | 6 h |
> | `BE` | Belgium | `E10` | 6 h |
> | `LU` | Luxembourg | `E10` | 12 h |
> | `RO` | Romania | `B7` | 12 h |
> | `GR` | Greece | `B7` | 12 h |
> | `IE` | Ireland | `B7` | Off |
> | `HR` | Croatia | `B7` | 12 h |
> | `CH` | Switzerland | `E5` | Off |
> | `PL` | Poland | `E5` | Off |
> | `CZ` | Czech Republic | `E5` | Off |
> | `HU` | Hungary | `E5` | Off |
> | `BG` | Bulgaria | `B7` | Off |
> | `SK` | Slovakia | `E5` | Off |
> | `DK` | Denmark | `E10` | 6 h |
> | `SE` | Sweden | `E5` | Off |
> | `NO` | Norway | `E5` | Off |
> | `RS` | Serbia | `E5` | 12 h |
> | `FI` | Finland | `E10` | 12 h |
> | `EE` | Estonia | `E5` | Off |
> | `LV` | Latvia | `E5` | Off |
> | `LT` | Lithuania | `E5` | 6 h |
> | `BA` | Bosnia and Herzegovina | `B7` | Off |
> | `MK` | North Macedonia | `B7` | Off |
> | `TR` | Turkey | `B7` | Off |
> | `MD` | Moldova | `B7` | 12 h |
> | `IS` | Iceland | `B7` | 6 h |
> | `CY` | Cyprus | `E5` | Off |
> | `TW` | Taiwan | `E5` | 12 h |
> | `AU` | Australia | `E10` | 12 h, and 12 h for `AU_NSW` |
> | `AR` | Argentina | `E5` | 12 h |
> | `MX` | Mexico | `E5` | 12 h |
>
> Every country also has an `EV_<CC>` charger scraper that runs every 24 hours. So does the United States, as `EV_US`.

## Clustering

Clustering groups nearby stations into one bubble when the map is zoomed out. It keeps a whole country readable and fast to draw. [`PUMPERLY_CLUSTER_STATIONS`](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md#pumperly_cluster_stations>) turns it on or off. It is on by default.

When clustering is on:

- Stations are grouped within a 50-pixel radius, up to zoom level 11. Closer in, every station is drawn on its own.
- A cluster is coloured by the average price of the stations in it, on the same colour scale as single stations.
- Clicking a cluster zooms in one level past the point where it splits apart.
- Clustering switches off while a route is shown, so every station along the route stays visible.

Only the value `true`, in any case, turns it on. `false` turns it off, and so does any other value, including `1`.
