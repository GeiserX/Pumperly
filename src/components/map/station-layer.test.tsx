import { render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { it, expect, vi } from "vitest";
import type { StationGeoJSON, StationsGeoJSONCollection } from "@/types/station";
import { StationLayer } from "./station-layer";

const setData = vi.fn();
vi.mock("react-map-gl/maplibre", () => ({
  useMap: () => ({}),
  Layer: () => null,
  // Count every new data reference, even if the wrapper could deep-compare it away.
  Source: ({ data }: { data: unknown }) => {
    useEffect(() => { setData(data); }, [data]);
    return null;
  },
}));
vi.mock("./station-popup", () => ({
  StationPopup: ({ station }: { station: StationGeoJSON }) => (
    <span>{station.properties.name} {station.properties.detourMin}</span>
  ),
}));

function layer(detourMin: number, price = 1, lng = 2, hide = false) {
  const stations: StationsGeoJSONCollection = {
    type: "FeatureCollection",
    features: hide ? [] : [{
      type: "Feature",
      geometry: { type: "Point", coordinates: [lng, 3] },
      properties: {
        id: "a", price, currency: "EUR", detourMin, name: "Station A",
        brand: null, address: "", city: "", fuelType: "B7", routeFraction: 0.25,
      },
    }],
  };
  return <StationLayer cluster={false} stations={stations} selectedStationId="a" />;
}

it("keeps detour-only changes in the popup and updates changed map points", () => {
  const { rerender } = render(layer(1));
  rerender(layer(2));
  expect(screen.getByText("Station A 2")).toBeInTheDocument();
  expect(setData).toHaveBeenCalledTimes(1);
  expect(setData.mock.calls[0][0].features[0].properties).toEqual({ id: "a", price: 1 });
  rerender(layer(2, 2));
  rerender(layer(2, 2, 4));
  rerender(layer(2, 2, 4, true));
  expect(setData).toHaveBeenCalledTimes(4);
  expect(setData.mock.lastCall![0].features).toEqual([]);
});

it("excludes other currencies from clustered prices and the legend", () => {
  const range = vi.fn();
  render(<StationLayer cluster onPriceRange={range} stations={{
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      geometry: { type: "Point", coordinates: [2, 3] },
      properties: {
        id: "b", price: 7, currency: "GBP", name: "Station B",
        brand: null, address: "", city: "", fuelType: "B7",
      },
    }],
  }} />);
  expect(range).toHaveBeenCalledWith(null, null);
  expect(setData.mock.lastCall![0].features[0].properties).toStrictEqual({ id: "b" });
});
