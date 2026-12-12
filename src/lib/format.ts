// The Serbian catalog uses Latin script, while Intl defaults to Cyrillic.
export function intlLocale(locale: string): string {
  return locale === "sr" ? "sr-Latn" : locale;
}

export function formatDistance(km: number): string {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1)} km`;
}

export function formatDuration(seconds: number): string {
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  return `${h} h ${m} min`;
}

export function formatUpdateTime(
  iso: string,
  locale: string,
  t: (key: string) => string,
  relativeOnly = false,
): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return "—";
  if (minutes < 1) return t("popup.updatedNow");
  const fmt = new Intl.RelativeTimeFormat(intlLocale(locale), { style: "short" });
  const time = minutes < 60
    ? fmt.format(-minutes, "minute")
    : minutes < 1440
      ? fmt.format(-Math.floor(minutes / 60), "hour")
      : fmt.format(-Math.floor(minutes / 1440), "day");
  return relativeOnly ? time : t("popup.updated").replace("{time}", time);
}
