/**
 * Auswertung der Server-Zeilen der Wiki-Abnahme aus einem Playwright-JSON-Bericht (Ticket #698): K3b, K4f, K6b, K9b, K10d.
 * Reine Funktionen ohne Prozesse und Dateien (der Messlauf liest die Dateien), damit `e2e-bericht.test.ts` sie schnell prüft.
 *
 * Je Zeile gibt es genau einen Fall mit dem Titel `@t698 <Zeile> …` (`apps/app/e2e/wiki-abnahme-t698.spec.ts`). Er ergibt:
 *   bestanden        der Fall lief und war grün (nie flaky: ein Fall, der erst im Wiederholungslauf grün wurde, zählt als „nicht bestanden“)
 *   nicht bestanden  der Fall war rot
 *   nicht messbar    der Fall fehlt im Bericht, oder er wurde übersprungen (mit Anmerkung `nicht-messbar` und Grund; ohne Anmerkung
 *                    steht „übersprungen ohne Grund“). Ein Übersprung ist nie „bestanden“.
 * K3b gilt außerdem nur, wenn alle Fälle @t531–@t537 aus `K3B_SOLL` im Bericht stehen, in genau dieser Zahl und alle grün sind.
 * Die Schwellen stehen in der Spec und im Messlauf, nie im Bericht.
 */
import type { Status } from "./auswertung";

/** Zeilen, die dieser Bericht liefert. */
export const E2E_ZEILEN = ["K3b", "K4f", "K6b", "K9b", "K10d"] as const;
export type E2eZeilenNr = (typeof E2E_ZEILEN)[number];

/**
 * Fälle @t531–@t537 je Ticket (K3b). Die Zahlen gleichen `e2e-bericht.test.ts` mit den Spec-Dateien ab. @t536 hat keinen E2E-Fall
 * (K3a deckt es mit den Unit-Tests). @t533: 4 Fälle ohne Server (K4–K7) und 2 der Review-Ansicht (eigene Config), zusammen 6.
 */
export const K3B_SOLL: Readonly<Record<string, number>> = { "@t531": 7, "@t532": 3, "@t533": 6, "@t534": 8, "@t535": 7, "@t537": 5 };

interface PwAnnotation {
  type: string;
  description?: string;
}
interface PwResult {
  status?: string;
}
interface PwTest {
  status?: string;
  annotations?: PwAnnotation[];
  results?: PwResult[];
}
interface PwSpec {
  title: string;
  tests?: PwTest[];
}
interface PwSuite {
  specs?: PwSpec[];
  suites?: PwSuite[];
}
export interface PwBericht {
  suites?: PwSuite[];
}

export type Ausgang = "gruen" | "rot" | "uebersprungen";

export interface Fall {
  titel: string;
  ausgang: Ausgang;
  /** Grund der Anmerkung `nicht-messbar`, sonst null. */
  grund: string | null;
  /** Anmerkung `messwert` (Zahlen des Falls), sonst null. */
  messwert: string | null;
}

export interface E2eZeile {
  nr: E2eZeilenNr;
  status: Status;
  messwert: string;
  laeufe: number;
}

function ausgangVon(test: PwTest): Ausgang {
  const letzter = test.results?.[test.results.length - 1];
  if (test.status === "skipped" || letzter?.status === "skipped") return "uebersprungen";
  // „expected“ ist grün; „flaky“ (grün erst nach Wiederholung), „unexpected“ und alles Unbekannte sind rot.
  return test.status === "expected" ? "gruen" : "rot";
}

/** Alle Fälle eines oder mehrerer Berichte (ein Fall je Test und Projekt). */
export function leseFaelle(berichte: readonly PwBericht[]): Fall[] {
  const faelle: Fall[] = [];
  const gehe = (suite: PwSuite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const anmerkung = (art: string) => test.annotations?.find((eintrag) => eintrag.type === art)?.description?.trim() || null;
        faelle.push({ titel: spec.title, ausgang: ausgangVon(test), grund: anmerkung("nicht-messbar"), messwert: anmerkung("messwert") });
      }
    }
    for (const kind of suite.suites ?? []) gehe(kind);
  };
  for (const bericht of berichte) for (const suite of bericht.suites ?? []) gehe(suite);
  return faelle;
}

const nichtMessbar = (grund: string): Status => `nicht messbar — ${grund}`;

/** Status und Messwert eines einzelnen Falls `@t698 <nr> …`. */
function einzelfall(faelle: readonly Fall[], nr: E2eZeilenNr): { status: Status; messwert: string; laeufe: number } {
  const eigene = faelle.filter((fall) => fall.titel.startsWith(`@t698 ${nr} `));
  if (eigene.length === 0) return { status: nichtMessbar(`Fall „@t698 ${nr}“ fehlt im Bericht`), messwert: "–", laeufe: 0 };
  if (eigene.length > 1) return { status: nichtMessbar(`Fall „@t698 ${nr}“ kommt ${eigene.length}× im Bericht vor`), messwert: "–", laeufe: 0 };
  const fall = eigene[0]!;
  if (fall.ausgang === "gruen") return { status: "bestanden", messwert: fall.messwert ?? "grün", laeufe: 1 };
  if (fall.ausgang === "rot") return { status: "nicht bestanden", messwert: fall.messwert ?? "rot", laeufe: 1 };
  return { status: nichtMessbar(fall.grund ?? "Fall übersprungen, ohne Grund"), messwert: "–", laeufe: 0 };
}

/** K3b: der Marker-Fall und alle Fälle @t531–@t537 aus `K3B_SOLL`. */
function k3b(faelle: readonly Fall[]): E2eZeile {
  const marker = einzelfall(faelle, "K3b");
  const jeTicket = Object.entries(K3B_SOLL).map(([marke, soll]) => {
    const eigene = faelle.filter((fall) => !fall.titel.includes("@t698") && fall.titel.includes(marke));
    return { marke, soll, da: eigene.length, gruen: eigene.filter((fall) => fall.ausgang === "gruen").length, rot: eigene.filter((fall) => fall.ausgang === "rot").length, uebersprungen: eigene.filter((fall) => fall.ausgang === "uebersprungen").length };
  });
  const summe = (feld: "soll" | "gruen") => jeTicket.reduce((s, t) => s + t[feld], 0);
  const messwert = `${summe("gruen")}/${summe("soll")} Fälle grün (${jeTicket.map((t) => `${t.marke} ${t.gruen}/${t.soll}`).join(", ")})`;
  const laeufe = jeTicket.reduce((s, t) => s + t.da, 0);
  if (marker.status === "nicht bestanden" || jeTicket.some((t) => t.rot > 0)) return { nr: "K3b", status: "nicht bestanden", messwert, laeufe };
  const luecken = jeTicket.filter((t) => t.da !== t.soll || t.uebersprungen > 0);
  if (luecken.length > 0) {
    const gruende = luecken.map((t) => `${t.marke}: ${t.da} von ${t.soll} Fällen im Bericht${t.uebersprungen > 0 ? `, ${t.uebersprungen} übersprungen` : ""}`);
    return { nr: "K3b", status: nichtMessbar(gruende.join("; ")), messwert, laeufe };
  }
  if (marker.status !== "bestanden") return { nr: "K3b", status: marker.status, messwert, laeufe };
  return { nr: "K3b", status: "bestanden", messwert, laeufe };
}

/** Die fünf Zeilen aus den Berichten. Fehlt ein Fall, ist die Zeile „nicht messbar“, nie „bestanden“. */
export function e2eZeilen(berichte: readonly PwBericht[]): E2eZeile[] {
  const faelle = leseFaelle(berichte);
  return E2E_ZEILEN.map((nr) => (nr === "K3b" ? k3b(faelle) : { nr, ...einzelfall(faelle, nr) }));
}
