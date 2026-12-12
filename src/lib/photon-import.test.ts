import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const geocoding = readFileSync("docs/configuration/geocoding-photon.md", "utf8");
const fullStack = readFileSync("docs/getting-started/full-stack.md", "utf8");

// Exercise just the import through marker creation, without downloading dumps.
it.each([
  ["Compose", geocoding, "/photon/.import_complete"],
  ["full stack", fullStack, "/photon/.import_complete"],
  ["Helm", geocoding, '"$marker"'],
])("%s only marks a clean Photon import complete", (_, doc, marker) => {
  const touch = "touch " + marker;
  const end = doc.indexOf(touch);
  const start = doc.lastIndexOf("done\n", end);
  expect(start).toBeGreaterThan(0);
  const script = doc.slice(start + "done\n".length, end + touch.length)
    .replaceAll("$$", () => "$").replaceAll("/photon/", "./");

  for (const mode of ["logged-error", "silent", "nonzero", "empty-input", "empty-index", "success"]) {
    const cwd = mkdtempSync(join(tmpdir(), "photon-"));
    try {
      const result = spawnSync("bash", ["-c", `
        set -euo pipefail
        LANGS=en
        marker=photon_data/.import_complete
        mkdir photon_data
        if [ "${mode}" != empty-input ]; then echo '{}' > all.jsonl; fi
        java() {
          if [ "${mode}" != empty-index ]; then echo data > photon_data/segments_1; fi
          if [ "${mode}" = silent ]; then return 0; fi
          echo "Starting import"
          case "${mode}" in
            logged-error) echo "ERROR Import failed with an I/O error" >&2 ;;
            nonzero) return 1 ;;
            *) echo "Import finished" ;;
          esac
        }
        ${script}
      `], { cwd, encoding: "utf8" });
      const complete = existsSync(join(cwd, marker.startsWith("/") ? ".import_complete" : "photon_data/.import_complete"));
      expect(complete, mode).toBe(mode === "success");
      expect(result.status === 0, result.stderr).toBe(mode === "success");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
});
