# Development

This page explains how to send a change to Pumperly: the project rules, local setup, and what a pull request needs before it can merge. Changes arrive as pull requests against `main`, usually from a fork. For anything beyond a small fix, open an issue first to discuss the change.

Pumperly is licensed under the [GNU Affero General Public License v3.0 or later](<https://github.com/GeiserX/Pumperly/blob/main/LICENSE>) (AGPL-3.0-or-later). Your contribution is distributed under the same licence as the rest of the project.

## Rules that come first

> [!CAUTION]
>
> **The privacy rule**
>
> Issues, pull requests, commits, review comments, docs and tests are all public.
>
> - Never describe a real deployment: no hostnames, IP addresses, ports, domains, server names or paths of a running install.
> - Never paste station counts, price counts or other figures from a running instance. Describe the problem in the project's own terms.
> - Never name a person, and never quote a private conversation.
> - Fake data in tests and docs must look fake, such as `pumperly.example.com` or `Station A`.
>
> Remove these details from logs before you paste them. If one was pushed by mistake, remove it everywhere it reached at once: edit the pull request body or comment, rewrite the commit on your unmerged branch, or fix the file in a follow-up commit. If it already reached `main`, tell the maintainer.

> [!WARNING]
>
> **The data-source rule**
>
> A scraper may use a source only when all of these are true:
>
> - The data is public. It needs no login, or only a free key the source hands out for this use.
> - The source's `robots.txt` allows the paths the scraper fetches.
> - The source's licence or terms allow reuse. Put the licence and the required attribution in the scraper and in the pull request.
>
> A scraper never evades a block. It does not spoof a browser or another app's user agent, reuse another client's secret tokens, rotate addresses or bypass a captcha. When a source starts refusing Pumperly, the project stops using it, and the country waits for a source that allows it. [Coverage and status](<https://geiserx.github.io/Pumperly/data/coverage/index.md>) lists the countries in that state.

## Set up a checkout

You need Node.js 22, the version CI and the Docker image use, and Docker for the database.

```
git clone https://github.com/YOUR_USERNAME/Pumperly.git
cd Pumperly
npm ci
cp .env.example .env
docker compose -f docker/docker-compose.yml up -d db
```

`up -d db` starts PostGIS only, published on port `5433` of your machine; the app runs from your checkout instead of the image. The shipped compose file:

```
# One image for the app and for the migrate service, so the migrations a
# release ships are the ones applied. The auto-tag workflow moves this pin.
x-app-image: &app-image
  image: drumsergio/pumperly:1.24.3

services:
  db:
    image: postgis/postgis:17-3.6
    container_name: pumperly-db
    restart: unless-stopped
    # Compress full-page images in the WAL (Postgres 15+). It cuts WAL volume
    # on any filesystem for a little CPU, and changes nothing else.
    command: ["postgres", "-c", "wal_compression=lz4"]
    ports:
      - "127.0.0.1:5433:5432"
    environment:
      POSTGRES_USER: pumperly
      POSTGRES_PASSWORD: pumperly
      POSTGRES_DB: pumperly
    volumes:
      - pumperly-pgdata:/var/lib/postgresql/data
    healthcheck:
      # Over TCP: during the first start the image runs its init scripts on a
      # socket-only server, and a socket check would pass too early.
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U pumperly -d pumperly"]
      interval: 5s
      timeout: 5s
      retries: 5

  # One-shot: applies the SQL migrations shipped in the image that the
  # database has not recorded yet, then exits. See docker/migrate.mjs.
  migrate:
    <<: *app-image
    env_file: ../.env
    depends_on:
      db:
        condition: service_healthy
    command: ["node", "migrate.mjs"]
    restart: "no"

  app:
    <<: *app-image
    container_name: pumperly
    restart: unless-stopped
    env_file: ../.env
    depends_on:
      migrate:
        condition: service_completed_successfully
    ports:
      - "3000:3000"

volumes:
  pumperly-pgdata:
```

`.env.example` points `DATABASE_URL` at the `pumperly-db` container name, which your machine cannot resolve. In `.env`, change it to the published port:

```
DATABASE_URL=postgresql://pumperly:pumperly@localhost:5433/pumperly
```

Then create the database schema and start the app:

```
npx prisma generate        # writes the client to src/generated/prisma
npx prisma migrate deploy  # applies prisma/migrations
npm run dev
```

The `ALTER TABLE` widens the price column to match `prisma/schema.prisma`. [Run from source](<#4-generate-the-prisma-client-and-create-the-schema>) explains each step.

The map opens at `http://localhost:3000`.

> [!TIP]
>
> **Scrape less while you develop**
>
> On start, the app schedules a scraper for every country it knows. Set `PUMPERLY_ENABLED_COUNTRIES=ES` in `.env` to scrape only the country you work on, or `PUMPERLY_SCRAPE_INTERVAL_HOURS=0` to turn scheduled scraping off. Enabling a country also enables its EV chargers unless `PUMPERLY_EV_ENABLED=0`. See [Countries and scrape schedule](<https://geiserx.github.io/Pumperly/configuration/countries-and-schedule/index.md>).

Route planning needs Valhalla and address search needs Photon. You can work on the map, the scrapers and the station API without either. [Run from source](<#run-from-source>) covers the full setup.

### Run one scraper

The scraper CLI runs one or more scrapers once against the database in `DATABASE_URL`, then prints what it wrote:

```
npm run scraper:run -- --country=ES
npm run scraper:run -- --country=ES,PT
npm run scraper:run -- --country=all
```

Country codes are ISO 3166-1 alpha-2, such as `ES`. EV sources have their own keys, such as `EV_ES` for Open Charge Map in Spain. An unknown code prints the full list and exits.

## Tests

Tests are [Vitest](<https://vitest.dev/>) files next to the code they test: `spain.ts` has `spain.test.ts` beside it.

```
npm test                  # unit and component tests
npm run test:coverage     # the same, with a coverage report
npm run test:integration  # integration tests, needs Docker
```

`npm test` runs two Vitest projects:

| Project | Files | Environment |
| --- | --- | --- |
| `node` | `src/**/*.test.ts`, except integration tests | Node |
| `components` | `src/**/*.test.tsx` | jsdom, with `vitest.setup.tsx` |

Integration tests end in `.integration.test.ts`. They start a throwaway PostGIS container with [Testcontainers](<https://testcontainers.com/>), so they need a running Docker daemon. They run one file at a time.

Add a test with every change. A bug fix gets a test that fails without the fix. A new scraper gets a test that feeds it a sample of the source's response through a mocked `fetch`, so the test never calls the real source.

Coverage is measured on `src/lib`, `src/scrapers`, `src/app/api`, `src/components` and `src/middleware.ts`. The [Codecov](<https://codecov.io/gh/GeiserX/Pumperly>) target is 90% for the project and for each patch.

## Lint, types and build

```
npm run lint      # ESLint with the Next.js config
npx tsc --noEmit  # type check; needs the generated Prisma client
npm run build     # production build
```

TypeScript runs in strict mode. Validate API input with [Zod](<https://zod.dev/>), as the existing routes do. User-facing text goes through the translation helpers in `src/lib/i18n.tsx`, never as a hard-coded string.

## Translations

Each of the 17 languages has a TypeScript dictionary in [`src/lib/dictionaries/`](<https://github.com/GeiserX/Pumperly/tree/main/src/lib/dictionaries>). The map and privacy pages load the selected dictionary on the server and pass it to `I18nProvider`. Components get `t` from `useI18n()` in [`src/lib/i18n.tsx`](<https://github.com/GeiserX/Pumperly/blob/main/src/lib/i18n.tsx>).

### Add or change a string

1. Add the key to every dictionary, or update the existing translations. For example, `"search.origin"` maps to `"Origen"` in `es.ts` and `"Origin"` in `en.ts`. Keep placeholders such as `{name}` in every translation.
2. Use the key in the component with `t("search.origin")`. If the active dictionary lacks the key, `t()` returns the key itself. It never looks up individual keys in Spanish.
3. Run `npx vitest run src/lib/i18n.test.ts`. The completeness test fails if any dictionary has a different set of keys from `es.ts` or contains an empty or whitespace-only value.

The server and the standalone browser provider both try Spanish if the selected dictionary fails to load. The page language follows the loaded text, and the saved preference stays the same. If neither dictionary loads, the page displays the keys.

### Add a language

Use a two-letter lowercase code. The tests check the format and the language switch recognises a two-letter path prefix.

| Step | File | What to add |
| --- | --- | --- |
| 1 | [`src/lib/i18n.tsx`](<https://github.com/GeiserX/Pumperly/blob/main/src/lib/i18n.tsx>) | Add the code to the `Locale` type. |
| 2 | Same file | Add a `LOCALES` entry with the code, the language's own name and a two-letter uppercase flag code for the language picker. |
| 3 | `src/lib/dictionaries/<code>.ts` | Create the module using [`es.ts`](<https://github.com/GeiserX/Pumperly/blob/main/src/lib/dictionaries/es.ts>) as a template. Translate every value and export the dictionary as the default export. |
| 4 | [`src/lib/dictionaries/index.ts`](<https://github.com/GeiserX/Pumperly/blob/main/src/lib/dictionaries/index.ts>) | Register the module in `loaders` with a dynamic import, following the pattern `ca: () => import("./ca")`. |
| 5 | [`src/lib/og-translations.ts`](<https://github.com/GeiserX/Pumperly/blob/main/src/lib/og-translations.ts>) | Add the page title, description, link preview image subtitle and Open Graph locale (such as `ca_ES`) to `OG_TRANSLATIONS`. |
| 6 | [`src/app/layout.tsx`](<https://github.com/GeiserX/Pumperly/blob/main/src/app/layout.tsx>) | Add the code to the JSON-LD `inLanguage` list by hand. |

The keys of `OG_TRANSLATIONS` define `SUPPORTED_LOCALES`. Middleware uses that list for language detection and `/<code>` paths. The sitemap and `hreflang` alternates use it too.

Run `npx tsc --noEmit` to check that `loaders` and `OG_TRANSLATIONS` cover every `Locale`. Run `npx vitest run src/lib/i18n.test.ts` to check the new dictionary's keys and values.

## Database changes

The schema lives in [`prisma/schema.prisma`](<https://github.com/GeiserX/Pumperly/blob/main/prisma/schema.prisma>). A schema change also needs a migration in `prisma/migrations`:

```
npx prisma migrate dev --create-only --name describe-the-change
npx prisma migrate deploy
```

`--create-only` writes the migration without applying it, so you can read the SQL first. Then `migrate deploy` applies it. Commit the schema change and the new migration folder together.

> [!WARNING]
>
> **Keep the PostGIS column**
>
> The `geom` column on `stations` and its spatial index exist only in the migration SQL, not in `schema.prisma`. A generated migration can try to drop them. Delete any such statement from the SQL before you apply it. [Data model](<https://geiserx.github.io/Pumperly/reference/data-model/index.md>) describes the tables.

## Add a country

A new country is a new scraper class plus its registration, its default scrape interval and its test. [Adding a country](<https://geiserx.github.io/Pumperly/data/adding-a-country/index.md>) walks through every step.

A place with no API to scrape can still get stations. You commit a plain data file under [`src/scrapers/data/`](<https://github.com/GeiserX/Pumperly/blob/main/src/scrapers/data/README.md>), and it is loaded like any other source. That folder's README walks through it, starting from an example file.

Both paths follow the [data-source rule](<#rules-that-come-first>).

## Build the docs locally

The site is built with [Zensical](<https://zensical.org/>) and published at [https://geiserx.github.io/Pumperly](<https://geiserx.github.io/Pumperly>).

```
pip install -r docs/requirements-docs.txt
python -m zensical serve                    # live preview at http://localhost:8000
python -m zensical build --clean --strict   # what CI runs, then:
python -I .github/scripts/site-check.py site
```

The strict build fails on a broken link, a missing anchor or a missing snippet include. `site-check.py` fails on what the build lets through: a page in no nav entry, a nav entry for a missing file, a missing image, a link rooted at `/` and a raw `<title>` tag in a page.

- Every new page needs an entry in the `nav` list of `zensical.toml`.
- Zensical builds every Markdown file under `docs/`. A file that must not become a page goes in `exclude_docs`.
- Link between pages with relative paths, such as `[Data model](reference/data-model.md)` from this page. Link to repository files with full `https://github.com/GeiserX/Pumperly/blob/main/...` addresses.
- Include a shipped file instead of copying it. A line `--8<-- "docker/docker-compose.yml"` inside a code block pulls the file in at build time, so the page cannot drift from it. A missing file fails the build.

Every pull request runs the strict build and the site check. A merge to `main` that touches `docs/`, `zensical.toml` or a file the pages include publishes the site. The included files are `docker/docker-compose.yml`, `.env.example`, `charts/pumperly/values.yaml`, everything under `prisma/` and `.github/workflows/reve-key-renewal.yml`; a new include needs its path added to the `paths` list of `.github/workflows/docs.yml`.

> [!NOTE]
>
> **The site shares its branch with the Helm repository**
>
> The `gh-pages` branch also serves the Helm chart index. The docs workflow syncs the built site into that branch and keeps `index.yaml` and the chart packages. Never replace the whole branch, and never move the site to the Pages artifact flow: either breaks `helm repo add`.

## Branches, commits and pull requests

Branch from `main` and name the branch by its kind of change, such as `feat/`, `fix/` or `docs/`.

Commits follow [Conventional Commits](<https://www.conventionalcommits.org/>), in the form `type(scope): description`. For example:

```
fix(scrapers): skip stations with coordinates outside the country
```

Pull requests are squash-merged, so the pull request title becomes the commit on `main`. Write the title as a Conventional Commit that says why the change matters.

The type in that title sets the next version. When a merge to `main` touches `src/`, `prisma/`, `docker/` or `package.json`, a workflow bumps the version and tags it:

| Commits since the last tag | Version bump |
| --- | --- |
| Any `!` after the type, such as `feat!:`, or `BREAKING CHANGE` in a body | Major |
| At least one `feat` | Minor |
| Anything else | Patch |

The tag builds and publishes the Docker image and creates the GitHub release.

### What a pull request needs

A pull request runs these checks, depending on the files it changes. Fix any that fail before you ask for a merge:

| Check | Runs when | What it runs |
| --- | --- | --- |
| CI: Lint & Type Check | Code, schema, Docker or dependency changes | `npx tsc --noEmit` and `npm run lint` |
| CI: Test | Same | The unit and component tests, with coverage. Integration tests do not run in CI |
| CI: Build | Same | `npm run build` |
| CI: CI Summary | Same | Fails when any of the three above failed |
| CodeQL: Analyze | Changes under `src/`, `prisma/` or the package files | Static analysis of the JavaScript and TypeScript |
| Docs: build (strict) | Every pull request | `python -m zensical build --clean --strict`, then `site-check.py` on the built site |

[CodeRabbit](<https://www.coderabbit.ai/>) reviews every pull request automatically. Read each of its comments, and fix the ones that are right or reply saying why not. It skips draft pull requests and titles containing `WIP`, so open the pull request as ready for review.

In the description, say what problem the change solves, then how. For a new source, name its licence and confirm the data-source rule holds.

## Issues and security

Open an [issue](<https://github.com/GeiserX/Pumperly/issues>) for a bug, a wrong price or a feature idea. Search the open issues first. For a bug, include the version, how you deploy, what happened, what you expected and the steps to reproduce. Follow the privacy rule in every log you paste. Before you request a feature, check the [roadmap](<https://geiserx.github.io/Pumperly/roadmap/index.md>).

Never report a security problem in a public issue. Use [GitHub Security Advisories](<https://github.com/GeiserX/Pumperly/security/advisories/new>), or the email address in the [security policy](<https://github.com/GeiserX/Pumperly/blob/main/SECURITY.md>). Only the latest version receives fixes.

## Run from source

This section sets up a checkout for working on Pumperly in full: the database, the dev server, the scraper command line and the tests. To run Pumperly rather than change it, use [Run with Docker Compose](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md>).

### What you need

- Node.js 22. CI and the Docker image both use it.
- npm. The repository ignores other package managers' lockfiles, so `package-lock.json` is the only one.
- Docker, for PostGIS and for the integration tests.

### Set up a checkout

#### 1\. Clone and install

```
git clone https://github.com/GeiserX/Pumperly.git
cd Pumperly
npm ci
cp .env.example .env
```

`npm ci` installs exactly what `package-lock.json` lists, as CI does.

#### 2\. Point `.env` at the local database

The `DATABASE_URL` in `.env.example` names the host `pumperly-db`, which only resolves inside Docker. From your machine, the shipped compose file publishes PostGIS on port 5433. Change the line to:

```
DATABASE_URL=postgresql://pumperly:pumperly@localhost:5433/pumperly
```

Two more lines keep a dev session small:

```
PUMPERLY_ENABLED_COUNTRIES=ES
PUMPERLY_SCRAPE_INTERVAL_HOURS=0
```

The dev server runs the same scheduler as production. The first line limits it to one country. The second turns it off, so nothing scrapes until you run the command line yourself. See [What happens on first start](<https://geiserx.github.io/Pumperly/getting-started/first-start/index.md#the-scheduler>).

#### 3\. Start PostGIS

```
docker compose -f docker/docker-compose.yml up -d db
```

This starts only the database. See [What the shipped compose file runs](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md#what-the-shipped-compose-file-runs>).

#### 4\. Generate the Prisma client and create the schema

```
npx prisma generate
npx prisma migrate deploy
```

- `prisma generate` writes the typed database client to `src/generated/prisma`. Git ignores that directory, so every fresh checkout needs this step. The tests and the build need it too.
- `prisma migrate deploy` applies the SQL files under `prisma/migrations` and records them. It reads `DATABASE_URL` from `.env` through [`prisma.config.ts`](<https://github.com/GeiserX/Pumperly/blob/main/prisma.config.ts>).
- The `ALTER TABLE` widens the price column to match `prisma/schema.prisma`. [Run with Docker Compose](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md#4-create-the-database-schema>) explains why.

> [!WARNING]
>
> **Use `migrate deploy`, not `db push`**
>
> `prisma/schema.prisma` does not declare the `geom` column that stores each station's position. The scrapers write it through raw SQL. `prisma db push` builds tables from the schema file alone, so it leaves `geom` out, and every scrape then fails.

#### 5\. Load some data

```
npm run scraper:run -- --country=ES
```

This runs Spain's fuel scraper once against your database and prints a summary. See [Run one scraper](<#run-one-scraper>) below.

#### 6\. Start the dev server

```
npm run dev
```

Open [http://localhost:3000](<http://localhost:3000>). Before it starts, the `predev` step copies MapLibre's worker files into `public/maplibre/`. The map needs them to draw anything.

Routing and address search stay off until you set `VALHALLA_URL` and `PHOTON_URL`. You can point them at any Valhalla and Photon you can reach. See [Run without routing and address search](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md#run-without-routing-and-address-search>).

### Scripts

These are the scripts in [`package.json`](<https://github.com/GeiserX/Pumperly/blob/main/package.json>):

| Command | What it runs |
| --- | --- |
| `npm run dev` | `next dev`, after `predev` copies the MapLibre worker |
| `npm run build` | `next build`, after `prebuild` copies the MapLibre worker. The output is a standalone server in `.next/standalone`. |
| `npm run start` | `next start` |
| `npm run lint` | `eslint .` |
| `npm test` | The unit and component tests, offline |
| `npm run test:coverage` | The same tests with a coverage report |
| `npm run test:integration` | The integration tests, which need Docker |
| `npm run scraper:run -- <flags>` | The scraper command line, `npx tsx src/scrapers/cli.ts` |

The database module throws when `DATABASE_URL` is unset. CI and the Dockerfile set a placeholder value for the build, `postgresql://mock:mock@localhost:5432/mock`. With your `.env` in place, a local build finds a real one.

### Run one scraper

The command line in [`src/scrapers/cli.ts`](<https://github.com/GeiserX/Pumperly/blob/main/src/scrapers/cli.ts>) runs scrapers once, outside the dev server:

```
npm run scraper:run -- --country=FR
npm run scraper:run -- --country=ES,PT --once
npm run scraper:run -- --country=EV_DE_OCPDB
npm run scraper:run -- --country=all
```

| Flag | Meaning |
| --- | --- |
| `--country=<codes>` | Required. One code, a comma-separated list, or `all`. |
| `--once` | Run once and exit. This is already the default, so the flag changes nothing today. |

The codes are the scheduler's codes:

- A country code such as `ES` runs that country's fuel scraper. `AU` runs both Australian sources, Western Australia and New South Wales.
- `EV_XX` runs Open Charge Map for country `XX`, for example `EV_FR` or `EV_US`.
- `EV_ES_REVE` runs the Spanish official charger registry. `EV_DE_OCPDB` and `EV_DE_BNETZA` run the two German official sources.
- `all` runs every scraper. For Spain and Germany it picks one EV source, the same way the app does. Naming `EV_ES` or `EV_DE` yourself runs Open Charge Map for that country regardless.

An unknown code prints the list of valid ones and exits.

The command reads `.env`, so it writes to the database `DATABASE_URL` names. It ignores `PUMPERLY_ENABLED_COUNTRIES` and every interval setting. It runs the scrapers one after another, then prints a summary per scraper: status, time, stations written, prices written and any errors. It warns when a scraper saves an incomplete fetch or defers Open Charge Map cleanup. It exits with status 1 if any scraper reports an error.

> [!WARNING]
>
> **It writes to a real database**
>
> A run replaces that source's prices for the country in the database `DATABASE_URL` points at. Check that line before you run it.

Community datasets that ship as static files run only from the app's scheduler, not from this command. See [Adding a country](<https://geiserx.github.io/Pumperly/data/adding-a-country/index.md>).

### Tests

The tests use [Vitest](<https://vitest.dev>). Test files sit next to the code they test.

#### Unit and component tests

```
npm test
```

This runs two Vitest projects from [`vitest.config.ts`](<https://github.com/GeiserX/Pumperly/blob/main/vitest.config.ts>):

| Project | Files | Environment |
| --- | --- | --- |
| `node` | `src/**/*.test.ts`, except `*.integration.test.ts` | Node.js |
| `components` | `src/**/*.test.tsx` | jsdom, a simulated browser, with Testing Library's matchers loaded from `vitest.setup.tsx` |

They run offline. Scraper tests replace `fetch` and the database client with test doubles, so no source is called and no database is needed.

To run one file, name it:

```
npx vitest run src/scrapers/spain.test.ts
```

`npm run test:coverage` adds a V8 coverage report, as text and as `coverage/lcov.info`. It covers `src/lib`, `src/scrapers`, `src/middleware.ts`, `src/app/api` and `src/components`.

#### Integration tests

```
npm run test:integration
```

This uses [`vitest.integration.config.ts`](<https://github.com/GeiserX/Pumperly/blob/main/vitest.integration.config.ts>). It runs `src/**/*.integration.test.ts`. The suite there starts a real `postgis/postgis:17-3.6` container through [Testcontainers](<https://testcontainers.com>), imports the real `/api/route-stations` handler and runs its queries against PostGIS.

- Docker must be running.
- The suites run one at a time in a single worker. Startup can take a while: hooks may take up to 180 seconds, tests up to 60.
- Set `SKIP_INTEGRATION=1` to skip them, for example on a machine without Docker.

A file named `*.integration.test.tsx` is a component test despite the name. It runs with `npm test`, in the `components` project.

#### What CI checks

The CI workflow runs on Node.js 22, for every pull request that changes code, the schema, dependencies or the Docker files:

1. `npx prisma generate`, then `npx tsc --noEmit` and `npm run lint`.
2. `npx vitest run --coverage`: the same tests as `npm test`.
3. `npm run build`.

Run the same commands before you open a pull request. The sections above have the rest.

### Where things are

| Path | Holds |
| --- | --- |
| `src/app/[locale]/` | The map page, one path per language |
| `src/app/api/` | The HTTP API routes. See [HTTP API](<https://geiserx.github.io/Pumperly/reference/api/index.md>). |
| `src/components/` | The map, the search and route panel, the top bar |
| `src/lib/` | Shared code: configuration, Valhalla and Photon clients, currencies, translations |
| `src/scrapers/` | One file per source, plus `base.ts` with the shared write logic and `cli.ts` |
| `src/instrumentation-node.ts` | The scheduler, loaded by `src/instrumentation.ts` in the Node.js runtime |
| `src/middleware.ts` | The language redirect |
| `prisma/` | `schema.prisma` and the SQL migrations |
| `docker/` | The Dockerfile and the PostGIS compose file |
| `charts/pumperly/` | The Helm chart. See [Run on Kubernetes with Helm](<https://geiserx.github.io/Pumperly/getting-started/kubernetes/index.md>). |
| `scripts/` | The MapLibre worker copy step |

### The short version

The whole setup above, as one block:

```
git clone https://github.com/GeiserX/Pumperly.git
cd Pumperly
npm install
cp .env.example .env
# Start PostGIS:
docker compose -f docker/docker-compose.yml up -d db
# Generate Prisma client + apply the migrations:
npx prisma generate && npx prisma migrate deploy
# Seed data for one country:
npm run scraper:run -- --country=ES
# Start dev server:
npm run dev
```

Open `http://localhost:3000`.

#### Available scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start Next.js dev server |
| `npm run build` | Production build |
| `npm run start` | Start production server |
| `npm run lint` | Run ESLint |
| `npm run scraper:run -- --country=XX` | Run scraper for a country (or `--country=all`) |

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | [Next.js](<https://nextjs.org>) 16, [React](<https://react.dev>) 19, [MapLibre GL JS](<https://maplibre.org>), [Tailwind CSS](<https://tailwindcss.com>) |
| Backend | Next.js API routes, [Prisma](<https://prisma.io>) ORM |
| Database | [PostGIS](<https://postgis.net>) 17 (PostgreSQL + spatial) |
| Routing | [Valhalla](<https://github.com/valhalla/valhalla>) 3.5.1 |
| Geocoding | [Photon](<https://github.com/komoot/photon>) 1.0.1 |
| Map tiles | [OpenFreeMap](<https://openfreemap.org>) (OpenStreetMap) |
| Deployment | Docker, GitHub Actions CI/CD |
