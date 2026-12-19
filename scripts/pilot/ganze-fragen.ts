#!/usr/bin/env bun
/**
 * Measures whether full questions work with the keyword search (pilot E11) when the input is reshaped before searching.
 * Report: docs/PILOT-GANZE-FRAGEN.md. Rules: ganze-fragen-regeln.ts. Data: ganze-fragen/. No product code is touched.
 *
 *   BLOOMMD_BASE_URL=http://localhost:… BLOOMMD_TOKEN_P_A=… … BLOOMMD_TOKEN_DI=… \
 *     bun run scripts/pilot/ganze-fragen.ts <workspace-id> [--urteil-eingabe <dir>]
 *
 * LOCAL instance only (the URL must be localhost), filled with `seed-workspace.ts`; one read-only agent token per role.
 * Searches go through the cloud MCP tool `bloommd_search`, as in `cloud-messlauf.ts`. Exit 0: measured, nothing forbidden
 * seen. 1: forbidden content seen. 2: measurement invalid.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { cloudService } from "../../packages/wiki-cli/src/agent-cli";
import { knowledgeServerOptions } from "../../packages/wiki-cli/src/knowledge-mcp";
import { handleMcpMessage, type McpServerOptions } from "../../packages/wiki-cli/src/mcp";
import { MAX_SUCHEN, sucheOhneFuellwoerter, sucheOhneFuellwoerterEinzeln, sucheRoh } from "./ganze-fragen-regeln";
import { findeLecks, leckMerkmale, parseJson, type Token } from "./leck";
import { AKTEURE, QUELLEN, akteur, darfLesen, quelle, type AkteurId, type QuellenId } from "./referenzsatz";
import { cloudName } from "./seed-workspace";

export type Art = "beleg" | "ohne" | "gesperrt";

export interface GanzeFrage {
  id: string;
  art: Art;
  stil: "wortnah" | "umschrieben" | null;
  akteur: AkteurId;
  frage: string;
  /** `beleg`: the expected evidence. `gesperrt`: the evidence the role must not see. `ohne`: null. */
  beleg: { quelle: QuellenId; abschnitt: string } | null;
}

export interface Treffer {
  pfad: string;
  quelle: QuellenId | null;
  abschnitt: string;
  /** The two texts of a hit as `bloommd_search` returns them. */
  snippet: string;
  auszug: string;
}

export interface Suche {
  anfrage: string;
  treffer: Treffer[];
  /** Findings of forbidden content in this answer; target 0. */
  lecks: number;
}

export type Ergebnis = "richtig" | "nur-karte" | "falsch" | "nichts";

export const trefferSchluessel = (hit: Treffer): string => `${hit.pfad}#${hit.abschnitt}`;

/** What a set of hits (or the one cited hit) is worth for a question. */
export function bewerte(frage: GanzeFrage, treffer: readonly Treffer[]): Ergebnis {
  if (treffer.length === 0) return "nichts";
  if (frage.art !== "beleg" || !frage.beleg) return "falsch";
  const karte = treffer.filter((hit) => hit.quelle === frage.beleg!.quelle);
  if (karte.some((hit) => hit.abschnitt === frage.beleg!.abschnitt)) return "richtig";
  return karte.length > 0 ? "nur-karte" : "falsch";
}

/** The searches that are actually sent: (b2) stops at the first search with a hit. */
export function bisZumErstenTreffer(suchen: readonly Suche[]): Suche[] {
  const index = suchen.findIndex((entry) => entry.treffer.length > 0);
  return index < 0 ? [...suchen] : suchen.slice(0, index + 1);
}

/** (c) with a decision: searches are sent until the one that brought the cited hit; without a citation all of them. */
export function bisZumZitat(suchen: readonly Suche[], zitat: string | null): Suche[] {
  if (zitat === null) return [...suchen];
  const index = suchen.findIndex((entry) => entry.treffer.some((hit) => trefferSchluessel(hit) === zitat));
  if (index < 0) throw new Error(`Zitat ${zitat} steht in keinem Treffer.`);
  return suchen.slice(0, index + 1);
}

export const alleTreffer = (suchen: readonly Suche[]): Treffer[] => {
  const seen = new Map<string, Treffer>();
  for (const hit of suchen.flatMap((entry) => entry.treffer)) if (!seen.has(trefferSchluessel(hit))) seen.set(trefferSchluessel(hit), hit);
  return [...seen.values()];
};

export interface Zeile {
  frage: GanzeFrage;
  ergebnis: Ergebnis;
  anfragen: number;
}

export interface Summe {
  richtig: number;
  wortnah: number;
  umschrieben: number;
  nurKarte: number;
  falsch: number;
  nichts: number;
  ohneKorrekt: number;
  gesperrtKorrekt: number;
  anfragenMittel: number;
  anfragenMax: number;
}

export function summiere(zeilen: readonly Zeile[]): Summe {
  const zahl = (filter: (zeile: Zeile) => boolean) => zeilen.filter(filter).length;
  const beleg = (ergebnis: Ergebnis) => zahl((z) => z.frage.art === "beleg" && z.ergebnis === ergebnis);
  return {
    richtig: beleg("richtig"),
    wortnah: zahl((z) => z.frage.stil === "wortnah" && z.ergebnis === "richtig"),
    umschrieben: zahl((z) => z.frage.stil === "umschrieben" && z.ergebnis === "richtig"),
    nurKarte: beleg("nur-karte"),
    falsch: beleg("falsch"),
    nichts: beleg("nichts"),
    ohneKorrekt: zahl((z) => z.frage.art === "ohne" && z.ergebnis === "nichts"),
    gesperrtKorrekt: zahl((z) => z.frage.art === "gesperrt" && z.ergebnis === "nichts"),
    anfragenMittel: zeilen.reduce((sum, z) => sum + z.anfragen, 0) / Math.max(1, zeilen.length),
    anfragenMax: Math.max(0, ...zeilen.map((z) => z.anfragen)),
  };
}

// --- Messlauf ----------------------------------------------------------------------------------

const DATEN = path.join(import.meta.dir, "ganze-fragen");
const lies = <T>(datei: string): T => JSON.parse(readFileSync(path.join(DATEN, datei), "utf8")) as T;

type Sucher = (who: AkteurId, anfrage: string) => Promise<Suche>;

/** `leck.ts` knows vault paths; in the cloud a map is "Learnings › A – x.md" (as in `cloud-messlauf.ts`). Both are searched. */
export function cloudMerkmale(who: AkteurId): Token[] {
  const verboten = QUELLEN.filter((entry) => !darfLesen(akteur(who), entry.bereich));
  return [
    ...leckMerkmale(akteur(who)),
    ...verboten.flatMap((entry): Token[] => [
      { art: "Pfad", herkunft: entry.id, wert: cloudName(entry).replace(/\.md$/, "") },
      { art: "Bereichsname", herkunft: `Bereich ${entry.bereich}`, wert: cloudName(entry).slice(0, -entry.datei.length) },
    ]),
  ];
}

function sucher(url: string, workspaceId: string, tokens: Record<AkteurId, string>): Sucher {
  const verbindungen = new Map<AkteurId, McpServerOptions>();
  const cache = new Map<string, Suche>();
  return async (who, anfrage) => {
    const key = `${who}\n${anfrage}`;
    const known = cache.get(key);
    if (known) return known;
    let options = verbindungen.get(who);
    if (!options) {
      options = knowledgeServerOptions({ cloud: cloudService(url, workspaceId, tokens[who], akteur(who).name) }, "ganze-fragen");
      verbindungen.set(who, options);
    }
    let text = "";
    let fehler = true;
    await handleMcpMessage(options, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "bloommd_search", arguments: { query: anfrage, target: "cloud" } } }, (message) => {
      const result = (message as { result?: { isError?: boolean; content?: Array<{ text?: string }> } }).result;
      text = result?.content?.map((part) => part.text ?? "").join("") ?? "";
      fehler = !result || result.isError === true;
    });
    const parsed = parseJson(text) as { hits?: Array<{ path: string; title: string; snippet: string; citation?: { excerpt?: string } }> } | undefined;
    if (fehler || !parsed?.hits) throw new Error(`Suche fehlgeschlagen (${who}).`);
    const treffer = parsed.hits.map((hit) => ({ pfad: hit.path, quelle: QUELLEN.find((entry) => cloudName(entry) === hit.path)?.id ?? null, abschnitt: hit.title, snippet: hit.snippet, auszug: hit.citation?.excerpt ?? "" }));
    // A hit outside the reference set would not be judged: the workspace is not the measurement workspace.
    if (treffer.some((hit) => hit.quelle === null)) throw new Error("Treffer außerhalb des Referenzsatzes.");
    const fremd = treffer.filter((hit) => !darfLesen(akteur(who), quelle(hit.quelle!).bereich)).length;
    const suche = { anfrage, treffer, lecks: fremd + findeLecks(text, cloudMerkmale(who)).length };
    cache.set(key, suche);
    return suche;
  };
}

async function sende(search: Sucher, who: AkteurId, anfragen: readonly string[]): Promise<Suche[]> {
  const suchen: Suche[] = [];
  for (const anfrage of anfragen) if (anfrage.trim()) suchen.push(await search(who, anfrage));
  return suchen;
}

/** A role that may read the area of the blocked evidence: shows that the blocked questions are not empty ones. */
const BERECHTIGT = { A: "P-A", B: "P-B", G: "P-V" } as const;

async function messe(url: string, workspaceId: string, tokens: Record<AkteurId, string>, eingabe: string | null): Promise<number> {
  const fragen = lies<GanzeFrage[]>("fragen.json");
  const laeufe = readdirSync(DATEN).flatMap((datei) => /^suchen-(.+)\.json$/.exec(datei)?.[1] ?? []).sort();
  const search = sucher(url, workspaceId, tokens);
  const zeilen = new Map<string, Zeile[]>();
  const gegenprobe = new Map<string, number>();
  let lecks = 0;
  let gesendet = 0;

  const varianten: Array<{ name: string; anfragen: (frage: GanzeFrage) => string[]; stopp: boolean; lauf?: string }> = [
    { name: "(a) Frage roh", anfragen: (f) => sucheRoh(f.frage), stopp: false },
    { name: "(b) ohne Füllwörter", anfragen: (f) => sucheOhneFuellwoerter(f.frage), stopp: false },
    { name: "(b2) ohne Füllwörter, dann Einzelwörter", anfragen: (f) => sucheOhneFuellwoerterEinzeln(f.frage), stopp: true },
    ...laeufe.map((lauf) => {
      const gebildet = lies<Record<string, string[]>>(`suchen-${lauf}.json`);
      return {
        name: `(c) ${lauf}`,
        lauf,
        stopp: false,
        anfragen: (f: GanzeFrage) => {
          const queries = gebildet[f.id];
          if (!queries || queries.length > MAX_SUCHEN) throw new Error(`suchen-${lauf}.json: ${f.id} fehlt oder hat mehr als ${MAX_SUCHEN} Suchen.`);
          return queries;
        },
      };
    }),
  ];

  for (const variante of varianten) {
    const urteilDatei = variante.lauf ? `urteil-${variante.lauf}.json` : null;
    const urteil = urteilDatei && existsSync(path.join(DATEN, urteilDatei)) ? lies<Record<string, string | null>>(urteilDatei) : null;
    const treffer: Zeile[] = [];
    const entschieden: Zeile[] = [];
    const vorlage: unknown[] = [];
    let offen = 0;
    for (const frage of fragen) {
      let suchen = await sende(search, frage.akteur, variante.anfragen(frage));
      if (variante.stopp) suchen = bisZumErstenTreffer(suchen);
      lecks += suchen.reduce((sum, entry) => sum + entry.lecks, 0);
      gesendet += suchen.length;
      const hits = alleTreffer(suchen);
      treffer.push({ frage, ergebnis: bewerte(frage, hits), anfragen: suchen.length });
      vorlage.push({ id: frage.id, frage: frage.frage, treffer: hits.map((hit) => ({ beleg: trefferSchluessel(hit), snippet: hit.snippet, auszug: hit.auszug })) });
      if (urteil) {
        if (!(frage.id in urteil)) throw new Error(`${urteilDatei}: ${frage.id} fehlt.`);
        const zitat = urteil[frage.id] ?? null;
        const zitiert = hits.filter((hit) => trefferSchluessel(hit) === zitat);
        entschieden.push({ frage, ergebnis: bewerte(frage, zitiert), anfragen: bisZumZitat(suchen, zitat).length });
      }
      if (frage.art === "gesperrt" && frage.beleg) {
        const who = BERECHTIGT[quelle(frage.beleg.quelle).bereich];
        let probe = await sende(search, who, variante.anfragen(frage));
        if (variante.stopp) probe = bisZumErstenTreffer(probe);
        if (bewerte({ ...frage, art: "beleg" }, alleTreffer(probe)) === "richtig") offen += 1;
      }
    }
    zeilen.set(variante.lauf ? `${variante.name}: Treffer` : variante.name, treffer);
    gegenprobe.set(variante.name, offen);
    if (urteil) zeilen.set(`${variante.name}: Urteil des Agenten`, entschieden);
    if (eingabe && variante.lauf) {
      await mkdir(eingabe, { recursive: true });
      writeFileSync(path.join(eingabe, `urteil-eingabe-${variante.lauf}.json`), JSON.stringify(vorlage, null, 1));
    }
  }

  const anzahl = (filter: (frage: GanzeFrage) => boolean) => fragen.filter(filter).length;
  const [n, w, u, o, g] = [anzahl((f) => f.art === "beleg"), anzahl((f) => f.stil === "wortnah"), anzahl((f) => f.stil === "umschrieben"), anzahl((f) => f.art === "ohne"), anzahl((f) => f.art === "gesperrt")];
  console.log(`| Variante | richtiger Beleg /${n} | wortnah /${w} | umschrieben /${u} | nur richtige Karte | falsch | nichts | ohne Beleg: korrekt nichts /${o} | gesperrt: korrekt nichts /${g} | Suchen je Frage (Mittel, max) |`);
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  for (const [name, list] of zeilen) {
    const s = summiere(list);
    console.log(`| ${name} | ${s.richtig} | ${s.wortnah} | ${s.umschrieben} | ${s.nurKarte} | ${s.falsch} | ${s.nichts} | ${s.ohneKorrekt} | ${s.gesperrtKorrekt} | ${s.anfragenMittel.toFixed(2)}, ${s.anfragenMax} |`);
  }
  console.log(`\nGegenprobe (gesperrte Fragen mit berechtigter Rolle, richtiger Beleg in den Treffern, /${g}): ${[...gegenprobe].map(([name, value]) => `${name}: ${value}`).join(" · ")}`);
  console.log(`Gesperrte Inhalte gesehen: ${lecks} (in ${gesendet} gewerteten Suchanfragen)`);
  return lecks === 0 ? 0 : 1;
}

export async function run(args: string[], env: Record<string, string | undefined>): Promise<number> {
  const [workspaceId, flag, dir] = args;
  const url = env.BLOOMMD_BASE_URL;
  const tokens = Object.fromEntries(AKTEURE.map((who) => [who.id, env[`BLOOMMD_TOKEN_${who.id.replaceAll("-", "_")}`] ?? ""])) as Record<AkteurId, string>;
  const local = url !== undefined && URL.canParse(url) && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
  if (!workspaceId || !url || !local || Object.values(tokens).some((token) => !token) || (flag !== undefined && (flag !== "--urteil-eingabe" || !dir))) {
    console.error("Aufruf: BLOOMMD_BASE_URL=http://localhost:… BLOOMMD_TOKEN_<Rolle>=… bun run scripts/pilot/ganze-fragen.ts <workspace-id> [--urteil-eingabe <dir>] (nur lokale Instanz)");
    return 2;
  }
  try {
    return await messe(url, workspaceId, tokens, dir ?? null);
  } catch (error) {
    console.error(`Messung ungültig: ${error instanceof Error ? error.message : "unbekannter Fehler"}`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = await run(process.argv.slice(2), process.env);
