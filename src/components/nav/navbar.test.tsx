import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// i18n: echo the key back so we can assert on stable identifiers. Keep the
// real LOCALES table so the language selects render like production.
vi.mock("@/lib/i18n", async () => {
  const actual = await vi.importActual<typeof import("@/lib/i18n")>("@/lib/i18n");
  return {
    LOCALES: actual.LOCALES,
    useI18n: () => ({ t: (k: string) => k, locale: "es", setLocale: () => {} }),
  };
});

vi.mock("@/lib/currency", async () => {
  const actual = await vi.importActual<typeof import("@/lib/currency")>("@/lib/currency");
  return {
    CURRENCIES: actual.CURRENCIES,
    useCurrency: () => ({ currency: "EUR", setCurrency: () => {} }),
  };
});

vi.mock("@/lib/theme", () => ({
  useTheme: () => ({ theme: "light", toggleTheme: () => {} }),
}));

// The stats dropdown fetches on mount; it is hidden on phones and not under test.
vi.mock("./stats-dropdown", () => ({ StatsDropdown: () => null }));

import { Navbar } from "./navbar";

function renderNavbar() {
  return render(
    <Navbar selectedFuel="B7" onFuelChange={() => {}} geoState="idle" onGeolocate={() => {}} />,
  );
}

describe("Navbar", () => {
  it("gives the locate and menu buttons accessible names", () => {
    renderNavbar();
    expect(screen.getByRole("button", { name: "geo.center" })).toBeInTheDocument();
    const menu = screen.getByRole("button", { name: "menu.open" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
  });

  it("names the mobile language picker and provides a visible focus ring", () => {
    renderNavbar();
    fireEvent.click(screen.getByRole("button", { name: "menu.open" }));
    const languages = screen.getAllByRole("combobox", { name: "menu.language" });
    expect(languages).toHaveLength(2);
    expect(languages[1]).toHaveClass("h-11", "focus-visible:ring-2");
    expect(screen.getByRole("button", { name: "geo.center" })).toHaveClass("size-11");
    expect(screen.getByRole("button", { name: "menu.open" })).toHaveClass("size-11");
    expect(screen.getByRole("combobox", { name: "fuel.picker" })).toHaveClass("h-11");
  });

  it("returns focus to the menu button after Escape dismisses a dialog", () => {
    renderNavbar();
    const menu = screen.getByRole("button", { name: "menu.open" });
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("button", { name: "menu.privacy" }));
    const dialog = screen.getByRole("dialog", { name: "menu.privacy" });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(menu).toHaveFocus();
  });

  it("renders the menu items through translation keys, not English literals", () => {
    renderNavbar();
    fireEvent.click(screen.getByRole("button", { name: "menu.open" }));

    for (const key of ["menu.darkMode", "menu.support", "menu.privacy", "menu.terms", "menu.sources", "menu.tools"]) {
      expect(screen.getByText(key)).toBeInTheDocument();
    }
    for (const literal of ["Dark mode", "Light mode", "Support", "Privacy Policy", "Terms of Service", "Data Sources", "Useful tools"]) {
      expect(screen.queryByText(literal)).not.toBeInTheDocument();
    }
  });

  it("names the fuel picker and lists each fuel by its translation key", () => {
    renderNavbar();
    const picker = screen.getByRole("combobox", { name: "fuel.picker" });
    const options = Array.from(picker.querySelectorAll("option")).map((o) => o.textContent);
    expect(options).toContain("fuel.B7");
    expect(options).toContain("fuel.E5");
    // No hard-coded product name reaches the picker in any language.
    expect(options).not.toContain("Diesel (A)");
    expect(options).not.toContain("Gasolina 95");
    expect(options.every((o) => o?.startsWith("fuel."))).toBe(true);
  });
});
