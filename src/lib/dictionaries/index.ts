import type { Locale } from "../i18n";

export type Dictionary = Record<string, string>;

// Keep each language behind its own import boundary, including privacy text.
const loaders = {
  es: () => import("./es"),
  en: () => import("./en"),
  fr: () => import("./fr"),
  de: () => import("./de"),
  it: () => import("./it"),
  pt: () => import("./pt"),
  pl: () => import("./pl"),
  cs: () => import("./cs"),
  hu: () => import("./hu"),
  bg: () => import("./bg"),
  sk: () => import("./sk"),
  da: () => import("./da"),
  sv: () => import("./sv"),
  no: () => import("./no"),
  sr: () => import("./sr"),
  fi: () => import("./fi"),
  ca: () => import("./ca"),
} satisfies Record<Locale, () => Promise<{ default: Dictionary }>>;

export async function loadDictionary(locale: Locale): Promise<Dictionary> {
  return (await loaders[locale]()).default;
}
