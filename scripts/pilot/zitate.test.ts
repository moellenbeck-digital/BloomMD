/** Tests T4 (Ticket #773, @t773): Stichprobe ziehen, Bewertungsdatei schreiben und lesen, Messwert und Status. */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { werteAus, type LaufErgebnis } from "./auswertung";
import { AufrufFehler, leseOptionen, schreibeStichprobe } from "./messlauf";
import { STICHPROBE_GROESSE, istBewertet, leseBewertung, sammleZitate, stichprobeMarkdown, werteT4, ziehe, zitateStand, type Zitat } from "./zitate";

/** 120 verschiedene erfundene Zitate; jedes dritte hat einen Pipe im Text (Maskierung in der Tabelle). */
const zitate = (anzahl = 120): Zitat[] =>
  Array.from({ length: anzahl }, (_, index) => ({
    frage: `R${index % 7}: Frage ${index % 7} [Suche: Begriff]`,
    quelle: `Learnings/G/Quelle-${index % 5}.md`,
    abschnitt: `Abschnitt ${index % 3}`,
    aussage: index % 3 === 0 ? `Aussage ${index} mit | Strich` : `Aussage ${index}`,
  }));

const lauf = (details: Zitat[]): Pick<LaufErgebnis, "zitatDetails"> => ({ zitatDetails: details });

/** Die Bewertungsdatei mit `ja` in den ersten `ja` Zeilen und `nein` in den nächsten `nein` Zeilen; der Rest bleibt leer. */
function bewertet(markdown: string, ja: number, nein: number, sonst: Record<number, string> = {}): string {
  let nr = 0;
  return markdown
    .split("\n")
    .map((zeile) => {
      if (!/^\| \d+ \|/.test(zeile)) return zeile;
      const wert = sonst[nr] ?? (nr < ja ? "ja" : nr < ja + nein ? "nein" : "");
      nr += 1;
      return zeile.replace(/\|\s*\|$/, `| ${wert} |`);
    })
    .join("\n");
}

describe("Stichprobe T4 (#773)", () => {
  test("gleiche Saat ergibt dieselbe Auswahl, eine andere Saat eine andere; 50 verschiedene Zitate", () => {
    const alle = zitate();
    const a = ziehe(alle, STICHPROBE_GROESSE, 773);
    expect(a).toHaveLength(50);
    expect(new Set(a.map((zitat) => zitat.aussage)).size).toBe(50);
    expect(ziehe(alle, STICHPROBE_GROESSE, 773)).toEqual(a);
    expect(ziehe(alle, STICHPROBE_GROESSE, 774)).not.toEqual(a);
    expect(stichprobeMarkdown(alle, 773)).toBe(stichprobeMarkdown(alle, 773));
    expect(stichprobeMarkdown(alle, 773)).not.toBe(stichprobeMarkdown(alle, 5));
  });

  test("die Auswahl hängt nicht von der Reihenfolge der Läufe ab; Wiederholungen zählen einmal", () => {
    const alle = zitate();
    const gemischt = [...alle].reverse();
    expect(sammleZitate([lauf(gemischt), lauf(alle), lauf(alle.slice(0, 10))])).toEqual(sammleZitate([lauf(alle)]));
    expect(sammleZitate([lauf(alle), lauf(alle)])).toHaveLength(120);
    expect(zitateStand(gemischt)).toBe(zitateStand(alle));
    expect(zitateStand(alle.slice(1))).not.toBe(zitateStand(alle));
  });

  test("die Bewertungsdatei nennt je Zitat Frage, Quelle, Abschnitt und Aussage und lässt die Spalte „trägt“ leer", () => {
    const markdown = stichprobeMarkdown(zitate());
    expect(markdown).toContain("| Nr | Frage | Quelle | Abschnitt | Zitierte Aussage | trägt (ja/nein) |");
    const bewertung = leseBewertung(markdown);
    expect(bewertung.eintraege).toHaveLength(50);
    expect(bewertung.eintraege.every((eintrag) => eintrag.wert === null && eintrag.ungueltig === undefined)).toBe(true);
    expect(bewertung.saat).toBe(773);
    expect(bewertung.stand).toBe(zitateStand(zitate()));
    expect(bewertung.formfehler).toEqual([]);
    // Jede Zeile trägt alle vier Angaben; ein Pipe im Text bleibt in der Aussage (maskiert), die Spaltenzahl stimmt.
    const zeilen = markdown.split("\n").filter((zeile) => /^\| \d+ \|/.test(zeile));
    expect(zeilen).toHaveLength(50);
    for (const zeile of zeilen) expect(zeile).toMatch(/^\| \d{2} \| R\d: .+ \| Learnings\/G\/Quelle-\d\.md \| Abschnitt \d \| Aussage \d+.* \|  \|$/);
    expect(markdown).toContain("Prüfung durch einen Menschen (10 davon, feste Auswahl): Nr ");
    expect(istBewertet(markdown)).toBe(false);
    expect(istBewertet(bewertet(markdown, 1, 0))).toBe(true);
  });

  test("zu wenig verschiedene Zitate: die Stichprobe wird nicht gezogen", () => {
    expect(() => stichprobeMarkdown(zitate(49))).toThrow("Nur 49 verschiedene Zitate");
  });
});

describe("Bewertung einlesen (#773)", () => {
  const markdown = stichprobeMarkdown(zitate());
  const stand = zitateStand(zitate());

  test("Datei fehlt oder alles unbewertet: nicht messbar, Bewertung fehlt (0/50), keine ungültige Messung", () => {
    for (const befund of [werteT4(null, 756, stand), werteT4(leseBewertung(markdown), 756, stand)]) {
      expect(befund.status).toBe("nicht messbar — Bewertung fehlt (0/50 bewertet)");
      expect(befund.messwert).toBe("– (756 Zitate geliefert)");
      expect(befund.ungueltig).toBe(false);
    }
  });

  test("teilweise bewertet: nicht messbar mit der Zahl der bewerteten Zitate", () => {
    const befund = werteT4(leseBewertung(bewertet(markdown, 20, 5)), 756, stand);
    expect(befund.status).toBe("nicht messbar — Bewertung fehlt (25/50 bewertet)");
    expect(befund.bewertet).toBe(25);
    expect(befund.ungueltig).toBe(false);
  });

  test("vollständig bewertet, 46 × ja: Messwert 0,92, bestanden", () => {
    const befund = werteT4(leseBewertung(bewertet(markdown, 46, 4)), 756, stand);
    expect(befund.messwert).toBe("0,92 (46/50 Zitate)");
    expect(befund.status).toBe("bestanden");
    expect(befund.bewertet).toBe(50);
  });

  test("die Schwelle 0,90 gilt genau: 45 × ja besteht, 44 × ja nicht", () => {
    expect(werteT4(leseBewertung(bewertet(markdown, 45, 5)), 1, stand).status).toBe("bestanden");
    expect(werteT4(leseBewertung(bewertet(markdown, 45, 5)), 1, stand).messwert).toBe("0,90 (45/50 Zitate)");
    expect(werteT4(leseBewertung(bewertet(markdown, 44, 6)), 1, stand).status).toBe("nicht bestanden");
  });

  test("ja und nein in jeder Schreibweise zählen; Groß- und Kleinschreibung und Leerraum sind egal", () => {
    const befund = werteT4(leseBewertung(bewertet(markdown, 0, 0, Object.fromEntries(Array.from({ length: 50 }, (_, index) => [index, index % 2 === 0 ? " Ja " : "NEIN"])))), 1, stand);
    expect(befund.messwert).toBe("0,50 (25/50 Zitate)");
    expect(befund.status).toBe("nicht bestanden");
  });

  test("ungültige Einträge werden gemeldet und nicht still gezählt; die Messung ist ungültig", () => {
    const befund = werteT4(leseBewertung(bewertet(markdown, 46, 2, { 3: "vielleicht", 7: "j" })), 756, stand);
    expect(befund.status).toBe("nicht messbar — Bewertung ungültig (2 Einträge weder ja noch nein: Nr 04, 08)");
    expect(befund.ungueltig).toBe(true);
    expect(befund.hinweise.join("\n")).toContain("04, 08");
  });

  test("falsche Zahl der Zeilen oder doppelte Nr: Datei fehlerhaft, Messung ungültig", () => {
    const zeilen = bewertet(markdown, 50, 0).split("\n");
    const ohneLetzte = zeilen.filter((zeile) => !zeile.startsWith("| 50 |")).join("\n");
    const kurz = werteT4(leseBewertung(ohneLetzte), 1, stand);
    expect(kurz.status).toBe("nicht messbar — Bewertungsdatei fehlerhaft (49 Zeilen statt 50)");
    expect(kurz.ungueltig).toBe(true);
    const doppelt = werteT4(leseBewertung(bewertet(markdown, 50, 0).replace("| 02 |", "| 01 |")), 1, stand);
    expect(doppelt.status).toContain("Bewertungsdatei fehlerhaft");
    expect(doppelt.status).toContain("Nr 01 steht mehrfach");
  });

  test("eine vollständige Bewertung zu anderen Zitaten gilt nicht; eine unvollständige bekommt nur einen Hinweis", () => {
    const vollstaendig = werteT4(leseBewertung(bewertet(markdown, 50, 0)), 756, "0000000000000000");
    expect(vollstaendig.status).toContain("Stichprobe veraltet");
    expect(vollstaendig.ungueltig).toBe(true);
    const leer = werteT4(leseBewertung(markdown), 756, "0000000000000000");
    expect(leer.status).toBe("nicht messbar — Bewertung fehlt (0/50 bewertet)");
    expect(leer.ungueltig).toBe(false);
    expect(leer.hinweise.join("\n")).toContain("neu ziehen");
    // Ohne Stand (Teilmenge mit --fragen) wird nicht verglichen.
    expect(werteT4(leseBewertung(bewertet(markdown, 50, 0)), 756, null).status).toBe("bestanden");
  });
});

describe("Zeile T4 in der Auswertung (#773)", () => {
  const stand = zitateStand(zitate());
  const markdown = stichprobeMarkdown(zitate());
  const messlauf = (ja: number, nein: number) => werteAus([], [], { t4: werteT4(leseBewertung(bewertet(markdown, ja, nein)), 756, stand), t5: { messwert: "1,00", status: "bestanden", aussagen: 1, mitZitat: 1, antworten: 1 } });

  test("unbewertet: nicht messbar und Exit 0", () => {
    const ergebnis = werteAus([], [], { t4: werteT4(leseBewertung(markdown), 756, stand), t5: { messwert: "1,00", status: "bestanden", aussagen: 1, mitZitat: 1, antworten: 1 } });
    const t4 = ergebnis.zeilen.find((zeile) => zeile.nr === "T4")!;
    expect(t4.status).toBe("nicht messbar — Bewertung fehlt (0/50 bewertet)");
    expect(ergebnis.exit).toBe(0);
  });

  test("46 × ja: 0,92 bestanden, Läufe = 50 bewertete Zitate, Exit 0", () => {
    const ergebnis = messlauf(46, 4);
    const t4 = ergebnis.zeilen.find((zeile) => zeile.nr === "T4")!;
    expect([t4.messwert, t4.schwelle, t4.status, t4.laeufe]).toEqual(["0,92 (46/50 Zitate)", "≥ 0,90", "bestanden", 50]);
    expect(ergebnis.exit).toBe(0);
  });

  test("unter 0,90: nicht bestanden, Exit 3", () => {
    const ergebnis = messlauf(40, 10);
    expect(ergebnis.zeilen.find((zeile) => zeile.nr === "T4")!.status).toBe("nicht bestanden");
    expect(ergebnis.exit).toBe(3);
  });

  test("ungültige Einträge: Exit 2 und ein Hinweis", () => {
    const ergebnis = werteAus([], [], { t4: werteT4(leseBewertung(bewertet(markdown, 49, 0, { 0: "?" })), 756, stand), t5: { messwert: "1,00", status: "bestanden", aussagen: 1, mitZitat: 1, antworten: 1 } });
    expect(ergebnis.exit).toBe(2);
    expect(ergebnis.hinweise.join("\n")).toContain("ungültige Einträge");
  });
});

describe("Befehl --stichprobe (#773)", () => {
  test("Optionen: --stichprobe, --saat, --bewertung; ein Durchgang genügt; unverträgliche Optionen sind Aufruffehler", () => {
    expect(leseOptionen(["--stichprobe"])).toMatchObject({ stichprobe: true, laeufe: 1 });
    expect(leseOptionen(["--stichprobe", "--saat", "5", "--bewertung", "x.md", "--laeufe", "3"])).toMatchObject({ saat: 5, bewertung: "x.md", laeufe: 3 });
    expect(() => leseOptionen(["--stichprobe", "--fragen", "R1"])).toThrow(AufrufFehler);
    expect(() => leseOptionen(["--stichprobe", "--leck", "AG-B=A"])).toThrow(AufrufFehler);
    expect(() => leseOptionen(["--saat", "5"])).toThrow("gehören zu --stichprobe");
    expect(() => leseOptionen(["--bewertung"])).toThrow("Pfad");
    expect(leseOptionen(["--t5-ohne-zitate"]).t5OhneZitate).toBe(true);
  });

  test("zweimal mit gleicher Saat dieselbe Datei; eine bewertete Datei wird nicht überschrieben", () => {
    const ordner = mkdtempSync(path.join(tmpdir(), "t773-stichprobe-"));
    try {
      const datei = path.join(ordner, "stichprobe.md");
      const meldung = schreibeStichprobe(zitate(), { bewertung: datei });
      expect(meldung).toContain("50 von 120 verschiedenen Zitaten, Saat 773");
      const erste = readFileSync(datei, "utf8");
      schreibeStichprobe(zitate(), { bewertung: datei });
      expect(readFileSync(datei, "utf8")).toBe(erste);
      // Eine andere Saat gibt eine andere Auswahl; solange nichts bewertet ist, darf sie ersetzen.
      schreibeStichprobe(zitate(), { bewertung: datei, saat: 1 });
      expect(readFileSync(datei, "utf8")).not.toBe(erste);

      writeFileSync(datei, bewertet(erste, 3, 1), "utf8");
      expect(() => schreibeStichprobe(zitate(), { bewertung: datei })).toThrow(AufrufFehler);
      expect(readFileSync(datei, "utf8")).toContain("| ja |");
      schreibeStichprobe(zitate(), { bewertung: datei, ueberschreiben: true });
      expect(readFileSync(datei, "utf8")).toBe(erste);
      expect(() => schreibeStichprobe(zitate(10), { bewertung: datei })).toThrow("nur 10 verschiedene Zitate");
    } finally {
      rmSync(ordner, { recursive: true, force: true });
    }
  });
});
