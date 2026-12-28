import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Ticket #698 — Angaben, die jeder Playwright-Bericht der Server-Zeilen trägt (`config.metadata.t698` im JSON-Bericht).
 * `bun run wiki:abnahme --e2e-bericht` prüft sie (`scripts/wiki-abnahme/e2e-bericht.ts`, `pruefeBerichte`): Commit gleich dem des
 * Messlaufs, ein einziger Ort, Zeitpunkt jünger als 24 Stunden. Fehlt eine Angabe, ist die Messung ungültig.
 * Das Ziel steht nur im Bericht, nie im Repo: am Testsystem ist es die Herkunft von `PLAYWRIGHT_BASE_URL`.
 */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export function t698Metadata(ort: "lokal" | "testsystem", ziel: string) {
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" });
  const commit = git.status === 0 ? git.stdout.trim() : "";
  return { t698: { commit, ziel, zeitpunkt: new Date().toISOString(), ort } };
}
