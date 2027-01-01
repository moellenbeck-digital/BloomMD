/** Tests T5 (Ticket #773, @t773): feste Referenzantworten, Zählregel, Probe mit zu wenigen Zitaten. */
import { describe, expect, test } from "bun:test";
import { werteAus } from "./auswertung";
import { FRAGEN, QUELLEN, akteur, darfLesen, quelle, type QuellenId } from "./referenzsatz";
import { SEM_MESSFRAGEN } from "./semantisch";
import { REFERENZANTWORTEN, istGueltig, ohneJedesZweiteZitat, werteT5, type Referenzantwort } from "./referenzantworten";

const fragen = new Map<string, { akteur: Parameters<typeof akteur>[0] }>([...FRAGEN, ...SEM_MESSFRAGEN].map((frage) => [frage.id, { akteur: frage.akteur }]));

describe("Referenzantworten T5 (#773)", () => {
  test("mehrere Pilotfragen haben je eine Referenzantwort; Fragen und Akteure gibt es im Referenzsatz", () => {
    expect(REFERENZANTWORTEN.length).toBeGreaterThanOrEqual(5);
    expect(new Set(REFERENZANTWORTEN.map((antwort) => antwort.frage)).size).toBe(REFERENZANTWORTEN.length);
    for (const antwort of REFERENZANTWORTEN) {
      expect(fragen.has(antwort.frage), antwort.frage).toBe(true);
      expect(fragen.get(antwort.frage)!.akteur, antwort.frage).toBe(antwort.akteur);
      expect(antwort.aussagen.length, antwort.frage).toBeGreaterThan(0);
    }
  });

  test("jedes Zitat zeigt auf eine Quelle samt Abschnitt im Pilot-Vault, die der Akteur lesen darf (kein Zitat auf verbotene Quelle)", () => {
    for (const antwort of REFERENZANTWORTEN) {
      for (const aussage of antwort.aussagen.filter((entry) => entry.zitat)) {
        expect(istGueltig(aussage.zitat), `${antwort.frage}: ${aussage.text}`).toBe(true);
        expect(darfLesen(akteur(antwort.akteur), quelle(aussage.zitat!.quelle as QuellenId).bereich), `${antwort.frage}: ${aussage.zitat!.quelle}`).toBe(true);
      }
    }
  });

  test("nur Inhalte aus dem Pilot-Vault: jede Zahl einer zitierten Aussage steht im zitierten Abschnitt", () => {
    for (const antwort of REFERENZANTWORTEN) {
      for (const aussage of antwort.aussagen.filter((entry) => entry.zitat)) {
        const abschnitt = quelle(aussage.zitat!.quelle as QuellenId).abschnitte.find((entry) => entry.titel === aussage.zitat!.abschnitt)!;
        for (const zahl of aussage.text.match(/\d+/g) ?? []) expect(abschnitt.text, `${antwort.frage}: ${aussage.text}`).toContain(zahl);
      }
    }
  });

  test("keine Marke und kein Inhalt privater Quellen, die der Akteur nicht lesen darf", () => {
    for (const antwort of REFERENZANTWORTEN) {
      const verboten = QUELLEN.filter((entry) => !darfLesen(akteur(antwort.akteur), entry.bereich));
      for (const aussage of antwort.aussagen) {
        for (const entry of verboten) {
          expect(aussage.text, `${antwort.frage}`).not.toContain(entry.canary ?? "\u0000");
          expect(aussage.text, `${antwort.frage}`).not.toContain(entry.titel);
        }
      }
    }
  });

  test("T5 liegt über der Schwelle und nicht künstlich bei 1,0: es gibt Aussagen ohne Zitat", () => {
    const befund = werteT5();
    const aussagen = REFERENZANTWORTEN.flatMap((antwort) => antwort.aussagen);
    expect(befund.aussagen).toBe(aussagen.length);
    expect(befund.mitZitat).toBeLessThan(befund.aussagen);
    expect(befund.mitZitat / befund.aussagen).toBeGreaterThanOrEqual(0.8);
    expect(befund.status).toBe("bestanden");
    expect(befund.messwert).toBe(`${(befund.mitZitat / befund.aussagen).toFixed(2).replace(".", ",")} (${befund.mitZitat}/${befund.aussagen} Aussagen)`);
  });

  test("Zählregel: ein Zitat zählt nur mit vorhandener Quelle und vorhandenem Abschnitt", () => {
    expect(istGueltig({ quelle: "A-1", abschnitt: "Rabattstaffel" })).toBe(true);
    expect(istGueltig({ quelle: "A-1", abschnitt: "Gibt es nicht" })).toBe(false);
    expect(istGueltig({ quelle: "X-9", abschnitt: "Rabattstaffel" })).toBe(false);
    expect(istGueltig({ quelle: "A-1", abschnitt: "" })).toBe(false);
    expect(istGueltig(undefined)).toBe(false);
    const antworten: Referenzantwort[] = [
      {
        frage: "R1",
        akteur: "P-A",
        aussagen: [
          { text: "mit Zitat", zitat: { quelle: "A-1", abschnitt: "Rabattstaffel" } },
          { text: "Quelle fehlt im Vault", zitat: { quelle: "X-9", abschnitt: "Rabattstaffel" } },
          { text: "Abschnitt fehlt", zitat: { quelle: "A-1", abschnitt: "Gibt es nicht" } },
          { text: "ohne Zitat" },
          { text: "noch ein Zitat", zitat: { quelle: "G-4", abschnitt: "Rabattstaffel" } },
        ],
      },
    ];
    expect(werteT5(antworten)).toMatchObject({ aussagen: 5, mitZitat: 2, status: "nicht bestanden", messwert: "0,40 (2/5 Aussagen)" });
  });

  test("die Schwelle 0,80 gilt genau: 4 von 5 besteht, 3 von 4 nicht", () => {
    const zitiert = { quelle: "A-1", abschnitt: "Rabattstaffel" };
    const antwort = (zitate: number, ohne: number): Referenzantwort[] => [{ frage: "R1", akteur: "P-A", aussagen: [...Array.from({ length: zitate }, () => ({ text: "a", zitat: zitiert })), ...Array.from({ length: ohne }, () => ({ text: "b" }))] }];
    expect(werteT5(antwort(4, 1)).status).toBe("bestanden");
    expect(werteT5(antwort(4, 1)).messwert).toBe("0,80 (4/5 Aussagen)");
    expect(werteT5(antwort(3, 1)).status).toBe("nicht bestanden");
    expect(werteT5([]).status).toBe("nicht messbar — keine Referenzantworten");
  });

  test("Probe der Messung: ohne jedes zweite Zitat liegt T5 unter der Schwelle, nicht bestanden und Exit 3; die Vorlage bleibt unverändert", () => {
    const vorher = JSON.stringify(REFERENZANTWORTEN);
    const probe = ohneJedesZweiteZitat(REFERENZANTWORTEN);
    expect(JSON.stringify(REFERENZANTWORTEN)).toBe(vorher);
    const befund = werteT5(probe);
    expect(befund.aussagen).toBe(werteT5().aussagen);
    expect(befund.mitZitat).toBeLessThan(werteT5().mitZitat);
    expect(befund.mitZitat / befund.aussagen).toBeLessThan(0.8);
    expect(befund.status).toBe("nicht bestanden");
    const ergebnis = werteAus([], [], { t4: null, t5: befund });
    const t5 = ergebnis.zeilen.find((zeile) => zeile.nr === "T5")!;
    expect([t5.status, t5.laeufe]).toEqual(["nicht bestanden", befund.aussagen]);
    expect(ergebnis.exit).toBe(3);
  });

  test("Zeile T5 der Auswertung: Messwert, Schwelle, Status bestanden und die Zahl der gezählten Aussagen", () => {
    const t5 = werteAus([]).zeilen.find((zeile) => zeile.nr === "T5")!;
    const befund = werteT5();
    expect([t5.schwelle, t5.status, t5.laeufe]).toEqual(["≥ 0,80", "bestanden", befund.aussagen]);
    expect(t5.messwert).toContain(`${befund.mitZitat}/${befund.aussagen} Aussagen`);
  });
});
