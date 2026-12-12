import { expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { render } from "@testing-library/react";
import RootLayout from "@/app/layout";
import PrivacyPage, { generateMetadata } from "@/app/[locale]/privacy/page";
import Home from "@/app/[locale]/page";
import * as client from "./i18n";

vi.mock("./dictionaries/fr", () => { throw new Error("Chunk unavailable"); });
vi.mock("next/headers", () => ({
  cookies: async () => new Map(),
  headers: async () => new Headers({ "x-pumperly-locale": "fr" }),
}));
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

it("labels fallback content as Spanish on the server and keeps the French preference", async () => {
  const params = Promise.resolve({ locale: "fr" });
  const home = await Home({ params, searchParams: Promise.resolve({}) });
  const layout = await RootLayout({ children: home });
  expect(layout.props.lang).toBe("es");
  expect(home.props.dictionary["search.origin"]).toBe("Origen");
  const map = render(home);
  expect(document.documentElement.lang).toBe("es");
  expect(document.cookie).toContain("pumperly-locale=fr");
  map.unmount();

  const privacy = render(await PrivacyPage({ params }));
  const title = home.props.dictionary["menu.privacy"];
  expect(privacy.container).toHaveTextContent(title);
  expect((await generateMetadata({ params })).title).toBe(`${title} · Pumperly`);
  expect(document.documentElement.lang).toBe("es");
  expect(document.cookie).toContain("pumperly-locale=fr");
});

it("shows keys on the privacy page when both imports fail", async () => {
  vi.doMock("./dictionaries/es", () => { throw new Error("Offline"); });
  try {
    const params = Promise.resolve({ locale: "fr" });
    const privacy = render(await PrivacyPage({ params }));
    expect(privacy.container).toHaveTextContent("privacy.intro");
    expect((await generateMetadata({ params })).title).toBe("menu.privacy · Pumperly");
  } finally {
    vi.doUnmock("./dictionaries/es");
  }
});
