import { cache } from "react";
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

export interface LoadedDictionary {
  dictionary: Dictionary;
  contentLocale: Locale;
}

// Share the result across layout, metadata and page within a server render.
export const loadDictionaryWithLocale = cache(async (locale: Locale): Promise<LoadedDictionary> => {
  try {
    return { dictionary: (await loaders[locale]()).default, contentLocale: locale };
  } catch {
    if (locale !== "es") return loadDictionaryWithLocale("es");
    // Let t() display keys when even the fallback chunk is unavailable.
    return { dictionary: {}, contentLocale: "es" };
  }
});

export async function loadDictionary(locale: Locale): Promise<Dictionary> {
  return (await loadDictionaryWithLocale(locale)).dictionary;
}
