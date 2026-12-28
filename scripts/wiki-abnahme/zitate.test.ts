import { expect, test } from "bun:test";
import { renderSample, evaluateSample, type Stichzitat } from "./zitate";
const mk = (i: number, extra: Partial<Stichzitat> = {}): Stichzitat => ({
  frage: "Begriff " + i, quelle: "a.md", abschnitt: "Labor", aussage: "Aussage " + i,
  pfad: "scripts/wiki-abnahme/referenz/bundle/a.md", zeile: 10 + i, quellzeile: `Ganze Quellzeile ${i} mit Aussage ${i} und mehr`, erwartet: "a.md § Labor", ...extra,
});
const entries = Array.from({length: 12}, (_, i) => mk(i));
const fill = (md: string, name = "Tester") => md.replace(/^Geprüft von: $/m, `Geprüft von: ${name}`).replace(/Bewertung: $/gm, "Bewertung: Ja");
test("deterministic, blank, complete and stale sample", () => {
 const md = renderSample(entries);
 expect(renderSample(entries)).toBe(md);
 expect((md.match(/Bewertung: $/gm) ?? []).length).toBe(10);
 expect(evaluateSample(md, entries).status).toStartWith("nicht messbar");
 const yes = fill(md);
 expect(evaluateSample(yes, entries).status).toBe("bestanden");
 expect(evaluateSample(yes.replace("Bewertung: Ja", "Bewertung: Nein"), entries).status).toBe("bestanden");
 expect(evaluateSample(yes.replaceAll("Bewertung: Ja", "Bewertung: Nein"), entries).status).toBe("nicht bestanden");
 expect(evaluateSample(yes.replace("Quellzeile", "geändert"), entries).status).toStartWith("nicht messbar");
 expect(evaluateSample(yes, entries.slice(1)).status).toStartWith("nicht messbar");
});
test("a changed quote that was not drawn invalidates the review", () => {
 const yes = fill(renderSample(entries));
 const gezogen = new Set([...yes.matchAll(/^Suchbegriff: (.*)$/gm)].map(m => m[1]));
 const i = entries.findIndex(e => !gezogen.has(e.frage));
 expect(i).toBeGreaterThanOrEqual(0);
 const geaendert = entries.map((e, n) => (n === i ? { ...e, quellzeile: "ganz anders" } : e));
 expect(evaluateSample(yes, geaendert).status).toBe("nicht messbar — Zitate haben sich seit der Stichprobe geändert");
});
test("reviewer name is required and shown in the report value", () => {
 const md = renderSample(entries);
 expect(evaluateSample(fill(md, ""), entries).status).toBe("nicht messbar — Geprüft von fehlt");
 expect(evaluateSample(fill(md, "Max"), entries).messwert).toBe("1,00 (10/10, geprüft von Max)");
});
test("score uses decimal comma", () => {
 const yes = fill(renderSample(entries)).replace("Bewertung: Ja", "Bewertung: Nein");
 expect(evaluateSample(yes, entries).messwert).toStartWith("0,90 (9/10");
});
test("CRLF file stays evaluable", () => {
 const yes = fill(renderSample(entries)).replace(/\n/g, "\r\n") + "\r\n";
 expect(evaluateSample(yes, entries).status).toBe("bestanden");
});
test("sample shows whole line, full path with line number, expectation, no duplicate", () => {
 const md = renderSample(entries);
 expect(md).toContain("Quelle: scripts/wiki-abnahme/referenz/bundle/a.md:");
 expect(md).toContain("Erwartet laut Referenzbestand: a.md § Labor");
 expect(md).toMatch(/> Ganze Quellzeile \d+ mit Aussage \d+ und mehr/);
 expect(md).not.toContain("Zitierter Ausschnitt");
 const fremd = renderSample(entries.map(e => ({ ...e, aussage: "ganz anderer Text" })));
 expect(fremd).toContain("Zitierter Ausschnitt");
 expect(md).not.toContain("Aussage: ");
});
