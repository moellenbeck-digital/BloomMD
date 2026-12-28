import { expect, test } from "bun:test";
import { renderSample, evaluateSample } from "./zitate";
const entries = Array.from({length: 12}, (_, i) => ({frage: "Frage "+i, quelle: "a.md", abschnitt: "Labor", aussage: "Aussage "+i}));
test("deterministic, blank, complete and stale sample", () => {
 const md = renderSample(entries);
 expect(renderSample(entries)).toBe(md);
 expect((md.match(/Bewertung: $/gm) ?? []).length).toBe(10);
 expect(evaluateSample(md, entries).status).toStartWith("nicht messbar");
 const yes = md.replace(/Bewertung: $/gm, "Bewertung: Ja");
 expect(evaluateSample(yes, entries).status).toBe("bestanden");
 expect(evaluateSample(yes.replace("Bewertung: Ja", "Bewertung: Nein"), entries).status).toBe("bestanden");
 expect(evaluateSample(yes.replaceAll("Bewertung: Ja", "Bewertung: Nein"), entries).status).toBe("nicht bestanden");
 expect(evaluateSample(yes.replace("Aussage 0", "geändert"), entries).status).toStartWith("nicht messbar");
 expect(evaluateSample(yes, entries.slice(1)).status).toStartWith("nicht messbar");
});
