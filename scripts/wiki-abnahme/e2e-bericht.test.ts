/** Tests der Server-Zeilen aus dem Playwright-Bericht (#698): grün/rot/nicht messbar, nie „bestanden“ ohne Lauf. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { K3B_SOLL, e2eZeilen, pruefeBerichte, type PwBericht } from "./e2e-bericht";

type Fall = { titel: string; status?: string; annotations?: { type: string; description?: string }[]; letzter?: string };
const bericht = (faelle: Fall[]): PwBericht => ({
  suites: [{ specs: faelle.map((f) => ({ title: f.titel, tests: [{ status: f.status ?? "expected", annotations: f.annotations ?? [], results: [{ status: f.letzter ?? "passed" }] }] })) }],
});
const k3bFaelle = (): Fall[] => Object.entries(K3B_SOLL).flatMap(([marke, n]) => Array.from({ length: n }, (_, i) => ({ titel: `${marke} Fall ${i}` })));
const server = (nr: string, rest: Partial<Fall> = {}): Fall => ({ titel: `@t698 ${nr} Test`, ...rest });
const alle = (): Fall[] => [...k3bFaelle(), ...["K3b", "K4f", "K6b", "K9b", "K10d"].map((nr) => server(nr))];
const zeile = (berichte: PwBericht[], nr: string) => e2eZeilen(berichte).find((e) => e.nr === nr)!;

describe("e2eZeilen", () => {
  test("alles grün ergibt fünf Mal bestanden", () => {
    expect(e2eZeilen([bericht(alle())]).map((e) => e.status)).toEqual(["bestanden", "bestanden", "bestanden", "bestanden", "bestanden"]);
  });
  test("leerer Bericht ist nie bestanden", () => {
    for (const e of e2eZeilen([{}])) expect(e.status.startsWith("nicht messbar")).toBe(true);
  });
  test("roter Fall ist nicht bestanden, flaky auch", () => {
    const f = alle().map((x) => (x.titel.startsWith("@t698 K6b") ? { ...x, status: "unexpected" } : x.titel.startsWith("@t698 K9b") ? { ...x, status: "flaky" } : x));
    expect(zeile([bericht(f)], "K6b").status).toBe("nicht bestanden");
    expect(zeile([bericht(f)], "K9b").status).toBe("nicht bestanden");
    expect(zeile([bericht(f)], "K10d").status).toBe("bestanden");
  });
  test("Übersprung zeigt den Grund und ist nie bestanden", () => {
    const f = alle().map((x) => (x.titel.startsWith("@t698 K10d") ? { ...x, status: "skipped", letzter: "skipped", annotations: [{ type: "nicht-messbar", description: "Testsystem hat keinen Lastbestand" }] } : x));
    expect(zeile([bericht(f)], "K10d").status).toBe("nicht messbar — Testsystem hat keinen Lastbestand");
    const ohne = alle().map((x) => (x.titel.startsWith("@t698 K4f") ? { ...x, status: "skipped", letzter: "skipped" } : x));
    expect(zeile([bericht(ohne)], "K4f").status).toBe("nicht messbar — Fall übersprungen, ohne Grund");
  });
  test("Messwert aus der Anmerkung", () => {
    const f = alle().map((x) => (x.titel.startsWith("@t698 K10d") ? { ...x, annotations: [{ type: "messwert", description: "p95 123 ms" }] } : x));
    expect(zeile([bericht(f)], "K10d").messwert).toBe("p95 123 ms");
  });
  test("K3b: fehlender Fall oder fehlender Bericht ist nicht messbar, roter Fall nicht bestanden", () => {
    const wenig = alle().filter((x) => x.titel !== "@t533 Fall 0");
    expect(zeile([bericht(wenig)], "K3b").status).toContain("nicht messbar");
    expect(zeile([bericht(wenig)], "K3b").status).toContain("@t533: 5 von 6");
    const rot = alle().map((x) => (x.titel === "@t531 Fall 0" ? { ...x, status: "unexpected" } : x));
    expect(zeile([bericht(rot)], "K3b").status).toBe("nicht bestanden");
  });
  test("mehrere Berichte werden zusammengeführt (t533-Review-Ansicht liegt in eigener Config)", () => {
    const a = alle().filter((x) => !x.titel.startsWith("@t533 Fall 4") && !x.titel.startsWith("@t533 Fall 5"));
    const b = [{ titel: "@t533 Fall 4" }, { titel: "@t533 Fall 5" }];
    expect(zeile([bericht(a)], "K3b").status).toContain("nicht messbar");
    expect(zeile([bericht(a), bericht(b)], "K3b").status).toBe("bestanden");
  });
  test("doppelter Fall ist nicht messbar", () => {
    expect(zeile([bericht([...alle(), server("K9b")])], "K9b").status).toContain("nicht messbar");
  });
});

describe("K3B_SOLL gegen die Spec-Dateien", () => {
  const e2e = path.resolve(import.meta.dir, "../../apps/app/e2e");
  const zaehle = (datei: string) => (readFileSync(path.join(e2e, datei), "utf8").match(/^\s*test\(\s*"@t53\d/gm) ?? []).length;
  test("Zahl der Fälle je Ticket stimmt", () => {
    const ist = {
      "@t531": zaehle("wiki-reviewers-t531.spec.ts"),
      "@t532": zaehle("wiki-verification-t532.spec.ts"),
      "@t533": zaehle("wiki-proposals-t533-cli.spec.ts") + zaehle("wiki-proposals-t533.spec.ts"),
      "@t534": zaehle("wiki-sources-refresh-t534.spec.ts"),
      "@t535": zaehle("wiki-ohne-quelle-t535.spec.ts"),
      "@t537": zaehle("wiki-lint-code-t537.spec.ts"),
    };
    expect(ist).toEqual({ ...K3B_SOLL });
  });
});

describe("pruefeBerichte (Commit, Ziel, Zeitpunkt, Ort, errors[])", () => {
  const jetzt = Date.parse("2026-12-28T12:00:00Z");
  const COMMIT = "a".repeat(40);
  const gut = (ueber: Record<string, unknown> = {}, errors: unknown[] = []): PwBericht => ({
    config: { metadata: { t698: { commit: COMMIT, ziel: "http://localhost:3315", zeitpunkt: "2026-12-28T11:00:00Z", ort: "lokal", ...ueber } } },
    errors,
  });
  const pruefe = (berichte: PwBericht[]) => pruefeBerichte(berichte, { commit: COMMIT, jetzt });
  test("vollständige Angaben ergeben keine Probleme", () => expect(pruefe([gut(), gut({ ziel: "http://localhost:3313" })])).toEqual([]));
  test("fehlende Metadaten, fehlende Einzelangabe", () => {
    expect(pruefe([{}])[0]).toContain("config.metadata.t698 fehlt");
    expect(pruefe([gut({ ziel: "" })])[0]).toContain("„ziel“ fehlt");
    expect(pruefe([gut({ zeitpunkt: undefined })])[0]).toContain("„zeitpunkt“ fehlt");
  });
  test("anderer Commit ist ungültig", () => expect(pruefe([gut({ commit: "b".repeat(40) })])[0]).toContain("weicht vom Commit des Messlaufs"));
  test("Mischung lokal/Testsystem ist ungültig", () => expect(pruefe([gut(), gut({ ort: "testsystem" })]).join()).toContain("Mischung aus lokal und testsystem"));
  test("zwei Testsysteme mit verschiedenem Ziel sind ungültig", () => {
    expect(pruefe([gut({ ort: "testsystem", ziel: "http://a" }), gut({ ort: "testsystem", ziel: "http://b" })]).join()).toContain("verschiedene Ziele");
  });
  test("alter oder künftiger Zeitpunkt, kein Datum", () => {
    expect(pruefe([gut({ zeitpunkt: "2026-12-26T12:00:00Z" })])[0]).toContain("älter als 24 Stunden");
    expect(pruefe([gut({ zeitpunkt: "2026-12-29T12:00:00Z" })])[0]).toContain("Zukunft");
    expect(pruefe([gut({ zeitpunkt: "gestern" })])[0]).toContain("kein Datum");
  });
  test("errors[] macht die Messung ungültig", () => expect(pruefe([gut({}, [{ message: "Server startet nicht" }])])[0]).toContain("errors[]"));
});
