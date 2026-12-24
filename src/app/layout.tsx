import type { Viewport } from "next";
import { headers } from "next/headers";
import { loadDictionaryWithLocale } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";
import { LEGACY_JS_POLYFILL } from "@/lib/legacy-js-polyfill.mjs";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "@/lib/og-translations";
import "./globals.css";

const deployedWebsiteIds = new Map([
  ["pumperly.com", "81183e47-b781-4cbc-9526-a0fcbce5dd7a"],
  ["www.pumperly.com", "6ef506c3-ba6a-48a4-ab0f-507577168c2f"],
  ["pumperly.geiser.cloud", "67c346d6-7a67-4267-bc2c-23a82ca56ddb"],
]);

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0c111b",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const h = await headers();
  const locale = h.get("x-pumperly-locale") as Locale | null;
  const lang = locale && SUPPORTED_LOCALES.includes(locale)
    ? (await loadDictionaryWithLocale(locale)).contentLocale
    : DEFAULT_LOCALE;
  const websiteId = deployedWebsiteIds.get(h.get("host") ?? "");

  return (
    <html lang={lang} suppressHydrationWarning>
      <head>
        {websiteId && (
          <script
            defer
            src="https://umami.geiser.cloud/script.js"
            data-website-id={websiteId}
            data-exclude-search="true"
            data-exclude-hash="true"
          />
        )}
        <script
          dangerouslySetInnerHTML={{
            __html: `${LEGACY_JS_POLYFILL}(function(){try{var t=localStorage.getItem("pumperly-theme");if(t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme:dark)").matches))document.documentElement.classList.add("dark")}catch(e){}})()`,
          }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "WebApplication",
              name: "Pumperly",
              url: "https://pumperly.com",
              description:
                "Find the cheapest fuel & EV charging stations along your route. Real-time prices across 23 countries.",
              applicationCategory: "TravelApplication",
              operatingSystem: "All",
              offers: {
                "@type": "Offer",
                price: "0",
                priceCurrency: "EUR",
              },
              inLanguage: [
                "es", "en", "fr", "de", "it", "pt", "pl", "cs",
                "hu", "bg", "sk", "da", "sv", "no", "sr", "fi",
              ],
              license: "https://www.gnu.org/licenses/agpl-3.0.html",
              isAccessibleForFree: true,
            }),
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
