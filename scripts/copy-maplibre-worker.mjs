// Copy and downlevel MapLibre's worker into public/ so we serve it ourselves.
//
// WHY THIS EXISTS — the blank-map trap, twice bitten:
// maplibre-gl v6 runs its worker as an ES module. Up to 6.12 the worker imported
// its shared chunk with a RELATIVE specifier (`./maplibre-gl-shared.mjs`), which
// broke when the bundler content-hashed the chunk. Since 6.13 the worker is
// self-contained again, and we still serve it ourselves under its original name
// so `setWorkerUrl()` in map-view.tsx stays under our control.
//
// Older Android WebViews (stock Android 9–12 WebViews, Chrome 74–95) also fail
// to parse maplibre-gl's ES2022 worker syntax (`static {}`, `??=`, `?.`, `??`),
// lack `Object.hasOwn` / `Array.prototype.at` / `String.prototype.replaceAll`,
// and fall back from `{ type: "module" }` workers to classic workers (which
// reject the trailing `export{...}`). Downleveling with esbuild to an IIFE
// targeting Chrome 74 / Safari 14 / Firefox 78 plus a tiny polyfill banner makes
// the same file run cleanly in both module workers (Chrome 80+) and classic
// workers (Chrome 74–79).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";
import { LEGACY_JS_POLYFILL, maplibreWorkerDir } from "../src/lib/legacy-js-polyfill.mjs";

export { LEGACY_JS_POLYFILL };

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "maplibre-gl", "dist");
const { version } = JSON.parse(readFileSync(join(root, "node_modules", "maplibre-gl", "package.json"), "utf8"));
const workerDir = maplibreWorkerDir(version);
const dest = join(root, "public", "maplibre", workerDir);

// The worker entry plus any chunk it imports relatively. Each keeps its exact name.
const FILES = ["maplibre-gl-worker.mjs"];

// ES2019 is fully supported in Chrome 74+, Safari 14+, and Firefox 78+, while
// lowering ES2020+ (`?.`, `??`), ES2021 (`??=`, `||=`, `&&=`), and ES2022
// (`static {}`) syntax cleanly without hitting esbuild's Safari-14 destructuring gap.
const WORKER_TARGET = "es2019";

export function buildCompatWorker(source) {
  // Strip trailing ESM export(s) so the self-contained worker (which already
  // registers `self.worker = new ...`) runs in both module and classic workers.
  const withoutExport = source.replace(/export\s*\{[^}]*\}\s*;?\s*(\/\/#[^\n]*)?$/m, "");
  // Keep `minifySyntax` off: esbuild 0.28.1 miscompiles `let t = x; return t ||= []`
  // into `return x || (e = [])` (undeclared `e`) when syntax minification and
  // `target: "es2019"` run together, crashing MapLibre's worker on every browser.
  const { code } = transformSync(withoutExport, {
    target: WORKER_TARGET,
    format: "iife",
    minifyWhitespace: true,
    minifyIdentifiers: true,
    legalComments: "none",
  });
  return `${LEGACY_JS_POLYFILL}\n${code}`;
}

function main() {
  const missing = FILES.filter((f) => !existsSync(join(src, f)));
  if (missing.length > 0) {
    // Fail the build rather than ship a map that renders nothing. If a future
    // maplibre-gl release renames these, this is where you find out.
    throw new Error(
      `maplibre-gl dist is missing ${missing.join(", ")} — the worker layout changed. ` +
        `Check dist/ and update scripts/copy-maplibre-worker.mjs (and setWorkerUrl in map-view.tsx).`,
    );
  }

  mkdirSync(dest, { recursive: true });
  for (const file of FILES) {
    const raw = readFileSync(join(src, file), "utf8");
    const out = file === "maplibre-gl-worker.mjs" ? buildCompatWorker(raw) : raw;
    writeFileSync(join(dest, file), out, "utf8");
  }

  console.log(`[maplibre] built compat worker assets for v${version} -> public/maplibre/${workerDir}/`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
