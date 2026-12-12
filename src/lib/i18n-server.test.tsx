import { expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { render } from "@testing-library/react";
import Home from "@/app/[locale]/page";
import * as client from "./i18n";

vi.mock("next/headers", () => ({ cookies: async () => new Map() }));
vi.mock("@/components/map/map-view", () => ({ MapView: () => null }));
vi.mock("@/components/search/search-panel", () => ({ SearchPanel: () => null }));
vi.mock("@/lib/currency", () => ({ CurrencyProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/nav/navbar", () => ({
  Navbar() {
    const { t } = client.useI18n();
    return <span>{t("fuel.short.B7")} {t("menu.privacy")}</span>;
  },
}));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ defaultFuel: "B7" }) }));

it("passes one dictionary from the home page and hydrates with the URL language", async () => {
  const page = await Home({ params: Promise.resolve({ locale: "ca" }), searchParams: Promise.resolve({}) });
  const { dictionary } = page.props;
  expect(dictionary).toMatchObject({ "fuel.short.B7": "Dièsel A" });
  expect(Object.values(dictionary).every((value) => typeof value === "string")).toBe(true);
  expect(client).not.toHaveProperty("translations");

  const container = document.createElement("div");
  container.innerHTML = renderToString(page);
  const original = container.firstChild;
  expect(container.textContent).toBe(`Dièsel A ${dictionary["menu.privacy"]}`);
  render(page, { container, hydrate: true });
  expect(container.firstChild).toBe(original);
  expect(document.documentElement.lang).toBe("ca");
});
