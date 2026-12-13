/**
 * Ticket #896 — Desktop: Toolchain-Migration auf Electrobun 2.x. Alle Fälle tragen @t896.
 *
 * Die native Desktop-App (Electrobun) läuft nicht im Browser des Testsystems. Der Prüflauf führt deshalb die
 * Bun-Tests der Desktop-App mit @t896 aus (`packages/desktop/src/bun/electrobun-2-contract.test.ts`,
 * `scripts/verify-hutch-pins.test.ts`, `scripts/prepare-macos-bundle.test.ts`) und das bestehende
 * Splash-/Menü-/Ordnerdialog-/Updater-Bun-Test-Set (kein Browser, keine App-Instanz).
 *
 * Fälle:
 *  K1 Konfiguration: Bezeichner, URL-Schema bloommd://, Dateizuordnung .md/.markdown, Library Validation an, kein CEF,
 *     Update-Host https://bloommd.io/_desktop-updates mit Delta-Patches, Bun als Hauptprozess, Build-Hooks.
 *  K2 Toolchain: electrobun exakt gepinnt, kein Patch für 1.18.1, Hutch-Download gegen die Prüfsummen in
 *     `electrobun-pins.json` geprüft, Imports/tsconfig/Vite über das Hutch-Devkit.
 *  K3 Unverändertes Verhalten: Splash mit Version, Menü, Ordnerdialog und „Nach Updates suchen“ laufen über dieselben
 *     Bun-Tests wie vor der Migration.
 *
 * Nicht prüfbar ohne native Umgebung (nicht als bestanden gewertet): Start der gebauten App, Hauptfenster mit Map,
 * Signatur/Notarisierung und Update von einer installierten 1.x-App. Ersatz: nativer CI-Lauf `desktop.yml` (normal und
 * signiert) und die manuelle M1-Matrix auf macOS.
 * Lauf: `--grep @t896`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(here, "../../../packages/desktop");

function bunTest(files: string[], filter?: string): { status: number | null; output: string } {
  const args = ["test", ...files, ...(filter ? ["-t", filter] : [])];
  const result = spawnSync("bun", args, {
    cwd: DESKTOP_DIR,
    encoding: "utf8",
    timeout: 240_000,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  if (result.error) throw result.error;
  // eslint-disable-next-line no-control-regex
  const output = `${result.stdout}\n${result.stderr}`.replace(/\u001b\[[0-9;]*m/g, "");
  return { status: result.status, output };
}

function passed(output: string): string[] {
  return [...output.matchAll(/^\(pass\) (.+?) \[/gm)].map((match) => match[1]!);
}

test("K1 Konfiguration: Identität, Dateizuordnung, URL-Schema, Entitlements, Update-Host @t896", () => {
  const { status, output } = bunTest(["src/bun/electrobun-2-contract.test.ts"], "@t896");
  expect(status, output.slice(-3000)).toBe(0);
  const names = passed(output);
  for (const expected of [
    "keeps identity, URL scheme and Markdown file association",
    "selects the Bun main process explicitly",
    "keeps Library Validation on and CEF off on every platform",
    "keeps the update host and delta patches",
    "runs the bundle preparation as postBuild and postWrap hook",
  ]) {
    expect(names.some((name) => name.includes(expected)), `Fall fehlt oder rot: ${expected}`).toBe(true);
  }
  expect(output).not.toMatch(/^\(fail\)/m);
});

test("K2 Toolchain: exakter Pin, kein Patch, Prüfsummen für Hutch, Devkit-Imports @t896", () => {
  const { status, output } = bunTest(["src/bun/electrobun-2-contract.test.ts", "scripts/verify-hutch-pins.test.ts", "scripts/prepare-macos-bundle.test.ts"]);
  expect(status, output.slice(-3000)).toBe(0);
  const names = passed(output);
  for (const expected of [
    "pins electrobun exactly and no longer patches 1.18.1",
    "imports only SDK entry points the Hutch devkit and the Vite aliases provide",
    "the toolchain pins cover the download of Hutch and are wired into every build entry",
    "packaging and verification still read stable-linux-<arch>/package-app",
    "reports a changed archive digest",
    "exports a default function, because Hutch imports the hook",
  ]) {
    expect(names.some((name) => name.includes(expected)), `Fall fehlt oder rot: ${expected}`).toBe(true);
  }
  expect(output).not.toMatch(/^\(fail\)/m);
});

test("K3 Unverändert: Menü, Ordnerdialog, Updater-Zustand, Anzeigeversion @t896", () => {
  const { status, output } = bunTest(["src/bun/menu.test.ts", "src/bun/folder-dialog.test.ts", "src/bun/native-dialog.test.ts", "src/bun/display-version.test.ts", "src/bun/mainview-contract.test.ts"]);
  expect(status, output.slice(-3000)).toBe(0);
  expect(passed(output).length).toBeGreaterThan(10);
  expect(output).not.toMatch(/^\(fail\)/m);
});
