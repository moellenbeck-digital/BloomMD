/**
 * Ticket #552 — Desktop: ungesicherte Änderungen beim Schließen und Beenden sichern. Alle Fälle tragen @t552.
 *
 * Die native Desktop-App (Electrobun) läuft nicht im Browser des Testsystems. Der Prüflauf führt deshalb die vorhandenen
 * Bun-Tests mit @t552 aus (`packages/desktop`) und wertet ihre Ausgabe aus — wie #556 (`desktop-autosave-schalter-t556.spec.ts`).
 * Es gibt keinen neuen nativen Test-Harness. Die echte Desktop-`App` läuft dabei in happy-dom (nur Leinwand und native RPC sind
 * ersetzt, die Datei liegt in einem Temp-Ordner).
 *
 * Fälle:
 *  K1 Schließen und Beenden (Cmd+W / Menü „Fenster schließen“, Cmd+Q / Menü „Beenden“): Der Desktop-Prozess hält die Anfrage
 *     zurück und fragt die Ansicht (`close-guard`); die Ansicht speichert sofort — ohne die 1-s-Autosave-Wartezeit —, auch bei
 *     ausgeschaltetem Autosave, und antwortet erst danach. Ohne offene Änderungen schließt sie ohne Dialog und ohne Schreiben.
 *  K2 Speichern schlägt fehl: `CloseFailureDialog` zeigt „Abbrechen“ und „Ohne Speichern schließen/beenden“. Bis zur Wahl gibt es
 *     keine Antwort an den Desktop-Prozess, das Fenster bleibt offen. „Abbrechen“ lässt die Änderung im Dokument (ungespeichert),
 *     „Ohne Speichern …“ schließt bzw. beendet. Die nächste Anfrage speichert erneut.
 *  K3 Fokusverlust und mouseleave speichern sofort (früh speichern; Abschwächung für den Schließknopf der Titelleiste).
 *  K4 Menü: „Fenster schließen“ ist eine eigene Aktion mit Cmd+W (keine native Rolle `close`); „Beenden“ bleibt die Rolle `quit`.
 *
 * Nicht prüfbar ohne native Umgebung (nicht als bestanden gewertet): echtes Cmd+W/Cmd+Q, echte Menüleiste, echtes Fenster, echter
 * Schließknopf der Titelleiste. Das führt `docs/M1-UI-QA-MATRIX.md` (DUI-040 bis DUI-046) von Hand mit `scripts/qa/run-m1-mac.ts`.
 * Rest-Fall: Der Schließknopf der Titelleiste lässt sich mit Electrobun 1.18.1 nicht abfangen; er sichert nur über mouseleave/blur.
 * Die Upstream-Lösung kommt mit Ticket #824 (https://github.com/moellenbeck-digital/BloomMD/issues/824), nicht mit #552.
 * Lauf: `--grep @t552`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../..");

/** Läuft die Bun-Tests mit @t552 in den genannten Dateien und liefert Ausgabe plus bestandene Fälle. */
function runBun(files: string[]) {
  const result = spawnSync("bun", ["test", ...files, "-t", "@t552"], {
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
  const passed = [...output.matchAll(/^\(pass\) (?:.+? > )?@t552 (.+?) \[/gm)].map((match) => match[1]);
  return passed;
}

function expectPassed(passed: string[], expected: string[]) {
  for (const name of expected) {
    expect(passed.some((entry) => entry.startsWith(name)), `Fall fehlt oder rot: ${name}`).toBe(true);
  }
}

test("K1 Desktop-App: Cmd+W/Menü Schließen und Cmd+Q/Menü Beenden speichern vor dem Schließen, ohne 1-s-Wartezeit @t552", () => {
  const passed = runBun(["src/bun/close-guard.test.ts", "src/mainview/close-request.test.ts", "src/mainview/create-file-flow.test.ts"]);
  expectPassed(passed, [
    // Desktop-Prozess: hält Schließen und Beenden zurück, schließt erst nach der Antwort der Ansicht
    "asks the view before closing the window and closes only after a go-ahead",
    "holds back a quit, asks the view and quits again after the go-ahead",
    "closing the last window lets the follow-up quit pass without asking again",
    "proceeds at once while the view cannot answer",
    // Ansicht: sichert zuerst, antwortet danach
    "saves first and only then lets the window close",
    "lets the app quit after a successful save",
    // echte App: sofort, ohne Autosave-Wartezeit
    "Cmd+W / Menü Fenster schließen: saves the pending edit at once, without the 1 s autosave wait, then answers close",
    "Cmd+Q / Menü Beenden: saves the pending edit at once, without the 1 s autosave wait, then answers quit",
    "Autosave off: closing still saves the pending edit before the window goes",
    "a clean document closes at once without writing",
  ]);
});

test("K2 Fehlschlag beim Speichern: Dialog mit „Abbrechen“ lässt Fenster offen und Änderung erhalten, „Ohne Speichern …“ schließt @t552", () => {
  const passed = runBun(["src/bun/close-guard.test.ts", "src/mainview/close-request.test.ts", "src/mainview/CloseFailureDialog.test.tsx", "src/mainview/create-file-flow.test.ts"]);
  expectPassed(passed, [
    "cancel keeps the window open and the next request asks again",
    "a failed save shows the failure and does not answer",
    "shows the error text and the German choices for closing",
    "names quitting in the English discard button",
    "cancel and discard call their handlers",
    "failed save before close: dialog offers Cancel, the window stays open (no answer) and Cancel keeps the change",
    "failed save before quit: dialog offers Cancel, the window stays open (no answer) and Cancel keeps the change",
    "failed save before close: \"Ohne Speichern\" lets the window close",
    "failed save before quit: \"Ohne Speichern\" lets the app quit",
    "after Cancel the next close request saves again and goes through once the write works",
  ]);
});

test("K3 Verlust des Fokus und mouseleave speichern sofort (Abschwächung für den Schließknopf der Titelleiste) @t552", () => {
  const passed = runBun(["src/mainview/early-save.test.ts", "src/mainview/create-file-flow.test.ts"]);
  expectPassed(passed, [
    "saves when the pointer leaves the document",
    "saves when the pointer leaves the page (mouseout without related target)",
    "does not save when the pointer only moves between elements",
    "saves when the window loses focus",
    "stops after dispose",
    "losing the window focus saves the pending edit at once",
    "the pointer leaving the window saves the pending edit at once",
  ]);
});

test("K4 Menü und Verdrahtung: Cmd+W als eigene Aktion, Beenden als Rolle, Antwort der Ansicht entscheidet @t552", () => {
  const passed = runBun(["src/bun/menu.test.ts", "src/bun/mainview-contract.test.ts"]);
  expectPassed(passed, [
    "routes Cmd+W through a custom action so unsaved changes are saved before the window closes",
    "holds back closing and quitting until the view has saved (#552)",
  ]);
});
