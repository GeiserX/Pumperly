import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as dictionaries from "./dictionaries";
import { I18nProvider, useI18n } from "./i18n";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem("pumperly-locale");
});

it("renders Spanish strings when the preferred dictionary fails to load", async () => {
  localStorage.setItem("pumperly-locale", "fr");
  const load = vi.spyOn(dictionaries, "loadDictionary").mockRejectedValueOnce(new Error("Chunk unavailable"));
  const { result } = renderHook(useI18n, { wrapper: I18nProvider });

  await waitFor(() => expect(result.current?.t("search.origin")).toBe("Origen"));
  expect(load.mock.calls).toEqual([["fr"], ["es"]]);
  expect(localStorage.getItem("pumperly-locale")).toBe("fr");
});

it("renders keys if the Spanish dictionary is also unavailable", async () => {
  localStorage.setItem("pumperly-locale", "fr");
  vi.spyOn(dictionaries, "loadDictionary").mockRejectedValue(new Error("Offline"));
  const { result } = renderHook(useI18n, { wrapper: I18nProvider });

  await waitFor(() => expect(result.current?.t("search.origin")).toBe("search.origin"));
});

it.each(["?from=1,2&to=3,4&via=5%2C6", "?station=station-a"])(
  "keeps %s and the fragment when switching language",
  async (search) => {
    const { result } = renderHook(useI18n, { wrapper: I18nProvider });
    await waitFor(() => expect(result.current).toBeTruthy());
    const location = { pathname: "/es", search, hash: "#map", href: "" };
    vi.stubGlobal("window", Object.create(window, { location: { value: location } }));
    act(() => result.current.setLocale("fr"));
    expect(location.href).toBe(`/fr${search}#map`);
  },
);

it.each(["nb-NO", "nn-NO"])("detects Norwegian for %s", async (language) => {
  vi.stubGlobal("navigator", { languages: [language, "en"] });
  const { result } = renderHook(useI18n, { wrapper: I18nProvider });
  await waitFor(() => expect(result.current?.locale).toBe("no"));
});
