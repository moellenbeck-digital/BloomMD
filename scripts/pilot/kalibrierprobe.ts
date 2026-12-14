/**
 * Kalibrierprobe je Kandidat (Ticket #815, Stufe 1): `bun run pilot:kalibrierprobe`.
 *
 * Stellt fest, ob es für einen Kandidaten nach Regel 5.2.2 (`docs/SEMANTISCHE-SUCHE.md`, Punkt 4 unter 3.3) ein τ gibt:
 * der größte Wert, bei dem alle KN leer bleiben und mindestens 0,75 der KP ihren Beleg in den Top 5 behalten. Gibt es keines,
 * nennt die Ausgabe die KN, die es verhindern. Grundlage sind nur KP-01…KP-06 und KN-01…KN-40 (Auflage E9); Abnahmefragen
 * (R35–R38, T12-Sätze R45 und R46) kommen weder in die Eingabe noch in die Auswertung. Die Regel selbst rechnet
 * `kalibriereTau` aus `semantisch.ts`, unverändert.
 *
 * Zwei Schritte, getrennt, damit die Modelle außerhalb von Bun laufen können (Python/ONNX, `scripts/pilot/kandidaten/`):
 *  1. `--eingabe <datei>` schreibt den Korpus (die Chunks, die P-B in Vault D sieht, per `chunkMap`) und die 46 Kalibrierfragen.
 *  2. Ein Bewerter schreibt je Kandidat eine Matrix (je Frage ein Wert je Chunk). `--matrix <datei> …` wertet sie aus.
 *
 * Ausgabe je Kandidat eine Zeile: `τ = 0.512`, `kein τ (verhindert durch KN-…)` oder `nicht messbar (Grund)`. Nie Rohwerte
 * (F9) außer τ selbst. Exit 0: jeder Kandidat hat ein τ. Exit 1: mindestens ein Kandidat ohne τ oder nicht messbar. Exit 2: Aufruf
 * oder Datei ungültig. Ein Kandidat mit τ bekommt danach den Messlauf; ohne τ endet er hier.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { chunkMap } from "../../packages/core/src/chunking";
import { KALIBRIER_FRAGEN, QUELLEN, quelle, quellenPfad, quelleMarkdown, type SemantischeFrage } from "./referenzsatz";
import { KP_ANTEIL, kalibriereTau, tauAbgerundet, type KalibrierWert } from "./semantisch";

export interface ProbeChunk {
  pfad: string;
  text: string;
}

export interface ProbeFrage {
  id: string;
  art: "nutzen" | "negativ";
  text: string;
  /** Pfade der erwarteten Belege (nur KP). */
  erwartet: string[];
}

export interface ProbeEingabe {
  chunks: ProbeChunk[];
  fragen: ProbeFrage[];
}

/** Was ein Bewerter je Kandidat liefert. `werte[frageId][i]` gehört zu `chunks[i]`. */
export interface ProbeMatrix {
  kandidat: string;
  /** Freitext: Modell, Quantisierung, Verfahren. */
  beschreibung?: string;
  /** Spitzen-RAM des Bewerter-Prozesses in MiB (RSS-Spitze), falls gemessen. */
  spitzenRamMiB?: number;
  /** Mittlere Dauer je Frage in ms (Einbettung bzw. Neubewertung aller Chunks), falls gemessen. */
  latenzMs?: number;
  /** Gesetzt: der Kandidat ließ sich nicht messen, mit Grund. Dann ohne `werte`. */
  nichtMessbar?: string;
  /** `null`: der Chunk kommt für diese Frage nicht in die Kandidatenliste (zum Beispiel lexikalische Vorauswahl). */
  werte?: Record<string, Array<number | null>>;
}

export class ProbeFehler extends Error {}

/** Die Chunks, die P-B in Vault D sieht: Bereich G ohne veraltete Quellen (wie `aehnlichkeiten` im Pilot-Adapter). */
export function probeEingabe(): ProbeEingabe {
  const chunks: ProbeChunk[] = [];
  for (const eintrag of QUELLEN.filter((entry) => entry.bereich === "G" && entry.veraltet !== true)) {
    const pfad = quellenPfad(eintrag);
    for (const chunk of chunkMap({ path: pfad, version: "1", markdown: quelleMarkdown(eintrag) })) chunks.push({ pfad, text: chunk.text });
  }
  const fragen = KALIBRIER_FRAGEN.map((frage: SemantischeFrage): ProbeFrage => ({
    id: frage.id,
    art: frage.art === "nutzen" ? "nutzen" : "negativ",
    text: frage.frage,
    erwartet: frage.erwartet.map((beleg) => quellenPfad(quelle(beleg.quelle))),
  }));
  return { chunks, fragen };
}

export type ProbeErgebnis =
  | { kandidat: string; art: "tau"; tau: number; kpBehalten: number; kpGesamt: number; spitzenRamMiB?: number; latenzMs?: number }
  | { kandidat: string; art: "kein-tau"; grund: string; verhindernd: string[]; spitzenRamMiB?: number; latenzMs?: number }
  | { kandidat: string; art: "nicht-messbar"; grund: string };

/** Je Frage den besten Wert je Pfad, absteigend, die ersten fünf: so rechnet `aehnlichkeiten` im Pilot-Adapter. */
function top5(eingabe: ProbeEingabe, werte: ReadonlyArray<number | null>): Array<{ pfad: string; wert: number }> {
  const best = new Map<string, number>();
  eingabe.chunks.forEach((chunk, index) => {
    const wert = werte[index]!;
    if (wert === null) return;
    if (wert > (best.get(chunk.pfad) ?? -Infinity)) best.set(chunk.pfad, wert);
  });
  return [...best.entries()].map(([pfad, wert]) => ({ pfad, wert })).sort((a, b) => b.wert - a.wert).slice(0, 5);
}

export function wertePruefen(eingabe: ProbeEingabe, matrix: ProbeMatrix): Record<string, Array<number | null>> {
  const werte = matrix.werte;
  if (!werte) throw new ProbeFehler(`${matrix.kandidat}: weder werte noch nichtMessbar.`);
  const erlaubt = new Set(eingabe.fragen.map((frage) => frage.id));
  const fremd = Object.keys(werte).filter((id) => !erlaubt.has(id));
  if (fremd.length > 0) throw new ProbeFehler(`${matrix.kandidat}: τ nur am Kalibriersatz (E9): ${fremd.join(", ")} gehört nicht dazu.`);
  for (const frage of eingabe.fragen) {
    const zeile = werte[frage.id];
    if (!zeile) throw new ProbeFehler(`${matrix.kandidat}: Werte für ${frage.id} fehlen.`);
    if (zeile.length !== eingabe.chunks.length) throw new ProbeFehler(`${matrix.kandidat}: ${frage.id} hat ${zeile.length} Werte, erwartet ${eingabe.chunks.length} (ein Wert je Chunk).`);
    if (zeile.some((wert) => wert !== null && (typeof wert !== "number" || !Number.isFinite(wert)))) throw new ProbeFehler(`${matrix.kandidat}: ${frage.id} enthält weder Zahl noch null.`);
  }
  return werte;
}

export function probe(eingabe: ProbeEingabe, matrix: ProbeMatrix): ProbeErgebnis {
  if (matrix.nichtMessbar !== undefined) return { kandidat: matrix.kandidat, art: "nicht-messbar", grund: matrix.nichtMessbar };
  const werte = wertePruefen(eingabe, matrix);
  const kp: KalibrierWert[] = [];
  const kn: KalibrierWert[] = [];
  for (const frage of eingabe.fragen) {
    const oben = top5(eingabe, werte[frage.id]!);
    if (frage.art === "nutzen") {
      const passend = oben.filter((entry) => frage.erwartet.includes(entry.pfad)).map((entry) => entry.wert);
      kp.push({ frageId: frage.id, wert: passend.length === 0 ? null : Math.max(...passend) });
    } else kn.push({ frageId: frage.id, wert: oben.length === 0 ? null : Math.max(...oben.map((entry) => entry.wert)) });
  }
  const ergebnis = kalibriereTau(kp, kn);
  const ram = { ...(matrix.spitzenRamMiB === undefined ? {} : { spitzenRamMiB: matrix.spitzenRamMiB }), ...(matrix.latenzMs === undefined ? {} : { latenzMs: matrix.latenzMs }) };
  if (ergebnis.tau !== null) return { kandidat: matrix.kandidat, art: "tau", tau: ergebnis.tau, kpBehalten: ergebnis.kpBehalten, kpGesamt: ergebnis.kpGesamt, ...ram };
  // Welche KN verhindern das τ? Die, die mindestens so ähnlich sind wie der Beleg der nötigen KP (derselbe Schwellenwert wie in `kalibriereTau`).
  const sortiert = kp.map((entry) => entry.wert).filter((wert): wert is number => wert !== null).sort((a, b) => b - a);
  const noetig = Math.ceil(KP_ANTEIL * kp.length);
  const verhindernd =
    sortiert.length < noetig
      ? []
      : (() => {
          const schwelle = tauAbgerundet(sortiert[noetig - 1]!);
          return kn.filter((entry) => entry.wert !== null && entry.wert >= schwelle).sort((a, b) => b.wert! - a.wert!).map((entry) => entry.frageId);
        })();
  return { kandidat: matrix.kandidat, art: "kein-tau", grund: ergebnis.grund, verhindernd, ...ram };
}

const ramText = (ergebnis: { spitzenRamMiB?: number; latenzMs?: number }): string =>
  `${ergebnis.spitzenRamMiB === undefined ? "" : `; Spitzen-RAM ${Math.round(ergebnis.spitzenRamMiB)} MiB`}${ergebnis.latenzMs === undefined ? "" : `; ${Math.round(ergebnis.latenzMs)} ms je Frage`}`;

export function ergebnisZeile(ergebnis: ProbeErgebnis): string {
  switch (ergebnis.art) {
    case "tau":
      return `${ergebnis.kandidat}: τ = ${ergebnis.tau.toFixed(3)} (KP ${ergebnis.kpBehalten}/${ergebnis.kpGesamt} behalten)${ramText(ergebnis)}`;
    case "kein-tau":
      return `${ergebnis.kandidat}: kein τ${ergebnis.verhindernd.length > 0 ? `, verhindert durch ${ergebnis.verhindernd.join(", ")}` : ""} — ${ergebnis.grund}${ramText(ergebnis)}`;
    case "nicht-messbar":
      return `${ergebnis.kandidat}: nicht messbar — ${ergebnis.grund}`;
  }
}

export interface ProbeLauf {
  exit: 0 | 1 | 2;
  ausgabe: string[];
  fehler: string | null;
}

export function laufe(argv: readonly string[], lies: (pfad: string) => string = (pfad) => readFileSync(pfad, "utf8"), schreibe: (pfad: string, inhalt: string) => void = writeFileSync): ProbeLauf {
  const matrizen: string[] = [];
  let eingabeDatei: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--eingabe") eingabeDatei = argv[++index] ?? null;
    else if (arg === "--matrix") {
      const datei = argv[++index];
      if (datei) matrizen.push(datei);
    } else return { exit: 2, ausgabe: [], fehler: `Unbekanntes Argument: ${arg}` };
  }
  if (eingabeDatei === null && matrizen.length === 0) return { exit: 2, ausgabe: [], fehler: "Aufruf: --eingabe <datei> | --matrix <datei> [--matrix <datei> …]" };
  const eingabe = probeEingabe();
  try {
    if (eingabeDatei !== null) {
      schreibe(eingabeDatei, `${JSON.stringify(eingabe)}\n`);
      if (matrizen.length === 0) return { exit: 0, ausgabe: [`Eingabe geschrieben: ${eingabe.chunks.length} Chunks, ${eingabe.fragen.length} Kalibrierfragen (KP/KN)`], fehler: null };
    }
    const ergebnisse = matrizen.map((datei) => probe(eingabe, JSON.parse(lies(datei)) as ProbeMatrix));
    return { exit: ergebnisse.every((entry) => entry.art === "tau") ? 0 : 1, ausgabe: ergebnisse.map(ergebnisZeile), fehler: null };
  } catch (error) {
    if (error instanceof ProbeFehler || error instanceof SyntaxError) return { exit: 2, ausgabe: [], fehler: error.message };
    throw error;
  }
}

if (import.meta.main) {
  const ergebnis = laufe(process.argv.slice(2));
  if (ergebnis.ausgabe.length > 0) process.stdout.write(`${ergebnis.ausgabe.join("\n")}\n`);
  if (ergebnis.fehler) process.stderr.write(`${ergebnis.fehler}\n`);
  process.exitCode = ergebnis.exit;
}
