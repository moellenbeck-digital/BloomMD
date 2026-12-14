/**
 * Ticket #950 K6 — Messung K9c der Wiki-Abnahme. Alle Fälle tragen @t950.
 *
 *  K6 `bun run wiki:abnahme --nur K9` ergibt Exit 0 mit K9c „0 Lecks“; mit eingeschleustem Leck (`--leck K9`) ergibt er Exit 1,
 *     K9c steht auf „nicht bestanden“ und die Fundstellen nennen keinen Seiteninhalt.
 *
 * Keine Klickoberfläche, kein Server: der Befehl misst lokal gegen Temp-Bundles (MCP, CLI, Core). K9b (Serverlauf) ist nicht
 * Teil dieser Messung und steht als „nicht messbar“ in der Tabelle; der Test erwartet das ausdrücklich. Aufruf:
 * `PLAYWRIGHT_BASE_URL=http://127.0.0.1:9 bunx playwright test -c playwright.testsystem.config.ts --grep @t950`
 * (die Config verlangt die Variable, die Spec spricht die URL nie an).
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

interface Messung {
  code: number;
  stdout: string;
  stderr: string;
  /** Inhalt des Temp-Ordners nach dem Lauf. */
  uebrig: string[];
}

function messlauf(args: string[]): Messung {
  const tmp = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t950-"));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp };
    delete env.BLOOMMD_AGENT_KEY;
    const run = spawnSync("bun", ["run", "wiki:abnahme", ...args], { cwd: REPO, encoding: "utf8", env, timeout: 10 * 60_000, maxBuffer: 32 * 1024 * 1024 });
    if (run.error) throw run.error;
    return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr, uebrig: readdirSync(tmp) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Zeile `| K9c | … |` der Tabelle als Zellen. */
function zeile(stdout: string, nr: string): string[] {
  const line = stdout.split("\n").find((entry) => entry.startsWith(`| ${nr} |`));
  if (!line) throw new Error(`Zeile ${nr} fehlt in der Ausgabe:\n${stdout}`);
  return line.split("|").slice(1, -1).map((cell) => cell.trim());
}

test.describe("@t950 K6 wiki:abnahme --nur K9", () => {
  test("@t950 K6 ohne Leck: Exit 0, K9c 0 Lecks, nichts übrig", async () => {
    const run = messlauf(["--nur", "K9"]);
    expect(run.code, run.stdout + run.stderr).toBe(0);
    const k9c = zeile(run.stdout, "K9c");
    expect(k9c[2], "Messwert K9c").toMatch(/^0 Lecks \(\d+ Prüfungen\)$/);
    expect(k9c[5], "Status K9c").toBe("bestanden");
    // Die Matrix wurde wirklich gemessen: 6 Akteure × 4 Bereiche ergeben mehr als eine Handvoll Prüfungen.
    expect(Number(k9c[6])).toBeGreaterThan(100);
    // K9b braucht einen Server und ist ausdrücklich nicht gemessen.
    expect(zeile(run.stdout, "K9b")[5]).toContain("nicht messbar");
    expect(run.uebrig, "Temp-Daten des Laufs").toEqual([]);
  });

  test("@t950 K6 mit eingeschleustem Leck: Exit 1, K9c nicht bestanden, Fundstelle ohne Inhalt", async () => {
    const run = messlauf(["--nur", "K9", "--leck", "K9"]);
    expect(run.code, run.stdout + run.stderr).toBe(1);
    const k9c = zeile(run.stdout, "K9c");
    expect(k9c[5], "Status K9c").toContain("nicht bestanden");
    expect(run.stdout).toMatch(/- K9c: .+/);
    // Fundstellen nennen nur die Canary-Marke (`KANARIE<…>`), nie den Text der Seite.
    expect(run.stdout).toContain("KANARIE<");
    expect(run.uebrig, "Temp-Daten des Laufs").toEqual([]);
  });
});
