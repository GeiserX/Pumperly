import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// i18n: echo the key back so we can assert on stable identifiers.
vi.mock("@/lib/i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "es", setLocale: () => {} }),
}));

import { LegalModal } from "./legal-modal";

describe("LegalModal", () => {
  it.each([
    ["privacy", "menu.privacy"],
    ["terms", "menu.terms"],
    ["sources", "menu.sources"],
  ] as const)("titles the %s page through its menu key", (page, key) => {
    render(<LegalModal page={page} onClose={() => {}} />);
    expect(screen.getByRole("heading", { level: 2, name: key })).toBeInTheDocument();
  });

  it("does not show the English titles", () => {
    render(<LegalModal page="privacy" onClose={() => {}} />);
    expect(screen.queryByRole("heading", { name: "Privacy Policy" })).not.toBeInTheDocument();
  });

  it("gives the close button a translated name that closes the dialog", () => {
    const onClose = vi.fn();
    render(<LegalModal page="privacy" onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Support page", () => {
  it("titles it through its menu key", () => {
    render(<LegalModal page="supportProject" onClose={() => {}} />);
    expect(screen.getByRole("heading", { level: 2, name: "menu.supportProject" })).toBeInTheDocument();
  });

  it("puts the disclosure before the first affiliate link", () => {
    const { container } = render(<LegalModal page="supportProject" onClose={() => {}} />);
    const html = container.innerHTML;
    const disclosure = html.indexOf("supportProject.disclosure");
    expect(disclosure).toBeGreaterThan(-1);
    expect(html.indexOf("REFERRALCODE=")).toBeGreaterThan(disclosure);
    expect(html.indexOf("referralCode=")).toBeGreaterThan(disclosure);
  });

  it("leads each hosting link with the offer and marks it sponsored", () => {
    render(<LegalModal page="supportProject" onClose={() => {}} />);
    expect(screen.getByText("supportProject.hostinger")).toBeInTheDocument();
    expect(screen.getByText("supportProject.railway")).toBeInTheDocument();
    for (const name of ["Hostinger VPS", "Railway"]) {
      expect(screen.getByRole("link", { name })).toHaveAttribute("rel", expect.stringContaining("sponsored"));
    }
  });

  it("links the referrals hub, CashPilot and the direct sponsors", () => {
    render(<LegalModal page="supportProject" onClose={() => {}} />);
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(expect.arrayContaining([
      "https://geiserx.github.io/referrals/",
      "https://github.com/GeiserX/CashPilot",
      "https://github.com/sponsors/geiserx",
      "https://www.patreon.com/geiser",
      "https://www.buymeacoffee.com/geiser",
    ]));
  });
});
