// Applies the SQL migrations under prisma/migrations to the database in
// DATABASE_URL, oldest folder first, skipping the ones already recorded. It
// records each one in Prisma's own history table, _prisma_migrations, with the
// checksum Prisma uses, so `npx prisma migrate deploy` and this script share
// one history and either can take over from the other.
//
// The image carries this file and the migrations, so it needs no checkout:
//   docker run --rm -e DATABASE_URL=... drumsergio/pumperly:<tag> node migrate.mjs
// From a checkout: node docker/migrate.mjs (reads prisma/migrations in the cwd).
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pg from "pg";

const HISTORY_TABLE = `CREATE TABLE "_prisma_migrations" (
  "id" VARCHAR(36) PRIMARY KEY NOT NULL,
  "checksum" VARCHAR(64) NOT NULL,
  "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL,
  "logs" TEXT,
  "rolled_back_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0
)`;

// The row `prisma migrate deploy` writes for an applied migration.
const RECORD = `INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at, applied_steps_count)
  VALUES ($1, $2, $3, now(), 1)`;

const log = (msg) => console.log(`migrate: ${msg}`);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// DATABASE_URL pointed at another database on the same server.
function urlFor(url, name) {
  const u = new URL(url);
  u.pathname = `/${encodeURIComponent(name)}`;
  return u.toString();
}

// A new database image can bring a new C library and a new PostGIS to an old
// data directory. Text indexes sorted by the old C library are then in the
// wrong order, and the PostGIS functions in the catalog are the old release's.
// Both are fixed here, before the migrations write anything. A failure is only
// logged: the database keeps working as it did before the switch.
async function catchUpWithServer(client, url) {
  const one = async (sql) => (await client.query(sql)).rows[0];
  const current = (await one(`SELECT current_database() AS name`)).name;

  // Every database that takes connections: this one, and the postgres,
  // template1 and template_postgis databases the image creates. A stale
  // template also makes CREATE DATABASE fail with "collation version mismatch".
  const { rows: staleDbs } = await client.query(
    `SELECT datname AS name, datcollversion AS recorded, pg_database_collation_actual_version(oid) AS actual
       FROM pg_database
      WHERE datallowconn AND datcollversion IS NOT NULL
        AND datcollversion IS DISTINCT FROM pg_database_collation_actual_version(oid)
      ORDER BY datname = current_database() DESC, datname`,
  );
  for (const coll of staleDbs) {
    if (!coll.actual) continue;
    const db = client.escapeIdentifier(coll.name);
    log(`${coll.name}: collation version changed from ${coll.recorded} to ${coll.actual}, rebuilding the indexes`);
    // REINDEX DATABASE works only on the database the session is connected to.
    const other = coll.name === current ? null : new pg.Client({ connectionString: urlFor(url, coll.name) });
    try {
      if (other) {
        await other.connect();
        // A session holding a lock in a maintenance database must not hang
        // startup: fail, log the warning below, and retry on the next run.
        await other.query(`SET lock_timeout = '60s'`);
      }
      await (other ?? client).query(`REINDEX DATABASE ${db}`);
      await client.query(`ALTER DATABASE ${db} REFRESH COLLATION VERSION`);
    } catch (err) {
      log(`warning: ${err.message}. As the database owner, connect to ${coll.name} and run REINDEX DATABASE ${db}; then ALTER DATABASE ${db} REFRESH COLLATION VERSION;`);
    } finally {
      await other?.end().catch(() => {});
    }
  }

  const stale = await one(
    `SELECT string_agg(e.extname || ' ' || e.extversion || ' -> ' || a.default_version, ', ') AS list
       FROM pg_extension e JOIN pg_available_extensions a ON a.name = e.extname
      WHERE e.extname LIKE 'postgis%' AND e.extversion <> a.default_version`,
  );
  if (stale.list) {
    log(`updating ${stale.list}`);
    try {
      await client.query(`SELECT postgis_extensions_upgrade()`);
    } catch (err) {
      log(`warning: ${err.message}. As the extension owner, run SELECT postgis_extensions_upgrade();`);
    }
  }
}

// The Helm chart rolls the database and the app at the same time, so this can
// start while the old database pod still answers, and the catch-up above would
// then miss the new image. The chart sets MIGRATE_WAIT_FOR_POSTGIS to the
// PostGIS release of the image it runs (for example 3.6); wait until the server
// offers that release.
async function waitForPostgis(url, want) {
  const deadline = Date.now() + 10 * 60 * 1000;
  for (;;) {
    const client = new pg.Client({ connectionString: url });
    let have;
    try {
      await client.connect();
      const { rows } = await client.query(`SELECT default_version FROM pg_available_extensions WHERE name = 'postgis'`);
      have = rows[0]?.default_version ?? "none";
    } catch (err) {
      have = `unreachable (${err.message})`;
    } finally {
      await client.end().catch(() => {});
    }
    if (have === want || have.startsWith(`${want}.`)) return;
    if (Date.now() > deadline) throw new Error(`the database offers PostGIS ${have}, not ${want}`);
    log(`waiting for the database to offer PostGIS ${want}, it offers ${have}`);
    await new Promise((done) => setTimeout(done, 5000));
  }
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set; copy .env.example to .env");
  const dir = resolve(process.env.MIGRATIONS_DIR ?? "prisma/migrations");

  const names = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "migration.sql")))
        .map((d) => d.name)
        .sort()
    : [];
  if (names.length === 0) throw new Error(`no migrations found in ${dir}; is prisma/migrations there?`);
  const fileOf = (name) => readFileSync(join(dir, name, "migration.sql"));
  const record = (name) => [randomUUID(), sha256(fileOf(name)), name];

  if (process.env.MIGRATE_WAIT_FOR_POSTGIS) await waitForPostgis(url, process.env.MIGRATE_WAIT_FOR_POSTGIS);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const one = async (sql, params) => (await client.query(sql, params)).rows[0];
    await catchUpWithServer(client, url);

    const { exists } = await one(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS exists`);
    if (!exists) {
      const { any } = await one(
        `SELECT to_regclass('public.stations') IS NOT NULL OR to_regclass('public.fuel_prices') IS NOT NULL AS any`,
      );
      if (any) {
        // A schema built by hand, with no history. Only a complete 0_init counts
        // as applied: both tables and the PostGIS column the scrapers write.
        const { complete } = await one(
          `SELECT to_regclass('public.stations') IS NOT NULL
              AND to_regclass('public.fuel_prices') IS NOT NULL
              AND EXISTS (SELECT 1 FROM information_schema.columns
                          WHERE table_schema = 'public' AND table_name = 'stations' AND column_name = 'geom') AS complete`,
        );
        if (!complete) {
          throw new Error("the database has part of the schema and no history; repair it or start from an empty volume");
        }
        // This is `prisma migrate resolve --applied 0_init`; the later
        // migrations are written to be safe to run again, so they run below.
        log("existing schema with no history, recording 0_init as applied");
        await client.query("BEGIN");
        await client.query(HISTORY_TABLE);
        await client.query(RECORD, record("0_init"));
        await client.query("COMMIT");
      } else {
        await client.query(HISTORY_TABLE);
      }
    }

    // A migration Prisma started and never finished needs a person: running
    // its SQL again would leave the failed row behind, and Prisma refuses (P3009).
    const { failed } = await one(
      `SELECT string_agg(migration_name, ', ') AS failed FROM "_prisma_migrations"
        WHERE finished_at IS NULL AND rolled_back_at IS NULL`,
    );
    if (failed) {
      throw new Error(`unfinished migration(s) in the history: ${failed}. Resolve them with \`npx prisma migrate resolve\` first.`);
    }

    let applied = 0;
    for (const name of names) {
      const { done } = await one(
        `SELECT count(*)::int AS done FROM "_prisma_migrations"
          WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
        [name],
      );
      if (done) continue;
      log(`applying ${name}`);
      // One transaction per migration: the SQL and its history row land together or not at all.
      await client.query("BEGIN");
      try {
        await client.query(fileOf(name).toString("utf8"));
        await client.query(RECORD, record(name));
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error(`${name} failed: ${err.message}`);
      }
      applied++;
    }
    log(`${applied} migration(s) applied, schema up to date`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`migrate: ${err.message}`);
  process.exit(1);
});
