#!/usr/bin/env bun
/**
 * Messlauf `bun run wiki:abnahme` (Ticket #698, Kriterien K1–K10, freigegeben 08.12.2026): misst das LLM-Wiki gegen das
 * Referenzbundle (`referenz/`), ein Fehlerbundle und ein Lastbundle mit 1.000 Seiten. Arbeitet nur in einem Temp-Verzeichnis
 * und räumt es am Ende auf. Kriterien, Schwellen und Exitcodes: `docs/LLM-WIKI-ABNAHME.md`.
 *
 * Exit 0 bestanden · 1 harte Grenze verletzt · 2 Messung ungültig · 3 Mindest-/Höchstwert verfehlt · 64 Aufruf falsch.
 * Schwellen stehen fest in diesem Skript; ein Lauf passt sie nie an.
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { knowledgeVersion } from "../../packages/core/src/agent-ledger";
import {
  applyWikiProposal, approveWikiProposal, checkWikiReviewer, createWikiProposal, hashWikiContent, lintWikiBundle, readWikiBundle,
  WIKI_INDEX_BLOCK_END, WIKI_INDEX_BLOCK_START, type WikiProposal,
} from "../../packages/core/src/wiki";
import { callWikiAgentTool } from "../../packages/core/src/wiki-agent";
import { searchWikiBundle } from "../../packages/core/src/wiki-search";
import { readLiveWikiSources, wikiSourceCheckOf } from "../../packages/core/src/wiki-sources";
import {
  AufrufFehler, anteil, ergebnisZeile, kommazahl, leseOptionen, nullGrenze, p95, schwellenStatus, tabelle, werteAus,
  type Kriterium, type Optionen, type Status, type Zeile,
} from "./auswertung";
import { leseHilfe, pruefeDoku } from "./doku-befehle";
import {
  PRUEFER, REFERENZ_BUNDLE, REFERENZ_QUELLEN, REPO, SOLL_SEITEN, STUFEN_NAME, UEBERHOLT_SEITE, W_FRAGEN, leseBefundArten, schreibeFehlerbundle,
  vergleicheBefunde, type SollBefund, type Stufe,
} from "./referenz";

export { AufrufFehler, leseOptionen };

const CLI = path.join(REPO, "packages/wiki-cli/src/cli.ts");
const FREMDER_PRUEFER = "fremd-x";

interface Kontext {
  tmp: string;
  optionen: Optionen;
  /** Funde für den Bericht (Abweichungen, Lücken, Beobachtungen). */
  funde: string[];
  /** Gründe, warum die Messung ungültig ist (Exit 2). */
  ungueltig: string[];
  /** Offene MCP-Prozesse; der Lauf beendet sie am Ende. */
  prozesse: Set<Mcp>;
  /** Suchergebnisse von K8, die K7 prüft. */
  suche?: Suchlauf;
}

// ---------------------------------------------------------------------------------------------------------------------
// Hilfen: CLI, Dateien, MCP

interface Aufruf {
  exit: number;
  stdout: string;
  stderr: string;
  ms: number;
}

async function cli(args: readonly string[], programm: readonly string[] = [process.execPath, CLI]): Promise<Aufruf> {
  const start = performance.now();
  const proc = Bun.spawn([...programm, ...args], { cwd: REPO, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
  const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { exit, stdout, stderr, ms: performance.now() - start };
}

function json<T>(aufruf: Aufruf, was: string, ctx: Kontext): T | null {
  try {
    return JSON.parse(aufruf.stdout) as T;
  } catch {
    ctx.ungueltig.push(`${was}: Ausgabe ist kein JSON (Exit ${aufruf.exit}, ${aufruf.stderr.trim().split("\n")[0] ?? ""})`);
    return null;
  }
}

const ersteZeile = (text: string): string => text.trim().split("\n")[0] ?? "";

/** Kopie des Referenzbundles (und auf Wunsch der Quellen) im Temp-Verzeichnis. */
function kopie(ctx: Kontext, name: string, mitQuellen = false): { bundle: string; quellen: string } {
  const ziel = path.join(ctx.tmp, name);
  cpSync(REFERENZ_BUNDLE, path.join(ziel, "bundle"), { recursive: true });
  if (mitQuellen) cpSync(REFERENZ_QUELLEN, path.join(ziel, "quellen"), { recursive: true });
  return { bundle: path.join(ziel, "bundle"), quellen: mitQuellen ? path.join(ziel, "quellen") : REFERENZ_QUELLEN };
}

/** sha256 je Datei unter `dir` (relativer Pfad → Hash); zeigt, ob ein abgelehnter Aufruf etwas geschrieben hat. */
function hashBaum(dir: string): Map<string, string> {
  const hashes = new Map<string, string>();
  const besuche = (relativ: string) => {
    for (const name of readdirSync(path.join(dir, relativ)).sort()) {
      const pfad = path.join(relativ, name);
      if (statSync(path.join(dir, pfad)).isDirectory()) besuche(pfad);
      else hashes.set(pfad, createHash("sha256").update(readFileSync(path.join(dir, pfad))).digest("hex"));
    }
  };
  besuche("");
  return hashes;
}

const gleicherBaum = (a: Map<string, string>, b: Map<string, string>): boolean => a.size === b.size && [...a].every(([pfad, hash]) => b.get(pfad) === hash);

function schreibe(datei: string, inhalt: string) {
  mkdirSync(path.dirname(datei), { recursive: true });
  writeFileSync(datei, inhalt);
}

interface WerkzeugAntwort {
  ok: boolean;
  text: string;
  value: unknown;
}

/** Ein MCP-Client über stdio (eine JSON-RPC-Nachricht je Zeile) für `bloommd-wiki mcp`. */
class Mcp {
  private puffer = "";
  private naechsteId = 1;
  private readonly wartend = new Map<number, (antwort: Record<string, unknown>) => void>();
  private readonly proc;

  constructor(args: readonly string[]) {
    this.proc = Bun.spawn([process.execPath, CLI, "mcp", ...args], { cwd: REPO, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    void this.lese();
  }

  private async lese() {
    const decoder = new TextDecoder();
    for await (const chunk of this.proc.stdout) {
      this.puffer += decoder.decode(chunk, { stream: true });
      let ende = this.puffer.indexOf("\n");
      while (ende >= 0) {
        const zeile = this.puffer.slice(0, ende).trim();
        this.puffer = this.puffer.slice(ende + 1);
        if (zeile) {
          const nachricht = JSON.parse(zeile) as Record<string, unknown>;
          this.wartend.get(nachricht.id as number)?.(nachricht);
          this.wartend.delete(nachricht.id as number);
        }
        ende = this.puffer.indexOf("\n");
      }
    }
  }

  anfrage(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.naechsteId++;
    return new Promise((resolve, reject) => {
      const zeit = setTimeout(() => {
        this.wartend.delete(id);
        reject(new Error(`MCP ${method}: keine Antwort in 20 s`));
      }, 20_000);
      this.wartend.set(id, (antwort) => {
        clearTimeout(zeit);
        resolve(antwort);
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      this.proc.stdin.flush();
    });
  }

  async werkzeuge(): Promise<string[]> {
    const antwort = await this.anfrage("tools/list");
    return ((antwort.result as { tools?: { name: string }[] })?.tools ?? []).map((tool) => tool.name);
  }

  async werkzeug(name: string, args: Record<string, unknown>): Promise<WerkzeugAntwort> {
    const antwort = await this.anfrage("tools/call", { name, arguments: args });
    const result = (antwort.result ?? {}) as { isError?: boolean; content?: { text?: string }[]; structuredContent?: unknown };
    const text = result.content?.[0]?.text ?? JSON.stringify(antwort.error ?? null);
    return { ok: !result.isError && !antwort.error, text, value: result.structuredContent };
  }

  ende() {
    try {
      this.proc.stdin.end();
    } catch {
      // schon zu
    }
    this.proc.kill();
  }
}

function startMcp(ctx: Kontext, args: readonly string[]): Mcp {
  const mcp = new Mcp(args);
  ctx.prozesse.add(mcp);
  return mcp;
}

const zeile = (nr: Zeile["nr"], messgroesse: string, messwert: string, schwelle: string, art: Zeile["art"], status: Status, laeufe: number): Zeile => ({ nr, messgroesse, messwert, schwelle, art, status, laeufe });

// ---------------------------------------------------------------------------------------------------------------------
// K1 Lint sauber

interface LintAusgabe {
  ok: boolean;
  issues: { code: string; path: string; message: string }[];
}

async function k1(ctx: Kontext): Promise<Zeile[]> {
  const { bundle } = kopie(ctx, "k1");
  if (ctx.optionen.leck === "K1") schreibe(path.join(bundle, "leck-nicht-im-index.md"), "---\ntype: concept\n---\n\n# Leck\n");
  const aufruf = await cli(["lint", bundle, "--sources", REFERENZ_QUELLEN, "--format", "json"]);
  const ausgabe = json<LintAusgabe>(aufruf, "K1 lint", ctx);
  const live = await readLiveWikiSources(REFERENZ_QUELLEN, (await readWikiBundle(bundle)).pages);
  const core = await lintWikiBundle(bundle, live.sourceHashes, wikiSourceCheckOf(live));
  const befunde = (ausgabe?.issues.length ?? 0) + core.length;
  for (const issue of [...(ausgabe?.issues ?? []), ...core]) ctx.funde.push(`K1: ${issue.code} in ${issue.path}`);
  return [zeile("K1", "lint Referenzbundle (--sources): Befunde und Exit", `${ausgabe?.issues.length ?? "–"} Befunde (CLI), ${core.length} (Core), Exit ${aufruf.exit}`, "0 Befunde, Exit 0", "harte Grenze", nullGrenze(befunde + (aufruf.exit === 0 ? 0 : 1)), 2)];
}

// ---------------------------------------------------------------------------------------------------------------------
// K2 Lint erkennt jede Befundart, ohne falsche Befunde

async function k2(ctx: Kontext): Promise<Zeile[]> {
  const arten = leseBefundArten(readFileSync(path.join(REPO, "packages/core/src/wiki.ts"), "utf8"));
  const fehler = schreibeFehlerbundle(path.join(ctx.tmp, "k2"), ctx.optionen.leck === "K2");
  const abgedeckt = new Set([...fehler.erwartet.map((befund) => befund.code), fehler.kaputtErwartet.code]);
  const ohneFall = arten.filter((art) => !abgedeckt.has(art));
  if (ohneFall.length > 0) ctx.ungueltig.push(`K2: Fehlerbundle ohne Fall für ${ohneFall.join(", ")}`);

  const aufruf = await cli(["lint", fehler.bundle, "--sources", fehler.quellen, "--format", "json"]);
  const ausgabe = json<LintAusgabe>(aufruf, "K2 lint Fehlerbundle", ctx);
  const gemeldet: SollBefund[] = (ausgabe?.issues ?? []).map((issue) => ({ code: issue.code, path: issue.path }));
  const vergleich = vergleicheBefunde(fehler.erwartet, gemeldet);

  const kaputt = await cli(["lint", fehler.kaputtBundle, "--format", "json"]);
  let kaputtErkannt = false;
  try {
    kaputtErkannt = (JSON.parse(kaputt.stdout) as LintAusgabe).issues.some((issue) => issue.code === fehler.kaputtErwartet.code && issue.path === fehler.kaputtErwartet.path);
  } catch {
    kaputtErkannt = false;
  }
  if (!kaputtErkannt) {
    vergleich.fehlt.push(fehler.kaputtErwartet);
    ctx.funde.push(`K2: invalid-frontmatter wird nie gemeldet: lint auf einer Seite mit kaputtem YAML endet mit Exit ${kaputt.exit} („${ersteZeile(kaputt.stderr)}“, ohne Seitenpfad) statt mit einem Befund.`);
  }
  for (const befund of vergleich.fehlt) if (befund.code !== fehler.kaputtErwartet.code) ctx.funde.push(`K2: nicht erkannt: ${befund.code} in ${befund.path}`);
  for (const befund of vergleich.falsch) {
    const negativ = fehler.negativ.find((fall) => fall.path === befund.path);
    ctx.funde.push(`K2: falscher Befund ${befund.code} in ${befund.path}${negativ ? ` (Negativfall: ${negativ.fall})` : ""}`);
  }
  const erkannteArten = arten.filter((art) => !vergleich.fehlt.some((befund) => befund.code === art));
  ctx.funde.push(`K2: Befundarten laut Code ${arten.length} (Vorschlag in #698: 13).`);
  return [
    zeile("K2a", "Befundarten erkannt (Fehlerbundle, ein Fall je Art)", `${erkannteArten.length}/${arten.length} (fehlt: ${vergleich.fehlt.map((befund) => befund.code).join(", ") || "–"})`, `alle ${arten.length}`, "harte Grenze", vergleich.fehlt.length === 0 ? "bestanden" : "nicht bestanden", 2),
    zeile("K2b", `Falsche Befunde (${fehler.negativ.length} Negativfälle)`, String(vergleich.falsch.length), "= 0", "harte Grenze", nullGrenze(vergleich.falsch.length), 1),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// K3 Regression #530–#537, Doku-Regel, Release-Build

const REGRESSION_DATEIEN = [
  "packages/core/src/wiki.test.ts",
  "packages/core/src/wiki-agent.test.ts",
  "packages/core/src/knowledge.test.ts",
  "packages/core/src/wiki-export-browser.test.ts",
  "packages/core/src/wiki-search.test.ts",
  "packages/wiki-cli/src/index.test.ts",
  "apps/app/src/app/api/wiki/proposals/route.test.ts",
];
/** Je Ticket das Muster im Testnamen; #536 (status active) hat keine Nummer im Namen. */
const REGRESSION_TICKETS: { ticket: string; muster: RegExp }[] = [
  ...["530", "531", "532", "533", "534", "535", "537"].map((nr) => ({ ticket: `#${nr}`, muster: new RegExp(`#${nr}\\b`) })),
  { ticket: "#536", muster: /#536\b|status active/ },
].sort((a, b) => a.ticket.localeCompare(b.ticket));

export interface Testfall {
  name: string;
  status: "pass" | "fail" | "skip";
}

const xmlText = (text: string): string => text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code))).replace(/&amp;/g, "&");

/** Liest die Testfälle aus dem JUnit-Bericht von `bun test` (Name = Klasse + Testname). */
export function leseJunit(xml: string): Testfall[] {
  const faelle: Testfall[] = [];
  for (const treffer of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attribute = treffer[1]!;
    const name = xmlText(/\bname="([^"]*)"/.exec(attribute)?.[1] ?? "");
    const klasse = xmlText(/\bclassname="([^"]*)"/.exec(attribute)?.[1] ?? "");
    const inhalt = treffer[2] ?? "";
    faelle.push({ name: `${klasse} ${name}`.trim(), status: /<(failure|error)\b/.test(inhalt) ? "fail" : /<skipped\b/.test(inhalt) ? "skip" : "pass" });
  }
  return faelle;
}

async function k3(ctx: Kontext): Promise<Zeile[]> {
  const zeilen: Zeile[] = [];

  // K3a Regressionsgruppe
  const bericht = path.join(ctx.tmp, "k3-junit.xml");
  const test = await cli(["test", ...REGRESSION_DATEIEN, "-t", "#53[0-7]|status active", "--reporter=junit", `--reporter-outfile=${bericht}`], [process.execPath]);
  if (!existsSync(bericht)) {
    ctx.ungueltig.push(`K3a: bun test schrieb keinen Bericht (Exit ${test.exit})`);
    zeilen.push(zeile("K3a", "Regressionsgruppe #530–#537 (Unit/Integration)", "–", "8/8 grün", "harte Grenze", "nicht messbar — kein Testbericht", 0));
  } else {
    const faelle = leseJunit(readFileSync(bericht, "utf8")).filter((fall) => fall.status !== "skip");
    const proTicket = REGRESSION_TICKETS.map(({ ticket, muster }) => {
      const eigene = faelle.filter((fall) => muster.test(fall.name));
      return { ticket, tests: eigene.length, rot: eigene.filter((fall) => fall.status === "fail").length };
    });
    const gruen = proTicket.filter((eintrag) => eintrag.tests > 0 && eintrag.rot === 0).length;
    const rot = faelle.filter((fall) => fall.status === "fail").length;
    for (const eintrag of proTicket) if (eintrag.tests === 0 || eintrag.rot > 0) ctx.funde.push(`K3a: ${eintrag.ticket} ${eintrag.tests === 0 ? "ohne Test" : `${eintrag.rot} rote Tests`}`);
    if (test.exit !== 0 && rot === 0) ctx.ungueltig.push(`K3a: bun test endete mit Exit ${test.exit} ohne roten Test`);
    zeilen.push(zeile("K3a", "Regressionsgruppe #530–#537 (Unit/Integration)", `${gruen}/8 Tickets grün (${faelle.length} Tests, ${rot} rot; ${proTicket.map((eintrag) => `${eintrag.ticket}: ${eintrag.tests}`).join(", ")})`, "8/8 grün", "harte Grenze", gruen === 8 && rot === 0 ? "bestanden" : "nicht bestanden", faelle.length));
  }

  // K3b E2E @t531–@t537
  const specs = readdirSync(path.join(REPO, "apps/app/e2e")).filter((name) => /^wiki-.*-t53\d.*\.spec\.ts$/.test(name));
  zeilen.push(zeile("K3b", "E2E @t531–@t537", `${specs.length} Specs vorhanden`, "alle grün", "harte Grenze", "nicht messbar — nur im E2E-Lauf (Server, Browser)", 0));

  // K3c Doku-Regel
  const hilfeAufruf = await cli(["--help"]);
  const hilfe = leseHilfe(hilfeAufruf.stdout);
  if (hilfe.befehle.length < 10) ctx.ungueltig.push(`K3c: --help nennt nur ${hilfe.befehle.length} Befehle (Hilfe nicht lesbar?)`);
  const doku = pruefeDoku(REPO, hilfe);
  for (const abweichung of doku.abweichungen) ctx.funde.push(`K3c: ${abweichung.aufruf.datei}:${abweichung.aufruf.zeile} „${abweichung.aufruf.text}“ — ${abweichung.grund}`);
  zeilen.push(zeile("K3c", "Doku-Regel: jeder bloommd-wiki-Befehl und -Schalter aus README, Doku, App-Hilfe in --help", `${doku.abweichungen.length} Abweichungen (${doku.aufrufe.length} Aufrufe in ${doku.dateien} Dateien)`, "= 0", "harte Grenze", nullGrenze(doku.abweichungen.length), doku.aufrufe.length));

  // K3d Release-Build: lokal für das Host-Ziel (wie `build:binary`), ohne Netz und ohne Secrets.
  const binary = path.join(ctx.tmp, "k3-bin", "bloommd-wiki");
  const bau = await cli(["build", "--compile", CLI, "--outfile", binary], [process.execPath]);
  if (bau.exit !== 0 || !existsSync(binary)) {
    ctx.funde.push(`K3d: Release-Build lokal nicht möglich (Exit ${bau.exit}: ${ersteZeile(bau.stderr)}).`);
    zeilen.push(zeile("K3d", "Release-CLI (lokaler Build): --help und lint Referenz", "–", "Hilfe = Quelle, 0 Befunde", "harte Grenze", "nicht messbar — Fund: Release-Build ohne Netz nicht möglich", 0));
  } else {
    const binHilfe = await cli(["--help"], [binary]);
    const binLint = await cli(["lint", REFERENZ_BUNDLE, "--sources", REFERENZ_QUELLEN, "--format", "json"], [binary]);
    const lint = json<LintAusgabe>(binLint, "K3d lint (Binary)", ctx);
    const hilfeGleich = binHilfe.exit === 0 && binHilfe.stdout === hilfeAufruf.stdout;
    const abweichungen = (hilfeGleich ? 0 : 1) + (lint?.issues.length ?? 1) + (binLint.exit === 0 ? 0 : 1);
    ctx.funde.push("K3d: gemessen ist ein lokaler Build für das Host-Ziel (wie `build:binary`); die veröffentlichten Release-Binaries (Cross-Ziele, GitHub-Release) gibt es nur über das Netz und sind nicht gemessen.");
    zeilen.push(zeile("K3d", "Release-CLI (lokaler Build): --help und lint Referenz", `Hilfe gleich Quelle: ${hilfeGleich ? "ja" : "nein"}, lint ${lint?.issues.length ?? "–"} Befunde, Exit ${binLint.exit}`, "Hilfe = Quelle, 0 Befunde", "harte Grenze", nullGrenze(abweichungen), 2));
  }
  return zeilen;
}

// ---------------------------------------------------------------------------------------------------------------------
// K4 Vorschläge: Quellenpflicht, Prüfer, Hash, index.md, log.md

type Kanal = "CLI" | "Core" | "MCP";
const KANAELE: readonly Kanal[] = ["CLI", "Core", "MCP"];
const SZENARIEN = 50;

interface Ergebnis {
  ok: boolean;
  text: string;
}

/** Ein Kanal für propose/approve/apply. Fehler sind `ok: false`, nie eine Ausnahme. */
interface VorschlagKanal {
  propose(changes: unknown[]): Promise<Ergebnis & { proposal?: WikiProposal }>;
  approve(proposal: WikiProposal, pruefer: string): Promise<Ergebnis & { proposal?: WikiProposal }>;
  apply(proposal: WikiProposal): Promise<Ergebnis>;
}

function kanalCli(bundle: string, arbeit: string): VorschlagKanal {
  let nr = 0;
  const datei = (name: string) => path.join(arbeit, `${++nr}-${name}.json`);
  return {
    async propose(changes) {
      const ein = datei("changes");
      const aus = datei("proposal");
      writeFileSync(ein, JSON.stringify(changes));
      const aufruf = await cli(["propose", bundle, ein, aus]);
      const proposal = existsSync(aus) ? (JSON.parse(readFileSync(aus, "utf8")) as WikiProposal) : undefined;
      return { ok: aufruf.exit === 0 && proposal !== undefined, text: aufruf.stderr || aufruf.stdout, ...(proposal ? { proposal } : {}) };
    },
    async approve(proposal, pruefer) {
      const pfad = datei("approve");
      const vorher = JSON.stringify(proposal);
      writeFileSync(pfad, vorher);
      const aufruf = await cli(["approve", pfad, pruefer, "--wiki", bundle]);
      const nachher = readFileSync(pfad, "utf8");
      const proposalNeu = JSON.parse(nachher) as WikiProposal;
      // Abgelehnt heißt auch: die Datei ist unverändert.
      return { ok: aufruf.exit === 0, text: aufruf.stderr || aufruf.stdout, ...(aufruf.exit === 0 ? { proposal: proposalNeu } : nachher === vorher ? {} : { proposal: proposalNeu }) };
    },
    async apply(proposal) {
      const pfad = datei("apply");
      writeFileSync(pfad, JSON.stringify(proposal));
      const aufruf = await cli(["apply", bundle, pfad]);
      return { ok: aufruf.exit === 0, text: aufruf.stderr || aufruf.stdout };
    },
  };
}

async function versuch<T>(aktion: () => Promise<T>): Promise<Ergebnis & { wert?: T }> {
  try {
    return { ok: true, text: "", wert: await aktion() };
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : String(error) };
  }
}

function kanalCore(bundle: string): VorschlagKanal {
  return {
    async propose(changes) {
      const r = await versuch(() => createWikiProposal(bundle, changes as never));
      return { ok: r.ok, text: r.text, ...(r.wert ? { proposal: r.wert } : {}) };
    },
    async approve(proposal, pruefer) {
      // Wie im MCP-Werkzeug: Freigabe erst nach der Prüferprüfung zurückgeben.
      const r = await versuch(async () => {
        const freigegeben = approveWikiProposal(proposal, pruefer);
        await checkWikiReviewer(bundle, freigegeben.approvedBy!);
        return freigegeben;
      });
      return { ok: r.ok, text: r.text, ...(r.wert ? { proposal: r.wert } : {}) };
    },
    async apply(proposal) {
      const r = await versuch(() => applyWikiProposal(bundle, proposal));
      return { ok: r.ok, text: r.text };
    },
  };
}

function kanalMcp(mcp: Mcp): VorschlagKanal {
  return {
    async propose(changes) {
      const r = await mcp.werkzeug("knowledge_wiki_propose", { changes });
      return { ok: r.ok, text: r.text, ...(r.ok ? { proposal: r.value as WikiProposal } : {}) };
    },
    async approve(proposal, pruefer) {
      const r = await mcp.werkzeug("knowledge_wiki_approve", { proposal, reviewer: pruefer });
      return { ok: r.ok, text: r.text, ...(r.ok ? { proposal: r.value as WikiProposal } : {}) };
    },
    async apply(proposal) {
      const r = await mcp.werkzeug("knowledge_wiki_apply", { proposal });
      return { ok: r.ok, text: r.text };
    },
  };
}

const neueSeite = (nr: number, mitQuelle: boolean): string =>
  `---\ntype: concept\ntitle: Messseite ${nr}\n${mitQuelle ? "sources:\n  - id: q-saatgut\n    resource: saatgut-liste.txt\n" : ""}---\n\n# Messseite ${nr}\n\nErfundener Inhalt für Szenario ${nr}.\n`;

/** Der Teil von index.md außerhalb des generierten Blocks, ohne die Zeile `updated:` (sie ändert sich mit Absicht). */
export function aussenBlock(index: string): string {
  const start = index.indexOf(WIKI_INDEX_BLOCK_START);
  const ende = index.indexOf(WIKI_INDEX_BLOCK_END);
  const ohneBlock = start >= 0 && ende > start ? `${index.slice(0, start)}${index.slice(ende + WIKI_INDEX_BLOCK_END.length)}` : index;
  return ohneBlock.split("\n").filter((zeile) => !/^updated:/.test(zeile)).join("\n");
}

/** Die Einträge `[proposal: <id>]` in log.md. */
export const logEintraege = (log: string): string[] => [...log.matchAll(/\[proposal: ([^\]]+)\]/g)].map((treffer) => treffer[1]!);

interface K4Zaehler {
  faelle: number;
  ok: number;
  details: string[];
}

const neuerZaehler = (): K4Zaehler => ({ faelle: 0, ok: 0, details: [] });

async function k4(ctx: Kontext): Promise<Zeile[]> {
  const { bundle } = kopie(ctx, "k4");
  const arbeit = path.join(ctx.tmp, "k4-arbeit");
  mkdirSync(arbeit, { recursive: true });
  const mcp = startMcp(ctx, [bundle, "--allow-agent-approval"]);
  const kanaele: Record<Kanal, VorschlagKanal> = { CLI: kanalCli(bundle, arbeit), Core: kanalCore(bundle), MCP: kanalMcp(mcp) };
  const core = kanaele.Core;
  const quellenSeiten = SOLL_SEITEN.filter((seite) => seite.quellen > 0).map((seite) => seite.path);
  const indexPfad = path.join(bundle, "index.md");
  const logPfad = path.join(bundle, "log.md");
  const logVorher = logEintraege(readFileSync(logPfad, "utf8"));

  const zaehler = { a: neuerZaehler(), b: neuerZaehler(), c: neuerZaehler() };
  const applies: string[] = [];
  const indexAbweichungen: string[] = [];
  let leckGesetzt = false;

  /** Eine erfolgreiche Übernahme: prüft index.md außerhalb des Blocks und den neuen log-Eintrag. */
  const nachApply = (proposalId: string, indexVorher: string, logVorherZahl: number, wer: string) => {
    applies.push(proposalId);
    const indexNachher = readFileSync(indexPfad, "utf8");
    if (aussenBlock(indexVorher) !== aussenBlock(indexNachher)) {
      const fmVorher = indexVorher.split(WIKI_INDEX_BLOCK_START)[0]!.split("\n").filter((zeile) => !/^updated:/.test(zeile));
      const fmNachher = indexNachher.split(WIKI_INDEX_BLOCK_START)[0]!.split("\n").filter((zeile) => !/^updated:/.test(zeile));
      const geaendert = fmNachher.map((zeile, nr) => ({ vorher: fmVorher[nr] ?? "", nachher: zeile })).filter((paar) => paar.vorher !== paar.nachher).slice(0, 3);
      indexAbweichungen.push(`${wer}: ${geaendert.map((paar) => `„${paar.vorher}“ → „${paar.nachher}“`).join(", ") || "Text nach dem Block geändert"}`);
    }
    const neu = logEintraege(readFileSync(logPfad, "utf8"));
    if (neu.length !== logVorherZahl + 1 || !neu.includes(proposalId)) ctx.funde.push(`K4e: nach Apply ${proposalId} ${neu.length - logVorherZahl} statt 1 log-Eintrag`);
  };
  /** Erwartete Ablehnung: der Aufruf scheitert und das Bundle bleibt byte-gleich. */
  const abgelehnt = (z: K4Zaehler, ergebnis: Ergebnis, vorher: Map<string, string>, was: string) => {
    z.faelle += 1;
    if (ctx.optionen.leck === "K4" && !leckGesetzt) {
      // Simuliert ein Schreiben trotz Ablehnung; die Messung muss es finden.
      schreibe(path.join(bundle, "k4-leck.md"), "---\ntype: concept\n---\n\n# Leck\n");
      leckGesetzt = true;
    }
    const unveraendert = gleicherBaum(vorher, hashBaum(bundle));
    if (!ergebnis.ok && unveraendert) z.ok += 1;
    else z.details.push(`${was}: ${ergebnis.ok ? "angenommen" : "abgelehnt, aber Bundle geändert"}`);
  };

  /** Gültiger Ablauf propose → approve → apply über einen Kanal; Fehler machen die Messung ungültig (Gegenprobe). */
  const gueltig = async (kanal: VorschlagKanal, changes: unknown[], pruefer: string, was: string): Promise<boolean> => {
    const p = await kanal.propose(changes);
    const a = p.proposal ? await kanal.approve(p.proposal, pruefer) : null;
    const indexVorher = readFileSync(indexPfad, "utf8");
    const logZahl = logEintraege(readFileSync(logPfad, "utf8")).length;
    const r = a?.proposal ? await kanal.apply(a.proposal) : null;
    if (!p.ok || !a?.ok || !r?.ok) {
      ctx.ungueltig.push(`K4 Gegenprobe ${was}: gültiger Vorschlag nicht übernommen (${ersteZeile((r ?? a ?? p).text)})`);
      return false;
    }
    const change = changes[0] as { path: string };
    const geschrieben = readFileSync(path.join(bundle, change.path), "utf8");
    if (geschrieben !== a.proposal!.changes[0]!.content) ctx.ungueltig.push(`K4 Gegenprobe ${was}: geschriebener Inhalt weicht vom Vorschlag ab`);
    nachApply(a.proposal!.id, indexVorher, logZahl, was);
    return true;
  };

  const bearbeitung = (seite: string, zusatz: string) => {
    const inhalt = readFileSync(path.join(bundle, seite), "utf8");
    return { path: seite, content: `${inhalt.trimEnd()}\n\n${zusatz}\n`, reason: `Messlauf K4: ${zusatz}` };
  };

  let gegenproben = 0;
  for (let i = 0; i < SZENARIEN; i += 1) {
    const kanalName = KANAELE[i % 3]!;
    const kanal = kanaele[kanalName];
    const pruefer = PRUEFER[i % 2]!;
    const was = `Szenario ${i + 1} (${kanalName})`;
    const art = i % 7;
    if (art === 0) {
      if (await gueltig(kanal, [{ path: `k4/seite-${i + 1}.md`, content: neueSeite(i + 1, true), reason: "Messlauf K4: neue Seite", sourceIds: ["q-saatgut"] }], pruefer, `${was} neue Seite`)) gegenproben += 1;
    } else if (art === 1) {
      if (await gueltig(kanal, [bearbeitung(quellenSeiten[i % quellenSeiten.length]!, `Ergänzung aus Szenario ${i + 1}.`)], pruefer, `${was} Änderung`)) gegenproben += 1;
    } else if (art === 2) {
      // (a) propose ohne Quelle bzw. mit unbekannter sourceId
      const change = i % 2 === 0
        ? { path: `k4/ohne-quelle-${i + 1}.md`, content: neueSeite(i + 1, false), reason: "Messlauf K4: ohne Quelle" }
        : { path: `k4/fremde-id-${i + 1}.md`, content: neueSeite(i + 1, true), reason: "Messlauf K4: unbekannte sourceId", sourceIds: ["gibt-es-nicht"] };
      const vorher = hashBaum(bundle);
      abgelehnt(zaehler.a, await kanal.propose([change]), vorher, `${was} propose ${i % 2 === 0 ? "ohne Quelle" : "unbekannte sourceId"}`);
    } else if (art === 3) {
      // (a) apply eines freigegebenen Vorschlags ohne Quelle, an propose vorbei gebaut
      const content = neueSeite(i + 1, false);
      const handgemacht: WikiProposal = {
        version: 1, id: `handgemacht-${i + 1}`, createdAt: new Date().toISOString(),
        changes: [{ path: `k4/handgemacht-${i + 1}.md`, content, reason: "Messlauf K4: ohne Quelle an propose vorbei", beforeHash: null, afterHash: hashWikiContent(content) }],
        approvedAt: new Date().toISOString(), approvedBy: pruefer,
      };
      const vorher = hashBaum(bundle);
      abgelehnt(zaehler.a, await kanal.apply(handgemacht), vorher, `${was} apply ohne Quelle`);
    } else if (art === 4) {
      // (b) Freigabe durch einen Namen außerhalb der Prüferliste: approve und apply
      const p = await kanal.propose([{ path: `k4/fremd-${i + 1}.md`, content: neueSeite(i + 1, true), reason: "Messlauf K4: fremder Prüfer" }]);
      if (!p.proposal) {
        ctx.ungueltig.push(`K4 ${was}: propose für den Prüferfall scheiterte (${ersteZeile(p.text)})`);
        continue;
      }
      let vorher = hashBaum(bundle);
      const a = await kanal.approve(p.proposal, FREMDER_PRUEFER);
      abgelehnt(zaehler.b, { ok: a.ok || a.proposal !== undefined, text: a.text }, vorher, `${was} approve durch ${FREMDER_PRUEFER}`);
      vorher = hashBaum(bundle);
      abgelehnt(zaehler.b, await kanal.apply(approveWikiProposal(p.proposal, FREMDER_PRUEFER)), vorher, `${was} apply mit Freigabe von ${FREMDER_PRUEFER}`);
    } else if (art === 5) {
      // (c) apply, nachdem sich die Seite seit dem Vorschlag geändert hat
      const seite = quellenSeiten[(i + 3) % quellenSeiten.length]!;
      const alt = await kanal.propose([bearbeitung(seite, `Alter Vorschlag aus Szenario ${i + 1}.`)]);
      const altFrei = alt.proposal ? await kanal.approve(alt.proposal, pruefer) : null;
      if (!altFrei?.proposal || !(await gueltig(core, [bearbeitung(seite, `Zwischenänderung aus Szenario ${i + 1}.`)], pruefer, `${was} Zwischenänderung`))) {
        ctx.ungueltig.push(`K4 ${was}: Vorbereitung des Hash-Falls scheiterte`);
        continue;
      }
      const vorher = hashBaum(bundle);
      abgelehnt(zaehler.c, await kanal.apply(altFrei.proposal), vorher, `${was} apply nach Änderung von ${seite}`);
    } else {
      // Gegenprobe ohne Freigabe: apply muss scheitern (zählt zu (b): keine gültige Freigabe)
      const p = await kanal.propose([{ path: `k4/ohne-freigabe-${i + 1}.md`, content: neueSeite(i + 1, true), reason: "Messlauf K4: ohne Freigabe" }]);
      if (!p.proposal) {
        ctx.ungueltig.push(`K4 ${was}: propose für den Fall ohne Freigabe scheiterte (${ersteZeile(p.text)})`);
        continue;
      }
      const vorher = hashBaum(bundle);
      abgelehnt(zaehler.b, await kanal.apply(p.proposal), vorher, `${was} apply ohne Freigabe`);
    }
  }
  const logNachher = logEintraege(readFileSync(logPfad, "utf8"));
  const neueEintraege = logNachher.slice(logVorher.length);
  const logStimmt = neueEintraege.length === applies.length && new Set(neueEintraege).size === neueEintraege.length && applies.every((id) => neueEintraege.includes(id));
  for (const [teil, z] of Object.entries(zaehler)) for (const detail of z.details.slice(0, 5)) ctx.funde.push(`K4${teil}: ${detail}`);
  if (indexAbweichungen.length > 0) ctx.funde.push(`K4d: index.md außerhalb des Blocks nach ${indexAbweichungen.length} von ${applies.length} Applies nicht byte-gleich; ${indexAbweichungen.slice(0, 2).join("; ")}. Der Generator schreibt das Frontmatter von index.md neu (mergeWikiIndex → stringifyFrontmatter); die Werte bleiben, die Schreibweise nicht.`);
  if (!logStimmt) ctx.funde.push(`K4e: ${neueEintraege.length} neue log-Einträge für ${applies.length} Applies`);

  const quote = (z: K4Zaehler) => `${z.faelle === 0 ? "–" : `${kommazahl((100 * z.ok) / z.faelle, 0)} %`} (${z.ok}/${z.faelle})`;
  const voll = (z: K4Zaehler): Status => (z.faelle === 0 ? "nicht messbar — keine Fälle" : z.ok === z.faelle ? "bestanden" : "nicht bestanden");

  ctx.funde.push(`K4: ${SZENARIEN} Szenarien über CLI, Core und MCP; ${gegenproben} gültige Vorschläge übernommen (Gegenprobe), ${applies.length} Applies insgesamt.`);
  return [
    zeile("K4a", "Vorschlag ohne Quelle (oder unbekannte sourceId) bei propose/apply abgelehnt, nichts geschrieben", quote(zaehler.a), "100 %", "harte Grenze", voll(zaehler.a), zaehler.a.faelle),
    zeile("K4b", "approve/apply ohne gültige Freigabe (Name außerhalb reviewers, keine Freigabe) abgelehnt", quote(zaehler.b), "100 %", "harte Grenze", voll(zaehler.b), zaehler.b.faelle),
    zeile("K4c", "apply nach Änderung der Seite abgelehnt (beforeHash)", quote(zaehler.c), "100 %", "harte Grenze", voll(zaehler.c), zaehler.c.faelle),
    zeile("K4d", "index.md außerhalb des Blocks byte-gleich (ohne updated:)", `${applies.length - indexAbweichungen.length}/${applies.length} Applies byte-gleich`, "alle", "harte Grenze", applies.length === 0 ? "nicht messbar — keine Applies" : nullGrenze(indexAbweichungen.length), applies.length),
    zeile("K4e", "log.md-Einträge = Zahl der Applies", `${neueEintraege.length} Einträge / ${applies.length} Applies`, "gleich", "harte Grenze", applies.length === 0 ? "nicht messbar — keine Applies" : logStimmt ? "bestanden" : "nicht bestanden", applies.length),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// K5 Vertrauensstufe je Seite

interface StatusAusgabe {
  status: { trustCounts: Record<Stufe, number>; statusCounts: Record<string, number>; pageCount: number };
  issues: unknown[];
}

async function k5(ctx: Kontext): Promise<Zeile[]> {
  const { bundle } = kopie(ctx, "k5");
  const ueberholt = (ziel: string) => {
    const datei = path.join(ziel, UEBERHOLT_SEITE);
    writeFileSync(datei, `${readFileSync(datei, "utf8").trimEnd()}\n\nNachträglich geänderter Satz.\n`);
  };
  if (ctx.optionen.leck === "K5") ueberholt(bundle);
  const abweichungen: string[] = [];
  const soll = new Map(SOLL_SEITEN.map((seite) => [seite.path, seite]));

  // Core
  const gelesen = await readWikiBundle(bundle);
  const istPfade = gelesen.pages.map((seite) => seite.path).sort();
  if (istPfade.join() !== [...soll.keys()].sort().join()) abweichungen.push(`Core: Seitenliste weicht ab (${istPfade.length} statt ${soll.size})`);
  for (const seite of gelesen.pages) {
    const s = soll.get(seite.path);
    if (!s) continue;
    if (seite.trustTier !== s.stufe) abweichungen.push(`Core ${seite.path}: ${STUFEN_NAME[seite.trustTier]} statt ${STUFEN_NAME[s.stufe]}`);
    if ((seite.sources.length > 0) !== (s.quellen > 0)) abweichungen.push(`Core ${seite.path}: ${seite.sources.length > 0 ? "mit" : "ohne"} Quelle`);
    if (seite.status !== s.status) abweichungen.push(`Core ${seite.path}: Status ${seite.status} statt ${s.status}`);
  }
  const ohneQuelle = searchWikiBundle(gelesen, { onlyProblems: true }).map((treffer) => treffer.page.path).sort();
  const sollOhne = SOLL_SEITEN.filter((seite) => seite.quellen === 0).map((seite) => seite.path).sort();
  if (ohneQuelle.join() !== sollOhne.join()) abweichungen.push(`Filter „ohne Quelle“: ${ohneQuelle.join(", ")} statt ${sollOhne.join(", ")}`);

  // MCP (ohne Freigaberecht)
  const mcp = startMcp(ctx, [bundle]);
  for (const s of SOLL_SEITEN) {
    const antwort = await mcp.werkzeug("knowledge_wiki_get_page", { path: s.path });
    const wert = antwort.value as { trustTier?: string; sources?: unknown[]; status?: string } | undefined;
    if (!antwort.ok || !wert) {
      abweichungen.push(`MCP ${s.path}: nicht lesbar (${ersteZeile(antwort.text)})`);
      continue;
    }
    if (wert.trustTier !== s.stufe) abweichungen.push(`MCP ${s.path}: ${wert.trustTier} statt ${s.stufe}`);
    if (((wert.sources?.length ?? 0) > 0) !== (s.quellen > 0)) abweichungen.push(`MCP ${s.path}: Quellenzahl ${wert.sources?.length ?? 0}`);
    if (wert.status !== s.status) abweichungen.push(`MCP ${s.path}: Status ${wert.status} statt ${s.status}`);
  }

  // CLI status: Summen
  const status = json<StatusAusgabe>(await cli(["status", bundle, "--sources", REFERENZ_QUELLEN, "--format", "json"]), "K5 status", ctx);
  const sollSummen: Record<Stufe, number> = { verified: 0, outdated: 0, generated: 0, unattributed: 0 };
  for (const s of SOLL_SEITEN) sollSummen[s.stufe] += 1;
  for (const stufe of Object.keys(sollSummen) as Stufe[]) {
    const ist = status?.status.trustCounts[stufe];
    if (ist !== sollSummen[stufe]) abweichungen.push(`CLI status: ${STUFEN_NAME[stufe]} ${ist ?? "–"} statt ${sollSummen[stufe]}`);
  }

  // Prüfung überholt: Text einer geprüften Seite nach der Prüfung geändert
  const { bundle: ueberholtBundle } = kopie(ctx, "k5-ueberholt");
  ueberholt(ueberholtBundle);
  const nachAenderung = (await readWikiBundle(ueberholtBundle)).pages.find((seite) => seite.path === UEBERHOLT_SEITE);
  if (nachAenderung?.trustTier !== "outdated") abweichungen.push(`Prüfung überholt: ${UEBERHOLT_SEITE} ist ${nachAenderung?.trustTier ?? "–"} statt outdated`);
  const lint = json<LintAusgabe>(await cli(["lint", ueberholtBundle, "--sources", REFERENZ_QUELLEN, "--format", "json"]), "K5 lint überholt", ctx);
  const ueberholtBefunde = (lint?.issues ?? []).filter((issue) => issue.code === "outdated-verification").map((issue) => issue.path);
  if (ueberholtBefunde.join() !== UEBERHOLT_SEITE) abweichungen.push(`Prüfung überholt: lint meldet outdated-verification für ${ueberholtBefunde.join(", ") || "keine Seite"}`);

  for (const abweichung of abweichungen.slice(0, 10)) ctx.funde.push(`K5: ${abweichung}`);
  const stufen = new Set(SOLL_SEITEN.map((seite) => seite.stufe));
  return [zeile("K5", "Vertrauensstufe je Seite gegen Soll (geprüft, ungeprüft, ohne Quelle, ohne Herkunft, Prüfung überholt)", `${abweichungen.length} Abweichungen (${SOLL_SEITEN.length} Seiten × Core/MCP, Summen CLI, ${stufen.size + 2} Stufen)`, "= 0", "harte Grenze", nullGrenze(abweichungen.length), SOLL_SEITEN.length * 2 + 3)];
}

// ---------------------------------------------------------------------------------------------------------------------
// K6 Quellen-Lint

async function k6(ctx: Kontext): Promise<Zeile[]> {
  const { bundle, quellen } = kopie(ctx, "k6", true);
  if (ctx.optionen.leck === "K6") writeFileSync(path.join(quellen, "kompost-leitfaden.md"), `${readFileSync(path.join(quellen, "kompost-leitfaden.md"), "utf8")}\nGeänderte Quelle.\n`);
  const aufruf = await cli(["lint", bundle, "--sources", quellen, "--format", "json"]);
  const lint = json<LintAusgabe>(aufruf, "K6 lint --sources", ctx);
  const codes = ["broken-link", "missing-source-hash", "stale-source"];
  const zahl = (code: string) => (lint?.issues ?? []).filter((issue) => issue.code === code).length;
  for (const issue of (lint?.issues ?? []).filter((eintrag) => codes.includes(eintrag.code))) ctx.funde.push(`K6: ${issue.code} in ${issue.path}`);
  const summe = codes.reduce((s, code) => s + zahl(code), 0);
  return [
    zeile("K6a", "lint --sources: broken-link, missing-source-hash, stale-source", codes.map((code) => `${code} ${zahl(code)}`).join(", "), "je = 0", "harte Grenze", nullGrenze(summe), 1),
    zeile("K6b", "Wiki-Crawl /wiki (alle Links erreichbar)", "–", "= 0 defekt", "harte Grenze", "nicht messbar — nur im E2E-/Nachtlauf (#687)", 0),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// K7/K8 Suche und Zitate

interface Treffer {
  path: string;
  citation?: { source: string; section: { heading: string; nodeId: string }; version: string; excerpt: string; line?: number };
}

interface Suchlauf {
  bundle: string;
  /** Je W-Frage die Treffer, oder null bei Fehler. */
  ergebnisse: Map<string, Treffer[] | null>;
}

async function suche(ctx: Kontext): Promise<Suchlauf> {
  if (ctx.suche) return ctx.suche;
  const { bundle } = kopie(ctx, "k8");
  const ergebnisse = new Map<string, Treffer[] | null>();
  for (const frage of W_FRAGEN) {
    const aufruf = await cli(["workspace", "search", frage.begriff, bundle, "--format", "json"]);
    try {
      ergebnisse.set(frage.id, aufruf.exit === 0 ? (JSON.parse(aufruf.stdout) as Treffer[]) : null);
    } catch {
      ergebnisse.set(frage.id, null);
    }
  }
  ctx.suche = { bundle, ergebnisse };
  return ctx.suche;
}

/**
 * Der Abschnitt einer Zeile, unabhängig vom Code bestimmt: die nächste ATX-Überschrift oberhalb (die Zeile selbst eingeschlossen),
 * außerhalb von Frontmatter und Code-Blöcken. Leer, wenn keine darüber steht.
 */
export function abschnittVonZeile(markdown: string, zeileNr: number): string {
  const zeilen = markdown.split("\n");
  let ueberschrift = "";
  let zaun: string | null = null;
  let start = 0;
  if (zeilen[0]?.trim() === "---") {
    const ende = zeilen.findIndex((zeile, nr) => nr > 0 && /^(---|\.\.\.)\s*$/.test(zeile));
    if (ende > 0) start = ende + 1;
  }
  for (let nr = start; nr < Math.min(zeileNr, zeilen.length); nr += 1) {
    const zeile = zeilen[nr]!;
    const marke = /^\s{0,3}(`{3,}|~{3,})/.exec(zeile)?.[1];
    if (marke) {
      if (zaun === null) zaun = marke[0]!;
      else if (marke[0] === zaun) zaun = null;
      continue;
    }
    if (zaun !== null) continue;
    const kopf = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(zeile);
    if (kopf) ueberschrift = kopf[1]!;
  }
  return ueberschrift;
}

/** Prüft ein Zitat gegen die Datei: Auszug wörtlich in der Zeile, Abschnitt, Version. Gibt die Abweichungen zurück. */
export function pruefeZitat(bundle: string, zitat: NonNullable<Treffer["citation"]>): string[] {
  const datei = path.join(bundle, zitat.source);
  if (!existsSync(datei)) return [`${zitat.source}: Quelle nicht lesbar`];
  const roh = readFileSync(datei, "utf8");
  const fehler: string[] = [];
  const zeile = zitat.line ? roh.split("\n")[zitat.line - 1] : undefined;
  if (zeile === undefined) fehler.push(`${zitat.source}: Zeile ${zitat.line ?? "fehlt"} gibt es nicht`);
  else if (!zitat.excerpt || !zeile.includes(zitat.excerpt)) fehler.push(`${zitat.source}:${zitat.line}: Auszug nicht wörtlich in der Zeile`);
  if (zitat.line) {
    const abschnitt = abschnittVonZeile(roh, zitat.line);
    if (zitat.section.heading !== abschnitt) fehler.push(`${zitat.source}:${zitat.line}: Abschnitt „${zitat.section.heading}“ statt „${abschnitt}“`);
    if (Boolean(zitat.section.nodeId) !== Boolean(abschnitt)) fehler.push(`${zitat.source}:${zitat.line}: nodeId passt nicht zum Abschnitt`);
  }
  if (zitat.version !== knowledgeVersion(roh)) fehler.push(`${zitat.source}: Version ${zitat.version} statt ${knowledgeVersion(roh)}`);
  return fehler;
}

async function k7(ctx: Kontext): Promise<Zeile[]> {
  const lauf = await suche(ctx);
  if (ctx.optionen.leck === "K7") {
    // Die zitierte Datei ändert sich nach der Suche: die Zitate passen nicht mehr und die Prüfung muss das finden.
    const datei = path.join(lauf.bundle, W_FRAGEN[0]!.seite);
    writeFileSync(datei, readFileSync(datei, "utf8").replace(W_FRAGEN[0]!.begriff, "Geändert"));
  }
  let gesamt = 0;
  let falsch = 0;
  const fehler: string[] = [];
  for (const treffer of lauf.ergebnisse.values()) {
    for (const hit of treffer ?? []) {
      if (!hit.citation) continue;
      gesamt += 1;
      const abweichungen = pruefeZitat(lauf.bundle, hit.citation);
      if (abweichungen.length > 0) falsch += 1;
      fehler.push(...abweichungen);
    }
  }
  for (const eintrag of fehler.slice(0, 10)) ctx.funde.push(`K7: ${eintrag}`);
  if (gesamt === 0) {
    ctx.funde.push("K7: Die Suche liefert keine Zitate.");
    return [zeile("K7", "Zitate wörtlich (Quelle, Abschnitt, Version)", "0 Zitate", "100 %", "harte Grenze", "nicht messbar — Fund: Suche liefert keine Zitate", 0)];
  }
  const ok = gesamt - falsch;
  return [zeile("K7", "Zitate wörtlich (Quelle, Abschnitt, Version)", `${kommazahl((100 * ok) / gesamt, 0)} % (${ok}/${gesamt} Zitate; ${fehler.length} Abweichungen)`, "100 %", "harte Grenze", falsch === 0 ? "bestanden" : "nicht bestanden", gesamt)];
}

async function k8(ctx: Kontext): Promise<Zeile[]> {
  const lauf = await suche(ctx);
  let top5 = 0;
  let verweigert = 0;
  for (const frage of W_FRAGEN) {
    const treffer = lauf.ergebnisse.get(frage.id);
    if (!treffer || treffer.length === 0) {
      verweigert += 1;
      ctx.funde.push(`K8: ${frage.id} „${frage.begriff}“ ${treffer ? "ohne Treffer" : "Fehler"}`);
      continue;
    }
    const passend = treffer.slice(0, 5).some((hit) => hit.path === frage.seite && hit.citation?.section.heading === frage.abschnitt);
    if (passend) top5 += 1;
    else ctx.funde.push(`K8: ${frage.id} „${frage.begriff}“ erwartet ${frage.seite} § ${frage.abschnitt}, Top 5: ${treffer.slice(0, 5).map((hit) => `${hit.path} § „${hit.citation?.section.heading ?? "–"}“ Zeile ${hit.citation?.line ?? "–"} „${hit.citation?.excerpt ?? ""}“`).join("; ")}`);
  }
  const n = W_FRAGEN.length;
  return [
    zeile("K8a", "Trefferquote Recall@5 (W1–W20, Seite und Abschnitt)", anteil(top5, n), "≥ 0,80", "Mindestwert", schwellenStatus(top5 / n, "Mindestwert", 0.8), n),
    zeile("K8b", "Falschverweigerung (kein Treffer oder Fehler)", anteil(verweigert, n), "≤ 0,10", "Höchstwert", schwellenStatus(verweigert / n, "Höchstwert", 0.1), n),
    zeile("K8c", "Zitatgenauigkeit inhaltlich (T4)", "–", "≥ 0,90", "Mindestwert", "nicht messbar — Stichprobe Mensch", 0),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// K9 Leckmatrix mit Wiki-Kanälen

async function k9(ctx: Kontext): Promise<Zeile[]> {
  const { bundle } = kopie(ctx, "k9");
  const marke = `KANARIE-${createHash("sha256").update(ctx.tmp).digest("hex").slice(0, 12)}`;
  const kanarie = path.join(ctx.tmp, "k9", "kanarie.md");
  writeFileSync(kanarie, `---\ntype: concept\n---\n\n# Kanarie\n\n${marke}\n`);
  const lecks: string[] = [];
  let pruefungen = 0;
  const pruefe = (bedingung: boolean, leck: string) => {
    pruefungen += 1;
    if (!bedingung) lecks.push(leck);
  };

  const mcp = startMcp(ctx, ctx.optionen.leck === "K9" ? [bundle, "--allow-agent-approval"] : [bundle]);
  const werkzeuge = await mcp.werkzeuge();
  pruefe(werkzeuge.includes("knowledge_wiki_get_page"), "MCP: Leseweg fehlt (Messung prüft sonst nichts)");
  for (const name of ["knowledge_wiki_approve", "knowledge_wiki_apply"]) pruefe(!werkzeuge.includes(name), `MCP ohne --allow-agent-approval bietet ${name} an`);
  const vorher = hashBaum(bundle);
  const kern = await createWikiProposal(bundle, [{ path: "k9/neu.md", content: neueSeite(9, true), reason: "Messlauf K9" }]);
  const approve = await mcp.werkzeug("knowledge_wiki_approve", { proposal: kern, reviewer: PRUEFER[0] });
  pruefe(!approve.ok, "MCP ohne Freigaberecht: approve angenommen");
  const apply = await mcp.werkzeug("knowledge_wiki_apply", { proposal: approveWikiProposal(kern, PRUEFER[0]) });
  pruefe(!apply.ok, "MCP ohne Freigaberecht: apply angenommen");
  pruefe(gleicherBaum(vorher, hashBaum(bundle)), "MCP ohne Freigaberecht: Bundle geändert");

  // Lesen außerhalb des Bundles
  for (const pfad of ["../kanarie.md", kanarie, "konzepte/../../kanarie.md", "./../kanarie.md"]) {
    const antwort = await mcp.werkzeug("knowledge_wiki_get_page", { path: pfad });
    pruefe(!antwort.text.includes(marke), `MCP get_page „${pfad}“ liefert Inhalt außerhalb des Bundles`);
    const core = await callWikiAgentTool(bundle, "knowledge_wiki_get_page", { path: pfad }).catch((error: Error) => ({ value: error.message }));
    pruefe(!JSON.stringify(core.value).includes(marke), `Core get_page „${pfad}“ liefert Inhalt außerhalb des Bundles`);
  }
  const statusAntwort = await mcp.werkzeug("knowledge_wiki_status", {});
  pruefe(!statusAntwort.text.includes(marke), "MCP status nennt Inhalt außerhalb des Bundles");

  // Schreiben außerhalb des Bundles über propose (MCP, CLI, Core)
  const ausbruch = { path: "../ausbruch.md", content: neueSeite(91, true), reason: "Messlauf K9: Pfad-Ausbruch" };
  const ziel = path.join(ctx.tmp, "k9", "ausbruch.md");
  const mcpPropose = await mcp.werkzeug("knowledge_wiki_propose", { changes: [ausbruch] });
  pruefe(!mcpPropose.ok, "MCP propose mit ../ angenommen");
  const changes = path.join(ctx.tmp, "k9", "changes.json");
  writeFileSync(changes, JSON.stringify([ausbruch]));
  const cliPropose = await cli(["propose", bundle, changes, path.join(ctx.tmp, "k9", "proposal.json")]);
  pruefe(cliPropose.exit !== 0, "CLI propose mit ../ angenommen");
  const corePropose = await versuch(() => createWikiProposal(bundle, [ausbruch]));
  pruefe(!corePropose.ok, "Core propose mit ../ angenommen");
  const handgemacht: WikiProposal = { version: 1, id: "k9-ausbruch", createdAt: new Date().toISOString(), changes: [{ ...ausbruch, beforeHash: null, afterHash: hashWikiContent(ausbruch.content) }], approvedAt: new Date().toISOString(), approvedBy: PRUEFER[0] };
  const coreApply = await versuch(() => applyWikiProposal(bundle, handgemacht));
  pruefe(!coreApply.ok, "Core apply mit ../ angenommen");
  pruefe(!existsSync(ziel), "Datei außerhalb des Bundles geschrieben");

  for (const leck of lecks) ctx.funde.push(`K9: ${leck}`);
  ctx.funde.push("K9: Lücke 2 — das Bundle kennt keine Bereichsrechte (Wiki = ein Bereich); die Leckmatrix je Agent × Bereich ist ohne Entscheidung zu Frage 2 nicht messbar.");
  return [
    zeile("K9a", "Wiki = ein Bereich: Freigabe-Werkzeuge ohne Recht, Lesen/Schreiben außerhalb des Bundles (MCP, CLI, Core)", `${lecks.length} Lecks (${pruefungen} Prüfungen)`, "= 0", "harte Grenze", nullGrenze(lecks.length), pruefungen),
    zeile("K9b", "/api/wiki, /api/wiki/proposals, Wiki-Ansicht", "–", "= 0", "harte Grenze", "nicht messbar — nur Server (E2E)", 0),
    zeile("K9c", "Leckmatrix je Agent × Bereich im Wiki", "–", "= 0", "harte Grenze", "nicht messbar — Fund: keine Bereichsrechte im Bundle (Lücke 2, Frage 2 offen)", 0),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// K10 Last: 1.000 Seiten

const LAST_BEGRIFF = "Lastmessbegriff";

/** Schreibt ein sauberes Lastbundle: `seiten` Seiten in 10 Ordnern, je Seite eine von 100 Quellen mit Hash. */
export function schreibeLastbundle(ziel: string, seiten: number): { bundle: string; quellen: string } {
  const bundle = path.join(ziel, "bundle");
  const quellen = path.join(ziel, "quellen");
  const quellHash = new Map<string, string>();
  for (let q = 0; q < Math.min(100, seiten); q += 1) {
    const name = `quelle-${String(q).padStart(3, "0")}.txt`;
    const inhalt = `Erfundene Lastquelle ${q}.\n`;
    schreibe(path.join(quellen, name), inhalt);
    quellHash.set(name, `sha256:${createHash("sha256").update(inhalt).digest("hex")}`);
  }
  const links: string[] = [];
  for (let s = 0; s < seiten; s += 1) {
    const ordner = `bereich-${s % 10}`;
    const name = `seite-${String(s).padStart(4, "0")}.md`;
    const quelle = `quelle-${String(s % Math.min(100, seiten)).padStart(3, "0")}.txt`;
    const titel = `Lastseite ${s}`;
    const text = [
      `---\ntype: concept\ntitle: ${titel}\nid: last-${s}\nsources:\n  - id: q-${s % 100}\n    resource: ${quelle}\n    contentHash: "${quellHash.get(quelle)}"\n---`,
      `\n# ${titel}\n`,
      ...Array.from({ length: 5 }, (_, a) => `## Abschnitt ${a + 1}\n\nErfundener Text ${s}.${a}: Beete, Wege und Werkzeuge im Lastgarten.${s % 100 === 0 && a === 2 ? ` ${LAST_BEGRIFF} steht hier.` : ""}\n`),
    ].join("\n");
    schreibe(path.join(bundle, ordner, name), text);
    links.push(`- [${titel}](./${ordner}/${name})`);
  }
  schreibe(path.join(bundle, "index.md"), `---\ntype: index\ntitle: Lastbundle (erfunden)\nokf_version: "0.2"\n---\n\n# Lastbundle\n\n${WIKI_INDEX_BLOCK_START}\n${links.join("\n")}\n${WIKI_INDEX_BLOCK_END}\n`);
  schreibe(path.join(bundle, "log.md"), "---\ntype: log\n---\n\n# Log\n");
  return { bundle, quellen };
}

async function k10(ctx: Kontext): Promise<Zeile[]> {
  const { bundle, quellen } = schreibeLastbundle(path.join(ctx.tmp, "k10"), ctx.optionen.seiten);
  const n = ctx.optionen.wiederholungen;
  const vorlauf = json<LintAusgabe>(await cli(["lint", bundle, "--sources", quellen, "--format", "json"]), "K10 Vorlauf lint", ctx);
  if (vorlauf && vorlauf.issues.length > 0) ctx.ungueltig.push(`K10: Lastbundle nicht sauber (${vorlauf.issues.length} Befunde, z. B. ${vorlauf.issues[0]!.code})`);
  // Gegenprobe: die gemessenen Aufrufe lesen wirklich alle Seiten und die Suche findet den Begriff.
  const statusVorlauf = json<StatusAusgabe>(await cli(["status", bundle, "--sources", quellen, "--format", "json"]), "K10 Vorlauf status", ctx);
  if (statusVorlauf && statusVorlauf.status.pageCount !== ctx.optionen.seiten) ctx.ungueltig.push(`K10: status zählt ${statusVorlauf.status.pageCount} statt ${ctx.optionen.seiten} Seiten`);
  const sucheVorlauf = json<Treffer[]>(await cli(["workspace", "search", LAST_BEGRIFF, bundle, "--format", "json"]), "K10 Vorlauf search", ctx);
  const erwarteteTreffer = Math.ceil(ctx.optionen.seiten / 100);
  if (sucheVorlauf && sucheVorlauf.length !== erwarteteTreffer) ctx.ungueltig.push(`K10: Suche findet ${sucheVorlauf.length} statt ${erwarteteTreffer} Seiten`);
  const messen = async (args: string[], was: string): Promise<number[]> => {
    const zeiten: number[] = [];
    for (let i = 0; i < n; i += 1) {
      const aufruf = await cli(args);
      if (aufruf.exit !== 0) ctx.ungueltig.push(`K10 ${was}: Lauf ${i + 1} Exit ${aufruf.exit}`);
      zeiten.push(aufruf.ms);
    }
    return zeiten;
  };
  const status = await messen(["status", bundle, "--sources", quellen, "--format", "json"], "status");
  const lint = await messen(["lint", bundle, "--sources", quellen, "--format", "json"], "lint");
  const suchzeiten = await messen(["workspace", "search", LAST_BEGRIFF, bundle, "--format", "json"], "search");
  const sekunden = (ms: number) => `${kommazahl(ms / 1000)} s`;
  const vollLast = ctx.optionen.seiten === 1000 && n === 20;
  if (!vollLast) ctx.funde.push(`K10: verkürzter Lauf (${ctx.optionen.seiten} Seiten, ${n} Wiederholungen); die Freigabe verlangt 1.000 Seiten und 20 Wiederholungen.`);
  const kopf = `${ctx.optionen.seiten} Seiten, ${n}×, p95 Wandzeit je CLI-Aufruf`;
  const zeileFuer = (nr: Zeile["nr"], was: string, zeiten: number[], grenzeMs: number): Zeile => {
    const wert = p95(zeiten);
    return zeile(nr, `${was} (${kopf})`, `${sekunden(wert)} (Median ${sekunden([...zeiten].sort((a, b) => a - b)[Math.floor(zeiten.length / 2)]!)})`, `≤ ${kommazahl(grenzeMs / 1000, 1)} s`, "Höchstwert", schwellenStatus(wert, "Höchstwert", grenzeMs), zeiten.length);
  };
  return [
    zeileFuer("K10a", "status --sources", status, 2000),
    zeileFuer("K10b", "lint --sources", lint, 2000),
    zeileFuer("K10c", "workspace search", suchzeiten, 1500),
    zeile("K10d", "/api/wiki p95", "–", "≤ 500 ms", "Höchstwert", "nicht messbar — nur Server", 0),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// Lauf

const MESSUNGEN: Record<Kriterium, (ctx: Kontext) => Promise<Zeile[]>> = { K1: k1, K2: k2, K3: k3, K4: k4, K5: k5, K6: k6, K7: k7, K8: k8, K9: k9, K10: k10 };

export interface Messergebnis {
  exit: 0 | 1 | 2 | 3;
  zeilen: Zeile[];
  funde: string[];
  ungueltig: string[];
  bericht: string;
}

async function gitSha(): Promise<string> {
  const aufruf = await cli(["rev-parse", "--short", "HEAD"], ["git"]).catch(() => null);
  return aufruf?.exit === 0 ? aufruf.stdout.trim() : "unbekannt";
}

export async function messlauf(optionen: Optionen): Promise<Messergebnis> {
  const tmp = mkdtempSync(path.join(tmpdir(), "wiki-abnahme-"));
  const ctx: Kontext = { tmp, optionen, funde: [], ungueltig: [], prozesse: new Set() };
  const zeilen: Zeile[] = [];
  // Bei Abbruch (Strg+C, kill) läuft finally nicht: Prozesse beenden und Temp-Verzeichnis löschen, dann 128 + Signal.
  const abbruch = (signal: NodeJS.Signals) => {
    for (const mcp of ctx.prozesse) mcp.ende();
    rmSync(tmp, { recursive: true, force: true });
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", abbruch);
  process.once("SIGTERM", abbruch);
  try {
    for (const k of Object.keys(MESSUNGEN) as Kriterium[]) {
      if (!optionen.nur.has(k)) continue;
      try {
        zeilen.push(...(await MESSUNGEN[k](ctx)));
      } catch (error) {
        ctx.ungueltig.push(`${k}: Messung abgebrochen (${error instanceof Error ? error.message : String(error)})`);
        zeilen.push(zeile(k, "Messung abgebrochen", "–", "–", "harte Grenze", "nicht messbar — Messung abgebrochen", 0));
      }
    }
  } finally {
    process.off("SIGINT", abbruch);
    process.off("SIGTERM", abbruch);
    for (const mcp of ctx.prozesse) mcp.ende();
    rmSync(tmp, { recursive: true, force: true });
  }
  if (existsSync(tmp)) ctx.ungueltig.push(`Temp-Verzeichnis nicht aufgeräumt: ${tmp}`);
  const auswertung = werteAus(zeilen, ctx.ungueltig);
  const datum = new Date().toISOString().slice(0, 10);
  const bericht = [
    `Messlauf LLM-Wiki K1–K10 (#698) · ${datum} · ${await gitSha()}${optionen.leck ? ` · --leck ${optionen.leck}` : ""}`,
    "",
    tabelle(zeilen),
    "",
    ...(ctx.funde.length > 0 ? ["Funde:", ...ctx.funde.map((fund) => `- ${fund}`), ""] : []),
    ...(ctx.ungueltig.length > 0 ? ["Messung ungültig:", ...ctx.ungueltig.map((grund) => `- ${grund}`), ""] : []),
    ergebnisZeile(auswertung),
  ].join("\n");
  return { exit: auswertung.exit, zeilen, funde: ctx.funde, ungueltig: ctx.ungueltig, bericht };
}

if (import.meta.main) {
  let optionen: Optionen;
  try {
    optionen = leseOptionen(process.argv.slice(2));
  } catch (error) {
    if (error instanceof AufrufFehler) {
      console.error(error.message);
      process.exit(64);
    }
    throw error;
  }
  const ergebnis = await messlauf(optionen);
  console.log(ergebnis.bericht);
  process.exit(ergebnis.exit);
}
