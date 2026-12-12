"use client";

import { useId, useLayoutEffect, useRef } from "react";
import { useI18n } from "@/lib/i18n";

interface LegalModalProps {
  page: "privacy" | "terms" | "sources" | "tools";
  onClose: () => void;
  returnFocusRef?: React.RefObject<HTMLButtonElement | null>;
}

export function LegalModal({ page, onClose, returnFocusRef }: LegalModalProps) {
  const { t } = useI18n();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const trigger = returnFocusRef?.current ?? document.activeElement;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute("open", "");
    closeRef.current?.focus();
    return () => {
      dialog.close?.();
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, [returnFocusRef]);

  function handleKeyDown(e: React.KeyboardEvent<HTMLDialogElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const controls = e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]");
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (e.shiftKey && e.target === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && e.target === last) {
      e.preventDefault();
      first.focus();
    }
  }

  const title = t(`menu.${page}`);

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={handleKeyDown}
      onCancel={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-50 m-0 h-dvh max-h-none w-full max-w-none items-center justify-center bg-black/50 p-4 backdrop-blur-sm open:flex backdrop:bg-transparent"
    >
      <div className="relative max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl dark:bg-gray-900">
        <button
          ref={closeRef}
          onClick={onClose}
          aria-label={t("common.close")}
          className="absolute right-2 top-2 grid size-11 place-items-center rounded-full sm:right-4 sm:top-4 sm:size-7 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-300"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
          </svg>
        </button>

        <h2 id={titleId} className="mb-4 pr-8 text-lg font-bold text-gray-900 dark:text-gray-100">{title}</h2>

        <div className="prose prose-sm max-w-none text-gray-600 dark:prose-invert dark:text-gray-300 [&_h3]:mt-4 [&_h3]:mb-2 [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-gray-800 [&_h3]:dark:text-gray-200 [&_p]:mb-2 [&_p]:text-[13px] [&_p]:leading-relaxed [&_ul]:mb-2 [&_ul]:list-disc [&_ul]:pl-4 [&_ul]:text-[13px] [&_li]:mb-1">
          {page === "privacy" && <PrivacyContent />}
          {page === "terms" && <TermsContent />}
          {page === "sources" && <SourcesContent />}
          {page === "tools" && <ToolsContent />}
        </div>

        <p className="mt-4 text-[11px] text-gray-400">
          Last updated: October 2026 &middot; Contact: <a href="mailto:support@pumperly.com" className="underline">support@pumperly.com</a>
        </p>
      </div>
    </dialog>
  );
}

export function PrivacyContent() {
  return (
    <>
      <p>Pumperly (&quot;we&quot;, &quot;us&quot;) is committed to protecting your privacy. This policy explains what data we collect and how we use it.</p>

      <h3>Data we collect</h3>
      <ul>
        <li><strong>Location data</strong> &mdash; With your permission, your browser shares your location with the map. To find nearby stations, it sends your approximate position to our server. The app does not log these coordinates.</li>
        <li><strong>Preferences</strong> &mdash; Your language, currency, and theme selections are saved in your browser&apos;s local storage. The fuel you pick is kept in the <code>pumperly-fuel</code> cookie, which the server reads to open the map on it.</li>
        <li><strong>Route queries</strong> &mdash; When you plan a route, origin/destination coordinates are sent to our server to compute the route and find nearby stations. We do not log these queries or associate them with any identity.</li>
        <li><strong>Mobile apps</strong> &mdash; The Pumperly apps for iPhone and Android show this website. With your permission they read your device location and pass it to the page, as a browser would. The iPhone home screen widget sends your location, rounded to about 110 m, to our stations API to find the stations near you, and keeps your chosen fuel and that rounded position on your device only. The apps have no accounts or ads. Their webview counts visits as described below.</li>
      </ul>

      <h3>Website analytics</h3>
      <p>The Pumperly-hosted site uses self-hosted Umami to count visits without cookies. It excludes URL query strings and fragments from page records. Umami processes the IP address that comes with the web request to count visits. Its analytics records do not store the raw address.</p>

      <h3>Cookies</h3>
      <p>We use two strictly functional cookies so the server can render the page the way you left it on future visits: <code>pumperly-locale</code> remembers your language and contains only a two-letter language code (e.g. &quot;en&quot;), and <code>pumperly-fuel</code> remembers the fuel you picked on the map and contains only a fuel code (e.g. &quot;E5&quot;). Each expires after one year and is never shared with third parties.</p>

      <h3>Data we do NOT collect</h3>
      <ul>
        <li>We do not use tracking cookies, analytics cookies, or third-party cookies.</li>
        <li>We do not require accounts, logins, or registration.</li>
        <li>The visit counter does not collect names or email addresses.</li>
      </ul>

      <h3>Third-party services</h3>
      <ul>
        <li><strong>Map tiles</strong> &mdash; Served via OpenStreetMap-based tile servers. Your browser downloads tiles directly; the tile server may see your IP address per standard HTTP.</li>
        <li><strong>Geocoding</strong> &mdash; For address suggestions, our server sends your search text and, when available, the map centre rounded to one decimal place to the Photon geocoder. The app does not log these coordinates.</li>
      </ul>

      <h3>Data retention</h3>
      <p>Umami stores visit and pageview records. Your browser stores your preferences locally and in two functional cookies. You can clear these preferences by clearing your browser data.</p>

      <h3>Your rights</h3>
      <p>Under GDPR and applicable law, you have the right to access, rectify, and delete your personal data. To ask about your data, contact us at support@pumperly.com.</p>
    </>
  );
}

function TermsContent() {
  return (
    <>
      <p>By using Pumperly, you agree to these terms.</p>

      <h3>Service description</h3>
      <p>Pumperly is a free tool that displays fuel and energy prices from publicly available sources. We combine this data with routing to help you find affordable fuel along your route.</p>

      <h3>Accuracy disclaimer</h3>
      <p>Fuel prices are sourced from government databases, public APIs, and third-party aggregators. Prices may be delayed, incomplete, or inaccurate. <strong>Always verify the actual price at the station before refueling.</strong> We are not responsible for incorrect pricing information.</p>

      <h3>No warranty</h3>
      <p>Pumperly is provided &quot;as is&quot; without warranties of any kind, express or implied. We do not guarantee the availability, accuracy, completeness, or reliability of the service, route calculations, or price data.</p>

      <h3>Limitation of liability</h3>
      <p>To the maximum extent permitted by law, Pumperly and its operators shall not be liable for any direct, indirect, incidental, or consequential damages arising from your use of the service, including but not limited to losses from route decisions or fuel purchases made based on displayed prices.</p>

      <h3>Acceptable use</h3>
      <ul>
        <li>Do not use automated tools to scrape or bulk-download data from Pumperly.</li>
        <li>Do not attempt to reverse-engineer, overload, or disrupt the service.</li>
        <li>Do not redistribute Pumperly&apos;s aggregated data commercially without permission.</li>
      </ul>

      <h3>Changes</h3>
      <p>We may update these terms at any time. Continued use of the service constitutes acceptance of the updated terms.</p>
    </>
  );
}

function SourcesContent() {
  return (
    <>
      <p>Pumperly aggregates fuel price data from official government sources and public APIs. We gratefully acknowledge the following data providers:</p>

      <h3>Government open data</h3>
      <ul>
        <li><strong>Spain</strong> &mdash; Ministerio para la Transicion Ecologica (MITECO), Geoportal Gasolineras</li>
        <li><strong>France</strong> &mdash; Ministere de l&apos;Economie, data.economie.gouv.fr (Licence Ouverte v2.0)</li>
        <li><strong>Italy</strong> &mdash; Ministero delle Imprese e del Made in Italy (MIMIT), Italian Open Data License v2.0</li>
        <li><strong>Portugal</strong> &mdash; Direcao-Geral de Energia e Geologia (DGEG). Non-commercial use only.</li>
        <li><strong>Austria</strong> &mdash; E-Control GmbH, Spritpreisrechner</li>
        <li><strong>Germany</strong> &mdash; Tankerkoenig.de (CC BY 4.0), data from Markttransparenzstelle fur Kraftstoffe (MTS-K) des Bundeskartellamtes</li>
        <li><strong>United Kingdom</strong> &mdash; Competition and Markets Authority (CMA), Open Government Licence v3.0</li>
        <li><strong>Ireland</strong> &mdash; PickAPump.ie</li>
        <li><strong>Croatia</strong> &mdash; Ministarstvo zastite okolisa i energetike (MZOE)</li>
        <li><strong>Slovenia</strong> &mdash; Goriva.si, Ministry of Infrastructure</li>
        <li><strong>Denmark</strong> &mdash; FuelPrices.dk API</li>
        <li><strong>Norway</strong> &mdash; Drivstoffappen / Circle K API</li>
        <li><strong>Sweden</strong> &mdash; bensinpriser.nu</li>
        <li><strong>Greece</strong> &mdash; FuelGR / Ministry of Development</li>
        <li><strong>Romania</strong> &mdash; Peco-Online.ro</li>
        <li><strong>Moldova</strong> &mdash; ANRE (Agentia Nationala pentru Reglementare in Energetica)</li>
        <li><strong>Serbia</strong> &mdash; NIS Cena Goriva</li>
        <li><strong>Finland</strong> &mdash; Polttoaine.net</li>
        <li><strong>Iceland</strong> &mdash; Gasvaktin (open data, MIT licence)</li>
        <li><strong>Cyprus</strong> &mdash; Consumer Protection Service, Retail Fuel Price Observatory (CC BY-SA 4.0)</li>
        <li><strong>Taiwan</strong> &mdash; CPC Corporation, Taiwan (Open Government Data License v1.0)</li>
        <li><strong>Australia (WA)</strong> &mdash; FuelWatch, Government of Western Australia</li>
        <li><strong>Australia (NSW)</strong> &mdash; FuelCheck, NSW Government (api.onegov.nsw.gov.au)</li>
        <li><strong>Argentina</strong> &mdash; Secretaria de Energia, datos.gob.ar</li>
        <li><strong>Mexico</strong> &mdash; Comision Reguladora de Energia (CRE), datos.gob.mx</li>
      </ul>

      <h3>Third-party aggregators</h3>
      <ul>
        <li><strong>Fuelo.net</strong> &mdash; Price data for Czech Republic, Hungary, Poland, Bulgaria, Slovakia, Turkey, Bosnia, North Macedonia, Estonia, Latvia, Lithuania, Switzerland</li>
        <li><strong>ANWB</strong> &mdash; Netherlands, Belgium, Luxembourg</li>
      </ul>

      <h3>EV charging data</h3>
      <ul>
        <li><strong>Open Charge Map</strong> &mdash; EV charging station locations across all supported countries. Community-maintained, Open Data Commons Open Database License (ODbL). <a href="https://openchargemap.org" target="_blank" rel="noopener noreferrer">openchargemap.org</a></li>
        <li><strong>Mapa REVE</strong> &mdash; EV charging station locations in Spain. Source: Red El&eacute;ctrica de Espa&ntilde;a, S.A.U. Used non-commercially and reproduced without alteration. <a href="https://www.mapareve.es" target="_blank" rel="noopener noreferrer">mapareve.es</a></li>
        <li><strong>Ladesäulenregister</strong> &mdash; EV charging station locations in Germany, from the register operators must file under &sect;5 Ladesäulenverordnung. Source: Bundesnetzagentur.de, Creative Commons Attribution 4.0 (CC BY 4.0). <a href="https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/E-Mobilitaet/Ladesaeulenkarte/start.html" target="_blank" rel="noopener noreferrer">bundesnetzagentur.de</a></li>
        <li><strong>Open ChargePoint Database (OCPDB)</strong> &mdash; EV charging station locations and ad-hoc prices in Germany, served by MobiData BW (NVBW). Source: MobiData BW, Datenlizenz Deutschland &ndash; Namensnennung &ndash; Version 2.0 (<a href="https://www.govdata.de/dl-de/by-2-0" target="_blank" rel="noopener noreferrer">dl-de/by-2-0</a>). Combines the Ladesäulenregister (Bundesnetzagentur.de, CC BY 4.0) with operator feeds published on Mobilithek, among them EnBW AG (CC BY 4.0), EcoMovement, Chargecloud, Wirelane, e-clearing.net and Tesla. <a href="https://api.mobidata-bw.de/ocpdb/" target="_blank" rel="noopener noreferrer">mobidata-bw.de</a></li>
      </ul>

      <h3>Map and routing</h3>
      <ul>
        <li><strong>OpenStreetMap</strong> &mdash; Map data &copy; OpenStreetMap contributors, ODbL license</li>
        <li><strong>Valhalla</strong> &mdash; Open-source routing engine (MIT license)</li>
        <li><strong>Photon</strong> &mdash; Geocoding powered by Komoot/OpenStreetMap</li>
      </ul>

      <p>If you are a data provider and have concerns about how your data is used, please contact us at support@pumperly.com.</p>
    </>
  );
}

// Reader-first: the tools and what each one is good for come first, the direct
// support links sit under their own small heading, and a muted one-line note at
// the end says some links may be affiliate links.
const TOOLS = [
  { name: "Hostinger VPS", href: "https://www.hostinger.com/vps-hosting?REFERRALCODE=ZETQINFOOMAB", offerKey: "tools.hostinger" },
  { name: "Railway", href: "https://railway.com?referralCode=QfZlHJ", offerKey: "tools.railway" },
] as const;

const SPONSORS = [
  { name: "GitHub Sponsors", href: "https://github.com/sponsors/geiserx" },
  { name: "Buy Me a Coffee", href: "https://www.buymeacoffee.com/geiser" },
] as const;

export function ToolsContent() {
  const { t } = useI18n();
  return (
    <>
      <p>{t("tools.intro")}</p>
      <ul>
        {TOOLS.map((tool) => (
          <li key={tool.name}>
            <a href={tool.href} target="_blank" rel="sponsored noopener noreferrer" className="font-semibold underline">{tool.name}</a>: {t(tool.offerKey)}
          </li>
        ))}
        <li>
          <a href="https://github.com/GeiserX/CashPilot" target="_blank" rel="noopener noreferrer" className="font-semibold underline">CashPilot</a>: {t("tools.cashpilot")}
        </li>
      </ul>
      <p>
        <a href="https://geiserx.github.io/referrals/" target="_blank" rel="noopener noreferrer" className="underline">{t("tools.hub")}</a>
      </p>

      <h3>{t("tools.support")}</h3>
      <p>{t("tools.direct")}</p>
      <ul>
        <li><a href="https://github.com/GeiserX/Pumperly" target="_blank" rel="noopener noreferrer" className="underline">GitHub</a></li>
        {SPONSORS.map((s) => (
          <li key={s.name}>
            <a href={s.href} target="_blank" rel="noopener noreferrer" className="underline">{s.name}</a>
          </li>
        ))}
      </ul>

      <small data-testid="tools-note" className="mt-3 block text-[11px] leading-snug text-gray-400 dark:text-gray-500">{t("tools.note")}</small>
    </>
  );
}
