/**
 * Guards the MapLibre worker assets we serve ourselves from public/maplibre/.
 *
 * The failure this exists to catch is silent and expensive: maplibre-gl v6 runs
 * its worker as an ES module. Up to 6.12 that worker imported its shared chunk
 * with a relative specifier; 6.13 made it self-contained again. If the worker
 * ever imports a file we don't serve, side by side and under the exact name it
 * uses, the worker never boots and the map renders nothing but its background —
 * with a green build, a healthy server, and every other feature working. That
 * shipped unnoticed for four releases once already.
 *
 * A browser test would catch it too, but there is no browser in CI; this runs in
 * milliseconds and pins the one fact the fix depends on. It lives under src/ so
 * the `node` vitest project picks it up (it only scans src/**).
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const DIST = join(ROOT, "node_modules", "maplibre-gl", "dist");
const COPY_SCRIPT = join(ROOT, "scripts", "copy-maplibre-worker.mjs");
const WORKER_ENTRY = "maplibre-gl-worker.mjs";

/** The FILES array the prebuild script actually copies — parsed, not duplicated. */
function filesCopiedByScript(): string[] {
  const src = readFileSync(COPY_SCRIPT, "utf8");
  const match = src.match(/const FILES = \[([^\]]*)\]/);
  if (!match) throw new Error("could not find the FILES array in copy-maplibre-worker.mjs");
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/**
 * Relative specifiers (`./x.mjs`) a module imports — these must resolve at runtime.
 * Covers `from "./x"`, bare `import "./x"` and `import("./x")`, with any quote.
 */
function relativeImports(fileContents: string): string[] {
  const pattern = /(?:\bfrom|\bimport)\s*\(?\s*(["'`])(\.{1,2}\/[^"'`]*)\1/g;
  const specifiers = [...fileContents.matchAll(pattern)].map((m) => m[2]);
  return [...new Set(specifiers)];
}

describe("maplibre worker assets", () => {
  it("documents the versioned worker without probing obsolete assets", () => {
    const guide = readFileSync(join(ROOT, "docs", "operations", "upgrading.md"), "utf8");
    expect(guide).not.toMatch(/\/maplibre\/maplibre-gl-(worker|shared)\.mjs/);
    expect(guide).toContain(`/maplibre/<version>/${WORKER_ENTRY}`);
  });

  it("ships the worker entry maplibre-gl exposes", () => {
    expect(existsSync(join(DIST, WORKER_ENTRY))).toBe(true);
    expect(filesCopiedByScript()).toContain(WORKER_ENTRY);
  });

  // maplibre-gl 6.13+ ships a self-contained worker, so the scan below finds no
  // relative import and its loop runs zero times. This proves the scanner would
  // still see one, in the minified form <= 6.12 used, if a release splits it again.
  it("detects relative imports in every form a bundle emits", () => {
    const sample = [
      'import{a as b}from"./maplibre-gl-shared.mjs";',
      "import './side-effect.mjs';",
      "const m = await import(`../lazy.mjs`);",
      'import(\n/* @vite-ignore */\ne)', // runtime URL, not a relative file
    ].join("\n");
    expect(relativeImports(sample)).toEqual(["./maplibre-gl-shared.mjs", "./side-effect.mjs", "../lazy.mjs"]);
  });

  it("copies every file the worker imports relatively", () => {
    const copied = filesCopiedByScript();
    const imports = relativeImports(readFileSync(join(DIST, WORKER_ENTRY), "utf8"));

    for (const specifier of imports) {
      const name = specifier.replace(/^\.\//, "");
      expect(
        copied,
        `the worker imports ${specifier}, so copy-maplibre-worker.mjs must copy ${name} ` +
          `or the worker 404s and the map renders blank`,
      ).toContain(name);
    }
  });

  it("copies only files that exist in maplibre-gl's dist and have content", () => {
    for (const file of filesCopiedByScript()) {
      expect(existsSync(join(DIST, file)), `${file} is missing from maplibre-gl/dist`).toBe(true);
      // An empty file is a deprecated placeholder (6.13 left maplibre-gl-shared.mjs
      // empty), not code the worker needs.
      expect(statSync(join(DIST, file)).size, `${file} is empty in maplibre-gl/dist`).toBeGreaterThan(0);
    }
  });
});

it("builds an ES2019-compatible worker under the runtime version and caches versioned files", async () => {
  const { execFileSync } = await import("node:child_process");
  const vm = await import("node:vm");
  const { getVersion } = await import("maplibre-gl");
  const ts = await import("typescript");
  const { default: config } = await import("../../next.config");
  const { LEGACY_JS_POLYFILL, maplibreWorkerDir } = await import("./legacy-js-polyfill.mjs");

  execFileSync(process.execPath, [COPY_SCRIPT]);
  const built = readFileSync(join(ROOT, "public", "maplibre", maplibreWorkerDir(getVersion()), WORKER_ENTRY), "utf8");

  expect(built.startsWith(LEGACY_JS_POLYFILL)).toBe(true);
  expect(built).toContain("self.worker=");
  expect(built).not.toMatch(/\bexport\s*\{/);

  // Verify the worker uses only ES2019 syntax so older Android WebViews (Chrome 74+)
  // can parse and execute it in either module or classic worker mode.
  const sf = ts.createSourceFile(WORKER_ENTRY, built, ts.ScriptTarget.ES2019, true);
  const disallowed = new Set([
    ts.SyntaxKind.QuestionDotToken,
    ts.SyntaxKind.QuestionQuestionToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,
    ts.SyntaxKind.ClassStaticBlockDeclaration,
  ]);
  const found: string[] = [];
  const visit = (node: import("typescript").Node) => {
    if (disallowed.has(node.kind)) found.push(ts.SyntaxKind[node.kind]);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  expect(found).toEqual([]);

  // Boot the built worker in a real VM and exercise the methods that esbuild's
  // `minifySyntax` + `es2019` bug previously broke with `ReferenceError: e is not defined`.
  class StubMessageChannel {
    port1 = { onmessage: null, close: () => {} };
    port2 = { postMessage: () => {}, close: () => {} };
  }
  const workerGlobal = vm.createContext({
    addEventListener: () => {},
    removeEventListener: () => {},
    postMessage: () => {},
    performance: { now: () => 0 },
    location: { href: "https://pumperly.com/maplibre/test/maplibre-gl-worker.mjs", origin: "https://pumperly.com" },
    setTimeout,
    clearTimeout,
    console,
    URL,
    TextDecoder,
    TextEncoder,
    MessageChannel: StubMessageChannel,
  });
  vm.runInContext(
    "function WorkerGlobalScope() {} Object.setPrototypeOf(globalThis, WorkerGlobalScope.prototype); var self = globalThis;",
    workerGlobal,
  );
  vm.runInContext(built, workerGlobal);
  const worker = workerGlobal.worker as {
    _getAvailableImages: (mapId: string) => unknown[];
    _getLayerIndex: (mapId: string) => unknown;
    _getWorkerSource: (mapId: string, type: string, source: string) => unknown;
  };
  expect(worker).toBeDefined();
  expect(worker._getAvailableImages("map-1")).toEqual([]);
  expect(worker._getLayerIndex("map-1")).toBeDefined();
  expect(worker._getWorkerSource("map-1", "vector", "openmaptiles")).toBeDefined();

  expect(await config.headers!()).toContainEqual({
    source: "/maplibre/:version/:file",
    headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
  });
});
