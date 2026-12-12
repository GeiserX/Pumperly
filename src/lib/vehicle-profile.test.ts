// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { DEFAULT_EV, DEFAULT_VEHICLE, chargeKw, isPlannableFuel, minutesPerPct, readEvProfile, readVehicleProfile, useEvProfile, useVehicleProfile } from "./vehicle-profile";

describe("readVehicleProfile", () => {
  it("returns defaults for missing or corrupt storage", () => {
    expect(readVehicleProfile(null)).toEqual(DEFAULT_VEHICLE);
    expect(readVehicleProfile("{not json")).toEqual(DEFAULT_VEHICLE);
    expect(readVehicleProfile(JSON.stringify({ tankL: -1, consumptionL100: 6 }))).toEqual(DEFAULT_VEHICLE);
  });

  it("returns a valid stored profile", () => {
    expect(readVehicleProfile(JSON.stringify({ tankL: 60, consumptionL100: 5.2 }))).toEqual({ tankL: 60, consumptionL100: 5.2 });
  });
});

describe("readEvProfile", () => {
  it("returns defaults for missing, corrupt or fuel-shaped storage", () => {
    expect(readEvProfile(null)).toEqual(DEFAULT_EV);
    expect(readEvProfile("{not json")).toEqual(DEFAULT_EV);
    expect(readEvProfile(JSON.stringify({ tankL: 60, consumptionL100: 5.2 }))).toEqual(DEFAULT_EV);
    expect(readEvProfile(JSON.stringify({ batteryKwh: 5, consumptionKwh100: 18, maxChargeKw: 150 }))).toEqual(DEFAULT_EV);
  });

  it("keeps a profile saved before maxChargeKw existed, adding the default", () => {
    expect(readEvProfile(JSON.stringify({ batteryKwh: 77, consumptionKwh100: 16.5 }))).toEqual({
      batteryKwh: 77,
      consumptionKwh100: 16.5,
      maxChargeKw: 150,
    });
  });

  it("returns a valid stored profile", () => {
    const p = { batteryKwh: 77, consumptionKwh100: 16.5, maxChargeKw: 135 };
    expect(readEvProfile(JSON.stringify(p))).toEqual(p);
  });
});

describe("chargeKw", () => {
  it("assumes a slow charger when power is unknown", () => {
    expect(chargeKw(null, 150)).toBe(11);
    expect(chargeKw(undefined, 150)).toBe(11);
    expect(chargeKw(0, 150)).toBe(11);
  });

  it("limits AC posts to the car's max charge power, at most 22 kW", () => {
    expect(chargeKw(7, 150)).toBe(7);
    expect(chargeKw(22, 150)).toBe(22);
    expect(chargeKw(22, 11)).toBe(11);
  });

  it("averages DC over the taper, limited by car or station", () => {
    expect(chargeKw(50, 150)).toBeCloseTo(37.5);
    expect(chargeKw(350, 150)).toBeCloseTo(112.5);
  });
});

describe("minutesPerPct", () => {
  it("is the time to add 1 % of the battery", () => {
    // 0.6 kWh at 112.5 kW average = 0.32 min.
    expect(minutesPerPct(DEFAULT_EV, 350)).toBeCloseTo(0.32);
    // 0.6 kWh at 11 kW ≈ 3.27 min: 60 % takes over 3 h.
    expect(minutesPerPct(DEFAULT_EV, null)).toBeCloseTo(3.273, 2);
  });
});

describe("isPlannableFuel", () => {
  it("accepts per-litre fuels", () => {
    expect(isPlannableFuel("B7")).toBe(true);
    expect(isPlannableFuel("E5")).toBe(true);
    expect(isPlannableFuel("LPG")).toBe(true);
  });

  it("accepts EV (planned by energy)", () => {
    expect(isPlannableFuel("EV")).toBe(true);
  });

  it("rejects per-kg fuels and AdBlue", () => {
    expect(isPlannableFuel("CNG")).toBe(false);
    expect(isPlannableFuel("H2")).toBe(false);
    expect(isPlannableFuel("ADBLUE")).toBe(false);
  });
});

describe("useVehicleProfile", () => {
  beforeEach(() => localStorage.clear());

  it("remembers an explicit save matching the example on remount", () => {
    const first = renderHook(() => useVehicleProfile());
    act(() => first.result.current[1]({ ...DEFAULT_VEHICLE }));
    first.unmount();

    const { result } = renderHook(() => useVehicleProfile());
    expect(result.current[0]).toEqual(DEFAULT_VEHICLE);
    expect(result.current[2].isDefault).toBe(false);
  });

  it("shows the example car without storing it as the person's own", () => {
    const { result } = renderHook(() => useVehicleProfile());
    expect(result.current[0]).toEqual(DEFAULT_VEHICLE);
    expect(result.current[2].isDefault).toBe(true);
    expect(localStorage.getItem("pumperly-vehicle")).toBeNull();
  });

  it("stores only what the person sets, and reset brings back the example car", () => {
    const { result } = renderHook(() => useVehicleProfile());
    act(() => result.current[1]({ tankL: 70, consumptionL100: 7.2 }));
    expect(result.current[2].isDefault).toBe(false);
    expect(JSON.parse(localStorage.getItem("pumperly-vehicle")!)).toEqual({ explicit: true, tankL: 70, consumptionL100: 7.2 });

    act(() => result.current[2].reset());
    expect(result.current[0]).toEqual(DEFAULT_VEHICLE);
    expect(result.current[2].isDefault).toBe(true);
    expect(localStorage.getItem("pumperly-vehicle")).toBeNull();
  });

  it("treats the example car an older version stored on render as the example", () => {
    localStorage.setItem("pumperly-vehicle", JSON.stringify({ tankL: 50, consumptionL100: 6.5 }));
    const { result } = renderHook(() => useVehicleProfile());
    expect(result.current[0]).toEqual(DEFAULT_VEHICLE);
    expect(result.current[2].isDefault).toBe(true);
    expect(localStorage.getItem("pumperly-vehicle")).toBeNull();
  });

  it("reads a stored profile as the person's own", () => {
    localStorage.setItem("pumperly-vehicle", JSON.stringify({ tankL: 60, consumptionL100: 5.2 }));
    const { result } = renderHook(() => useVehicleProfile());
    expect(result.current[0]).toEqual({ tankL: 60, consumptionL100: 5.2 });
    expect(result.current[2].isDefault).toBe(false);
  });
});

describe("useEvProfile", () => {
  beforeEach(() => localStorage.clear());

  it("remembers an explicit save matching the example on remount", () => {
    const first = renderHook(() => useEvProfile());
    act(() => first.result.current[1]({ ...DEFAULT_EV }));
    first.unmount();

    const { result } = renderHook(() => useEvProfile());
    expect(result.current[0]).toEqual(DEFAULT_EV);
    expect(result.current[2].isDefault).toBe(false);
  });

  it("does not write the example car to storage on render", () => {
    const { result } = renderHook(() => useEvProfile());
    expect(result.current[0]).toEqual(DEFAULT_EV);
    expect(result.current[2].isDefault).toBe(true);
    expect(localStorage.getItem("pumperly-ev")).toBeNull();
  });

  it("treats the example EV an older version stored on render as the example", () => {
    for (const old of [{ batteryKwh: 60, consumptionKwh100: 18 }, { batteryKwh: 60, consumptionKwh100: 18, maxChargeKw: 150 }]) {
      localStorage.setItem("pumperly-ev", JSON.stringify(old));
      const { result } = renderHook(() => useEvProfile());
      expect(result.current[0]).toEqual(DEFAULT_EV);
      expect(result.current[2].isDefault).toBe(true);
      expect(localStorage.getItem("pumperly-ev")).toBeNull();
    }
  });
});
