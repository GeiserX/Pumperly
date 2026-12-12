"use client";

import { loadDictionary, type Dictionary } from "./dictionaries";
import { languageCode } from "./language-code";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

export type Locale = "es" | "en" | "fr" | "de" | "it" | "pt" | "pl" | "cs" | "hu" | "bg" | "sk" | "da" | "sv" | "no" | "sr" | "fi" | "ca";

export const LOCALES: { code: Locale; label: string; flag: string }[] = [
  { code: "es", label: "Español", flag: "ES" },
  { code: "en", label: "English", flag: "GB" },
  { code: "fr", label: "Français", flag: "FR" },
  { code: "de", label: "Deutsch", flag: "DE" },
  { code: "it", label: "Italiano", flag: "IT" },
  { code: "pt", label: "Português", flag: "PT" },
  { code: "pl", label: "Polski", flag: "PL" },
  { code: "cs", label: "Čeština", flag: "CZ" },
  { code: "hu", label: "Magyar", flag: "HU" },
  { code: "bg", label: "Български", flag: "BG" },
  { code: "sk", label: "Slovenčina", flag: "SK" },
  { code: "da", label: "Dansk", flag: "DK" },
  { code: "sv", label: "Svenska", flag: "SE" },
  { code: "no", label: "Norsk", flag: "NO" },
  { code: "sr", label: "Srpski", flag: "RS" },
  { code: "fi", label: "Suomi", flag: "FI" },
  { code: "ca", label: "Català", flag: "EU" },
];

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "es",
  setLocale: () => {},
  t: (key) => key,
});

function detectBrowserLocale(): Locale | null {
  if (typeof navigator === "undefined") return null;
  const langs = navigator.languages ?? [navigator.language];
  for (const lang of langs) {
    const code = languageCode(lang);
    if (LOCALES.some((entry) => entry.code === code)) return code as Locale;
  }
  return null;
}

interface ProviderProps {
  defaultLocale?: Locale;
  dictionary?: Dictionary;
  children: ReactNode;
}

export function I18nProvider({ defaultLocale, dictionary, children }: ProviderProps) {
  // URL locale (from [locale] route param) is authoritative when provided.
  // Fall back to localStorage → browser detection → "es" only when no URL locale.
  const [detectedLocale] = useState<Locale>(() => {
    if (defaultLocale) return defaultLocale;
    if (typeof window === "undefined") return "es";
    const stored = localStorage.getItem("pumperly-locale") as Locale | null;
    if (stored && LOCALES.some(({ code }) => code === stored)) return stored;
    return detectBrowserLocale() ?? "es";
  });

  const locale = defaultLocale ?? detectedLocale;

  // Both pages supply their dictionary for SSR and hydration. A standalone
  // provider without page props can still follow the browser preference.
  const [loaded, setLoaded] = useState<{ locale: Locale; strings: Dictionary } | null>(null);
  const strings = dictionary ?? (loaded?.locale === locale ? loaded.strings : null);
  useEffect(() => {
    if (dictionary) return;
    let active = true;
    void loadDictionary(locale)
      .catch(() => {
        // If Spanish is unavailable too, let t() show keys instead of a blank page.
        if (!active || locale === "es") return {};
        return loadDictionary("es").catch(() => ({}));
      })
      .then((strings) => {
        if (active) setLoaded({ locale, strings });
      });
    return () => { active = false; };
  }, [dictionary, locale]);

  const setLocale = useCallback((l: Locale) => {
    localStorage.setItem("pumperly-locale", l);
    // Persist choice in cookie so middleware can read it on unprefixed paths
    document.cookie = `pumperly-locale=${l};path=/;max-age=${60 * 60 * 24 * 365};samesite=lax`;
    // Navigate to the matching [locale] route so URL stays authoritative.
    // Always use /${locale} prefix (including "es") so middleware cookie
    // isn't required for the immediate navigation to work.
    const { pathname: path, search, hash } = window.location;
    const localePattern = /^\/([a-z]{2})(\/|$)/;
    const match = path.match(localePattern);
    const rest = match ? path.slice(match[1].length + 1) : path;
    window.location.href = `/${l}${rest}${search}${hash}`;
  }, []);

  // Sync <html lang> and ensure cookie exists for middleware (covers fresh visitors)
  useEffect(() => {
    document.documentElement.lang = locale;
    document.cookie = `pumperly-locale=${locale};path=/;max-age=${60 * 60 * 24 * 365};samesite=lax`;
  }, [locale]);

  const t = useCallback((key: string) => {
    return strings?.[key] ?? key;
  }, [strings]);

  if (!strings) return null;

  return (
    <I18nContext.Provider value={{ locale, setLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
