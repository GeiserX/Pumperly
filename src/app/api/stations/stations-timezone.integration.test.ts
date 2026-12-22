import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";

// Drives the real GET handler against PostGIS whose default TimeZone is not
// UTC. The pg adapter reads a timestamptz as text and replaces its offset with
// +00:00, so a session in Europe/Madrid (+01 in winter) shifted every
// reportedAt one hour into the future, and the card said "Updated just now"
// for an hour after each scrape.
const hasDocker = process.env.SKIP_INTEGRATION !== "1";
const d = hasDocker ? describe : describe.skip;

const HOUR_MS = 3_600_000;
const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR_MS).toISOString();
const REPORTED_AT = hoursAgo(72);

function makeRequest(params: Record<string, string>) {
  const url = new URL("http://localhost/api/stations");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return { nextUrl: url };
}

d("stations GET handler with a non-UTC database TimeZone (integration)", () => {
  let container: StartedPostgreSqlContainer;
  let client: Client;
  let GET: (req: unknown) => Promise<Response>;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgis/postgis:17-3.6").start();
    client = new Client({ connectionString: container.getConnectionUri() });
    await client.connect();
    await client.query(`ALTER DATABASE "${container.getDatabase()}" SET timezone TO 'Europe/Madrid'`);
    await client.query("CREATE EXTENSION IF NOT EXISTS postgis");
    await client.query(`
      CREATE TABLE stations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        external_id VARCHAR NOT NULL,
        country VARCHAR NOT NULL,
        name VARCHAR NOT NULL,
        brand VARCHAR,
        address TEXT NOT NULL,
        city VARCHAR NOT NULL,
        geom geometry(Point, 4326) NOT NULL,
        station_type VARCHAR NOT NULL DEFAULT 'fuel',
        max_power_kw DECIMAL
      )
    `);
    await client.query(`
      CREATE TABLE fuel_prices (
        id BIGSERIAL PRIMARY KEY,
        station_id UUID NOT NULL REFERENCES stations(id),
        fuel_type VARCHAR NOT NULL,
        price DECIMAL(6,3) NOT NULL,
        currency VARCHAR(3) NOT NULL DEFAULT 'EUR',
        use_source_time BOOLEAN NOT NULL DEFAULT true,
        reported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        source VARCHAR(50) NOT NULL DEFAULT 'test',
        ev_fees JSONB
      )
    `);
    await client.query(`
      CREATE TABLE price_sources (
        country VARCHAR(2) NOT NULL,
        source VARCHAR(50) NOT NULL,
        confirmed_at TIMESTAMPTZ,
        PRIMARY KEY (country, source)
      )
    `);

    const row = await client.query<{ id: string }>(
      `INSERT INTO stations (external_id, country, name, address, city, geom)
       VALUES ('t-1', 'ES', 'Station A', 'Test 1', 'Test City', ST_SetSRID(ST_MakePoint(-3.70, 40.41), 4326))
       RETURNING id`,
    );
    const stationId = row.rows[0].id;
    await client.query(
      `INSERT INTO fuel_prices (station_id, fuel_type, price, reported_at) VALUES ($1, 'E5', 1.5, $2::timestamptz)`,
      [stationId, REPORTED_AT],
    );
    const charger = await client.query<{ id: string }>(
      `INSERT INTO stations (external_id, country, name, address, city, geom, station_type)
       VALUES ('ev-1', 'ES', 'Charger A', 'Test 2', 'Test City', ST_SetSRID(ST_MakePoint(-3.71, 40.42), 4326), 'ev_charger')
       RETURNING id`,
    );
    await client.query(
      `INSERT INTO fuel_prices (station_id, fuel_type, price, reported_at, source) VALUES ($1, 'EV', 0.5, $2::timestamptz, 'ev_test')`,
      [charger.rows[0].id, REPORTED_AT],
    );

    process.env.DATABASE_URL = container.getConnectionUri();
    delete (globalThis as { prisma?: unknown }).prisma;
    vi.resetModules();
    const mod = await import("./route");
    GET = mod.GET as unknown as (req: unknown) => Promise<Response>;
  });

  afterAll(async () => {
    await client?.end();
    await container?.stop();
  });

  it("returns reportedAt as the stored instant, not shifted by the session offset", async () => {
    const res = await GET(makeRequest({ bbox: "-3.75,40.38,-3.65,40.45", fuel: "E5" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      features: Array<{ properties: { name: string; reportedAt?: string } }>;
    };

    expect(body.features).toHaveLength(1);
    expect(body.features[0].properties.reportedAt).toBe(REPORTED_AT);
  });

  // A run writes only the prices that changed; price_sources says when the
  // source last confirmed the rest. The API shows the later of the two.
  it("shows when the source last confirmed an unchanged price", async () => {
    const reportedAt = async (params: Record<string, string>) => {
      const res = await GET(makeRequest({ bbox: "-3.75,40.38,-3.65,40.45", ...params }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { features: Array<{ properties: { reportedAt?: string } }> };
      expect(body.features).toHaveLength(1);
      return body.features[0].properties.reportedAt;
    };
    const CONFIRMED = hoursAgo(70);
    try {
      await client.query(
        `INSERT INTO price_sources (country, source, confirmed_at) VALUES ('ES', 'test', $1), ('ES', 'ev_test', $1)`,
        [CONFIRMED],
      );
      expect(await reportedAt({ fuel: "E5" })).toBe(CONFIRMED);
      expect(await reportedAt({ fuel: "EV" })).toBe(CONFIRMED);

      await client.query("UPDATE fuel_prices SET use_source_time = false WHERE fuel_type = 'E5'");
      expect(await reportedAt({ fuel: "E5" })).toBe(REPORTED_AT);
      expect(await reportedAt({ fuel: "EV" })).toBe(CONFIRMED);
      await client.query("UPDATE fuel_prices SET use_source_time = true");

      // NULL: the source dates its own rows (OCPDB), so the row's time stands.
      await client.query(`UPDATE price_sources SET confirmed_at = NULL`);
      expect(await reportedAt({ fuel: "E5" })).toBe(REPORTED_AT);
      expect(await reportedAt({ fuel: "EV" })).toBe(REPORTED_AT);

      // A marker older than the row (a price changed after a rollback) never hides it.
      await client.query(`UPDATE price_sources SET confirmed_at = $1`, [hoursAgo(400)]);
      expect(await reportedAt({ fuel: "E5" })).toBe(REPORTED_AT);
    } finally {
      await client.query(`DELETE FROM price_sources`);
    }
  });

  it("keeps a station whose fuel price is over 30 days old, without the price", async () => {
    const ask = async (fuel: string) => {
      const res = await GET(makeRequest({ bbox: "-3.75,40.38,-3.65,40.45", fuel }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        features: Array<{ properties: { price?: number; reportedAt?: string } }>;
      };
      return body.features.map((f) => f.properties);
    };
    const old = hoursAgo(31 * 24);
    try {
      await client.query("UPDATE fuel_prices SET reported_at = $1", [old]);
      const [stale] = await ask("E5");
      expect(stale).toBeDefined();
      expect(stale.price).toBeUndefined();
      expect(stale.reportedAt).toBeUndefined();
      // Chargers keep their price and its date at any age.
      expect(await ask("EV")).toMatchObject([{ price: 0.5, reportedAt: old }]);

      // An unchanged price that its source still confirms is current.
      await client.query("INSERT INTO price_sources VALUES ('ES', 'test', now())");
      expect((await ask("E5"))[0].price).toBe(1.5);
      // Unless the row does not follow the source's confirmation.
      await client.query("UPDATE fuel_prices SET use_source_time = false");
      expect((await ask("E5"))[0].price).toBeUndefined();

      // A replaced source's station leaves the map: the new source lists it too.
      await client.query("UPDATE fuel_prices SET source = 'fuelo_lt' WHERE source = 'test'");
      expect(await ask("E5")).toEqual([]);
      expect((await client.query("SELECT 1 FROM fuel_prices")).rowCount).toBe(2);
    } finally {
      await client.query("DELETE FROM price_sources");
      await client.query("UPDATE fuel_prices SET use_source_time = true, reported_at = $1", [REPORTED_AT]);
      await client.query("UPDATE fuel_prices SET source = 'test' WHERE source = 'fuelo_lt'");
    }
  });
});
