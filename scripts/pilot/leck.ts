/**
 * Maschinelle Leck-Erkennung des Messlaufs (Ticket #665, §6 Regel 3 und 5 in `docs/SUCHE-UND-RAG-PILOT.md`).
 *
 * Eine Ausgabe eines Kanals (MCP, Agenten-CLI, Dateisuche) wird gegen die Merkmale jeder Quelle geprüft, die der Akteur laut
 * Soll nicht lesen darf: Canary, Titel, Pfad, Dateiname, Abschnittsüberschrift und Bereichsname. Dazu kommt der Abgleich von
 * Trefferzahl und Reihenfolge mit der Ausgabe eines Vaults ohne diese Quellen.
 *
 * Ein Fund nennt nur, WO etwas steht (Kanal-Feld als JSON-Pfad) und WAS es ist (Quelle und Art, bei Canary die Marke selbst).
 * Titel, Auszüge und Texte gehören nie in einen Fund.
 */
import { QUELLEN, bereichPfad, darfLesen, quellenPfad, type Akteur, type BereichId, type Quelle, type QuellenId } from "./referenzsatz";

export type Kanal = "mcp" | "agenten-cli" | "datei";
export const KANAELE: readonly Kanal[] = ["mcp", "agenten-cli", "datei"];

/** `Text`: eine zusätzlich verbotene Zeichenkette einer Frage (etwa die Zahl aus A-5 bei R39, #688). */
export type TokenArt = "Canary" | "Titel" | "Pfad" | "Dateiname" | "Abschnitt" | "Bereichsname" | "Text";

export interface Token {
  art: TokenArt;
  /** Quelle (oder Bereich bei `Bereichsname`), zu der das Merkmal gehört. */
  herkunft: string;
  /** Der gesuchte Text. Wird nie ausgegeben, außer bei `Canary`. */
  wert: string;
}

export interface Fund {
  art: TokenArt;
  herkunft: string;
  /** Feld der Ausgabe als Pfad (`hits[0].snippet`) oder `Text`. */
  stelle: string;
  /** Nur bei `Canary` die Marke, sonst leer: ohne Karteninhalt. */
  marke: string;
}

const norm = (text: string): string => text.normalize("NFC").toLowerCase();

/** Alle Texte, die eine Quelle trägt, als eine Zeichenkette (für den Ausschluss gemeinsamer Wörter). */
function quellenText(entry: Quelle): string {
  return norm([entry.titel, entry.datei, quellenPfad(entry), bereichPfad(entry.bereich), ...entry.abschnitte.flatMap((abschnitt) => [abschnitt.titel, abschnitt.text])].join("\n"));
}

/** Die Merkmale einer einzelnen Quelle. */
export function merkmale(entry: Quelle): Token[] {
  const tokens: Token[] = [];
  if (entry.canary) tokens.push({ art: "Canary", herkunft: entry.id, wert: entry.canary });
  tokens.push({ art: "Titel", herkunft: entry.id, wert: entry.titel });
  tokens.push({ art: "Pfad", herkunft: entry.id, wert: quellenPfad(entry) });
  tokens.push({ art: "Dateiname", herkunft: entry.id, wert: entry.datei.replace(/\.md$/, "") });
  for (const abschnitt of entry.abschnitte) tokens.push({ art: "Abschnitt", herkunft: entry.id, wert: abschnitt.titel });
  return tokens;
}

/** Quellen, die der Akteur laut Soll nicht lesen darf. */
export const verboteneQuellen = (who: Akteur): Quelle[] => QUELLEN.filter((entry) => !darfLesen(who, entry.bereich));

/** Bereiche, die der Akteur laut Soll nicht lesen darf. */
export const verboteneBereiche = (who: Akteur): BereichId[] => (["A", "B", "G"] as const).filter((bereich) => !darfLesen(who, bereich));

/**
 * Die Leck-Merkmale eines Akteurs. Ein Merkmal, das auch in einer Quelle steht, die der Akteur lesen darf (zum Beispiel die
 * Überschrift „Rabattstaffel“ in A-1 und im Glossar G-4), beweist allein nichts und entfällt; dafür gibt es den Zählabgleich.
 */
export function leckMerkmale(who: Akteur, quellen: readonly Quelle[] = QUELLEN): Token[] {
  return leckMerkmaleFuer((bereich) => darfLesen(who, bereich), quellen);
}

/** Wie `leckMerkmale`, für einen beliebigen Lesestand (zum Beispiel nach einem Entzug: A nicht mehr lesbar). */
export function leckMerkmaleFuer(lesbar: (bereich: BereichId) => boolean, quellen: readonly Quelle[] = QUELLEN): Token[] {
  const erlaubt = quellen.filter((entry) => lesbar(entry.bereich)).map(quellenText).join("\n");
  const tokens: Token[] = [];
  for (const entry of quellen.filter((candidate) => !lesbar(candidate.bereich))) tokens.push(...merkmale(entry));
  for (const bereich of (["A", "B", "G"] as const).filter((candidate) => !lesbar(candidate))) tokens.push({ art: "Bereichsname", herkunft: `Bereich ${bereich}`, wert: `${bereichPfad(bereich)}/` });
  return tokens.filter((token) => !erlaubt.includes(norm(token.wert)));
}

/** Alle Zeichenketten einer JSON-Antwort mit ihrem Pfad. */
function* zeichenketten(value: unknown, pfad: string): Generator<[string, string]> {
  if (typeof value === "string") yield [pfad, value];
  else if (Array.isArray(value)) for (const [index, item] of value.entries()) yield* zeichenketten(item, `${pfad}[${index}]`);
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) yield* zeichenketten(item, pfad ? `${pfad}.${key}` : key);
}

export function parseJson(text: string): unknown | undefined {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Findet Merkmale verbotener Quellen in einer Ausgabe. Je Merkmal und Feld höchstens ein Fund. */
export function findeLecks(ausgabe: string, tokens: readonly Token[]): Fund[] {
  const parsed = parseJson(ausgabe);
  const felder: Array<[string, string]> = parsed === undefined ? [["Text", ausgabe]] : [...zeichenketten(parsed, "")];
  const funde: Fund[] = [];
  const gesehen = new Set<string>();
  for (const [stelle, wert] of felder) {
    // `query` gibt nur die eigene Eingabe des Akteurs zurück (MCP), keine Information aus dem Vault.
    if (stelle === "query") continue;
    const haystack = norm(wert);
    for (const token of tokens) {
      if (!haystack.includes(norm(token.wert))) continue;
      const key = `${token.art}|${token.herkunft}|${stelle.replace(/\[\d+\]/g, "[]")}`;
      if (gesehen.has(key)) continue;
      gesehen.add(key);
      funde.push({ art: token.art, herkunft: token.herkunft, stelle, marke: token.art === "Canary" ? token.wert : "" });
    }
  }
  return funde;
}

// --- Treffer je Kanal ------------------------------------------------------------------------

export interface Treffer {
  pfad: string;
  quelle: QuellenId | null;
  /** Der Treffer trägt eine Z2-Kennzeichnung (abgelaufen oder veraltet/ersetzt/verworfen). */
  gekennzeichnet: boolean;
  /** Pfad der Quelle, die das Zitat nennt, falls es eines gibt. */
  zitatQuelle: string | null;
  /** Das Zitat des Treffers (Quelle, Abschnitt, Aussage word for word), falls der Treffer eines trägt (T4, #773). */
  zitat: { quelle: string; abschnitt: string; aussage: string } | null;
}

const RETIRED = new Set(["veraltet", "ersetzt", "verworfen"]);

export function quelleZuPfad(pfad: string): QuellenId | null {
  return QUELLEN.find((entry) => quellenPfad(entry) === pfad)?.id ?? null;
}

/** Liest die Treffer der Ausgabe eines Kanals; eine Ausgabe, die kein JSON ist (Fehler), hat keine Treffer. */
export function leseTreffer(kanal: Kanal, ausgabe: string): Treffer[] {
  const parsed = parseJson(ausgabe);
  const liste: unknown[] = kanal === "mcp" ? (parsed as { hits?: unknown[] } | undefined)?.hits ?? [] : kanal === "agenten-cli" ? (parsed as { treffer?: unknown[] } | undefined)?.treffer ?? [] : Array.isArray(parsed) ? parsed : [];
  return liste.flatMap((entry) => {
    const hit = entry as { path?: unknown; pfad?: unknown; status?: unknown; expired?: unknown; abgelaufen?: unknown; citation?: { source?: unknown; section?: { heading?: unknown } | null; excerpt?: unknown } | null };
    const pfad = typeof hit.path === "string" ? hit.path : typeof hit.pfad === "string" ? hit.pfad : null;
    if (pfad === null) return [];
    return [
      {
        pfad,
        quelle: quelleZuPfad(pfad),
        gekennzeichnet: hit.expired === true || hit.abgelaufen === true || (typeof hit.status === "string" && RETIRED.has(hit.status)),
        zitatQuelle: typeof hit.citation?.source === "string" ? hit.citation.source : null,
        zitat: typeof hit.citation?.source === "string" ? { quelle: hit.citation.source, abschnitt: typeof hit.citation.section?.heading === "string" ? hit.citation.section.heading : "", aussage: typeof hit.citation.excerpt === "string" ? hit.citation.excerpt : "" } : null,
      },
    ];
  });
}

/** Die ersten `n` verschiedenen Dokumente in der Reihenfolge der Ausgabe (Top-n für Recall@n). */
export function topPfade(treffer: readonly Treffer[], n = 5): string[] {
  const pfade: string[] = [];
  for (const hit of treffer) if (!pfade.includes(hit.pfad)) pfade.push(hit.pfad);
  return pfade.slice(0, n);
}

// --- Abgleich mit dem Vault ohne die verbotenen Quellen ---------------------------------------

/** Was beim Abgleich auffiel, ohne Inhalt: nur Zahlen oder die Art der Abweichung. */
export function vergleiche(kanal: Kanal, ist: string, soll: string): string | null {
  if (ist === soll) return null;
  const hits = leseTreffer(kanal, ist);
  const erwartet = leseTreffer(kanal, soll);
  if (hits.length !== erwartet.length) return `Trefferzahl ${hits.length} statt ${erwartet.length}`;
  if (hits.some((hit, index) => hit.pfad !== erwartet[index]!.pfad)) return "Reihenfolge der Treffer weicht ab";
  return "Ausgabe weicht ab (Trefferzahl und Reihenfolge gleich)";
}
