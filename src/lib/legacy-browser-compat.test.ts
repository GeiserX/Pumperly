/**
 * Guards legacy Android WebView (Chrome 74–107) and Safari 14–16.3 compatibility:
 * - PostCSS lowering pass (`scripts/postcss-legacy-compat.mjs`)
 * - Shared synchronous JS polyfill (`src/lib/legacy-js-polyfill.mjs`)
 * - MapLibre worker downleveler (`scripts/copy-maplibre-worker.mjs`)
 */
import { describe, it, expect } from "vitest";
import vm from "node:vm";
import postcss from "postcss";
import ts from "typescript";
import postcssLegacyCompat from "../../scripts/postcss-legacy-compat.mjs";
import { buildCompatWorker } from "../../scripts/copy-maplibre-worker.mjs";
import { LEGACY_JS_POLYFILL } from "./legacy-js-polyfill.mjs";

async function runPostcss(css: string): Promise<string> {
  const result = await postcss([postcssLegacyCompat()]).process(css, { from: undefined });
  return result.css;
}

describe("postcss-legacy-compat", () => {
  it("unwraps top-level and nested @layer rules in canonical cascade order", async () => {
    const input = `
      @layer theme, base, components, utilities;
      body { background: #0c111b; }
      @layer utilities { .flex { display: flex; } }
      @layer base { button { font: inherit; } }
      @layer theme { :root { --color-white: #fff; } }
      @layer properties { *, ::before, ::after { --tw-shadow: initial; } }
      @media (min-width: 640px) {
        @layer utilities { .sm\\:hidden { display: none; } }
      }
    `;
    const out = await runPostcss(input);

    expect(out).not.toContain("@layer");
    const iProps = out.indexOf("--tw-shadow: initial");
    const iTheme = out.indexOf("--color-white: #fff");
    const iBase = out.indexOf("button { font: inherit; }");
    const iUtils = out.indexOf(".flex { display: flex; }");
    const iBody = out.indexOf("body { background: #0c111b; }");
    expect(iProps).toBeGreaterThan(-1);
    expect(iProps).toBeLessThan(iTheme);
    expect(iTheme).toBeLessThan(iBase);
    expect(iBase).toBeLessThan(iUtils);
    expect(iUtils).toBeLessThan(iBody);
    expect(out).toContain("@media (min-width: 640px)");
    expect(out).toContain(".sm\\:hidden { display: none; }");
  });

  it("adds a standalone @supports not (inset: 0) @property fallback to cover Chrome < 85", async () => {
    const input = `
      @supports ((-webkit-hyphens: none) and (not (margin-trim: inline))) or ((-moz-orient: inline) and (not (color: rgb(from red r g b)))) {
        *, ::before, ::after { --tw-translate-x: 0; }
      }
    `;
    const out = await runPostcss(input);
    expect(out).toContain("@supports not (inset: 0)");
    expect(out.match(/--tw-translate-x: 0/g)).toHaveLength(2);
    // Idempotent when already patched:
    const out2 = await runPostcss(out);
    expect(out2.match(/@supports not \(inset: 0\)/g)).toHaveLength(1);
  });

  it("expands :where() and :is() including descendant combinators and dark variants", async () => {
    const input = `
      .dark\\:bg-gray-900:where(.dark, .dark *) { background: #111; }
      .inert\\:invisible:where([inert], [inert] *) { visibility: hidden; }
      button:is(.primary, .secondary) { color: #fff; }
      a:is([data-label="a > b"], .plain) { text-decoration: none; }
    `;
    const out = await runPostcss(input);

    expect(out).not.toContain(":where(");
    expect(out).not.toContain(":is(");
    expect(out).toContain(".dark\\:bg-gray-900.dark, .dark .dark\\:bg-gray-900");
    expect(out).toContain(".inert\\:invisible[inert], [inert] .inert\\:invisible");
    expect(out).toContain("button.primary, button.secondary");
    expect(out).toContain('a[data-label="a > b"], a.plain');
  });

  it("splits :popover-open and :open out from [open] so older browsers keep [open]", async () => {
    const input = `.open\\:flex:is([open], :popover-open, :open) { display: flex; }`;
    const out = await runPostcss(input);

    expect(out).not.toContain(":is(");
    expect(out).toContain(".open\\:flex[open] { display: flex; }");
    expect(out).toContain(".open\\:flex:popover-open { display: flex; }");
    expect(out).toContain(".open\\:flex:open { display: flex; }");
    // Order preserved: [open], then :popover-open, then :open
    expect(out.indexOf(".open\\:flex[open]")).toBeLessThan(out.indexOf(".open\\:flex:popover-open"));
    expect(out.indexOf(".open\\:flex:popover-open")).toBeLessThan(out.indexOf(".open\\:flex:open"));
  });

  it("adds vh fallbacks before dvh, svh, and lvh declarations including decimals and calc()", async () => {
    const input = `
      .h-dvh { height: 100dvh; }
      .partial { max-height: calc(100svh - .5lvh); }
    `;
    const out = await runPostcss(input);

    expect(out).toContain("height: 100vh;");
    expect(out).toContain("height: 100dvh;");
    expect(out.indexOf("height: 100vh")).toBeLessThan(out.indexOf("height: 100dvh"));
    expect(out).toContain("max-height: calc(100vh - .5vh);");
    expect(out).toContain("max-height: calc(100svh - .5lvh);");
  });

  it("expands logical padding, margin, and inset declarations to physical properties", async () => {
    const input = `
      .box {
        padding-inline: 1rem 2rem;
        padding-block: 0.5rem;
        margin-inline: auto;
        inset: 0;
        inset-inline: 1rem;
        inset-block-start: 4px;
        margin-inline-end: 8px;
      }
    `;
    const out = await runPostcss(input);

    expect(out).not.toMatch(/(?:padding|margin|inset)-(?:inline|block)/);
    expect(out).not.toMatch(/\binset:/);
    expect(out).toContain("padding-left: 1rem;");
    expect(out).toContain("padding-right: 2rem;");
    expect(out).toContain("padding-top: 0.5rem;");
    expect(out).toContain("padding-bottom: 0.5rem;");
    expect(out).toContain("margin-left: auto;");
    expect(out).toContain("margin-right: auto;");
    expect(out).toContain("top: 0;");
    expect(out).toContain("right: 0;");
    expect(out).toContain("bottom: 0;");
    expect(out).toContain("left: 0;");
    expect(out).toContain("top: 4px;");
    expect(out).toContain("margin-right: 8px;");
  });

  it("splits ::file-selector-button from grouped preflight rules and keeps transformed declarations", async () => {
    const input = `
      *, ::after, ::before, ::file-selector-button {
        box-sizing: border-box;
        margin-inline: 0;
      }
    `;
    const out = await runPostcss(input);

    expect(out).toContain("*, ::after, ::before");
    expect(out).not.toMatch(/\*[^}]*::file-selector-button/);
    expect(out).toContain("::file-selector-button");
    expect(out).not.toContain("margin-inline");
    expect(out.match(/margin-left: 0/g)).toHaveLength(2);
    expect(out.match(/margin-right: 0/g)).toHaveLength(2);
  });

  it("emits combined @supports transform fallbacks for translate/rotate/scale, normalizes scale %, composes existing transform, covers split selectors, and skips @keyframes", async () => {
    const input = `
      .move { translate: -50% -50%; scale: 110%; rotate: 45deg; }
      .with-existing { translate: 10px; transform: skewX(5deg); }
      *, ::file-selector-button { translate: 10px; }
      @keyframes bounce { from { translate: 0 0; } to { translate: 0 -10px; } }
    `;
    const out = await runPostcss(input);

    expect(out).toContain("@supports not (translate: 0)");
    expect(out).toContain("transform: translate(-50%, -50%) rotate(45deg) scale(1.1)");
    expect(out).toContain("transform: translateX(10px) skewX(5deg)");
    expect(out).toMatch(/@supports not \(translate: 0\)\s*\{\s*\*\s*\{\s*transform: translateX\(10px\)/);
    expect(out).toMatch(/@supports not \(translate: 0\)\s*\{\s*::file-selector-button\s*\{\s*transform: translateX\(10px\)/);
    // @keyframes must never contain an @supports at-rule
    const keyframesBlock = out.slice(out.indexOf("@keyframes bounce"));
    expect(keyframesBlock).not.toContain("@supports");
  });
});

describe("LEGACY_JS_POLYFILL", () => {
  it("polyfills globalThis, Object.hasOwn, .at(), replaceAll, Promise.allSettled, and replaceChildren when absent", async () => {
    const context = vm.createContext({});
    // Strip the modern APIs inside an isolated realm to simulate Chrome 74.
    vm.runInContext(
      `
        delete Object.hasOwn;
        delete Array.prototype.at;
        delete String.prototype.at;
        delete Object.getPrototypeOf(Int8Array.prototype).at;
        delete String.prototype.replaceAll;
        delete Promise.allSettled;
        // Minimal DOM hierarchy to test Element.prototype.replaceChildren without jsdom.
        function Node(text) { this.text = text; this.children = []; this.ownerDocument = doc; }
        Object.defineProperty(Node.prototype, "lastChild", { get() { return this.children[this.children.length - 1] || null; } });
        Node.prototype.appendChild = function(child) {
          if (child instanceof DocumentFragment) { this.children.push(...child.children); child.children = []; }
          else { this.children.push(child); }
          return child;
        };
        Node.prototype.removeChild = function(child) {
          var idx = this.children.indexOf(child);
          if (idx !== -1) this.children.splice(idx, 1);
          return child;
        };
        function Element(tag) { Node.call(this, tag); }
        Element.prototype = Object.create(Node.prototype);
        Element.prototype.constructor = Element;
        function DocumentFragment() { Node.call(this, "#fragment"); }
        DocumentFragment.prototype = Object.create(Node.prototype);
        DocumentFragment.prototype.constructor = DocumentFragment;
        function Document() { Node.call(this, "#doc"); this.ownerDocument = null; }
        Document.prototype = Object.create(Node.prototype);
        Document.prototype.constructor = Document;
        Document.prototype.createDocumentFragment = function() { return new DocumentFragment(); };
        Document.prototype.createTextNode = function(t) { return new Node(t); };
        var doc = new Document();
        var results = {};
      `,
      context,
    );

    // Run the polyfill itself (must be valid ES5/ES2019).
    vm.runInContext(LEGACY_JS_POLYFILL, context);

    const results = vm.runInContext(
      `
        const nullProto = Object.create(null);
        nullProto.x = 1;
        let hasOwnNullThrew = false;
        try { Object.hasOwn(null, "x"); } catch (e) { hasOwnNullThrew = e instanceof TypeError; }

        let nonGlobalThrew = false;
        try { "abc".replaceAll(/a/, "z"); } catch (e) { nonGlobalThrew = e instanceof TypeError; }

        const host = new Element("div");
        host.appendChild(new Element("old"));
        const kept = new Element("span");
        host.replaceChildren("credit: ", kept);
        const replaceChildrenTexts = host.children.map((c) => c.text);
        host.replaceChildren();
        const replaceChildrenEmpty = host.children.length === 0;

        ({
          hasGlobalThis: typeof globalThis === "object",
          hasOwnPlain: Object.hasOwn({ a: 1 }, "a") && !Object.hasOwn({ a: 1 }, "toString"),
          hasOwnNullProto: Object.hasOwn(nullProto, "x") && !Object.hasOwn(nullProto, "y"),
          hasOwnNullThrew,
          arrayAt: [10, 20, 30].at(-1) === 30 && [10, 20].at(5) === undefined && [10, 20].at(-3) === undefined,
          stringAt: "abc".at(-1) === "c" && "abc".at(0) === "a",
          typedArrayAt: new Uint8Array([7, 8, 9]).at(-2) === 8,
          replaceAllLiteral: "a.b.c".replaceAll(".", "-") === "a-b-c",
          replaceAllDollar: "x+y+z".replaceAll("+", "$&!") === "x+!y+!z",
          replaceAllRegex: "a1b2".replaceAll(/\\d/g, "#") === "a#b#",
          nonGlobalThrew,
          replaceChildrenTexts,
          replaceChildrenEmpty,
          allSettledPromise: Promise.allSettled([Promise.resolve(1), Promise.reject("boom")]),
        });
      `,
      context,
    );

    expect(results.hasGlobalThis).toBe(true);
    expect(results.hasOwnPlain).toBe(true);
    expect(results.hasOwnNullProto).toBe(true);
    expect(results.hasOwnNullThrew).toBe(true);
    expect(results.arrayAt).toBe(true);
    expect(results.stringAt).toBe(true);
    expect(results.typedArrayAt).toBe(true);
    expect(results.replaceAllLiteral).toBe(true);
    expect(results.replaceAllDollar).toBe(true);
    expect(results.replaceAllRegex).toBe(true);
    expect(results.nonGlobalThrew).toBe(true);
    expect(results.replaceChildrenTexts).toEqual(["credit: ", "span"]);
    expect(results.replaceChildrenEmpty).toBe(true);
    expect(await results.allSettledPromise).toEqual([
      { status: "fulfilled", value: 1 },
      { status: "rejected", reason: "boom" },
    ]);
  });
});

describe("buildCompatWorker", () => {
  it("strips trailing ESM exports, downlevels ES2022 syntax to ES2019 without breaking ||= locals, and prepends the polyfill", () => {
    const sample = `
      class TileWorker {
        static value;
        static { this.value ??= 42; }
        constructor() { this.availableImages = {}; }
        _getAvailableImages(id) { let t = this.availableImages[id]; return t ||= []; }
        run(cfg) { return cfg?.zoom ?? TileWorker.value; }
      }
      self.worker = new TileWorker();
      export { TileWorker as default };
      //# sourceMappingURL=maplibre-gl-worker.mjs.map
    `;
    const built = buildCompatWorker(sample);

    expect(built.startsWith(LEGACY_JS_POLYFILL)).toBe(true);
    expect(built).toContain("self.worker=");
    expect(built).not.toMatch(/\bexport\s*\{/);

    const sf = ts.createSourceFile("worker.js", built, ts.ScriptTarget.ES2019, true);
    const disallowed = new Set([
      ts.SyntaxKind.QuestionDotToken,
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.QuestionQuestionEqualsToken,
      ts.SyntaxKind.BarBarEqualsToken,
      ts.SyntaxKind.AmpersandAmpersandEqualsToken,
      ts.SyntaxKind.ClassStaticBlockDeclaration,
    ]);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
      if (disallowed.has(node.kind)) found.push(ts.SyntaxKind[node.kind]);
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(found).toEqual([]);

    // Execute in an isolated VM acting as a classic worker global (`self`).
    const workerGlobal: {
      self?: unknown;
      worker?: { run: (cfg?: { zoom?: number }) => number; _getAvailableImages: (id: string) => unknown[] };
    } = {};
    workerGlobal.self = workerGlobal;
    vm.runInNewContext(built, workerGlobal);
    expect(workerGlobal.worker?.run(undefined)).toBe(42);
    expect(workerGlobal.worker?.run({ zoom: 12 })).toBe(12);
    expect(workerGlobal.worker?._getAvailableImages("map-1")).toEqual([]);
  });
});
