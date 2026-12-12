import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const language = vi.hoisted(() => ({ locale: null as "es" | "fr" | "de" | null }));
afterEach(() => {
  language.locale = null;
  vi.unstubAllGlobals();
});

// i18n: echo the key back so we can assert on stable identifiers. Keep the
// real LOCALES table so the language selects render like production.
vi.mock("@/lib/i18n", async () => {
  const actual = await vi.importActual<typeof import("@/lib/i18n")>("@/lib/i18n");
  const { loadDictionary } = await import("@/lib/dictionaries");
  const translations = {
    es: await loadDictionary("es"), fr: await loadDictionary("fr"), de: await loadDictionary("de"),
  };
  return {
    LOCALES: actual.LOCALES,
    useI18n: () => ({
      t: (k: string) => language.locale ? translations[language.locale][k] : k,
      locale: language.locale ?? "es",
      setLocale: () => {},
    }),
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

  it.each([
    ["es", "LPG", "GLP", "GLP / Autogás"],
    ["es", "CNG", "GNC", "GNC"],
    ["es", "LNG", "GNL", "GNL"],
    ["es", "EV", "Eléctrico", "Carga eléctrica"],
    ["es", "ADBLUE", "AdBlue", "AdBlue"],
    ["es", "B_AGRICULTURAL", "Diésel B", "Diésel B (agrícola)"],
    ["es", "B7", "Diésel A", "Diésel A"],
    ["es", "E5", "Gasolina 95", "Gasolina 95"],
    ["fr", "HVO", "HVO", "Gazole renouvelable (HVO)"],
    ["de", "HVO", "HVO", "Erneuerbarer Diesel (HVO)"],
  ] as const)("localizes the closed %s picker for %s and keeps the full option", (locale, fuel, shortLabel, label) => {
    vi.stubGlobal("innerWidth", 390);
    language.locale = locale;
    const change = vi.fn();
    render(<Navbar selectedFuel={fuel} onFuelChange={change} geoState="idle" onGeolocate={() => {}} />);
    const option = screen.getByRole("option", { name: label, selected: true });
    const select = option.closest("select")!;
    expect(select).toHaveClass("max-sm:text-transparent");
    const overlay = screen.getByText(shortLabel, { selector: "span" });
    expect(overlay).toHaveClass("sm:hidden", "pointer-events-none");
    expect(overlay).toHaveAttribute("aria-hidden", "true");
    fireEvent.change(select, { target: { value: "B7" } });
    expect(change).toHaveBeenCalledWith("B7");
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
