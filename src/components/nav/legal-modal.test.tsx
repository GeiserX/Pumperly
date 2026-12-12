import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// i18n: echo the key back so we can assert on stable identifiers.
vi.mock("@/lib/i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "es", setLocale: () => {} }),
}));

import { LegalModal } from "./legal-modal";

describe("LegalModal", () => {
  it("labels the modal, focuses Close and wraps Tab in both directions", () => {
    render(<LegalModal page="tools" onClose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "menu.tools" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const close = screen.getByRole("button", { name: "common.close" });
    const last = screen.getAllByRole("link").at(-1)!;
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(close).toHaveFocus();
  });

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
    const close = screen.getByRole("button", { name: "common.close" });
    expect(close).toHaveClass("size-11", "sm:size-7");
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Tools page", () => {
  it("titles it through its menu key", () => {
    render(<LegalModal page="tools" onClose={() => {}} />);
    expect(screen.getByRole("heading", { level: 2, name: "menu.tools" })).toBeInTheDocument();
  });

  it("leads with the tools and puts the muted affiliate note after every link", () => {
    const { container } = render(<LegalModal page="tools" onClose={() => {}} />);
    const html = container.innerHTML;
    const note = screen.getByTestId("tools-note");
    expect(note).toHaveTextContent("tools.note");
    expect(note.className).toContain("text-[11px]");
    const links = Array.from(container.querySelectorAll('a[target="_blank"]'));
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) {
      expect(a.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(html.indexOf("REFERRALCODE=")).toBeGreaterThan(-1);
    expect(html.indexOf("REFERRALCODE=")).toBeLessThan(html.indexOf("tools.support"));
  });

  it("names each hosting tool with its offer and marks it sponsored", () => {
    render(<LegalModal page="tools" onClose={() => {}} />);
    expect(screen.getByText(/tools\.hostinger/)).toBeInTheDocument();
    expect(screen.getByText(/tools\.railway/)).toBeInTheDocument();
    for (const name of ["Hostinger VPS", "Railway"]) {
      expect(screen.getByRole("link", { name })).toHaveAttribute("rel", expect.stringContaining("sponsored"));
    }
  });

  it("keeps Support for direct sponsorship only", () => {
    render(<LegalModal page="tools" onClose={() => {}} />);
    expect(screen.getByRole("heading", { level: 3, name: "tools.support" })).toBeInTheDocument();
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(expect.arrayContaining([
      "https://geiserx.github.io/referrals/",
      "https://github.com/GeiserX/CashPilot",
      "https://github.com/sponsors/geiserx",
      "https://www.buymeacoffee.com/geiser",
    ]));
    expect(hrefs.some((h) => h?.includes("patreon"))).toBe(false);
  });
});
