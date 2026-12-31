/**
 * `bloommd-wiki` — local Markdown and Wiki workflow.
 *
 * Everything BloomMD knows about a workspace was previously reachable only by opening the app and
 * clicking. That means it could not run in CI, could not be scripted, and could not help anyone who
 * had not already adopted the product. These commands read a plain folder, report, and change
 * nothing — which is only possible because BloomMD writes ordinary files in the first place.
 *
 *   bloommd-wiki workspace lint ./docs
 *   bloommd-wiki workspace check ./vault
 *   bloommd-wiki status ./wiki
 */

import { randomUUID } from "node:crypto";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { backlinksFor, buildWorkspaceIndex, lintWorkspace, searchWorkspace, type LintResult } from "@bloommd/core";
import {
  appendWikiLog,
  applyWikiProposal,
  approveWikiProposal,
  checkWikiReviewer,
  readWikiReviewers,
  createWikiProposal,
  getWikiStatus,
  initWikiBundle,
  lintWikiBundle,
  readWikiBundleLenient,
  regenerateWikiIndex,
  renderWikiDiff,
  type WikiChange,
  type WikiProposal,
  type WikiSourceHashes,
} from "@bloommd/core/wiki";
import { WIKI_AGENT_TOOLS, callWikiAgentTool } from "@bloommd/core/wiki-agent";
import { createWikiSourceCache, readLiveWikiSources, refreshWikiSources, serializeWikiSourceHashes, wikiSourceCheckOf, type WikiLiveSources, type WikiSourceRefreshEntry, type WikiSourceRefreshResult } from "@bloommd/core/wiki-sources";
import { exportWikiBundle } from "@bloommd/core/wiki-export";
import { readWorkspace } from "./workspace";
import { staleMarkText } from "./stale-mark";
import { AGENT_KEY_ENV, isBoundToPerson, ON_BEHALF_ENV, ownerViewRefusal, vaultReadBoundary } from "./vault-agents";
import { wikiAgentRights } from "./wiki-rights";
import { formatFindings, formatGithub, formatIndex, formatJson, indexReport, plural } from "./report";
import { forwardToRunningDesktop } from "./desktop-handoff";
import { AGENT_USAGE, AgentUsageError, runAgentCli } from "./agent-cli";
import { isLearningCommand } from "./agent-learnings";
import { runMcpServer } from "./mcp";
import { runWikiWatch } from "./watch";
import packageJson from "../package.json";

/** The version of this package, so `--version` and the help cannot fall behind a release. */
export const WIKI_VERSION: string = packageJson.version;

export const WIKI_USAGE = `bloommd-wiki ${WIKI_VERSION} — lokaler Markdown- und Wiki-Workflow

Befehle:
  init <pfad> [titel]                         Wiki-Bundle anlegen
  index <pfad>                                Wiki-Index aktualisieren
  export <pfad> <zielordner> [--overwrite]    Statischer Export (index.html + wiki.json, offline lesbar);
                                              --overwrite ersetzt einen früheren Export im Zielordner
  status <pfad> [source-hashes.json] [--sources <ordner>]
                                              Wiki-Status und Vertrauensstufen prüfen; mit --sources werden
                                              die Quell-Hashes live aus dem Ordner berechnet
  lint <pfad> [source-hashes.json] [--sources <ordner>]
                                              Wiki-Bundle prüfen (ebenso live mit --sources)
  watch <pfad> --sources <ordner> [--state <datei>] [--once]
                                              Quellordner beobachten und je Änderung melden, welche
                                              Seiten betroffen sind; --state merkt den Stand über Neustarts,
                                              --once macht einen Durchlauf und endet
  sources refresh <pfad> --sources <ordner> [--write] [--hashes-out <datei>]
                                              contentHash der zitierten Quellen aus dem Ordner anlegen und
                                              auffrischen. Ohne --write nur Vorschau (hinzugefügt, geändert,
                                              übersprungen), es wird nichts geschrieben; mit --write setzt
                                              der Befehl nur contentHash im Frontmatter. --hashes-out schreibt
                                              die aktuellen Hashes aller zitierten Quellen als
                                              source-hashes.json (für status/lint ohne --sources)
  log <pfad> <nachricht> [autor]              Wiki-Log ergänzen
  propose <pfad> <changes.json> <proposal.json>
                                              Jede vorgeschlagene Seite braucht mindestens eine Quelle
                                              (sources:, bei Learnings source:); sonst Fehler mit Seitenpfad,
                                              Exit ≠ 0 und keine proposal.json. Angegebene sourceIds müssen
                                              zu einer Quelle der Seite passen
  approve <proposal.json> <reviewer> [--wiki <pfad>]
                                              Freigabe in die Proposal-Datei schreiben. Wer freigeben darf,
                                              steht in index.md des Bundles (reviewers: [name, …]); apply
                                              prüft das verbindlich, approve mit --wiki schon vorab. Ohne
                                              Liste oder ohne --wiki wird der Name nicht geprüft
  apply <pfad> <proposal.json>
                                              prüft die Quellenpflicht erneut und schreibt bei einem Fehler nichts
  mcp <pfad> [--sources <ordner>] [--allow-agent-approval]
                                              MCP-Transport für lokale Agent-Clients; mit --sources rechnet
                                              knowledge_wiki_status live (der Ordner kommt nur von hier)
  workspace open <pfad>                       Datei oder Ordner in BloomMD Desktop öffnen
  workspace lint <pfad> [--team-bereich <ordner>]
                                              Markdown-Verweise prüfen und owner/review_by der Wissens-Maps
                                              (Wissens-Map = type: learning oder mit status, stale_after,
                                              review_by, owner oder verified). --team-bereich (wiederholbar;
                                              Ordner relativ zu <pfad>): dort ist ein fehlender oder
                                              ungültiger owner/review_by ein Fehler, sonst nur ein Hinweis
  workspace check <pfad>                      Roundtrip prüfen
  workspace search <text> <pfad> [--in <ordner>] [--include-stale]
                                              Markdown-Dateien durchsuchen; je Treffer ein Zitat (Quelle:Zeile,
                                              Abschnitt, Version, wörtlicher Auszug), nur aus lesbaren Dateien.
                                              Abgelaufene (stale_after/review_by) und als veraltet/ersetzt/
                                              verworfen markierte Dateien bleiben draußen; mit --include-stale
                                              kommen sie gekennzeichnet mit (Marke hinter dem Titel und im Zitat)
  workspace backlinks <datei> <pfad>          Rückverweise anzeigen
  workspace index <pfad>                      Index: Rückverweise je Datei und Überschrift; defekte Links,
                                              veraltete Ziele, doppelte Knoten-IDs

${AGENT_USAGE}

Optionen:
  --format <text|json|github>   Ausgabeform (Standard: text; watch: text oder json, eine Zeile je Änderung)
  --orphans                     Seiten ohne jede Verbindung mitmelden (nur lint)
  --team-bereich <ordner>       Team-Bereich für owner/review_by (workspace lint/check; wiederholbar,
                                Standard: keiner → nur Hinweise, Exit 0)
  --strict                      Auch Warnungen führen zu Exit-Code 1
  --quiet                       Nur die Zusammenfassung
  --in <ordner>                 Suche auf einen Unterordner begrenzen (nur search)
  --include-stale               Auch abgelaufene und veraltete/ersetzte/verworfene Dateien finden, gekennzeichnet (nur search)
  -h, --help                    Diese Hilfe
  -v, --version                 Version

Exit-Codes:
  0  nichts gefunden
  1  Fehler gefunden (mit --strict auch Warnungen)
  2  Aufruf oder Pfad ungültig

Beispiele:
  bloommd-wiki lint ./wiki --format github --strict
  bloommd-wiki workspace lint ./docs --format github --strict
  bloommd-wiki mcp ./wiki`;

interface Options {
  format: "text" | "json" | "github";
  orphans: boolean;
  strict: boolean;
  quiet: boolean;
  overwrite?: boolean;
  folder?: string;
  includeStale?: boolean;
  sources?: string;
  state?: string;
  once?: boolean;
  allowAgentApproval?: boolean;
  wiki?: string;
  write?: boolean;
  hashesOut?: string;
  teamBereich?: string[];
}

interface Parsed {
  command: string[];
  path: string | null;
  options: Options;
}

export class WikiUsageError extends Error {}

function parseArguments(argv: string[]): Parsed {
  const command: string[] = [];
  let path: string | null = null;
  const options: Options = { format: "text", orphans: false, strict: false, quiet: false, teamBereich: [] };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;

    if (argument === "--format") {
      const value = argv[++index];
      if (value !== "text" && value !== "json" && value !== "github") {
        throw new WikiUsageError(`Unbekanntes Format: ${value ?? "(fehlt)"}`);
      }
      options.format = value;
      continue;
    }
    if (argument === "--in") {
      const value = argv[++index];
      if (!value) throw new WikiUsageError("--in braucht einen Ordner.");
      options.folder = value;
      continue;
    }
    if (argument === "--team-bereich") {
      const value = argv[++index];
      if (!value || value.startsWith("-")) throw new WikiUsageError("--team-bereich braucht einen Ordner.");
      options.teamBereich?.push(value);
      continue;
    }
    if (argument === "--include-stale") { options.includeStale = true; continue; }
    if (argument === "--orphans") { options.orphans = true; continue; }
    if (argument === "--strict") { options.strict = true; continue; }
    if (argument === "--quiet") { options.quiet = true; continue; }
    if (argument.startsWith("-")) throw new WikiUsageError(`Unbekannte Option: ${argument}`);

    // The first non-flag words are the command; the last one is the path. `search` and `backlinks`
    // take one argument of their own before it.
    const takesArgument = command[0] === "search" || command[0] === "backlinks";
    if (
      command.length === 0
      || (command[0] === "wiki" && command.length === 1)
      || (takesArgument && command.length === 1)
    ) {
      command.push(argument);
    } else if (path === null) path = argument;
    else throw new WikiUsageError(`Zu viele Pfade: ${argument}`);
  }

  return { command, path, options };
}

function exitCodeFor(result: { summary: { errors: number; warnings: number } }, strict: boolean): number {
  if (result.summary.errors > 0) return 1;
  if (strict && result.summary.warnings > 0) return 1;
  return 0;
}

function print(result: LintResult, options: Options): void {
  if (options.format === "json") {
    console.log(formatJson(result));
    return;
  }
  if (options.format === "github") {
    const annotations = formatGithub(result);
    if (annotations) console.log(annotations);
    const { errors, warnings, filesChecked } = result.summary;
    console.log(
      [plural(filesChecked, "Datei", "Dateien"), plural(errors, "Fehler", "Fehler"), plural(warnings, "Warnung", "Warnungen")].join(" · "),
    );
    return;
  }
  if (options.quiet) {
    const { errors, warnings, infos, filesChecked } = result.summary;
    console.log(
      [
        plural(filesChecked, "Datei", "Dateien"),
        plural(errors, "Fehler", "Fehler"),
        plural(warnings, "Warnung", "Warnungen"),
        plural(infos, "Hinweis", "Hinweise"),
      ].join(" · "),
    );
    return;
  }
  console.log(formatFindings(result));
}

function desktopOpenUrl(targetPath: string): string {
  return `bloommd://open?path=${encodeURIComponent(targetPath)}`;
}

async function runOpen(path: string): Promise<number> {
  const targetPath = resolve(path);
  const info = await stat(targetPath).catch(() => {
    throw new WikiUsageError(`Pfad existiert nicht: ${path}`);
  });
  if (!info.isDirectory() && ![".md", ".markdown"].includes(extname(targetPath).toLowerCase())) {
    throw new WikiUsageError("BloomMD kann nur Markdown-Dateien oder Ordner öffnen.");
  }

  const url = desktopOpenUrl(targetPath);
  if (process.env.BLOOMMD_OPEN_DRY_RUN === "1") {
    const app = process.platform === "darwin" ? process.env.BLOOMMD_OPEN_APP : undefined;
    console.log(JSON.stringify({ ok: true, command: "open", target: targetPath, url, app }, null, 2));
    return 0;
  }

  if (await forwardToRunningDesktop(targetPath)) {
    console.log(`BloomMD Desktop öffnet ${targetPath}`);
    return 0;
  }

  const command = process.platform === "darwin"
    ? process.env.BLOOMMD_OPEN_APP
      ? ["open", "-a", process.env.BLOOMMD_OPEN_APP, url]
      : ["open", url]
    : process.platform === "win32"
      ? ["cmd", "/c", "start", "", url]
      : ["xdg-open", url];

  const proc = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    const detail = stderr.trim() || stdout.trim() || `Exit-Code ${code}`;
    throw new Error(`BloomMD Desktop konnte nicht geöffnet werden: ${detail}`);
  }
  console.log(`BloomMD Desktop öffnet ${targetPath}`);
  return 0;
}

async function runLint(path: string, options: Options, withRoundtrip: boolean): Promise<number> {
  const workspace = await readWorkspace(path);
  const result = lintWorkspace(workspace.files, {
    reportOrphans: options.orphans,
    checkRoundtrip: withRoundtrip,
    resources: workspace.pdfFiles,
    teamBereich: options.teamBereich ?? [],
  });

  for (const failure of workspace.unreadable) {
    // An unreadable file is a real problem, not something to skip quietly.
    result.findings.push({
      code: "roundtrip-unsafe",
      severity: "error",
      path: failure.path,
      line: null,
      message: "Datei konnte nicht gelesen werden.",
      detail: failure.reason,
    });
    result.summary.errors += 1;
  }

  print(result, options);
  return exitCodeFor(result, options.strict);
}

async function runSearch(text: string, path: string, options: Options): Promise<number> {
  const workspace = await readWorkspace(path);
  // With BLOOMMD_AGENT_KEY the search keeps to what that agent may read (as `agent mcp --vault`); without a key it is the person's search.
  const readBoundary = await vaultReadBoundary(workspace.root, process.env[AGENT_KEY_ENV], workspace.files.map((file) => file.path), "CLI search");
  const hits = searchWorkspace(workspace.files, { text, folder: options.folder, includeStale: options.includeStale === true, readBoundary });

  if (options.format === "json") {
    console.log(JSON.stringify(hits, null, 2));
  } else {
    for (const hit of hits) {
      const where = hit.line === null ? hit.path : `${hit.path}:${hit.line}`;
      console.log(`${where}  ${hit.title}${staleMarkText(hit)}`);
      if (hit.excerpt && !options.quiet) console.log(`    ${hit.excerpt}`);
      if (hit.citation && !options.quiet) {
        const { source, section, version, excerpt, line } = hit.citation;
        const where = section.heading ? `${section.heading} (${section.nodeId})` : "(vor der ersten Überschrift)";
        console.log(`    Zitat: ${line === undefined ? source : `${source}:${line}`} · ${where} · Version ${version} · „${excerpt}“${staleMarkText(hit.citation.stale)}`);
      }
    }
    console.log("");
    console.log(plural(hits.length, "Treffer", "Treffer"));
  }
  // Finding nothing is a valid answer to a question, not a failure.
  return 0;
}

async function runIndex(path: string, options: Options): Promise<number> {
  const workspace = await readWorkspace(path);
  const index = buildWorkspaceIndex(workspace.files, { resources: workspace.pdfFiles });

  for (const failure of workspace.unreadable) {
    // The index never reads files, so a file the reader could not load is reported here.
    index.findings.push({
      code: "unreadable-file",
      severity: "error",
      path: failure.path,
      line: null,
      message: "Datei konnte nicht gelesen werden.",
      detail: failure.reason,
    });
    index.summary.errors += 1;
  }

  if (options.format === "json") {
    console.log(formatJson(index));
  } else if (options.format === "github") {
    const annotations = formatGithub(indexReport(index));
    if (annotations) console.log(annotations);
    const { errors, warnings, documents } = index.summary;
    console.log([plural(documents, "Datei", "Dateien"), plural(errors, "Fehler", "Fehler"), plural(warnings, "Warnung", "Warnungen")].join(" · "));
  } else {
    console.log(formatIndex(index, { quiet: options.quiet }));
  }
  return exitCodeFor(index, options.strict);
}

async function runBacklinks(file: string, path: string, options: Options): Promise<number> {
  const workspace = await readWorkspace(path);
  const entries = backlinksFor(workspace.files, file);

  if (options.format === "json") {
    console.log(JSON.stringify(entries, null, 2));
  } else {
    for (const entry of entries) console.log(`${entry.path}:${entry.line}  ${entry.raw}  (${entry.title})`);
    console.log("");
    console.log(plural(entries.length, "Verweis", "Verweise"));
  }
  return 0;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

async function sourceHashes(path?: string): Promise<WikiSourceHashes> {
  return path ? readJson<WikiSourceHashes>(path) : {};
}

function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function requireDirectory(path: string, label: string): Promise<string> {
  const info = await stat(path).catch(() => null);
  if (!info?.isDirectory()) throw new WikiUsageError(`${label} existiert nicht oder ist kein Ordner: ${path}`);
  return resolve(path);
}

/**
 * Hashes for `status` and `lint`: the JSON file as before, and with `--sources` the live ones from
 * the folder on top. Without either, nothing is computed and nothing changes from today.
 */
async function sourceInputs(root: string, jsonPath: string | undefined, sourcesDir: string | undefined): Promise<{ hashes: WikiSourceHashes; live: WikiLiveSources | null }> {
  const fromFile = await sourceHashes(jsonPath);
  if (!sourcesDir) return { hashes: fromFile, live: null };
  const dir = await requireDirectory(sourcesDir, "Quellordner");
  const live = await readLiveWikiSources(dir, (await readWikiBundleLenient(root)).pages);
  return { hashes: { ...fromFile, ...live.sourceHashes }, live };
}

/** `lint` advice for a bundle whose approvals are not checked against a reviewer list. */
async function reviewerListHint(root: string): Promise<string | null> {
  try {
    if ((await readWikiReviewers(root)) !== null) return null;
    return "index.md hat keine Prüferliste (reviewers), approve und apply nehmen jeden Namen an. Anlegen: `reviewers: [name]` in den Kopf (Frontmatter) von index.md eintragen.";
  } catch {
    return "`reviewers` in index.md ist nicht lesbar; erlaubt ist ein Name oder eine Liste von Namen.";
  }
}

function requiredArgument(args: string[], index: number, label: string): string {
  const value = args[index];
  if (!value) throw new WikiUsageError(`Fehlt: ${label}.`);
  return value;
}

function wikiOptions(args: string[]): { positional: string[]; options: Options } {
  const positional: string[] = [];
  const options: Options = { format: "text", orphans: false, strict: false, quiet: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--format") {
      const value = args[++index];
      if (value !== "text" && value !== "json" && value !== "github") {
        throw new WikiUsageError(`Unbekanntes Format: ${value ?? "(fehlt)"}`);
      }
      options.format = value;
      continue;
    }
    if (argument === "--strict") { options.strict = true; continue; }
    if (argument === "--quiet") { options.quiet = true; continue; }
    if (argument === "--overwrite") { options.overwrite = true; continue; }
    if (argument === "--once") { options.once = true; continue; }
    if (argument === "--allow-agent-approval") { options.allowAgentApproval = true; continue; }
    if (argument === "--write") { options.write = true; continue; }
    if (argument === "--hashes-out") {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new WikiUsageError("--hashes-out braucht eine Datei.");
      options.hashesOut = value;
      continue;
    }
    if (argument === "--sources" || argument === "--state" || argument === "--wiki") {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new WikiUsageError(`${argument} braucht ${argument === "--state" ? "eine Datei" : "einen Ordner"}.`);
      options[argument === "--sources" ? "sources" : argument === "--state" ? "state" : "wiki"] = value;
      continue;
    }
    if (argument.startsWith("-")) throw new WikiUsageError(`Unbekannte Option: ${argument}`);
    positional.push(argument);
  }
  return { positional, options };
}

const REFRESH_LABEL: Record<WikiSourceRefreshEntry["action"], string> = { added: "hinzugefügt", changed: "geändert", skipped: "übersprungen" };

function formatRefreshEntry(entry: WikiSourceRefreshEntry, written: boolean): string {
  const name = entry.source === entry.resource ? entry.resource : `${entry.source} (${entry.resource})`;
  const detail = entry.action === "added"
    ? entry.newHash
    : entry.action === "changed"
      ? `${entry.oldHash} → ${entry.newHash}`
      : entry.reason;
  return `${REFRESH_LABEL[entry.action].padEnd(13)} ${entry.page} · ${name}: ${detail}${written && entry.action !== "skipped" ? " (geschrieben)" : ""}`;
}

function printRefresh(result: WikiSourceRefreshResult, options: Options, hashesOut: { file: string; count: number } | null): void {
  const { plan, written } = result;
  const count = (action: WikiSourceRefreshEntry["action"]) => plan.entries.filter((entry) => entry.action === action).length;
  const added = count("added");
  const changed = count("changed");
  const skipped = count("skipped");
  const writing = options.write === true;
  if (options.format === "json") {
    console.log(JSON.stringify({
      ok: true,
      command: "sources refresh",
      write: writing,
      entries: plan.entries.map((entry) => ({ ...entry, ...(writing && entry.action !== "skipped" ? { written: true } : {}) })),
      summary: { added, changed, skipped, unchanged: plan.unchanged, pages: plan.pages.length, written: written.length },
      ...(hashesOut ? { hashesOut: { file: hashesOut.file, sources: hashesOut.count } } : {}),
    }, null, 2));
    return;
  }
  for (const entry of plan.entries) console.log(formatRefreshEntry(entry, writing));
  if (plan.entries.length > 0) console.log("");
  const counters = [
    plural(added, "hinzugefügt", "hinzugefügt"),
    plural(changed, "geändert", "geändert"),
    plural(skipped, "übersprungen", "übersprungen"),
    `${plan.unchanged} unverändert`,
  ].join(" · ");
  console.log(counters);
  if (hashesOut) console.log(`Hashes geschrieben: ${hashesOut.file} (${plural(hashesOut.count, "Quelle", "Quellen")})`);
  if (plan.pages.length === 0) console.log("Nichts zu ändern.");
  else if (writing) console.log(`${plural(written.length, "Seite", "Seiten")} geschrieben.`);
  else console.log(`${plural(plan.pages.length, "Seite", "Seiten")} würden sich ändern — mit --write übernehmen.`);
}

async function writeFileAtomic(path: string, content: string): Promise<void> {
  const temporary = `${path}.tmp-${randomUUID()}`;
  await writeFile(temporary, content, "utf8");
  await rename(temporary, path);
}

/**
 * `sources refresh`: shows which `contentHash` values would be added or replaced, and writes them
 * only with `--write`. The hashes are the live ones that `status` and `lint --sources` compare with.
 */
async function runSourcesRefresh(positional: string[], options: Options): Promise<number> {
  const root = await requireDirectory(requiredArgument(positional, 2, "Bundle-Ordner"), "Bundle-Ordner");
  if (!options.sources) throw new WikiUsageError("sources refresh braucht --sources <ordner>.");
  if (options.format === "github") throw new WikiUsageError("sources refresh kennt nur --format text oder json.");
  if (positional.length > 3) throw new WikiUsageError(`Zu viele Pfade: ${positional[3]}`);
  const sourcesDir = await requireDirectory(options.sources, "Quellordner");
  const hashesPath = options.hashesOut ? resolve(options.hashesOut) : undefined;
  // A hash file inside the bundle would be a foreign file in something only proposals change; inside the source folder it would be a "source" itself.
  for (const [label, dir] of [["Quellordner", sourcesDir], ["Bundle", root]] as const) {
    if (hashesPath && isInside(dir, hashesPath)) throw new WikiUsageError(`--hashes-out darf nicht im ${label} liegen: ${options.hashesOut}`);
  }
  const result = await refreshWikiSources(root, sourcesDir, { write: options.write === true });
  let hashesOut: { file: string; count: number } | null = null;
  if (hashesPath) {
    await writeFileAtomic(hashesPath, serializeWikiSourceHashes(result.live.sourceHashes));
    hashesOut = { file: options.hashesOut!, count: Object.keys(result.live.sourceHashes).length };
  }
  printRefresh(result, options, hashesOut);
  return 0;
}

export async function runWikiCommand(args: string[]): Promise<number> {
  const { positional, options } = wikiOptions(args);
  const command = positional[0];

  if (!command) throw new WikiUsageError("Fehlender Unterbefehl. Gemeint war vermutlich: bloommd-wiki status <pfad>");
  if (options.sources && !["status", "lint", "watch", "mcp", "sources"].includes(command)) throw new WikiUsageError(`--sources gilt nur für status, lint, watch und mcp sowie sources refresh, nicht für ${command}.`);
  if ((options.write || options.hashesOut) && command !== "sources") throw new WikiUsageError(`--write und --hashes-out gelten nur für sources refresh, nicht für ${command}.`);
  if (options.wiki && command !== "approve") throw new WikiUsageError(`--wiki gilt nur für approve, nicht für ${command}.`);
  if ((options.state || options.once) && command !== "watch") throw new WikiUsageError(`--state und --once gelten nur für watch, nicht für ${command}.`);

  if (command !== "mcp") await requireOwnerView(command === "approve" ? options.wiki : positional[command === "sources" ? 2 : 1]);

  if (command === "init") {
    const root = requiredArgument(positional, 1, "Bundle-Ordner");
    await initWikiBundle(root, positional.slice(2).join(" ") || "BloomMD Wiki");
    console.log(JSON.stringify({ ok: true, command: "wiki init", root }, null, 2));
    return 0;
  }

  if (command === "index") {
    const root = requiredArgument(positional, 1, "Bundle-Ordner");
    await regenerateWikiIndex(root);
    console.log(JSON.stringify({ ok: true, command: "wiki index", root }, null, 2));
    return 0;
  }

  if (command === "export") {
    const root = requiredArgument(positional, 1, "Bundle-Ordner");
    const outDir = requiredArgument(positional, 2, "Zielordner");
    const result = await exportWikiBundle(root, outDir, { overwrite: options.overwrite === true });
    console.log(JSON.stringify({ ok: true, command: "wiki export", root, outDir: result.outDir, pageCount: result.pageCount, resourceCount: result.resourceCount, unavailableCount: result.unavailableCount }, null, 2));
    return 0;
  }

  if (command === "status") {
    const root = requiredArgument(positional, 1, "Bundle-Ordner");
    const { hashes, live } = await sourceInputs(root, positional[2], options.sources);
    const check = live ? wikiSourceCheckOf(live) : {};
    const [status, issues] = await Promise.all([getWikiStatus(root, hashes, check), lintWikiBundle(root, hashes, check)]);
    if (options.format === "json") {
      console.log(JSON.stringify({ status, issues }, null, 2));
    } else {
      console.log(`OKF ${status.okfVersion ?? "unbekannt"} · ${status.pageCount} Seiten · ${status.sourceCount} Quellen`);
      console.log(
        `Vertrauen: ${status.trustCounts.verified} geprüft · ${status.trustCounts.outdated} Prüfung überholt · ${status.trustCounts.generated} ungeprüft · ${status.trustCounts.unattributed} ohne Herkunftsangabe`,
      );
      console.log(`Veraltete Quellen: ${status.staleSourceCount} · Abgelaufene Seiten: ${status.expiredPageCount}`);
      if (live) console.log(`Fehlende Quellen: ${status.missingSourceFileCount} · Nicht überwacht (http/https): ${status.unmonitoredSourceCount}`);
      if (issues.length > 0 && !options.quiet) {
        console.log("");
        for (const issue of issues) console.log(`  ${issue.code.padEnd(24)} ${issue.path} — ${issue.message}`);
      }
      console.log("");
      console.log(plural(issues.length, "Befund", "Befunde"));
    }
    const problems = issues.length + status.expiredPageCount;
    if (problems > 0) return 1;
    if (options.strict && status.staleSourceCount > 0) return 1;
    return 0;
  }

  if (command === "lint") {
    const root = requiredArgument(positional, 1, "Bundle-Ordner");
    const { hashes, live } = await sourceInputs(root, positional[2], options.sources);
    const issues = await lintWikiBundle(root, hashes, live ? wikiSourceCheckOf(live) : {});
    // Advice, not a finding: it goes to stderr, so output, `ok` and the exit code stay as they are.
    const hint = await reviewerListHint(root);
    if (hint) console.error(`Hinweis: ${hint}`);
    if (options.format === "json") {
      console.log(JSON.stringify({ ok: issues.length === 0, issues }, null, 2));
    } else {
      for (const issue of issues) console.log(`${issue.code.padEnd(24)} ${issue.path} — ${issue.message}`);
      console.log("");
      console.log(plural(issues.length, "Befund", "Befunde"));
    }
    return issues.length > 0 ? 1 : 0;
  }

  if (command === "watch") {
    const root = await requireDirectory(requiredArgument(positional, 1, "Bundle-Ordner"), "Bundle-Ordner");
    if (!options.sources) throw new WikiUsageError("watch braucht --sources <ordner>.");
    if (options.format === "github") throw new WikiUsageError("watch kennt nur --format text oder json.");
    const sourcesDir = await requireDirectory(options.sources, "Quellordner");
    const statePath = options.state ? resolve(options.state) : undefined;
    // The state file inside the source folder would be seen by the watcher and trigger itself; inside
    // the bundle it would put a foreign file into something that only proposals may change.
    for (const [label, dir] of [["Quellordner", sourcesDir], ["Bundle", root]] as const) {
      if (statePath && isInside(dir, statePath)) throw new WikiUsageError(`--state darf nicht im ${label} liegen: ${options.state}`);
    }
    return runWikiWatch({ bundleDir: root, sourcesDir, ...(statePath ? { statePath } : {}), once: options.once === true, format: options.format });
  }

  if (command === "sources") {
    if (positional[1] !== "refresh") throw new WikiUsageError(`Unbekannter Unterbefehl: sources ${positional[1] ?? "(keiner)"}. Gemeint war vermutlich: bloommd-wiki sources refresh <pfad> --sources <ordner>`);
    return runSourcesRefresh(positional, options);
  }

  if (command === "log") {
    const root = requiredArgument(positional, 1, "Bundle-Ordner");
    const message = requiredArgument(positional, 2, "Nachricht");
    await appendWikiLog(root, { message, ...(positional[3] ? { actor: positional[3] } : {}) });
    console.log(JSON.stringify({ ok: true, command: "wiki log", root }, null, 2));
    return 0;
  }

  if (command === "propose") {
    const root = requiredArgument(positional, 1, "Bundle-Ordner");
    const changesPath = requiredArgument(positional, 2, "Changes JSON");
    const outputPath = requiredArgument(positional, 3, "Proposal JSON");
    const proposal = await createWikiProposal(root, await readJson<WikiChange[]>(changesPath));
    await writeFile(outputPath, `${JSON.stringify(proposal, null, 2)}\n`, "utf8");
    console.log(JSON.stringify({ ok: true, command: "wiki propose", proposalId: proposal.id, outputPath }, null, 2));
    return 0;
  }

  if (command === "approve") {
    const proposalPath = requiredArgument(positional, 1, "Proposal JSON");
    const reviewer = requiredArgument(positional, 2, "Reviewer");
    const approved = approveWikiProposal(await readJson<WikiProposal>(proposalPath), reviewer);
    // Rejects before the proposal file is touched. Without --wiki the command does not know the bundle.
    const reviewerChecked = options.wiki ? await checkWikiReviewer(options.wiki, approved.approvedBy!) : false;
    await writeFile(proposalPath, `${JSON.stringify(approved, null, 2)}\n`, "utf8");
    const hinweis = reviewerChecked
      ? undefined
      : options.wiki
        ? "Der Name wurde nicht geprüft: index.md des Bundles hat keine Prüferliste (reviewers). apply prüft nur, wenn eine Liste da ist."
        : "Der Name wurde nicht geprüft: ohne --wiki <pfad> kennt approve das Bundle nicht. apply prüft gegen die Prüferliste (reviewers in index.md), wenn es eine gibt.";
    console.log(JSON.stringify({ ok: true, command: "wiki approve", proposalId: approved.id, approvedBy: approved.approvedBy, reviewerChecked, ...(hinweis ? { hinweis } : {}) }, null, 2));
    return 0;
  }

  if (command === "apply") {
    const root = requiredArgument(positional, 1, "Bundle-Ordner");
    const proposalPath = requiredArgument(positional, 2, "Proposal JSON");
    console.log(`${renderWikiDiff(await applyWikiProposal(root, await readJson<WikiProposal>(proposalPath)))}\n`);
    return 0;
  }

  if (command === "mcp") {
    const rootDir = requiredArgument(positional, 1, "Bundle-Ordner");
    // An agent must not approve and apply its own proposals; a person does that with the CLI.
    const allowApproval = options.allowAgentApproval === true;
    // Chosen by the person starting the server. It is not a tool argument, so an agent cannot point it elsewhere.
    const sourcesDir = options.sources ? await requireDirectory(options.sources, "Quellordner") : undefined;
    const sourceCache = createWikiSourceCache();
    const agentKey = process.env[AGENT_KEY_ENV];
    if (isBoundToPerson()) console.error(`bloommd-wiki mcp: ${ON_BEHALF_ENV} ist gesetzt. Der Server liest nur, was auch diese Person lesen darf.`);
    else if (agentKey === undefined) console.error(`bloommd-wiki mcp: ${AGENT_KEY_ENV} ist nicht gesetzt. Der Server läuft uneingeschränkt (alle Bereiche des Bundles).`);
    else if (!agentKey.trim()) console.error(`bloommd-wiki mcp: ${AGENT_KEY_ENV} ist leer. Der Server liefert keine Seiten (Recht kein).`);
    const tools = WIKI_AGENT_TOOLS.filter((tool) => allowApproval || (tool.name !== "knowledge_wiki_approve" && tool.name !== "knowledge_wiki_apply"));
    await runMcpServer({
      name: "bloommd-wiki",
      version: WIKI_VERSION,
      tools: tools as never,
      call: async (name, toolArgs) => {
        // With BLOOMMD_AGENT_KEY the server answers with what that agent may read (#950); without a key it is the person's server.
        const rights = await wikiAgentRights(rootDir, agentKey);
        const result = await callWikiAgentTool(rootDir, name, toolArgs, { ...(sourcesDir ? { sourcesDir, sourceCache } : {}), ...(rights ? { rights } : {}) });
        if (result.isError) throw new Error(typeof result.value === "string" ? result.value : JSON.stringify(result.value));
        return result.value;
      },
    });
    return 0;
  }

  throw new WikiUsageError(`Unbekannter Wiki-Befehl: bloommd-wiki ${command}`);
}

/** Commands that see a whole folder are not for a process bound to a person, nor for a key marked `nurImAuftrag`. */
async function requireOwnerView(root: string | undefined): Promise<void> {
  const refusal = await ownerViewRefusal(root === undefined ? undefined : resolve(root));
  if (refusal) throw new WikiUsageError(refusal);
}

export async function runWikiCli(argv: string[]): Promise<number> {
  // `agent search|read|create|append|stale --help` is the help of that command, not the general one.
  const commandHelp = argv[0] === "agent" && isLearningCommand(argv[1]);
  const own = argv[0] === "wiki" ? argv.slice(1) : argv;
  // With an agent subcommand `--version <v>` is the version of a map, not the question for the program version.
  const agentCommand = own[0] === "agent" && own[1] !== undefined && !own[1].startsWith("-");
  // A decision for a person (#1475): no value may turn it into help or version with exit 0.
  const forPerson = agentCommand && own.includes("--als");
  if (!commandHelp && !forPerson && (argv.includes("-h") || argv.includes("--help") || argv.length === 0)) {
    console.log(WIKI_USAGE);
    return 0;
  }
  if (!forPerson && (argv.includes("-v") || (!agentCommand && argv.includes("--version")))) {
    console.log(WIKI_VERSION);
    return 0;
  }

  // `wiki <command>` remains a temporary source-checkout compatibility form. The standalone
  // binary owns the Wiki namespace, so its public syntax is simply `bloommd-wiki <command>`.
  if (argv[0] === "wiki" && argv.length === 1) {
    throw new WikiUsageError("Fehlender Unterbefehl. Gemeint war vermutlich: bloommd-wiki status <pfad>");
  }
  const commandArgs = argv[0] === "wiki" ? argv.slice(1) : argv;
  if (commandArgs[0] === "agent") {
    try {
      return await runAgentCli(commandArgs.slice(1), WIKI_VERSION);
    } catch (error) {
      if (error instanceof AgentUsageError) throw new WikiUsageError(error.message);
      throw error;
    }
  }
  const wikiCommands = new Set(["init", "index", "export", "status", "lint", "log", "propose", "approve", "apply", "mcp", "watch", "sources"]);
  if (wikiCommands.has(commandArgs[0] ?? "")) return runWikiCommand(commandArgs);
  if (commandArgs[0] !== "workspace") {
    throw new WikiUsageError(`Unbekannter Befehl: ${commandArgs[0] ?? "(keiner)"}. Nutze Wiki-Befehle direkt oder \`bloommd-wiki workspace <befehl> <pfad>\`.`);
  }

  const { command, path, options } = parseArguments(commandArgs.slice(1));
  const target = path ?? ".";
  // Everything but `search` shows the whole folder: the owner's view.
  if (command[0] !== "search") await requireOwnerView(target);

  if (command[0] === "search") {
    const text = command[1];
    if (!text) throw new WikiUsageError("Suchtext fehlt: bloommd search <text> <pfad>");
    return runSearch(text, target, options);
  }
  if (command[0] === "backlinks") {
    const file = command[1];
    if (!file) throw new WikiUsageError("Datei fehlt: bloommd backlinks <datei> <pfad>");
    return runBacklinks(file, target, options);
  }

  switch (command.join(" ")) {
    case "open":
      return runOpen(target);
    case "lint":
      return runLint(target, options, false);
    case "check":
      return runLint(target, options, true);
    case "index":
      return runIndex(target, options);
    default:
      throw new WikiUsageError(`Unbekannter Befehl: ${command.join(" ") || "(keiner)"}`);
  }
}

export { formatFindings, formatGithub, formatIndex, formatJson, plural } from "./report";
export { readWorkspace } from "./workspace";
