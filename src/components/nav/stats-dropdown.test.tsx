import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { StatsDropdown } from "./stats-dropdown";

vi.mock("@/lib/i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "en" }),
}));

describe("StatsDropdown", () => {
  const originalDisplayNames = Intl.DisplayNames;

  afterEach(() => {
    Object.defineProperty(Intl, "DisplayNames", {
      value: originalDisplayNames,
      writable: true,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  it("falls back to API country names when Intl.DisplayNames is unavailable", async () => {
    Object.defineProperty(Intl, "DisplayNames", {
      value: undefined,
      writable: true,
      configurable: true,
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        totals: { stations: 1000, prices: 3000 },
        countries: [{ code: "ES", name: "Spain", stations: 1000, prices: 3000, lastUpdate: null }],
      }),
    } as Response);

    render(<StatsDropdown />);
    fireEvent.click(screen.getByRole("button", { name: "stats.title" }));

    await waitFor(() => {
      expect(screen.getByText("Spain")).toBeInTheDocument();
    });
  });
});
