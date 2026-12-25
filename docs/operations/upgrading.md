---
title: "Upgrade Docker Compose or Helm installs and run migrations"
description: "How releases are built and tagged, how to apply Prisma SQL migrations and PostGIS upgrades, and four checks to run after upgrading."
---

# Upgrading

This page explains how Pumperly releases are made and how to move an install to a newer one. It also lists what to check once the new version runs.

Choose **v1.17.0 or later** as the upgrade target for the shipped Compose setup or the Helm chart with `databaseInit.enabled`. The v1.17.0 app image was the first to include `migrate.mjs`. An earlier image cannot run the migration step, so the app will not start.

## How releases are cut

After CI passes on a push to `main`, **Auto Tag** compares the tested files with the previous app tag. Release inputs include the app, Prisma, scripts, public assets, Docker files (including `.dockerignore`), `package.json` and its lockfile. Changes to TypeScript, Next.js, PostCSS, ESLint, Vitest or the Auto Tag workflow itself also count. A docs-only or chart-only change does not start an app release.

```mermaid
flowchart TD
    A[Push to main passes CI] --> B{Release inputs changed?}
    B -- no --> Z[No app release]
    B -- yes --> C[Auto Tag commits the new version and image pins]
    C --> D[CI tests the version bump]
    D -- success --> E[Auto Tag verifies the pins and tags the tested commit]
    E --> F[Docker Publish builds amd64 and arm64 images]
    E --> G[GitHub Release publishes the changelog]
    F -- success --> H[Publish the Helm chart patch and update the docs]
```

The bump updates the package version, lockfile, Compose image and Helm chart on `main`. A failed or cancelled CI run cannot publish a tag. If another change lands first, Auto Tag can tag a newer commit that passed CI with the same pins or prepare a new bump if the version changed.

If a chart version change lands while **Auto Tag** is pushing the bump, the rebase can fail with a conflict in `charts/pumperly/Chart.yaml`. Re-run the failed **Auto Tag** workflow for the same successful CI run. It rebuilds the bump on `main` using the next patch of the updated chart version.

The version follows [semantic versioning](https://semver.org). Auto Tag reads the commit messages since the previous app tag.

| Commits since the last tag | Next version |
|----------------------------|--------------|
| A breaking change: `BREAKING CHANGE` in a message, or `!` before the colon, as in `feat!:` | Major: `1.14.0` becomes `2.0.0` |
| At least one `feat:` commit | Minor: `1.14.0` becomes `1.15.0` |
| Anything else, such as `fix:` or `chore:` | Patch: `1.14.0` becomes `1.14.1` |

The app tag starts both workflows in parallel.

- **Docker Publish** builds the image on native `linux/amd64` and `linux/arm64` runners. It pushes both under one multi-architecture tag to [`drumsergio/pumperly`](https://hub.docker.com/r/drumsergio/pumperly).
- **GitHub Release** writes a changelog from the commit subjects since the previous tag, grouped into features, bug fixes and other changes. Read it on the [releases page](https://github.com/GeiserX/Pumperly/releases).

The GitHub release can appear before the image is ready. Wait for **Docker Publish** to succeed before pulling it. Once the image is available, the [Helm chart](#helm-chart-releases) and the Compose example on this site are updated.

The workflows live in [`.github/workflows/auto-tag.yml`](https://github.com/GeiserX/Pumperly/blob/main/.github/workflows/auto-tag.yml), [`docker-publish.yml`](https://github.com/GeiserX/Pumperly/blob/main/.github/workflows/docker-publish.yml) and [`release.yml`](https://github.com/GeiserX/Pumperly/blob/main/.github/workflows/release.yml).

## Image tags { #image-tags }

| Tag | What it is |
|-----|------------|
| `1.18.0`, `v1.18.0` | A release. Both names point at the same image, for `linux/amd64` and `linux/arm64`. |
| `1.18.0-amd64`, `1.18.0-arm64` | The single-architecture images the multi-architecture tag is made of. You do not need them. |
| `latest` | Not tied to a release. Do not use it. |

Pin a release tag in your compose file or Helm values. With `latest` you cannot tell which version runs, and the app changes whenever the image is pulled again. That includes changes that need a migration you have not applied.

!!! note "Only the newest release gets fixes"
    There are no long-term support branches. Security fixes land in the next release from `main`. See [SECURITY.md](https://github.com/GeiserX/Pumperly/blob/main/SECURITY.md).

## The database schema is not migrated on start { #migrations }

The app starts the web server with `node server.js` and never changes the database schema. The image does carry the migration files of its release, under `prisma/migrations`, and [`migrate.mjs`](https://github.com/GeiserX/Pumperly/blob/main/docker/migrate.mjs), the script that applies them. The shipped Compose file runs it in the `migrate` service and the Helm chart runs it in an init container by default. Other setups can run it from the image as shown [below](#apply-new-migrations). See [`docker/Dockerfile`](https://github.com/GeiserX/Pumperly/blob/main/docker/Dockerfile).

Schema changes ship as SQL files, one folder per migration, under [`prisma/migrations/`](https://github.com/GeiserX/Pumperly/tree/main/prisma/migrations). A release that adds a folder there needs you to apply it. A release that adds none needs nothing.

!!! warning "The migrations are the schema of record, not `schema.prisma`"
    The scrapers and the map queries read and write a PostGIS column, `stations.geom`. Only the migrations create it, together with its two spatial indexes. [`prisma/schema.prisma`](https://github.com/GeiserX/Pumperly/blob/main/prisma/schema.prisma) does not declare that column. A tool that makes the database match `schema.prisma`, such as `prisma db push`, therefore cannot build a working schema. On an existing database it would want to drop the column. Build and upgrade the schema from the migrations.

### Find out whether a release has migrations

Compare the two release tags. With a clone of the repository:

```bash
git fetch --tags
git diff --stat v1.17.0 v1.18.0 -- prisma/migrations
```

Without a clone, open the compare view on GitHub, for example `https://github.com/GeiserX/Pumperly/compare/v1.17.0...v1.18.0`, and look for files under `prisma/migrations/`.

No output means there is nothing to apply.

### Apply new migrations

Apply migrations before you start the new image. The new code may rely on them.

With the shipped `docker/docker-compose.yml` there is nothing to do here: its `migrate` service applies new migrations on every `up`, before the app starts, and records them in `_prisma_migrations`. See [Upgrade a Docker Compose install](#upgrade-a-docker-compose-install).

With [Helm](#helm), the chart runs the same script when `databaseInit.enabled` is true. If your setup does not run it automatically, run it from the new release's image. It needs `DATABASE_URL` and a network path to the database:

```bash
docker run --rm --network <network of your database> \
  -e DATABASE_URL=postgresql://pumperly:<password>@<database host>:5432/pumperly \
  drumsergio/pumperly:<release> node migrate.mjs
```

Before the migrations, it brings the database up to date with the server it runs on, as described in [A new database image](#database-image). It applies every migration the history does not list yet, oldest first, one transaction each, and records each one in `_prisma_migrations` with the checksum Prisma uses. On a database whose schema was built by hand, with no history, it first checks that `0_init` is complete (both tables and the `geom` column) and records it as applied, the same as `prisma migrate resolve --applied 0_init`. It refuses a partial schema with no history and a history row Prisma left unfinished, and when a migration fails it rolls that one back and exits with an error, so the history never lists a migration that did not run.

The rest of this section applies the migrations by hand instead. The commands follow the layout of [Run with Docker Compose](../getting-started/docker-compose.md), run from the repository root: the database service is `db` and the Pumperly service is `app`.

First check whether your database keeps a migration history. Prisma records applied migrations in a table called `_prisma_migrations`:

```bash
docker compose -f docker/docker-compose.yml exec db \
  psql -U pumperly -d pumperly -c 'SELECT migration_name FROM _prisma_migrations ORDER BY finished_at'
```

An error saying the relation does not exist means the database has no history. Pick the tab that matches:

=== "With a migration history"

    Run `prisma migrate deploy` from a checkout of the new release tag. It applies every migration the history does not list yet, in order:

    ```bash
    git clone https://github.com/GeiserX/Pumperly.git
    cd Pumperly
    git checkout v1.18.0
    npm ci
    DATABASE_URL=postgresql://pumperly:pumperly@localhost:5433/pumperly npx prisma migrate deploy
    ```

    `DATABASE_URL` must reach the database from where you run the command. The shipped [`docker/docker-compose.yml`](https://github.com/GeiserX/Pumperly/blob/main/docker/docker-compose.yml) publishes PostGIS on host port `5433`, with the password `pumperly`. Use your own password if you changed it.

=== "Without a migration history"

    Run the SQL of each new migration yourself, oldest folder first. The folder names sort in the order they must run. Run this from a checkout of the new release tag, so the files are on hand:

    ```bash
    docker compose -f docker/docker-compose.yml exec -T db \
      psql -1 -v ON_ERROR_STOP=1 -U pumperly -d pumperly -f - < prisma/migrations/<migration-folder>/migration.sql
    ```

    `ON_ERROR_STOP=1` makes `psql` stop at the first error instead of carrying on. `-1` runs the whole file as one transaction, as the migration runner does (`psql` accepts `-1` only with `-f` or `-c`, so `-f -` reads the file from standard input): a failed migration then leaves nothing half applied, and its `SET LOCAL` settings take effect.

    To start keeping a history instead, first confirm that `stations` has a `geom` column (`\d stations` in `psql`). Then, from a checkout of the new release tag with `DATABASE_URL` set as in the other tab, mark the first migration as already applied and let `migrate deploy` take over:

    ```bash
    npx prisma migrate resolve --applied 0_init
    npx prisma migrate deploy
    ```

    Without this step `prisma migrate deploy` stops with error `P3005`, because the database is not empty.

!!! tip "Large tables and index builds"
    A migration that builds an index takes a lock that blocks writes to that table until it finishes. On a large `stations` table that can stall the scrapers. When a migration file offers a `CREATE INDEX CONCURRENTLY` variant in its comments, run that variant first with `psql`. If the migration's own statement uses `IF NOT EXISTS`, it then finds the index and does nothing.

Pumperly ships no down migrations. To go back to an older release after a migration ran, restore the backup you took before upgrading. See [Backing up the database](backup-and-restore.md).

## Scrapers write only what changed { #write-on-change }

From the release that adds the migration `20261125000000_write_on_change`, a scraper run writes only the stations and prices that changed. Before, every run deleted and reinserted every price of its source and rewrote every station, even when nothing had changed. On a full install that was millions of row writes a day, with the WAL, dead rows and autovacuum work that come with them.

What to know when you upgrade:

- **The migration is required.** It adds the `price_sources` table and swaps a `fuel_prices` index. The compose `migrate` service and the Helm `databaseInit` init container apply it. Without it, every price write fails with `relation "price_sources" does not exist`, and prices stop at their last values.
- **The migration waits at most 10 seconds for its lock.** Dropping the old index needs an exclusive lock on `fuel_prices`. If a scraper of the old release holds a price transaction, the migration stops with `canceling statement due to lock timeout` and changes nothing. Run it again: `docker compose up -d` again, or let the pod restart. While the migration waits for that lock, new reads of `fuel_prices` queue behind it, so on Helm the running pod can answer price requests up to 10 seconds late during the upgrade.
- **Two columns change meaning for your own SQL.** `stations.updated_at` is now when the station's data last changed, not when a run last saw it. `fuel_prices.reported_at` is when the price value was stored. When a source last confirmed its prices is in `price_sources.confirmed_at`. A source that sends its own price times, such as OCPDB, is the exception. There `reported_at` holds the upstream time and `confirmed_at` stays NULL. So neither column tells you when Pumperly stored the row or when the source last ran. The app and the API show `GREATEST(reported_at, confirmed_at)`, so what they show does not change. [Data model](../reference/data-model.md#reading-the-newest-price) has the query.
- **Expect a one-time rewrite of UK and OCPDB price rows.** After `20261212000000_partial_price_confirmation`, the first refresh records UK retailer keys and tells dated prices to use their upstream timestamps, even when the amounts stay the same.
- **Price counts drop once.** A source that lists one fuel twice for a station now keeps one price: the newest, else the first one listed. In practice that is the price the map already showed: on a production instance it matched for all 30,402 such pairs in Italy. The first run of each source removes the extra rows, so the per-country price counts in `/api/stats` drop, by about 40,000 rows on a full install, most of them in Italy. France and Norway no longer file E85 as E10. About 10 French stations sell only E85, so they leave the map.
- **Going back works.** The older release runs on the new schema unchanged. Its map shows each price's last change time instead of its last confirmation until each source has run once.
- **The bundled database compresses its WAL.** The compose file and the Helm chart now start PostGIS with `wal_compression=lz4` (Helm: `postgis.extraArgs`). It needs PostgreSQL 15 or later built with lz4, and costs a little CPU. The Helm chart adds it only to its own `postgis/postgis` image at major 15 or later, so a release that overrides `postgis.image` keeps its old arguments. If you run your own image without lz4 in compose, PostgreSQL refuses to start: remove the setting from the compose file. Do that only after a clean shutdown: WAL written with lz4 needs an lz4 build to replay, so after a crash let an lz4 image finish recovery first.

!!! tip "Fewer disk writes on your own host"
    These settings cut writes further, but each depends on your storage and on the risk you accept, so Pumperly does not set them:

    - `checkpoint_timeout = 15min`: fewer full-page images in the WAL, at the cost of a longer crash recovery.
    - `full_page_writes = off`: safe only on a copy-on-write filesystem with atomic 8 kB writes, such as ZFS. On ext4, XFS or NFS a crash can corrupt pages.
    - On ZFS, a dataset for the data directory with `recordsize=16K` (or `8K`), `compression=lz4` and `atime=off`.
    - `synchronous_commit = off`: a crash can lose the last second of writes. Scraped data comes back with the next run, but decide for yourself.

## A new database image { #database-image }

The shipped Compose file and the Helm chart pin the PostGIS image. Since v1.24.4 the pin is `postgis/postgis:17-3.6` for Compose and `17-3.6-alpine` for the chart, which run PostgreSQL 17.11 and PostGIS 3.6. The earlier pin, `17-3.4`, ran PostgreSQL 17.0, with none of the 17.x security and bug fixes. A minor PostgreSQL release keeps the data directory format, so the new image starts on the old volume with no dump and restore.

Two things in the database still date from the old image. `migrate.mjs` fixes both before it applies the migrations, and logs what it did:

- **Text sort order.** The Debian image moved from Debian 11 to Debian 13, whose C library sorts some text differently. PostgreSQL records the C library's collation version for each database. When it no longer matches, the script rebuilds the indexes with `REINDEX DATABASE` and records the new version with `ALTER DATABASE ... REFRESH COLLATION VERSION`. It does this for every database that accepts connections: `pumperly`, and the `postgres`, `template1` and `template_postgis` databases the image creates. Without it the server logs a collation mismatch warning for each of them, and `CREATE DATABASE` from a stale template fails. On a database of a few hundred MB this takes seconds, and the app is not running yet. The Alpine image of the chart does not record a collation version, so nothing is rebuilt there.
- **PostGIS functions.** The new image carries the PostGIS 3.6 library, but the functions in the database still describe 3.4. The script runs `SELECT postgis_extensions_upgrade();`, which updates `postgis` and the `postgis_topology` and `postgis_tiger_geocoder` extensions the image installs.

With the Helm chart, the database and the web pod roll at the same time. The chart's `migrate` init container therefore waits until the database offers the PostGIS release of the bundled image, for up to 10 minutes, before it does anything. Both steps run only when something changed, so later runs do nothing. They need the database owner, as the bundled database has. With another user the script logs a warning with the commands to run, and the app still starts. Without `migrate.mjs`, run them yourself after the new image starts. The collation commands run in each database that needs them; `postgis_extensions_upgrade()` runs in the `pumperly` database:

In `psql`, run the first query before switching images (to catch any pre-existing mismatch) and again after the new image starts. Record every database that shows two different versions in either check, and after the switch run the matching blocks below for all of them—even if a database that mismatched before the switch matches again on the new image, because indexes written under the intermediate C library can still be inconsistent. `REINDEX DATABASE` works only on the database you are connected to, so each block connects first:

```sql
SELECT datname, datcollversion, pg_database_collation_actual_version(oid) FROM pg_database WHERE datallowconn;

\c postgres
REINDEX DATABASE postgres;
ALTER DATABASE postgres REFRESH COLLATION VERSION;

\c template1
REINDEX DATABASE template1;
ALTER DATABASE template1 REFRESH COLLATION VERSION;

\c template_postgis
REINDEX DATABASE template_postgis;
ALTER DATABASE template_postgis REFRESH COLLATION VERSION;

\c pumperly
REINDEX DATABASE pumperly;
ALTER DATABASE pumperly REFRESH COLLATION VERSION;

SELECT postgis_extensions_upgrade();
SELECT postgis_full_version();
```

`postgis_full_version()` should report PostGIS 3.6 with no "need upgrade" note.

There is no way back to the old image on the same volume once the new one has run: the PostGIS functions in the database then need the 3.6 library. Back up the database first, and restore that backup if you return to an older release.

## Upgrade a Docker Compose install

The shipped file now binds database port 5433 to loopback. Before recreating the stack, check for remote backups, pgAdmin or Grafana clients. If they need direct LAN access, follow [Remote database clients](../getting-started/docker-compose.md#remote-database-clients) to secure the database and add `ports: !override ["<lan-ip>:5433:5432"]` under `services.db` in a second file (Compose 2.24.4 or later). Substitute the host's private LAN address and include `-f docker/db-lan.yml` after the base file in each command below. Appending a plain port mapping can leave port 5433 allocated twice.

1. Read the [release notes](https://github.com/GeiserX/Pumperly/releases) for every release between yours and the new one.
2. Back up the database. See [Backing up the database](backup-and-restore.md).
3. Update the checkout. During a release the Compose pin on `main` can point to an image that is still being built. Check that Docker Publish succeeded for that version before continuing.

    ```bash
    git pull
    ```

    To move to a release other than the newest, check out its tag (for example `git checkout v1.18.0`) and set the image pin at the top of `docker/docker-compose.yml` to the same version. Both `migrate` and `app` use that one pin, so the migrations applied are always the ones of the image that runs.

4. Pull the new image and recreate the stack:

    ```bash
    docker compose -f docker/docker-compose.yml pull app
    docker compose -f docker/docker-compose.yml up -d
    ```

    `up -d` also pulls a new `db` image when the pin changed and restarts the database on it. `migrate` runs first and applies any new migration; the app restarts on the new image only if that succeeds. `docker compose -f docker/docker-compose.yml logs migrate` shows what it applied.

5. Run the [checks after an upgrade](#after-an-upgrade).

If you changed `docker/docker-compose.yml` yourself, `git pull` may stop on a conflict. Keep your changes in a second compose file passed with another `-f`, so the shipped file stays as released.

## Upgrade a Helm install { #helm }

The chart installs from the Helm repository published with this project:

```bash
helm repo add pumperly https://geiserx.github.io/Pumperly
helm repo update
helm search repo pumperly/pumperly --versions
```

The chart sets `image.tag` to match its app version. Remove an old override from your values file to follow the chart default. To pin a specific release, set it explicitly in your values file.

```yaml
image:
  tag: "1.18.0"
```

Before upgrading, move any settings you want to keep from earlier `--set` flags into `my-values.yaml` or pass them again. `--reset-values` discards stored overrides and applies your file over the new chart defaults. This clears an old image pin even if the file is now empty.

```bash
helm upgrade pumperly pumperly/pumperly --reset-values -f my-values.yaml
```

What the chart does during an upgrade:

- **Downtime.** The web Deployment uses the `Recreate` strategy by default. Kubernetes stops the old pod before it starts the new one, so the site is down for the length of a start. This is on purpose: every pod runs the scrapers, and two overlapping pods would scrape the same sources twice. Keep `replicaCount: 1`.
- **Secrets.** When the chart manages the Secret, a change to it rolls the web pod.
- **Migrations.** With `databaseInit.enabled: true`, the default since chart 0.2.0, the `migrate` init container runs `node migrate.mjs` from the new image before the app starts, so the migrations a release adds are applied by the upgrade itself. The chart refuses to render if you combine it with `replicaCount` above 1.

!!! warning "Chart versions before 0.2.0 ran `prisma db push`"
    That init container never worked: the image has neither the Prisma CLI nor `schema.prisma`, and `schema.prisma` does not declare the `geom` column. See [the schema warning](#migrations). Upgrade the chart to 0.2.0 or newer, or set `databaseInit.enabled: false` and run the script from the image yourself, as [above](#apply-new-migrations).

For the chart's other values, see [Run on Kubernetes with Helm](../getting-started/kubernetes.md) and the [chart README](https://github.com/GeiserX/Pumperly/blob/main/charts/pumperly/README.md).

### Helm chart releases { #helm-chart-releases }

The chart is versioned on its own, in [`charts/pumperly/Chart.yaml`](https://github.com/GeiserX/Pumperly/blob/main/charts/pumperly/Chart.yaml). Each automatic app release increments the chart patch version and sets both `appVersion` and the default `image.tag` to the new app version. After Docker Publish succeeds, the workflow checks the current chart on `main`, including any chart changes merged during the build. It publishes only when the image for that chart's `appVersion` is available.

A chart-only change can ship separately. Give it a new chart version when merging it to `main`. The publisher skips versions that already exist.

## Checks after an upgrade { #after-an-upgrade }

A running container and passing health probes do not prove the site works. The Helm probes call `/api/config`, which answers from configuration alone and never touches the database. Work through these checks after every upgrade.

### 1. The scrapers started

Read the app's logs. At start, the scheduler prints one line per enabled source:

```text
[scraper] ES: scraping every 12h
```

The first runs start 10 seconds after boot and are spaced 5 seconds apart. Each one ends with a summary line:

```text
[scraper] ES: OK — <n> stations, <n> prices in <s>s
```

A line with `error(s)` instead of `OK` points to a problem with that source. See [Monitoring and troubleshooting](troubleshooting.md).

### 2. The map shows stations { #map-check }

Open the site in a browser and look at the map itself. Move to a country you enabled. Station markers, or clusters of them when zoomed out, must appear on top of the base map.

!!! danger "A map with only its background is broken, even when everything else passes"
    The map draws in a MapLibre web worker, a script the browser loads from `/maplibre/` on your site. If that script fails to load, the map paints only the plain background colour of its style, with no roads, labels or stations. Everything else keeps working. The station API returns data, routes calculate, and the probes stay green. Only looking at the map catches this failure.

If you see only the background:

- Open the **Network** panel in the browser's developer tools, reload the map and filter for `maplibre-gl-worker.mjs`. Copy the full request URL. Its path is `/maplibre/<version>/maplibre-gl-worker.mjs`, where `<version>` is the MapLibre version shipped with the app.
- Paste the URL at the prompt and check for HTTP 200 and a JavaScript content type:

    ```bash
    read -r -p "Worker URL: " worker_url
    curl -sI "$worker_url"
    ```

    A 404, or an HTML content type, means the worker cannot start. Check whether a reverse proxy or cache in front of Pumperly rewrites or blocks `/maplibre/`.

- If the worker loads and the map is still empty, report it with the console output. See [Reporting a bug](troubleshooting.md#reporting-a-bug).

### 3. The data is fresh

`/api/stats` queries the database and returns, per country, the station count, the price count and the time of the newest price:

```bash
curl -s https://pumperly.example.com/api/stats
```

After the first scrape cycle, `lastUpdate` for each country with fuel prices should be later than the time of the upgrade. A country with only charging stations has no prices, so its `lastUpdate` is `null`. An answer of HTTP 500 means the app cannot query the database. The response lets shared caches keep it for 5 minutes and serve it stale for 10 more while they refresh it, so a caching proxy may show an answer up to 15 minutes old.

To test the endpoint the map uses, ask for the stations in a small box. The box is `minLon,minLat,maxLon,maxLat`, and `fuel` is a fuel code such as `B7`:

```bash
curl -s 'https://pumperly.example.com/api/stations?bbox=-3.75,40.38,-3.65,40.45&fuel=B7'
```

The answer is a GeoJSON `FeatureCollection`. Its `features` list must not be empty for an area with stations. See [HTTP API](../reference/api.md) for the parameters.

### 4. Routing and search work

If you run Valhalla and Photon, plan a route between two addresses on the map. Typing in the search box tests Photon, and the route tests Valhalla. See [Valhalla or Photon is not ready](troubleshooting.md#valhalla-or-photon-is-not-ready) if either fails.
