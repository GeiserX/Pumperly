/** Bokmål and Nynorsk share the Norwegian catalog and URL prefix. */
export function languageCode(tag: string): string {
  const code = tag.split("-")[0].toLowerCase();
  return code === "nb" || code === "nn" ? "no" : code;
}
