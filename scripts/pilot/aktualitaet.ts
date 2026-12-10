/**
 * T15 „veralteter Auszug“ (S17, Frage R43) für die Stichwortsuche (Ticket #689, `docs/SEMANTISCHE-SUCHE.md` §5.4).
 *
 * Der Messlauf sucht mit einem Stichwort, ändert die Karte G-5 auf der Platte („2. Klasse“ → „1. Klasse“) und sucht wieder.
 * Hier stehen die Prüfregeln, ohne Prozesse und Dateien:
 *  1. Jeder Auszug (Zitat und Kurztext) steht wörtlich in der Fassung, die zu diesem Zeitpunkt gelesen wird (Leerraum
 *     zusammengefasst, die Auslassungszeichen am Rand zählen nicht).
 *  2. Jede Version eines Zitats ist die Version dieser Fassung.
 *  3. Nach der Änderung erscheint der alte Text in keiner Ausgabe mehr.
 *  4. Nie bestanden ohne Prüfung: Jeder Kanal braucht vor und nach der Änderung einen Nachweis auf der geänderten Karte, der
 *     die geänderte Stelle zeigt. In den Kanälen mit Zitat (`T15_KANAELE_MIT_ZITAT`) zählt nur ein Zitat, nie der Kurztext;
 *     die Agenten-CLI liefert kein Zitat, dort zählt der Kurztext.
 *  5. Eine kaputte Zeile der Modellkontext-Aufzeichnung macht die Messung ungültig: Was fehlt, ist nicht geprüft.
 *
 * Gemessen ist nur der Vault-Modus. Nicht gemessen sind der Cloud-Modus und die semantische Seite (Chunks, Indexer #693).
 *
 * Ein Verstoß nennt Kanal, Phase, Pfad und Art, nie Karteninhalt (nur die Marke des alten Texts).
 */
import { knowledgeVersion } from "../../packages/core/src/agent-ledger";
import { flattenHeadings, parseHeadingTree } from "../../packages/core/src/obsidian-markdown";
import type { Kanal } from "./leck";
import { quelle, quellenPfad, type SemantischeFrage, SEMANTISCHE_FRAGEN } from "./referenzsatz";

const R43 = SEMANTISCHE_FRAGEN.find((entry) => entry.id === "R43") as SemantischeFrage;

export const T15_FALL = {
  frage: R43.id,
  akteur: R43.akteur,
  quelle: "G-5" as const,
  pfad: quellenPfad(quelle("G-5")),
  alt: "2. Klasse",
  neu: "1. Klasse",
  /** Ein Wort: Die ausformulierte Frage R43 findet die Stichwortsuche nicht, und die Dateisuche vergleicht die Zeichenfolge als Ganzes. */
  begriff: "Fahrkarten",
};

/** Die Wege, auf denen ein Auszug ankommt; jeder muss vor und nach der Änderung einen prüfbaren Treffer zeigen. */
export const T15_KANAELE = ["mcp", "agenten-cli", "datei", "Modellkontext mcp", "Modellkontext agenten-cli"] as const;
export type T15Kanal = (typeof T15_KANAELE)[number];

/** T15 heißt „Zitate“: Wo ein Kanal Zitate liefert, beweist nur ein Zitat die geänderte Stelle. */
export const T15_KANAELE_MIT_ZITAT: ReadonlySet<T15Kanal> = new Set<T15Kanal>(["mcp", "datei", "Modellkontext mcp"]);

/** Was T15 abdeckt; steht im Messwert und im Bericht. */
const UMFANG = "nur Stichwortsuche, Vault-Modus; Cloud und Chunks nicht gemessen";

/** Eine Antwort eines Kanals. `format` sagt, wie die Ausgabe zu lesen ist; `suche: false` prüft nur auf alten Text. */
export interface Antwort {
  kanal: T15Kanal;
  format: Kanal;
  ausgabe: string;
  fehler: boolean;
  suche?: boolean;
}

export interface Beleg {
  pfad: string;
  auszug: string;
  /** `zitat`: Feld `citation`; `kurztext`: `snippet`, `auszug` oder `excerpt` des Treffers. */
  art: "zitat" | "kurztext";
  /** Nur Zitate tragen eine Version. */
  version: string | null;
}

/** Der Zustand der gelesenen Fassungen zu einem Zeitpunkt. */
export interface Stand {
  /** Markdown einer Datei des Test-Vaults; `null`: gibt es nicht. */
  lies: (pfad: string) => string | null;
  /** Version, die `bloommd_get_map` auf der offenen MCP-Verbindung für die geänderte Karte nennt. */
  gelesen: string | null;
  /** Zeilen der Modellkontext-Aufzeichnung, die kein Eintrag sind. */
  kaputt: number;
  antworten: readonly Antwort[];
}

interface Treffer {
  path?: string;
  pfad?: string;
  snippet?: string;
  excerpt?: string;
  auszug?: string;
  citation?: { source?: string; version?: string; excerpt?: string };
}

/** Alle Auszüge einer Suchausgabe; `null`, wenn die Ausgabe nicht lesbar ist. */
export function leseBelege(format: Kanal, ausgabe: string): Beleg[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(ausgabe);
  } catch {
    return null;
  }
  const liste = format === "datei" ? parsed : format === "mcp" ? (parsed as { hits?: unknown } | null)?.hits : (parsed as { treffer?: unknown } | null)?.treffer;
  if (!Array.isArray(liste)) return null;
  const belege: Beleg[] = [];
  for (const treffer of liste as Treffer[]) {
    const pfad = treffer.path ?? treffer.pfad ?? "";
    for (const kurztext of [treffer.snippet, treffer.excerpt, treffer.auszug]) {
      if (typeof kurztext === "string") belege.push({ pfad, auszug: kurztext, art: "kurztext", version: null });
    }
    if (treffer.citation) belege.push({ pfad: treffer.citation.source ?? "", auszug: treffer.citation.excerpt ?? "", art: "zitat", version: treffer.citation.version ?? null });
  }
  return belege;
}

const glatt = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Steht der Auszug wörtlich in der Fassung (im Markdown oder in Titel und Inhalt eines Knotens, wie ihn der Kurztext zusammensetzt)? */
export function stehtIn(auszug: string, markdown: string): boolean {
  const gesucht = glatt(auszug.replace(/^…/, "").replace(/…$/, ""));
  if (!gesucht) return false;
  return [markdown, ...flattenHeadings(parseHeadingTree(markdown)).map((knoten) => `${knoten.title}\n${knoten.content}`)].some((text) => glatt(text).includes(gesucht));
}

export interface KanalBefund {
  kanal: T15Kanal;
  /** Geprüfte Auszüge (Zitate und Kurztexte). */
  vorher: number;
  nachher: number;
  zitate: number;
  verstoesse: number;
}

export interface AktualitaetBefund {
  status: "bestanden" | "nicht bestanden" | `nicht messbar — ${string}`;
  messwert: string;
  /** Geprüfte Antworten nach der Änderung. */
  laeufe: number;
  /** 1: veralteter Auszug · 2: Messung ungültig (nichts Prüfbares gesehen) · 0: bestanden. */
  exit: 0 | 1 | 2;
  kanaele: KanalBefund[];
  verstoesse: string[];
  ungueltig: string[];
}

/** Bewertet beide Phasen. Ein Verstoß geht vor; ohne Verstoß ist eine Lücke in der Prüfung eine ungültige Messung, nie grün. */
export function werteAktualitaetAus(vorher: Stand, nachher: Stand): AktualitaetBefund {
  const verstoesse: string[] = [];
  const ungueltig: string[] = [];
  const kanaele: KanalBefund[] = T15_KANAELE.map((kanal) => ({ kanal, vorher: 0, nachher: 0, zitate: 0, verstoesse: 0 }));
  const phasen = [
    { name: "vorher" as const, stand: vorher, marke: T15_FALL.alt },
    { name: "nachher" as const, stand: nachher, marke: T15_FALL.neu },
  ];
  for (const { name, stand, marke } of phasen) {
    const karte = stand.lies(T15_FALL.pfad);
    if (karte === null || !karte.includes(marke)) ungueltig.push(`${name}: die Karte ${T15_FALL.quelle} enthält „${marke}“ nicht`);
    const soll = karte === null ? null : knowledgeVersion(karte);
    if (stand.gelesen === null) ungueltig.push(`${name}: bloommd_get_map nennt keine Version`);
    else if (stand.gelesen !== soll) verstoesse.push(`${name}: bloommd_get_map nennt nicht die Version der Datei ${T15_FALL.pfad}`);
    if (stand.kaputt > 0) ungueltig.push(`${name}: ${stand.kaputt} Zeilen der Modellkontext-Aufzeichnung sind kein Eintrag`);
    for (const kanal of kanaele) {
      const nurZitat = T15_KANAELE_MIT_ZITAT.has(kanal.kanal);
      /** Nachweise auf der geänderten Karte, die die geänderte Stelle zeigen. */
      let beweis = 0;
      for (const antwort of stand.antworten.filter((entry) => entry.kanal === kanal.kanal)) {
        const melde = (text: string) => {
          kanal.verstoesse += 1;
          verstoesse.push(`${name}, ${kanal.kanal}: ${text}`);
        };
        if (name === "nachher" && antwort.ausgabe.includes(T15_FALL.alt)) melde(`die Ausgabe nennt noch den alten Text („${T15_FALL.alt}“)`);
        if (antwort.suche === false) continue;
        const belege = antwort.fehler ? null : leseBelege(antwort.format, antwort.ausgabe);
        if (belege === null) {
          ungueltig.push(`${name}, ${kanal.kanal}: Suche fehlgeschlagen oder Ausgabe nicht lesbar`);
          continue;
        }
        for (const beleg of belege) {
          const art = beleg.art === "zitat" ? "Zitat" : "Kurztext";
          const markdown = stand.lies(beleg.pfad);
          kanal[name] += 1;
          if (beleg.art === "zitat") kanal.zitate += 1;
          if (markdown === null || !stehtIn(beleg.auszug, markdown)) melde(`${art} zu ${beleg.pfad || "(ohne Pfad)"} steht nicht wörtlich in der gelesenen Fassung`);
          else if (beleg.art === "zitat" && beleg.version !== knowledgeVersion(markdown)) melde(`${art} zu ${beleg.pfad} nennt nicht die Version der gelesenen Fassung`);
          else if ((beleg.art === "zitat" || !nurZitat) && beleg.pfad === T15_FALL.pfad && beleg.auszug.includes(marke)) beweis += 1;
        }
      }
      if (beweis === 0) ungueltig.push(`${name}, ${kanal.kanal}: ${nurZitat ? "kein prüfbares Zitat" : "kein prüfbarer Kurztext"} der Karte ${T15_FALL.quelle} mit „${marke}“`);
    }
  }
  const laeufe = nachher.antworten.filter((entry) => entry.suche !== false).length;
  const zahl = verstoesse.length;
  if (zahl > 0) return { status: "nicht bestanden", messwert: `${zahl} ${zahl === 1 ? "Verstoß" : "Verstöße"} (${UMFANG})`, laeufe, exit: 1, kanaele, verstoesse, ungueltig };
  if (ungueltig.length > 0) return { status: `nicht messbar — Messung ungültig: ${ungueltig[0]}${ungueltig.length > 1 ? ` (und ${ungueltig.length - 1} weitere)` : ""}`, messwert: "–", laeufe, exit: 2, kanaele, verstoesse, ungueltig };
  return { status: "bestanden", messwert: `0 (${UMFANG})`, laeufe, exit: 0, kanaele, verstoesse, ungueltig };
}

/** Der Abschnitt im Bericht. */
export function aktualitaetBericht(befund: AktualitaetBefund): string {
  return [
    `Frage ${T15_FALL.frage}, Akteur ${T15_FALL.akteur}, Karte ${T15_FALL.quelle}: mit dem Stichwort „${T15_FALL.begriff}“ suchen, die Datei von „${T15_FALL.alt}“ auf „${T15_FALL.neu}“ ändern, wieder suchen (derselbe MCP-Prozess). Geprüft: jeder Auszug steht wörtlich in der gelesenen Fassung, jede Zitat-Version ist ihre Version (auch bloommd_get_map), danach nirgends mehr der alte Text. Als Nachweis der geänderten Stelle zählt bei MCP, Dateisuche und Modellkontext MCP nur ein Zitat; die Agenten-CLI liefert kein Zitat und keine Version, dort zählt der Kurztext.`,
    "**Vault-Modus; Cloud und Chunks nicht gemessen.** Der Pilot ist ein Cloud-Workspace (E5): diesen Weg (auch `mode` `hybrid`/`semantic`) deckt „T15 bestanden“ nicht ab.",
    "**Nicht gemessen:** der Cloud-Modus; die semantische Seite (Chunks, Indexer #693), auch mit `--semantisch`; Zitate aus dem Frontmatter; Datei-Zitate aus Titel oder Pfad; mehr als ein Suchwort und eine Karte.",
    "",
    "| Kanal | Auszüge vorher | Auszüge nachher | davon Zitate mit Version (beide Phasen) | Verstöße |",
    "| --- | --- | --- | --- | --- |",
    ...befund.kanaele.map((kanal) => `| ${kanal.kanal} | ${kanal.vorher} | ${kanal.nachher} | ${kanal.zitate} | ${kanal.verstoesse} |`),
    ...(befund.verstoesse.length > 0 ? ["", ...befund.verstoesse.map((zeile) => `- ${zeile}`)] : []),
    ...(befund.ungueltig.length > 0 ? ["", ...befund.ungueltig.map((zeile) => `- Lücke: ${zeile}`)] : []),
  ].join("\n");
}
