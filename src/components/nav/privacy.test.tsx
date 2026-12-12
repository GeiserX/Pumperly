import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import PrivacyPage from "@/app/[locale]/privacy/page";
import { I18nProvider, LOCALES, translations } from "@/lib/i18n";
import { LegalModal } from "./legal-modal";

const passages = ["location", "preferences", "cookies", "geocoding", "retention"];

it.each(LOCALES)("provides the revised privacy text in $code", ({ code }) => {
  const strings = translations[code];
  for (const passage of passages) {
    const key = `privacy.${passage}`;
    expect(strings[key]?.trim()).toBeTruthy();
    expect(strings[key + "Title"]?.trim()).toBeTruthy();
    if (code !== "en") expect(strings[key]).not.toBe(translations.en[key]);
  }
  expect(strings["privacy.preferences"]).toContain("{fuelCookie}");
  expect(strings["privacy.cookies"]).toContain("{localeCookie}");
  expect(strings["privacy.cookies"]).toContain("{fuelCookie}");
});

it.each(LOCALES)("uses the same $code passages in the modal and standalone page", async ({ code: locale }) => {
  const modal = render(
    <I18nProvider defaultLocale={locale}>
      <LegalModal page="privacy" onClose={() => {}} />
    </I18nProvider>,
  );
  const page = render(await PrivacyPage({ params: Promise.resolve({ locale }) }));
  for (const { container } of [modal, page]) {
    expect(container).toHaveTextContent(translations[locale]["menu.privacy"]);
    for (const passage of passages) {
      const text = translations[locale][`privacy.${passage}`]
        .replace("{fuelCookie}", "pumperly-fuel")
        .replace("{localeCookie}", "pumperly-locale");
      expect(container).toHaveTextContent(text);
    }
    expect(Array.from(container.querySelectorAll("code"), (node) => node.textContent))
      .toEqual(["pumperly-fuel", "pumperly-locale", "pumperly-fuel"]);
  }
});
