import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/lib/i18n";
import { StatsDropdown } from "../nav/stats-dropdown";
import { CountryMarkers } from "./country-markers";
import { StationPopup } from "./station-popup";

vi.mock("react-map-gl/maplibre", () => ({
  Marker: ({ children }: { children: React.ReactNode }) => children,
  Popup: ({ children }: { children: React.ReactNode }) => children,
  useMap: () => ({}),
}));

afterEach(() => vi.unstubAllGlobals());

const reportedAt = new Date(Date.now() - 5 * 60_000).toISOString();

it.each([
  ["es", "hace 5 min"],
  ["de", "vor 5 Min."],
] as const)("shows relative update times in %s", (locale, time) => {
  render(
    <I18nProvider defaultLocale={locale}>
      <StationPopup onClose={() => {}} station={{
        type: "Feature",
        geometry: { type: "Point", coordinates: [1, 2] },
        properties: {
          id: "a", name: "Station A", brand: "A", address: "", city: "",
          reportedAt, fuelType: "B7", price: 1, currency: "EUR",
        },
      }} />
    </I18nProvider>,
  );
  expect(screen.getByText((text) => text.includes(time))).toBeInTheDocument();
});

it.each([
  ["es", "Estadísticas", "País", "España", "estaciones", "hace 5 min"],
  ["de", "Statistik", "Land", "Spanien", "Stationen", "vor 5 Min."],
] as const)("localizes statistics and marker titles in %s", async (locale, title, label, name, stations, time) => {
  const totals = { stations: 12345, prices: 1 };
  const countries = [{ ...totals, code: "ES", name: "Spain", lastUpdate: reportedAt }];
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ totals, countries })));
  render(
    <I18nProvider defaultLocale={locale}>
      <StatsDropdown />
      <CountryMarkers />
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: title }));
  expect(await screen.findByText(label)).toBeInTheDocument();
  expect(screen.getByText(name)).toBeInTheDocument();
  expect(screen.getByText(time)).toBeInTheDocument();
  expect(screen.getByTitle(`${name} · ${stations}: ${totals.stations.toLocaleString(locale)}`)).toBeInTheDocument();
});
