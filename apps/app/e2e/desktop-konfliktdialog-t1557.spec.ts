/**
 * Ticket #1557 — Desktop-Konfliktdialog: „Meine Fassung behalten“ und „Als Kopie speichern“ sichern den aktuellen Stand der
 * offenen Notiz (auch Text, der nach dem abgelehnten Speichern getippt wurde) und nehmen bis zum Ende der Aktion keine
 * Eingaben an. Alle Fälle tragen @t1557.
 *
 * Die native Desktop-App (Electrobun) läuft nicht im Browser des Testsystems. Der Prüflauf führt deshalb die vorhandenen
 * Bun-Tests mit @t1557 aus (`packages/desktop`, `create-file-flow.test.ts`) und wertet ihre Ausgabe aus — wie #552
 * (`desktop-schliessen-sichern-t552.spec.ts`) und #556. Die echte Desktop-`App` läuft dabei in happy-dom (nur Leinwand und
 * native RPC sind ersetzt, die Datei liegt in einem Temp-Ordner). Es gibt keinen neuen nativen Test-Harness.
 *
 * Fälle:
 *  K1 „Meine Fassung behalten“ schreibt den Text, der nach dem abgelehnten Speichern getippt wurde; muss sie erneut fragen,
 *     zeigt der Dialog den aktuellen Stand.
 *  K2 „Als Kopie speichern“ hält den Text, der nach dem abgelehnten Speichern getippt wurde.
 *  K3 Eingaben (Shell `inert`, Tasten abgefangen) sind gesperrt, bis „Meine Fassung behalten“ die Datei geschrieben hat und bis
 *     „Als Kopie speichern“ die gespeicherte Fassung zeigt.
 *  K4 Alle 5 Fälle @t1557 laufen, keiner scheitert (ein leerer Lauf ist rot, nicht grün).
 *
 * Nicht prüfbar ohne native Umgebung (nicht als bestanden gewertet): der Dialog im echten Fenster, echte Tastatureingabe.
 * Lauf: `--grep @t1557`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../..");
const EXPECTED_CASES = 5;

type BunRun = { output: string; passed: string[] };
let cached: BunRun | undefined;

/** Läuft die Bun-Tests mit @t1557 einmal je Worker und liefert Ausgabe plus bestandene Fälle. */
function runBun(): BunRun {
  if (cached) return cached;
  const result = spawnSync("bun", ["test", "src/mainview/create-file-flow.test.ts", "-t", "@t1557"], {
    cwd: path.join(REPO_ROOT, "packages/desktop"),
    encoding: "utf8",
    timeout: 240_000,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  if (result.error) throw result.error;
  // eslint-disable-next-line no-control-regex
  const output = `${result.stdout}\n${result.stderr}`.replace(/\u001b\[[0-9;]*m/g, "");
  expect(result.status, output.slice(-3000)).toBe(0);
  expect(output).not.toMatch(/^\(fail\)/m);
  const passed = [...output.matchAll(/^\(pass\) (?:.+? > )?@t1557 (.+?) \[/gm)].map((match) => match[1]);
  cached = { output, passed };
  return cached;
}

function expectPassed(passed: string[], expected: string[]) {
  for (const name of expected) {
    expect(passed.some((entry) => entry.startsWith(name)), `Fall fehlt oder rot: ${name}`).toBe(true);
  }
}

test("K1 „Meine Fassung behalten“ speichert Text, der nach dem abgelehnten Speichern getippt wurde @t1557", () => {
  const { passed } = runBun();
  expectPassed(passed, [
    "conflict dialog: keep mine writes what was typed after the refused save",
    "conflict dialog: keep mine shows the current input when it has to ask again",
  ]);
});

test("K2 „Als Kopie speichern“ speichert Text, der nach dem abgelehnten Speichern getippt wurde @t1557", () => {
  const { passed } = runBun();
  expectPassed(passed, ["conflict dialog: save copy holds what was typed after the refused save"]);
});

test("K3 Eingaben sind bis zum Ende beider Aktionen gesperrt @t1557", () => {
  const { passed } = runBun();
  expectPassed(passed, [
    "conflict dialog: keep mine takes no input until the file is written",
    "conflict dialog: save copy takes no input until the stored version is shown",
  ]);
});

test("K4 Alle 5 Fälle @t1557 laufen und keiner scheitert @t1557", () => {
  const { output, passed } = runBun();
  expect(passed, `Erwartet ${EXPECTED_CASES} Fälle @t1557, gefunden ${passed.length}`).toHaveLength(EXPECTED_CASES);
  expect(output).toMatch(new RegExp(`^\\s*${EXPECTED_CASES} pass$`, "m"));
  expect(output).toMatch(/^\s*0 fail$/m);
});
