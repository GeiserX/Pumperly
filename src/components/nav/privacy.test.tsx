import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import PrivacyPage, { generateMetadata } from "@/app/[locale]/privacy/page";
import { loadDictionary } from "@/lib/dictionaries";
import { I18nProvider, LOCALES } from "@/lib/i18n";
import { LegalModal } from "./legal-modal";

const english = await loadDictionary("en");
const keys = [
  "menu.privacy",
  ...Object.keys(english).filter((key) => key.startsWith("privacy.")),
];

it.each(LOCALES)("translates the complete privacy notice in $code", async ({ code }) => {
  const strings = await loadDictionary(code);
  for (const key of keys) {
    expect(strings[key]?.trim(), key).toBeTruthy();
    if (code !== "en") expect(strings[key].trim(), key).not.toBe(english[key]);
  }
  expect(strings["privacy.location"]).toMatch(/\b1 (km|км)/);
  expect(strings["privacy.geocoding"]).toMatch(/\b11 (km|км)/);
  expect(strings["privacy.mobile"]).toMatch(/110 [mм]/);
  expect(strings["privacy.updated"]).toContain("2026");
  if (code === "en") expect(strings["privacy.updated"]).toContain("December 2026");
  expect(strings["privacy.preferences"]).toContain("{fuelCookie}");
  expect(strings["privacy.cookies"]).toContain("{localeCookie}");
  expect(strings["privacy.cookies"]).toContain("{fuelCookie}");
});

it.each(LOCALES)("uses the same $code notice in the modal, page and metadata", async ({ code: locale }) => {
  const params = Promise.resolve({ locale });
  const strings = await loadDictionary(locale);
  expect(await generateMetadata({ params })).toMatchObject({
    title: `${strings["menu.privacy"]} · Pumperly`,
    description: strings["privacy.intro"],
  });
  const modal = render(
    <I18nProvider defaultLocale={locale} dictionary={strings}>
      <LegalModal page="privacy" onClose={() => {}} />
    </I18nProvider>,
  );
  const page = render(await PrivacyPage({ params }));
  for (const { container } of [modal, page]) {
    for (const key of keys) {
      const text = strings[key]
        .replace("{fuelCookie}", "pumperly-fuel")
        .replace("{localeCookie}", "pumperly-locale");
      expect(container).toHaveTextContent(text);
    }
    expect(Array.from(container.querySelectorAll("code"), (node) => node.textContent))
      .toEqual(["pumperly-fuel", "pumperly-locale", "pumperly-fuel"]);
  }
});
