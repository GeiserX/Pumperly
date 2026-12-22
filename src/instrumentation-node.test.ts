import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerNode } from "./instrumentation-node";

vi.mock("./scrapers/france", () => ({
  FranceScraper: class {
    async run() {
      return { errors: [], stationsUpserted: 0, pricesUpserted: 0, durationMs: 1 };
    }
  },
}));

const poland = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("./scrapers/poland", () => ({ PolandScraper: class { run = poland.run; } }));

describe("scraper intervals", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("PUMPERLY_ENABLED_COUNTRIES", "FR");
    vi.stubEnv("PUMPERLY_EV_ENABLED", "0");
    vi.stubEnv("PUMPERLY_SCRAPE_INTERVAL_FR", undefined);
    vi.stubEnv("PUMPERLY_SCRAPE_INTERVAL_HOURS", undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each(["FR", "HOURS"])("validates the %s interval before scheduling", async (key) => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const name = `PUMPERLY_SCRAPE_INTERVAL_${key}`;
    for (const value of ["", "abc", "2h", "Infinity", "720", "0.0000001", "0.000001", "0.01"]) {
      vi.stubEnv(name, value);
      await registerNode();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(interval, value).toHaveBeenCalledWith(expect.any(Function), 3_600_000);
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(name));
      vi.clearAllTimers();
      vi.clearAllMocks();
    }
  });

  it.each(["FR", "HOURS"])("respects zero and fractional hours for %s", async (key) => {
    const interval = vi.spyOn(globalThis, "setInterval");
    vi.stubEnv(`PUMPERLY_SCRAPE_INTERVAL_${key}`, "0");
    await registerNode();
    expect(vi.getTimerCount()).toBe(0);

    vi.stubEnv(`PUMPERLY_SCRAPE_INTERVAL_${key}`, "0.5");
    await registerNode();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(interval).toHaveBeenCalledWith(expect.any(Function), 1_800_000);
  });

  it("leaves a blocked source alone until it has its own interval", async () => {
    poland.run.mockResolvedValue({ errors: [], stationsUpserted: 0, pricesUpserted: 0, durationMs: 1 });
    vi.stubEnv("PUMPERLY_ENABLED_COUNTRIES", "PL");
    vi.stubEnv("PUMPERLY_SCRAPE_INTERVAL_PL", undefined);

    await registerNode();
    expect(vi.getTimerCount()).toBe(0);
    vi.stubEnv("PUMPERLY_SCRAPE_INTERVAL_HOURS", "24");
    await registerNode();
    expect(vi.getTimerCount()).toBe(0);

    vi.stubEnv("PUMPERLY_SCRAPE_INTERVAL_PL", "12");
    await registerNode();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(poland.run).toHaveBeenCalledOnce();
  });
});
