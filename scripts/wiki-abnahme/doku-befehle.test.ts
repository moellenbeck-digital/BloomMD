import { AGENT_USAGE } from "../../packages/wiki-cli/src/agent-cli";
/** Tests der Doku-Regel K3 (#698): Befehle und Schalter aus der Doku gegen `bloommd-wiki --help`. */
import { describe, expect, test } from "bun:test";
import path from "node:path";
import { findeAufrufe, findeAufrufeTsx, leseHilfe, oberflaechenDateien, pruefeAufruf, type DokuAufruf } from "./doku-befehle";

/** Erfundene Hilfe im Aufbau der echten (`Befehle:`, `Optionen:`, Agent-Abschnitt). */
const HILFE = [
  "bloommd-wiki — erfundene Hilfe",
  "",
  "Befehle:",
  "  lint <pfad> [--sources <ordner>]           prüft das Bundle",
  "                                              mit Fortsetzungszeile --nur-beschreibung",
  "  sources refresh <bundle> <quellen> [--write]",
  "  status <pfad>",
  "",
  "Agenten:",
  "  agent list <ziel> [--json]",
  "  <ziel> ist ein Vault-Ordner oder --cloud <url>",
  "",
  "Optionen:",
  "  -f, --format <text|json>",
  "",
  "Beispiele:",
  "  lint ./wiki",
].join("\n");

const aufruf = (text: string): DokuAufruf => ({ datei: "test.md", zeile: 1, text });
const pruefe = (text: string) => pruefeAufruf(aufruf(text), leseHilfe(HILFE));

describe("wiki:abnahme Doku-Regel K3 (#698)", () => {
  test("liest Befehle, Optionen und Agent-Sammelschalter", () => {
    const hilfe = leseHilfe(HILFE);
    expect(hilfe.befehle.map((befehl) => befehl.woerter.join(" "))).toEqual(["lint", "sources refresh", "status", "agent list"]);
    expect(hilfe.global.has("--format")).toBe(true);
    expect(hilfe.global.has("--help")).toBe(true);
    expect(hilfe.agentGlobal.has("--cloud")).toBe(true);
    expect(hilfe.befehle[0]!.schalter.has("--sources")).toBe(true);
  });

  test("findet Aufrufe in Code-Blöcken und Inline-Code, nicht im Fließtext", () => {
    const md = ["Die CLI bloommd-wiki prüft.", "", "```bash", "$ bloommd-wiki lint ./wiki --format json | jq .", "```", "Dann `bloommd-wiki status ./wiki`."].join("\n");
    expect(findeAufrufe("a.md", md).map((eintrag) => [eintrag.zeile, eintrag.text])).toEqual([
      [4, "bloommd-wiki lint ./wiki --format json"],
      [6, "bloommd-wiki status ./wiki"],
    ]);
  });

  test("findet Aufrufe in <code> und String-Literalen von .tsx, nicht im Kommentar", () => {
    const tsx = [
      "// bloommd-wiki publish steht nur im Kommentar",
      '<p>Run <code className="x">bloommd-wiki init ./wiki</code> then <code>status</code>.</p>',
      'const befehl = "bloommd-wiki lint ./wiki --schnell";',
    ].join("\n");
    expect(findeAufrufeTsx("a.tsx", tsx).map((eintrag) => [eintrag.zeile, eintrag.text])).toEqual([
      [2, "bloommd-wiki init ./wiki"],
      [3, "bloommd-wiki lint ./wiki --schnell"],
    ]);
  });

  test("die Beta-Seite der App gehört zu den geprüften Oberflächen", () => {
    expect(oberflaechenDateien(path.resolve(import.meta.dir, "../.."))).toContain("apps/app/src/app/beta/page.tsx");
  });

  test("bekannte Befehle und Schalter sind keine Abweichung", () => {
    expect(pruefe("bloommd-wiki lint ./wiki --sources ./q --format json")).toEqual([]);
    expect(pruefe("bloommd-wiki sources refresh ./wiki ./q --write")).toEqual([]);
    expect(pruefe("bloommd-wiki agent list ./vault --cloud https://example.test")).toEqual([]);
    expect(pruefe("bloommd-wiki wiki status ./wiki")).toEqual([]);
    expect(pruefe("bloommd-wiki status|lint ./wiki")).toEqual([]);
    expect(pruefe("bloommd-wiki <befehl>")).toEqual([]);
  });

  test("unbekannter Befehl und unbekannter Schalter sind Abweichungen", () => {
    expect(pruefe("bloommd-wiki publish ./wiki")).toHaveLength(1);
    expect(pruefe("bloommd-wiki lint ./wiki --schnell")).toHaveLength(1);
    expect(pruefe("bloommd-wiki status ./wiki --write")).toHaveLength(1);
    expect(pruefe("bloommd-wiki status|publish ./wiki")).toHaveLength(1);
  });
});

test("K3c: echte Stand-Hilfe enthält jeden dokumentierten Unterbefehl", () => {
  const hilfe = leseHilfe(AGENT_USAGE);
  for (const command of ["liste", "zeigen demo --inhalt", "vergleich a b", "export demo ./ziel", "import ./quelle", "zuruecksetzen demo", "anlegen demo karte.md"]) {
    expect(pruefeAufruf(aufruf(`bloommd-wiki agent stand ${command}`), hilfe)).toEqual([]);
  }
  expect(pruefeAufruf(aufruf("bloommd-wiki agent stand unbekannt"), hilfe)).toHaveLength(1);
});
