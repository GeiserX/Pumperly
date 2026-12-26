# Full stack with routing and geocoding

Pumperly is designed to be self-hosted. Four services stay up after a one-shot migration finishes. They are the app, PostGIS, Valhalla and Photon. [Run with Docker Compose](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md>) is the step-by-step setup; this page is the whole stack on one page.

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│  Compose project                                        │
│                                                         │
│   ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌────────┐  │
│   │   App    │  │ PostGIS  │  │ Valhalla │  │ Photon │  │
│   │ Next.js  │  │  17-3.6  │  │  3.5.1   │  │  1.0.1 │  │
│   │  :3000   │  │  :5432   │  │  :8002   │  │ :2322  │  │
│   └──────────┘  └──────────┘  └──────────┘  └────────┘  │
│         ▲             ▲             ▲            ▲      │
│         └─────────────┴─────────────┴────────────┘      │
│                    internal network                     │
└─────────────────────────────────────────────────────────┘
```

## Requirements

| Resource | First-time build | Steady state |
| --- | --- | --- |
| **RAM** | \~24 GB (Valhalla tile build peaks at \~15 GB) | 6-8 GB |
| **Disk** | \~300 GB (Photon imports + Valhalla tiles) | \~100 GB |
| **CPU** | Multi-core recommended for tile building | Any |

## Coming from the earlier single-file example

Before the first `up`, back up the database and Photon index. Note the old project name with `docker compose ls`, then run `docker compose down` with the old file and project to free the container names. **Leave off `-v` to keep the volumes.**

- The new files default to project `docker`. If the old name differs, Compose creates fresh `docker_*` volumes and the database looks empty. Use `docker compose -p "<old-project>"` on every command below to reuse the old volumes. Keep the existing database password in `.env`'s `DATABASE_URL`.
- The examples now cover Spain. Restore your Photon `REGIONS` and `LANGS`, set `PUMPERLY_ENABLED_COUNTRIES` in `.env` and use a [single merged routing extract](<https://geiserx.github.io/Pumperly/configuration/routing-valhalla/index.md>) for the same countries.
- Photon ignores the old `.imported_spain` and `.import_done` markers. **It deletes the index before importing if `/photon/.import_complete` is missing.** To keep a verified, complete index and its JAR, run this once after saving the override and before starting the stack. Replace `<old-project>` with the name you recorded.

```
docker compose -p "<old-project>" -f docker/docker-compose.yml -f docker/full-stack.yml \
  run --rm --no-deps --entrypoint touch photon /photon/.import_complete
```

## Quick start

```
git clone https://github.com/GeiserX/Pumperly.git
cd Pumperly
cp .env.example .env
# Save the override below as docker/full-stack.yml and edit .env.
docker compose -f docker/docker-compose.yml -f docker/full-stack.yml up -d
```

Open `http://localhost:3000` once the app starts. Prices can load while routing tiles and the search index are still building. Use both `-f` arguments for later commands too.

On a host with limited memory, build one service at a time. Append `valhalla` to the first `up -d` command. Once the tile build finishes, run it again without the service name.

## Helm chart (Kubernetes)

A Helm chart is also available for Kubernetes deployments. See the [chart documentation](<https://github.com/GeiserX/Pumperly/blob/main/charts/pumperly/README.md>) for the full values reference.

```
helm repo add pumperly https://geiserx.github.io/Pumperly
helm install pumperly pumperly/pumperly
```

## What happens on first start

Each service has a one-time initialization step. Subsequent starts are fast.

| Service | First start | Time | Subsequent starts |
| --- | --- | --- | --- |
| **PostGIS** | Creates database + extensions | Instant | Ready immediately |
| **Migrate** | Applies the schema after PostGIS is healthy | Depends on pending migrations | Applies any new migrations and exits |
| **App** | Starts scraping after migrations succeed | \~1 min | Waits for migrations again |
| **Valhalla** | Downloads OSM PBF extracts + builds routing tiles | 3-6 hours | Loads pre-built tiles (\~2 GB RAM) |
| **Photon** | Downloads Photon JAR + country geocoding dumps, imports them | 20+ hours | Starts with existing index (\~3 GB RAM) |

## Full-stack override

Save this block as `docker/full-stack.yml`. It extends the [shipped Compose file](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md#what-the-shipped-compose-file-runs>), which keeps the app and migration service on the same image and makes the app wait for a successful migration. The override sets both service URLs for the app. Keep the other settings in `.env`.

The example covers Spain. Use one PBF extract for Valhalla. For several countries, [merge the extracts first](<https://geiserx.github.io/Pumperly/configuration/routing-valhalla/index.md>). Set Photon's `REGIONS` and `LANGS` as described in [Geocoding with Photon](<https://geiserx.github.io/Pumperly/configuration/geocoding-photon/index.md>). Keep the doubled dollar signs so Compose leaves the shell variables intact. Photon imports all regions in one pass before it serves any searches. Photon 1.0.1 can exit successfully after logging an import error, so the script also checks the output and looks for a Lucene commit file before writing the marker.

```
services:
  valhalla:
    image: ghcr.io/gis-ops/docker-valhalla/valhalla:3.5.1
    container_name: pumperly-valhalla
    restart: unless-stopped
    environment:
      tile_urls: https://download.geofabrik.de/europe/spain-latest.osm.pbf
      use_tiles_ignore_pbf: "False"
      serve_tiles: "True"
      build_elevation: "False"
      build_admins: "True"
      build_time_zones: "True"
      build_transit: "False"
      server_threads: "4"
    volumes:
      - pumperly-valhalla:/custom_files
    deploy:
      resources:
        limits:
          memory: 24G

  photon:
    image: eclipse-temurin:21-jre
    container_name: pumperly-photon
    restart: unless-stopped
    working_dir: /photon
    entrypoint: ["/bin/bash", "-c"]
    command:
      - |
        set -euo pipefail
        REGIONS="spain"   # dump folder names, space-separated
        LANGS="es,pt,en"  # languages to index, comma-separated
        BASE="https://download1.graphhopper.com/public/europe"
        if [ ! -f /photon/.import_complete ]; then
          apt-get update -qq
          apt-get install -y -qq --no-install-recommends wget zstd
          wget -q -O /photon/photon.jar \
            https://github.com/komoot/photon/releases/download/1.0.1/photon-1.0.1.jar
          rm -rf /photon/photon_data /photon/all.jsonl
          for r in $$REGIONS; do
            wget -q -O "/photon/$$r.jsonl.zst" \
              "$$BASE/$$r/photon-dump-$$r-1.0-latest.jsonl.zst"
            zstd -dc "/photon/$$r.jsonl.zst" >> /photon/all.jsonl
            rm "/photon/$$r.jsonl.zst"
          done
          test -s all.jsonl
          java -Xmx4g -jar /photon/photon.jar import \
            -import-file /photon/all.jsonl -languages "$$LANGS" 2>&1 |
            awk '
              { print; fflush() }
              /ERROR|FATAL|Exception|[Ee]rror[ :]/ { failed = 1 }
              END { exit (NR == 0 || failed) }
            '
          test -n "$$(find photon_data -type f -name 'segments_*' -size +0c -print -quit)"
          rm /photon/all.jsonl
          touch /photon/.import_complete
        fi
        exec java -jar /photon/photon.jar serve -languages "$$LANGS" -listen-ip 0.0.0.0
    volumes:
      - pumperly-photon:/photon
    deploy:
      resources:
        limits:
          memory: 12G

  app:
    environment:
      VALHALLA_URL: http://pumperly-valhalla:8002
      PHOTON_URL: http://pumperly-photon:2322

volumes:
  pumperly-valhalla:
  pumperly-photon:
```

## Configuration

| Variable | Description | Default |
| --- | --- | --- |
| `DATABASE_URL` | PostGIS connection string | **Required** |
| `PUMPERLY_DEFAULT_COUNTRY` | ISO code for initial map view | `ES` |
| `PUMPERLY_ENABLED_COUNTRIES` | Comma-separated ISO codes to enable | All |
| `PUMPERLY_DEFAULT_FUEL` | Override default fuel type | Per-country |
| `PUMPERLY_CLUSTER_STATIONS` | Enable map marker clustering | `true` |
| `PUMPERLY_PRICE_MIN` / `PUMPERLY_PRICE_MAX` | Price bounds for scraper validation (EUR/L) | `0.30` / `4.00` |
| `PUMPERLY_SCRAPE_INTERVAL_HOURS` | Global scrape interval override (hours, 0=disable) | Per-country |
| `PUMPERLY_EV_ENABLED` | Enable EV charger scraping (`0` to disable) | `1` |
| `PUMPERLY_DE_EV_SOURCE` | Germany's EV source: `ocpdb` (BNetzA register + operator feeds, with prices), `bnetza` (register only), or `ocm` | `ocpdb` |
| `PUMPERLY_BNETZA_MIN_STATIONS` | Stations a run must refresh before the BNetzA scraper prunes stale rows or retires Open Charge Map's German ones | `10000` |
| `VALHALLA_URL` | Valhalla routing endpoint | — |
| `PHOTON_URL` | Photon geocoding endpoint | — |

Every variable is in [Environment variables](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md>).

## API keys

Some data sources require API keys (all free):

| Key | Source | How to get it |
| --- | --- | --- |
| `TANKERKOENIG_API_KEY` | Germany fuel prices | Register at [creativecommons.tankerkoenig.de](<https://creativecommons.tankerkoenig.de>) |
| `PUMPERLY_OCM_API_KEY` | EV charging stations | Register at [openchargemap.org](<https://openchargemap.org>), go to My Profile \> My API Keys |
| `PUMPERLY_REVE_API_KEY` | Spain EV chargers (official registry) | Request at [mapareve.es/api-contacto](<https://www.mapareve.es/api-contacto>). Keys expire after about a year. The API allows 5 requests/hour, so the first full load takes about 37 hours at the default 4 pages per run, and fills in the background. |
| `FUELPRICES_DK_API_KEY` | Denmark fuel prices | Contact [fuelprices.dk](<https://fuelprices.dk>) |

Most countries work without any API key — they use open government data.

## Running without Valhalla/Photon

Valhalla and Photon are optional. Without them: - Route planning and geocoding are disabled - The map still shows all stations with prices - All scraping works normally

Run only the base Compose file and leave `VALHALLA_URL` and `PHOTON_URL` unset in `.env`.
