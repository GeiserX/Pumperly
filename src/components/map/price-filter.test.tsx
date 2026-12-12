import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PriceFilter } from "./price-filter";
import type { StationsGeoJSONCollection } from "@/types/station";

vi.mock("@/lib/i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock("@/lib/currency", () => ({
  useCurrency: () => ({
    currency: "EUR", rates: null, symbol: "€", decimals: 3,
    formatPrice: (n: number) => n.toFixed(3), convert: (n: number) => n,
  }),
}));

function stations(prices: number[]): StationsGeoJSONCollection {
  return {
    type: "FeatureCollection",
    features: prices.map((price, i) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [0, 0] },
      properties: {
        id: `s${i}`, name: `Station ${String.fromCharCode(65 + i)}`, brand: null,
        address: "Street 1", city: "Town", price, fuelType: "B7", currency: "EUR",
      },
    })),
  } as StationsGeoJSONCollection;
}

describe("PriceFilter", () => {
  it("excludes native amounts in another currency from the slider and legend", () => {
    const mixed = stations([1, 6]);
    mixed.features[1].properties.currency = "PLN";
    render(<PriceFilter stations={mixed} maxPrice={null} onMaxPriceChange={vi.fn()} legendMin={1} legendMax={1} />);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByText("6.000 €")).toBeNull();
  });

  it.each([[], [2], [2, 2.001], [1, 1.25]])("keeps Clear available when the range changes (%#)", (...prices) => {
    const change = vi.fn();
    render(
      <PriceFilter
        stations={stations(prices)}
        drawnStations={stations(prices.filter((price) => price <= 1.5))}
        maxPrice={1.5}
        onMaxPriceChange={change}
        legendMin={null}
        legendMax={null}
      />,
    );
    const clear = screen.getByRole("button", { name: "filter.clear" });
    expect(clear).toHaveClass("min-h-11", "min-w-11", "sm:min-h-0", "sm:min-w-0");
    fireEvent.click(clear);
    expect(change).toHaveBeenCalledWith(null);
  });

  it("keeps the uncapped price range when no dots remain", () => {
    const { container } = render(
      <PriceFilter
        stations={stations([2, 3])}
        drawnStations={stations([])}
        maxPrice={1.5}
        onMaxPriceChange={() => {}}
        legendMin={null}
        legendMax={null}
      />,
    );
    const labels = container.querySelectorAll("div.rounded-full + div > span");
    expect(labels[0]).toHaveTextContent("2.000 €");
    expect(labels[1]).toHaveTextContent("3.000 €");
  });

  // The colour scale runs from P5 to P95, but the legend must never print a
  // lowest price above a station that is on the map.
  it("labels the legend with the real cheapest and dearest prices, matching the slider", () => {
    const { container } = render(
      <PriceFilter
        stations={stations([1.703, 1.76, 1.8, 2.1, 2.12])}
        maxPrice={null}
        onMaxPriceChange={() => {}}
        legendMin={1.76}
        legendMax={2.109}
      />,
    );
    const legendLabels = container.querySelectorAll("div.rounded-full + div > span");
    expect(legendLabels[0]).toHaveTextContent("1.703 €");
    expect(legendLabels[1]).toHaveTextContent("2.120 €");
    expect(screen.queryByText(/1\.760 €/)).toBeNull();
    expect(screen.queryByText(/2\.109 €/)).toBeNull();
  });

  // With the max-price filter on, the map hides every station above it, so the
  // legend must not name their prices.
  it("labels the legend with drawn stations only while the max-price filter is on", () => {
    const { container } = render(
      <PriceFilter
        stations={stations([1.703, 1.76, 1.8, 2.1, 2.12])}
        maxPrice={1.8}
        onMaxPriceChange={() => {}}
        legendMin={1.703}
        legendMax={1.8}
      />,
    );
    const legendLabels = container.querySelectorAll("div.rounded-full + div > span");
    expect(legendLabels[0]).toHaveTextContent("1.703 €");
    expect(legendLabels[1]).toHaveTextContent("1.800 €");
  });

  // On a route the detour filter hides corridor stations from the map but not
  // from the slider's range; the legend follows what is drawn.
  it("labels the legend with the drawn stations when the map hides some of them", () => {
    const all = stations([1.703, 1.76, 1.8, 2.1, 2.12]);
    const drawn = { ...all, features: all.features.slice(1, 4) };
    const { container } = render(
      <PriceFilter
        stations={all}
        drawnStations={drawn}
        maxPrice={null}
        onMaxPriceChange={() => {}}
        legendMin={1.76}
        legendMax={2.1}
      />,
    );
    const legendLabels = container.querySelectorAll("div.rounded-full + div > span");
    expect(legendLabels[0]).toHaveTextContent("1.760 €");
    expect(legendLabels[1]).toHaveTextContent("2.100 €");
  });

  // 1.005 * 1000 is 1004.9999999999999 and 2.007 * 1000 is 2007.0000000000002
  // in floating point; the labels must still read the exact prices.
  it("keeps exact prices exact at the ends of the legend and the slider", () => {
    const { container } = render(
      <PriceFilter
        stations={stations([1.005, 2.007])}
        maxPrice={null}
        onMaxPriceChange={() => {}}
        legendMin={1.005}
        legendMax={2.007}
      />,
    );
    const legendLabels = container.querySelectorAll("div.rounded-full + div > span");
    expect(legendLabels[0]).toHaveTextContent("1.005 €");
    expect(legendLabels[1]).toHaveTextContent("2.007 €");
    const slider = screen.getByRole("slider", { name: "filter.maxPrice" });
    expect(slider).toHaveAttribute("min", "1.005");
    expect(slider).toHaveAttribute("max", "2.007");
  });

  it("gives the max-price slider a name and a spoken price", () => {
    render(
      <PriceFilter
        stations={stations([1.703, 1.76, 1.8, 2.1, 2.12])}
        maxPrice={2.094}
        onMaxPriceChange={() => {}}
        legendMin={1.76}
        legendMax={2.109}
      />,
    );
    const slider = screen.getByRole("slider", { name: "filter.maxPrice" });
    expect(slider).toHaveAttribute("aria-valuetext", "2.094 €");
  });
});
