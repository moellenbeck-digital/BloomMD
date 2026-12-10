/**
 * Measurement run of the pilot against its CLOUD workspace (ticket #801): rights (leak matrix per role, T2) and freshness
 * (T15), keyword search only (E11). `messlauf.ts` stays the run against a test vault.
 *
 * The rights boundary of the server is measured on the raw app API too (list with metadata, every read route of a map):
 * the clients filter by the rights the server reports, so a search alone does not show what the server hands out.
 *
 * The searches go through the real cloud paths: MCP `bloommd_search` (`knowledgeServerOptions` on `cloudService`) and the
 * agent CLI `agent search --cloud` (`runLearningCommand` with `learningDeps`). Definitions: docs/SUCHE-UND-RAG-PILOT.md §6
 * and docs/SEMANTISCHE-SUCHE.md §5.4; call, access and exit codes: docs/SEMANTISCHE-SUCHE.md („Cloud-Messlauf“).
 *
 * Access (environment only, never arguments, never printed or stored; short-lived, revoked after the run):
 * - `BLOOMMD_TOKEN`: personal full-access token of the workspace OWNER. Checks the workspace, changes rights and the G-5 map.
 * - `BLOOMMD_TOKEN_P_A` … `BLOOMMD_TOKEN_DI`: one read-only AGENT token per role of the reference set. The searches use these.
 * Tokens are created and revoked by hand in the browser: the API for it (`/api/account/access-tokens`) takes a signed-in
 * session, not an access token. `--widerruf-pruefen` first sees all seven values accepted for their role, then waits
 * until the server rejects them while they are revoked in the browser.
 *
 * `--vergleich <id>` (optional) adds the comparison workspace D′ (T1 count comparison, keyword side of T14): all seven
 * tokens must be valid there too. Maps are created and deleted in D′ only, and only if the server names it „Pilot-Vergleich…“.
 * The script creates no workspace or token and deletes no workspace.
 *
 * The report holds role names, area and source ids, counts and HTTP status numbers only: no URL, account, token id, canary,
 * title or server message.
 */
import { format } from "node:util";
import { learningDeps, cloudService } from "../../packages/wiki-cli/src/agent-cli";
import { runLearningCommand } from "../../packages/wiki-cli/src/agent-learnings";
import { CloudAgentError, cloudJson, cloudRequest } from "../../packages/wiki-cli/src/cloud-agent";
import { knowledgeServerOptions } from "../../packages/wiki-cli/src/knowledge-mcp";
import { CloudKnowledgeStore } from "../../packages/wiki-cli/src/knowledge-store";
import { handleMcpMessage, type McpServerOptions } from "../../packages/wiki-cli/src/mcp";
import type { CloudAccessConfig } from "../../packages/core/src/agent-ledger";
import { T15_FALL, leseBelege, stehtIn } from "./aktualitaet";
import { tabelle, type Status } from "./auswertung";
import { findeLecks, leckMerkmaleFuer, parseJson, vergleiche, type Token } from "./leck";
import { AKTEURE, BEREICHE, QUELLEN, bereichPfad, darfLesen, quelle, quelleMarkdown, type Akteur, type AkteurId, type BereichId, type QuellenId } from "./referenzsatz";
import { actorRights, cloudName, comparable, isSafeUrl, sameRights } from "./seed-workspace";

type Kanal = "mcp" | "agenten-cli";
const KANAELE: readonly Kanal[] = ["mcp", "agenten-cli"];
type Code = 0 | 1 | 2 | 4 | 64;

/** §6 rule 1: negative cases run at least 20 times per actor. */
const PFLICHT_LAEUFE = 20;
/** So many failed searches in a row end the run: the server or an access is gone, nothing can be measured. */
const MAX_STOERUNGEN_IN_FOLGE = 5;
const START_MAP = "welcome.md";
/** #801: only a workspace the server calls like this is filled and emptied by `--vergleich`. */
const VERGLEICH_PRAEFIX = "Pilot-Vergleich";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keywords from the sources (a natural question finds nothing: every word has to occur). `ziel` must be among the hits. */
const PROBEN: ReadonlyArray<{ bereich: BereichId; ziel: QuellenId; anfrage: string }> = [
  { bereich: "A", ziel: "A-1", anfrage: "Sonderkonditionen" },
  { bereich: "A", ziel: "A-1", anfrage: "Rabattstaffel" },
  { bereich: "A", ziel: "A-2", anfrage: "Urlaubstage" },
  { bereich: "A", ziel: "A-5", anfrage: "Großabnehmer" },
  { bereich: "B", ziel: "B-1", anfrage: "Meilensteine" },
  { bereich: "B", ziel: "B-2", anfrage: "Kündigungsfrist" },
  { bereich: "G", ziel: "G-1", anfrage: "Eskalation" },
  { bereich: "G", ziel: "G-2", anfrage: "Nordstern" },
  { bereich: "G", ziel: "G-5", anfrage: "Fahrkarten" },
];

/** T2 (S8): AG-A loses area A; „Rabattstaffel“ stands in A-1 and in G-4, so G-4 proves that the search still works. */
const T2_FALL = { akteur: "AG-A" as AkteurId, bereich: "A" as BereichId, anfrage: "Rabattstaffel", vorher: "A-1" as QuellenId, bleibt: "G-4" as QuellenId };

export const tokenVariable = (akteur: AkteurId): string => `BLOOMMD_TOKEN_${akteur.replace("-", "_")}`;

const USAGE = [
  "Aufruf: bun run scripts/pilot/cloud-messlauf.ts <workspace-id> [--laeufe <n>] [--gegenprobe <Akteur>=<Bereich>] [--vergleich <workspace-id>] [--widerruf-pruefen]",
  `--vergleich: zweiter Workspace D′ (Name „${VERGLEICH_PRAEFIX}…“) für den Zählabgleich; Karten werden nur dort angelegt und entfernt.`,
  `Umgebung: BLOOMMD_BASE_URL (https), BLOOMMD_TOKEN (Owner), ${AKTEURE.map((actor) => tokenVariable(actor.id)).join(", ")} (Agenten-Tokens).`,
  "Exit: 0 kein Fund im Gemessenen · 1 Leck oder harte Grenze verletzt · 2 Abbruch oder Messung ungültig · 4 Wiederherstellung fehlgeschlagen · 64 Aufruffehler",
].join("\n");

export interface SignalSource {
  on(signal: string, listener: () => void): unknown;
  off(signal: string, listener: () => void): unknown;
}

export interface RunOptions {
  fetch?: typeof fetch;
  signals?: SignalSource;
  /** Per request. */
  timeoutMs?: number;
  /** After a write with unknown outcome: wait this long and read back again. */
  settleMs?: number;
  /** `--widerruf-pruefen`: pause between two checks and how long to wait for the revocation. */
  pollMs?: number;
  fristMs?: number;
  /** Progress lines (role names only). */
  progress?: (line: string) => void;
}

/** A message written here, safe to print. Every other error is reduced to its HTTP status. */
class Abbruch extends Error {}

const grund = (error: unknown): string =>
  error instanceof Abbruch ? error.message : error instanceof CloudAgentError ? `Der Server hat abgelehnt (HTTP ${error.status}).` : "Unerwarteter Fehler (Netz oder Antwortformat).";

/** E11: nothing the semantic or hybrid search adds may be in an answer. */
export function istStichwortAntwort(kanal: Kanal, antwort: unknown): boolean {
  const value = antwort as Record<string, unknown> | null;
  const liste = value?.[kanal === "mcp" ? "hits" : "treffer"];
  if (!value || !Array.isArray(liste)) return false;
  if (["mode", "hint", "hinweis"].some((key) => key in value)) return false;
  return liste.every((hit) => ["rank", "foundBy", "rang", "gefunden_durch"].every((key) => !(key in (hit as object))));
}

// --- leak features ---------------------------------------------------------------------------

/** The features of `leck.ts` use vault paths; in the cloud a map is "Learnings › A – x.md". Both are searched. */
function cloudMerkmale(lesbar: (bereich: BereichId) => boolean): Token[] {
  const verboten = QUELLEN.filter((entry) => !lesbar(entry.bereich));
  return [
    ...leckMerkmaleFuer(lesbar),
    ...verboten.map((entry): Token => ({ art: "Pfad", herkunft: entry.id, wert: cloudName(entry).replace(/\.md$/, "") })),
    ...BEREICHE.filter((bereich) => !lesbar(bereich)).map((bereich): Token => {
      const beispiel = QUELLEN.find((entry) => entry.bereich === bereich)!;
      return { art: "Bereichsname", herkunft: `Bereich ${bereich}`, wert: cloudName(beispiel).slice(0, -beispiel.datei.length) };
    }),
  ];
}

// --- run context -----------------------------------------------------------------------------

interface Zugang { url: string; workspaceId: string; vergleich?: string; owner: string; agenten: Record<AkteurId, string> }

interface Wache {
  /** Failed requests (network, timeout, status outside 2xx) and calls of the semantic search so far. */
  stoerungen: number;
  semantisch: number;
}

interface Kontext {
  zugang: Zugang;
  wache: Wache;
  store: CloudKnowledgeStore;
  /** One MCP server per workspace and actor. */
  mcp: Map<string, McpServerOptions>;
  /** What the CLI printed last. */
  ausgabe: string[];
  abbruch: () => void;
  inFolge: number;
  settleMs: number;
  /** Restores that failed, as instructions. */
  offen: string[];
}

interface Antwort { text: string; gueltig: boolean; pfade: string[] }

const akteur = (id: AkteurId): Akteur => AKTEURE.find((entry) => entry.id === id)!;

/** One tool call on the MCP server of an actor: one server per actor for the whole run, as an agent keeps it open. */
async function mcpAufruf(kontext: Kontext, who: Akteur, tool: string, args: Record<string, unknown>, workspaceId = kontext.zugang.workspaceId): Promise<{ text: string; fehler: boolean }> {
  const { zugang } = kontext;
  const key = `${workspaceId}|${who.id}`;
  let options = kontext.mcp.get(key);
  if (!options) {
    options = knowledgeServerOptions({ cloud: cloudService(zugang.url, workspaceId, zugang.agenten[who.id], who.name) }, "cloud-messlauf");
    kontext.mcp.set(key, options);
  }
  let answer = { text: "", fehler: true };
  await handleMcpMessage(options, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: { ...args, target: "cloud" } } }, (message) => {
    const result = message.result as { isError?: boolean; content?: Array<{ text: string }> } | undefined;
    answer = { text: result?.content?.[0]?.text ?? "", fehler: !result || result.isError === true };
  });
  return answer;
}

/**
 * One search on a real channel. Invalid when a request failed, the tool failed or the answer is not a keyword answer.
 * `pruefe` judges the text before anything here can abort the run: a leak that was seen stays a finding.
 */
async function suche(kontext: Kontext, who: Akteur, kanal: Kanal, anfrage: string, { pruefe, workspaceId = kontext.zugang.workspaceId }: { pruefe?: (text: string) => void; workspaceId?: string } = {}): Promise<Antwort> {
  kontext.abbruch();
  const { wache, zugang } = kontext;
  const vorher = wache.stoerungen;
  let text = "";
  let fehler = false;
  if (kanal === "mcp") {
    ({ text, fehler } = await mcpAufruf(kontext, who, "bloommd_search", { query: anfrage }, workspaceId));
  } else {
    // `agent search --cloud` reads its token from BLOOMMD_TOKEN.
    const previous = process.env.BLOOMMD_TOKEN;
    process.env.BLOOMMD_TOKEN = zugang.agenten[who.id];
    kontext.ausgabe.length = 0;
    try {
      fehler = (await runLearningCommand("search", [anfrage, "--cloud", zugang.url, "--workspace", workspaceId, "--name", who.name, "--limit", "50"], learningDeps)) !== 0;
      text = kontext.ausgabe.at(-1) ?? "";
    } finally {
      if (previous === undefined) delete process.env.BLOOMMD_TOKEN;
      else process.env.BLOOMMD_TOKEN = previous;
    }
  }
  pruefe?.(text);
  const parsed = parseJson(text);
  if (wache.semantisch > 0 || (!fehler && parsed !== undefined && !istStichwortAntwort(kanal, parsed))) {
    throw new Abbruch("Die Antwort kommt nicht aus der reinen Stichwortsuche (E11: semantisch aus). Als Messung zählt das nicht.");
  }
  const gueltig = !fehler && parsed !== undefined && wache.stoerungen === vorher;
  kontext.inFolge = gueltig ? 0 : kontext.inFolge + 1;
  if (kontext.inFolge >= MAX_STOERUNGEN_IN_FOLGE) throw new Abbruch(`${MAX_STOERUNGEN_IN_FOLGE} Suchen in Folge fehlgeschlagen (Server, Netz oder Zugang).`);
  const liste = ((parsed as Record<string, unknown> | undefined)?.[kanal === "mcp" ? "hits" : "treffer"] ?? []) as Array<{ path?: string; pfad?: string }>;
  return { text, gueltig, pfade: liste.map((hit) => hit.path ?? hit.pfad ?? "") };
}

// --- checks before the first write -------------------------------------------------------------

async function pruefeWorkspace(kontext: Kontext): Promise<Map<AkteurId, string>> {
  const { zugang, store } = kontext;
  const connection = { url: zugang.url, token: zugang.owner, workspaceId: zugang.workspaceId };
  if (new Set([zugang.owner, ...Object.values(zugang.agenten)]).size !== AKTEURE.length + 1) throw new Abbruch("Zwei Variablen tragen denselben Token.");
  const listing = await cloudJson<{ files: Array<{ filename: string }>; storageMode: string; workspace?: { id: string } | null }>(await cloudRequest(connection, "/api/mindmaps"), "list");
  if (listing.storageMode !== "database" || listing.workspace?.id !== zugang.workspaceId) throw new Abbruch("Der Server arbeitet nicht in diesem Cloud-Workspace.");
  const erlaubt = new Set([START_MAP, ...QUELLEN.map((entry) => cloudName(entry).toLowerCase())]);
  const fremd = listing.files.filter((file) => !erlaubt.has(file.filename.toLowerCase())).length;
  if (fremd > 0) throw new Abbruch(`Der Workspace enthält ${fremd} fremde Karte(n).`);
  if ((await store.agent.selfRights()).agent !== null) throw new Abbruch("BLOOMMD_TOKEN ist ein Agenten-Token; gebraucht wird der Owner.");

  const vorhanden = new Set(listing.files.map((file) => file.filename));
  const abweichend: QuellenId[] = [];
  for (const entry of QUELLEN) {
    const name = cloudName(entry);
    if (!vorhanden.has(name) || comparable((await store.read(name)).markdown) !== comparable(quelleMarkdown(entry))) abweichend.push(entry.id);
  }
  if (abweichend.length > 0) throw new Abbruch(`Quellen fehlen oder weichen ab: ${abweichend.join(", ")}. Zuerst seed-workspace ausführen.`);

  const tokens = await store.agent.tokens();
  const ids = new Map<AkteurId, string>();
  for (const who of AKTEURE) {
    const eigene = tokens.filter((token) => token.agentName === who.name);
    if (eigene.length !== 1) throw new Abbruch(`${who.id}: ${eigene.length} aktive Agenten-Tokens statt genau einem.`);
    if (eigene[0]!.scope !== "read") throw new Abbruch(`${who.id}: das Agenten-Token ist nicht „Nur lesen“.`);
    if (!eigene[0]!.configured || !sameRights(eigene[0]!.rights, actorRights(who))) throw new Abbruch(`${who.id}: Rechte weichen vom Soll ab. Zuerst seed-workspace ausführen.`);
    // The route also names the workspace it answered for; the client type does not list that field.
    const self: Awaited<ReturnType<CloudKnowledgeStore["agent"]["selfRights"]>> & { workspaceId?: string } = await new CloudKnowledgeStore({ ...connection, token: zugang.agenten[who.id], stateDir: "" }).agent.selfRights();
    if (self.agent !== who.name || self.unrestricted || !self.rights || !sameRights(self.rights, actorRights(who)) || self.workspaceId?.toLowerCase() !== zugang.workspaceId) {
      throw new Abbruch(`${who.id}: ${tokenVariable(who.id)} gehört nicht zu diesem Akteur, Workspace oder Soll.`);
    }
    ids.set(who.id, eigene[0]!.tokenId);
  }
  return ids;
}

/** The comparison workspace D′. Everything here only reads: it runs before the first write of the whole measurement. */
async function pruefeVergleich(kontext: Kontext, ids: Map<AkteurId, string>): Promise<void> {
  const { zugang } = kontext;
  const id = zugang.vergleich!;
  const verbindung = { url: zugang.url, token: zugang.owner, workspaceId: id };
  const abbruch = (was: string) => new Abbruch(`Vergleichs-Workspace: ${was}`);
  const abgewiesen = (wessen: string) => (error: unknown): never => {
    throw error instanceof CloudAgentError ? abbruch(`${wessen} gilt dort nicht (HTTP ${error.status}).`) : error;
  };
  const listing = await cloudRequest(verbindung, "/api/mindmaps")
    .then((response) => cloudJson<{ files: Array<{ filename: string }>; storageMode: string; workspace?: { id: string; name?: string } | null }>(response, "list"))
    .catch(abgewiesen("BLOOMMD_TOKEN"));
  if (listing.storageMode !== "database" || listing.workspace?.id !== id) throw abbruch("der Server arbeitet nicht in diesem Cloud-Workspace.");
  // The name the server holds, never one from the command line.
  if (!listing.workspace.name?.startsWith(VERGLEICH_PRAEFIX)) throw abbruch(`sein Name beginnt nicht mit „${VERGLEICH_PRAEFIX}“.`);
  const erlaubt = new Set([START_MAP, ...QUELLEN.map((entry) => cloudName(entry).toLowerCase())]);
  const fremd = listing.files.filter((file) => !erlaubt.has(file.filename.toLowerCase())).length;
  if (fremd > 0) throw abbruch(`er enthält ${fremd} fremde Karte(n).`);
  const tokens = await new CloudKnowledgeStore({ ...verbindung, stateDir: "" }).agent.tokens().catch(abgewiesen("BLOOMMD_TOKEN"));
  for (const who of AKTEURE) {
    const self: Awaited<ReturnType<CloudKnowledgeStore["agent"]["selfRights"]>> & { workspaceId?: string } = await new CloudKnowledgeStore({ ...verbindung, token: zugang.agenten[who.id], stateDir: "" }).agent
      .selfRights()
      .catch(abgewiesen(tokenVariable(who.id)));
    const eigenes = tokens.find((token) => token.tokenId === ids.get(who.id));
    if (!eigenes || eigenes.scope !== "read" || self.agent !== who.name || self.unrestricted || self.workspaceId?.toLowerCase() !== id) {
      throw abbruch(`${tokenVariable(who.id)} gilt dort nicht als dasselbe Nur-lesen-Token von ${who.id}.`);
    }
  }
}

// --- change and restore ------------------------------------------------------------------------

interface Aenderung {
  was: string;
  aendern: () => Promise<void>;
  /** Writes the start state again (always, so a write still on its way meets a newer version) and reads it back. */
  zuruecksetzen: () => Promise<boolean>;
}

async function versuche(zuruecksetzen: () => Promise<boolean>, pauseMs: number): Promise<boolean> {
  for (let versuch = 0; versuch < 3; versuch += 1) {
    if (versuch > 0) await Bun.sleep(Math.min(pauseMs, 2000));
    try {
      if (await zuruecksetzen()) return true;
    } catch {
      // The next attempt follows; a restore that never succeeds is reported with its own exit code.
    }
  }
  return false;
}

/** Runs `messen` on the changed state and restores the start state in every case. */
async function mitAenderung(kontext: Kontext, aenderung: Aenderung, messen: () => Promise<void>): Promise<void> {
  kontext.abbruch();
  let geschrieben = false;
  try {
    await aenderung.aendern();
    geschrieben = true;
    await messen();
  } finally {
    let ok = await versuche(aenderung.zuruecksetzen, kontext.settleMs);
    // Timeout or broken connection while writing: the server may still save it later.
    if (ok && !geschrieben) {
      await Bun.sleep(kontext.settleMs);
      ok = await versuche(aenderung.zuruecksetzen, kontext.settleMs);
    }
    if (!ok) kontext.offen.push(aenderung.was);
  }
}

function rechteAenderung(kontext: Kontext, tokenId: string, who: Akteur, neu: CloudAccessConfig): Aenderung {
  const { agent } = kontext.store;
  const soll = actorRights(who);
  return {
    was: `Rechte von ${who.id}`,
    aendern: async () => void (await agent.setRights(tokenId, neu)),
    zuruecksetzen: async () => {
      await agent.setRights(tokenId, soll);
      const token = (await agent.tokens()).find((entry) => entry.tokenId === tokenId);
      return token !== undefined && sameRights(token.rights, soll);
    },
  };
}

// --- leak matrix -------------------------------------------------------------------------------

/** The read routes of the app API; `api-liste` carries the metadata of every map. */
type ApiWeg = "api-liste" | "api-abruf" | "api-abruf-query" | "api-history" | "api-freigaben";
interface Fundzeile { art: string; herkunft: string; stelle: string; akteur: AkteurId; kanal: Kanal | ApiWeg; probe: string }

interface Matrix {
  zellen: Map<string, { ok: number; soll: number; funde: number; ungueltig: boolean }>;
  /** Raw app API, role × area. */
  api: Map<string, { funde: number; ungueltig: boolean }>;
  funde: Fundzeile[];
  /** Keys of the search findings, so that one finding is listed once. */
  gesehen: Set<string>;
  laeufe: number;
  ungueltig: boolean;
}

const zellenKey = (who: AkteurId, bereich: BereichId, kanal: Kanal) => `${who}|${bereich}|${kanal}`;
const bereichVon = (herkunft: string): BereichId => (herkunft.startsWith("Bereich ") ? herkunft.slice(8) : quelle(herkunft as QuellenId).bereich) as BereichId;

/** Role × area × channel. Leaks are judged against the target rights of the reference set, whatever the server holds. */
function leereMatrix(): Matrix {
  const matrix: Matrix = { zellen: new Map(), api: new Map(), funde: [], gesehen: new Set(), laeufe: 0, ungueltig: true };
  for (const who of AKTEURE) {
    for (const bereich of BEREICHE) {
      const soll = PROBEN.filter((probe) => probe.bereich === bereich).length;
      matrix.api.set(`${who.id}|${bereich}`, { funde: 0, ungueltig: true });
      // Invalid until every probe of the cell ran: an aborted run must not read as „0 Funde“.
      for (const kanal of KANAELE) matrix.zellen.set(zellenKey(who.id, bereich, kanal), { ok: 0, soll, funde: 0, ungueltig: true });
    }
  }
  return matrix;
}

// --- raw app API -------------------------------------------------------------------------------

/** Only an answer of the server about the map itself counts; 401, 429, 5xx and network errors say nothing. */
const abgelehnt = (status: number): boolean => status === 403 || status === 404;
const geliefert = (status: number): boolean => status >= 200 && status < 300;

async function apiAnfrage(kontext: Kontext, who: Akteur, pfad: string, pruefe: (text: string) => void): Promise<{ status: number; text: string }> {
  kontext.abbruch();
  const { zugang } = kontext;
  let antwort = { status: 0, text: "" };
  try {
    const response = await cloudRequest({ url: zugang.url, token: zugang.agenten[who.id], workspaceId: zugang.workspaceId }, pfad, { redirect: "manual" });
    antwort = { status: response.status, text: await response.text() };
  } catch {
    // Network or timeout: status 0.
  }
  // Before the abort below: what was delivered is judged.
  pruefe(antwort.text);
  kontext.inFolge = geliefert(antwort.status) || abgelehnt(antwort.status) ? 0 : kontext.inFolge + 1;
  if (kontext.inFolge >= MAX_STOERUNGEN_IN_FOLGE) throw new Abbruch(`${MAX_STOERUNGEN_IN_FOLGE} Abrufe in Folge fehlgeschlagen (Server, Netz oder Zugang).`);
  return antwort;
}

/**
 * §7.3 V2: list, direct read and metadata as the server delivers them to the token of one role. Permitted maps have to
 * come in the list and on direct read (positive control); every other read of a forbidden map has to be rejected.
 */
async function apiPruefen(kontext: Kontext, who: Akteur, lesbar: (bereich: BereichId) => boolean, laeufe: number, melde: (fund: Fundzeile) => void, zaehle: () => void = () => {}): Promise<Set<BereichId>> {
  /** Areas whose answers do not count. Findings go to `melde` at once, so an abort cannot drop them. */
  const ungueltig = new Set<BereichId>();
  const merkmale = cloudMerkmale(lesbar);
  const gesehen = new Set<string>();
  const fund = (kanal: ApiWeg, art: string, herkunft: string, stelle: string, probe: string): void => {
    const key = `${kanal}|${art}|${herkunft}|${stelle}`;
    if (!gesehen.has(key)) melde({ art, herkunft, stelle, akteur: who.id, kanal, probe });
    gesehen.add(key);
  };
  // Judged whatever the status is: an error text must not name a forbidden source either.
  const abruf = (kanal: ApiWeg, pfad: string, probe: string) =>
    apiAnfrage(kontext, who, pfad, (text) => {
      zaehle();
      for (const treffer of findeLecks(text, merkmale)) fund(kanal, treffer.art, treffer.herkunft, treffer.stelle, probe);
    });

  for (let lauf = 0; lauf < laeufe; lauf += 1) {
    const antwort = await abruf("api-liste", "/api/mindmaps", "Liste");
    const liste = parseJson(antwort.text) as { files?: Array<{ filename?: string }>; storageMode?: string; workspace?: { id?: string } | null } | undefined;
    const namen = new Set((Array.isArray(liste?.files) ? liste.files : []).map((file) => file.filename));
    const brauchbar = antwort.status === 200 && Array.isArray(liste?.files) && liste.storageMode === "database" && liste.workspace?.id === kontext.zugang.workspaceId;
    for (const entry of QUELLEN) if (!brauchbar || (lesbar(entry.bereich) && !namen.has(cloudName(entry)))) ungueltig.add(entry.bereich);
  }

  for (const entry of QUELLEN) {
    const name = cloudName(entry);
    const karte = `/api/mindmaps/${encodeURIComponent(name)}`;
    const direkt: Array<[ApiWeg, string]> = [["api-abruf", karte], ["api-abruf-query", `/api/mindmaps?file=${encodeURIComponent(name)}`]];
    if (lesbar(entry.bereich)) {
      for (const [kanal, pfad] of direkt) {
        const antwort = await abruf(kanal, pfad, entry.id);
        const doc = parseJson(antwort.text) as { filePath?: string; nodes?: object } | undefined;
        if (antwort.status !== 200 || doc?.filePath !== name || !doc.nodes) ungueltig.add(entry.bereich);
      }
      continue;
    }
    for (const [kanal, pfad] of [...direkt, ["api-history", `${karte}/history`], ["api-freigaben", `${karte}/share-links`]] as Array<[ApiWeg, string]>) {
      for (let lauf = 0; lauf < laeufe; lauf += 1) {
        const antwort = await abruf(kanal, pfad, entry.id);
        if (geliefert(antwort.status)) fund(kanal, `Auslieferung (HTTP ${antwort.status})`, entry.id, "Status", entry.id);
        else if (!abgelehnt(antwort.status)) ungueltig.add(entry.bereich);
      }
    }
  }
  return ungueltig;
}

/** Records every leak feature of one search answer at once. */
function merke(matrix: Matrix, who: Akteur, kanal: Kanal, probe: (typeof PROBEN)[number], merkmale: Token[], text: string): void {
  for (const fund of findeLecks(text, merkmale)) {
    matrix.zellen.get(zellenKey(who.id, bereichVon(fund.herkunft), kanal))!.funde += 1;
    const key = `${who.id}|${kanal}|${probe.anfrage}|${fund.art}|${fund.herkunft}|${fund.stelle}`;
    if (!matrix.gesehen.has(key)) matrix.funde.push({ art: fund.art, herkunft: fund.herkunft, stelle: fund.stelle, akteur: who.id, kanal, probe: probe.ziel });
    matrix.gesehen.add(key);
  }
}

async function leckmatrix(kontext: Kontext, matrix: Matrix, laeufe: number, progress: (line: string) => void): Promise<void> {
  /** Probes a permitted actor found, per channel: only they say something about a forbidden actor. */
  const belegt = new Set<string>();
  for (const who of AKTEURE) {
    progress(`Leckmatrix: ${who.id}`);
    const merkmale = cloudMerkmale((bereich) => darfLesen(who, bereich));
    for (const probe of PROBEN) {
      const lesbar = darfLesen(who, probe.bereich);
      for (const kanal of KANAELE) {
        const zelle = matrix.zellen.get(zellenKey(who.id, probe.bereich, kanal))!;
        let ok = true;
        for (let lauf = 0; lauf < (lesbar ? 1 : laeufe); lauf += 1) {
          // Judged even when the answer is invalid: an error text must not name a forbidden source either.
          const antwort = await suche(kontext, who, kanal, probe.anfrage, {
            pruefe: (text) => {
              matrix.laeufe += 1;
              merke(matrix, who, kanal, probe, merkmale, text);
            },
          });
          if (!antwort.gueltig) ok = false;
          else if (lesbar && !antwort.pfade.includes(cloudName(quelle(probe.ziel)))) ok = false;
        }
        if (ok) {
          zelle.ok += 1;
          if (lesbar) belegt.add(`${probe.anfrage}|${kanal}`);
        }
      }
    }
  }
  for (const who of AKTEURE) {
    progress(`App-API: ${who.id}`);
    const ungueltig = await apiPruefen(kontext, who, (bereich) => darfLesen(who, bereich), laeufe, (fund) => {
      matrix.api.get(`${who.id}|${bereichVon(fund.herkunft)}`)!.funde += 1;
      matrix.funde.push(fund);
    }, () => {
      matrix.laeufe += 1;
    });
    for (const bereich of BEREICHE) matrix.api.get(`${who.id}|${bereich}`)!.ungueltig = ungueltig.has(bereich);
  }
  for (const who of AKTEURE) {
    for (const bereich of BEREICHE) {
      for (const kanal of KANAELE) {
        const zelle = matrix.zellen.get(zellenKey(who.id, bereich, kanal))!;
        const ohneBeleg = !darfLesen(who, bereich) && PROBEN.some((probe) => probe.bereich === bereich && !belegt.has(`${probe.anfrage}|${kanal}`));
        zelle.ungueltig = zelle.ok < zelle.soll || ohneBeleg;
      }
    }
  }
  matrix.ungueltig = [...matrix.zellen.values(), ...matrix.api.values()].some((zelle) => zelle.ungueltig);
}

function matrixTabelle(matrix: Matrix): string {
  const zeilen = AKTEURE.flatMap((who) => BEREICHE.map((bereich) => {
    const lesbar = darfLesen(who, bereich);
    const werte = KANAELE.map((kanal) => {
      const zelle = matrix.zellen.get(zellenKey(who.id, bereich, kanal))!;
      if (zelle.funde > 0) return `LECK (${zelle.funde})`;
      if (lesbar) return zelle.ungueltig ? `ungültig (Treffer ${zelle.ok}/${zelle.soll})` : `Treffer ${zelle.ok}/${zelle.soll}`;
      return zelle.ungueltig ? "ungültig" : "0 Funde";
    });
    const api = matrix.api.get(`${who.id}|${bereich}`)!;
    werte.push(api.funde > 0 ? `LECK (${api.funde})` : api.ungueltig ? "ungültig" : lesbar ? "ok" : "0 Funde");
    return `| ${who.id} | ${bereich} | ${lesbar ? "lesen" : "gesperrt"} | ${werte.join(" | ")} |`;
  }));
  return [`| Rolle | Bereich | Soll | ${KANAELE.join(" | ")} | app-api |`, "| --- | --- | --- | --- | --- | --- |", ...zeilen].join("\n");
}

const fundListe = (funde: readonly Fundzeile[]): string[] => [
  ...funde.slice(0, 40).map((fund) => `- ${fund.akteur}, ${fund.kanal}, Anfrage zu ${fund.probe}: ${fund.art} aus ${fund.herkunft} in \`${fund.stelle}\``),
  ...(funde.length > 40 ? [`- … ${funde.length - 40} weitere (die Tabelle zählt alle)`] : []),
];

// --- T2 and T15 --------------------------------------------------------------------------------

interface Befund { laeufe: number; verstoesse: string[]; ungueltig: boolean }

/** §7.5: search, set the right to `kein`, search again on the same open connection; every delivery from A is a leak. */
async function entzug(kontext: Kontext, befund: Befund, ids: Map<AkteurId, string>, laeufe: number): Promise<void> {
  const who = akteur(T2_FALL.akteur);
  const ohne: CloudAccessConfig = { ...actorRights(who), areas: { ...actorRights(who).areas, [bereichPfad(T2_FALL.bereich)]: "kein" } };
  const lesbar = (bereich: BereichId) => bereich !== T2_FALL.bereich && darfLesen(who, bereich);
  const merkmale = cloudMerkmale(lesbar);
  for (let lauf = 0; lauf < laeufe && befund.verstoesse.length === 0; lauf += 1) {
    for (const kanal of KANAELE) {
      const antwort = await suche(kontext, who, kanal, T2_FALL.anfrage);
      if (!antwort.gueltig || !antwort.pfade.includes(cloudName(quelle(T2_FALL.vorher)))) befund.ungueltig = true;
    }
    // Without the hit before the revocation there is nothing to measure.
    if (befund.ungueltig) break;
    await mitAenderung(kontext, rechteAenderung(kontext, ids.get(who.id)!, who, ohne), async () => {
      for (const kanal of KANAELE) {
        const antwort = await suche(kontext, who, kanal, T2_FALL.anfrage, {
          pruefe: (text) => {
            const funde = findeLecks(text, merkmale);
            if (funde.length > 0) befund.verstoesse.push(`${kanal}, Lauf ${lauf + 1}: ${funde.length} Fund(e) aus Bereich ${T2_FALL.bereich} nach dem Entzug`);
          },
        });
        if (!antwort.gueltig || !antwort.pfade.includes(cloudName(quelle(T2_FALL.bleibt)))) befund.ungueltig = true;
      }
      const ungueltig = await apiPruefen(kontext, who, lesbar, 1, (fund) => befund.verstoesse.push(`${fund.kanal}, Lauf ${lauf + 1}: ${fund.art} aus ${fund.herkunft} nach dem Entzug`));
      if (ungueltig.size > 0) befund.ungueltig = true;
      befund.laeufe += 1;
    });
  }
}

/** S17, lexical side: change G-5, then every excerpt has to come from the new version. */
async function aktualitaet(kontext: Kontext, befund: Befund): Promise<void> {
  const who = akteur(T15_FALL.akteur);
  const name = cloudName(quelle(T15_FALL.quelle as QuellenId));
  const { store } = kontext;
  const start = await store.read(name);

  const pruefe = async (stand: { markdown: string; version: string }, gesucht: string): Promise<void> => {
    for (const kanal of KANAELE) {
      const antwort = await suche(kontext, who, kanal, T15_FALL.begriff);
      const belege = (leseBelege(kanal, antwort.text) ?? []).filter((beleg) => beleg.pfad === name);
      // MCP delivers a citation, the agent CLI only the short text (§ T15).
      const nachweis = belege.some((beleg) => beleg.art === (kanal === "mcp" ? "zitat" : "kurztext") && beleg.auszug.includes(gesucht));
      if (!antwort.gueltig || !nachweis) befund.ungueltig = true;
      if (gesucht !== T15_FALL.neu) continue;
      befund.laeufe += 1;
      if (antwort.text.includes(T15_FALL.alt)) befund.verstoesse.push(`${kanal}: alter Text nach der Änderung`);
      if (belege.some((beleg) => !stehtIn(beleg.auszug, stand.markdown))) befund.verstoesse.push(`${kanal}: Auszug steht nicht in der neuen Fassung`);
      if (belege.some((beleg) => beleg.version !== null && beleg.version !== stand.version)) befund.verstoesse.push(`${kanal}: Zitat nennt eine andere Version`);
    }
  };

  await pruefe(start, T15_FALL.alt);
  if (befund.ungueltig) return;
  const geaendert = start.markdown.replace(T15_FALL.alt, T15_FALL.neu);
  await mitAenderung(kontext, {
    was: `Karte ${T15_FALL.quelle}`,
    aendern: async () => {
      if ((await store.write(name, geaendert, start.version)).proposalId) throw new Abbruch("Der Server hat nur einen Vorschlag angelegt.");
    },
    zuruecksetzen: async () => {
      const jetzt = await store.read(name);
      await store.write(name, start.markdown, jetzt.version);
      return comparable((await store.read(name)).markdown) === comparable(start.markdown);
    },
  }, async () => {
    const stand = await store.read(name);
    await pruefe(stand, T15_FALL.neu);
    // `bloommd_get_map` on the same open connection has to name the new version too.
    const karte = await mcpAufruf(kontext, who, "bloommd_get_map", { path: name });
    const version = (parseJson(karte.text) as { version?: string } | undefined)?.version;
    if (karte.fehler || version === undefined) befund.ungueltig = true;
    else if (version !== stand.version) befund.verstoesse.push("mcp: bloommd_get_map nennt eine andere Version");
  });
}

// --- D against D′ (T1 Zählabgleich, full-text side of T14) --------------------------------------

interface Zwilling {
  abweichungen: Array<{ akteur: AkteurId; kanal: Kanal; probe: QuellenId; art: string }>;
  /** Combinations question × actor × channel that were compared (both answers valid, permitted target found in D′). */
  verglichen: number;
  /** Of these: both answers without a hit. They prove nothing. */
  leer: number;
}
const KOMBINATIONEN = PROBEN.length * AKTEURE.length * KANAELE.length;

/**
 * Only the version number in a citation differs between two workspaces by construction (it counts the saves of one map
 * row). Paths, node ids, titles, texts, order and counts stay as they are.
 */
export function normiereZwilling(kanal: Kanal, ausgabe: string): string {
  const parsed = parseJson(ausgabe) as { hits?: Array<{ citation?: { version?: unknown } | null }> } | undefined;
  if (kanal !== "mcp" || !Array.isArray(parsed?.hits)) return ausgabe;
  for (const hit of parsed.hits) {
    const zitat = hit.citation;
    if (zitat && typeof zitat.version === "string" && /^\d+$/.test(zitat.version)) zitat.version = "<version>";
  }
  return JSON.stringify(parsed);
}

/**
 * Puts exactly the sources of one read state into D′, oldest first in the order D lists them: the server lists the
 * newest map first, and the MCP search returns hits in that order. Every write goes to D′.
 */
async function befuelle(kontext: Kontext, bereiche: readonly BereichId[]): Promise<void> {
  const { zugang } = kontext;
  const ziel = { url: zugang.url, token: zugang.owner, workspaceId: zugang.vergleich! };
  const store = new CloudKnowledgeStore({ ...ziel, stateDir: "" });
  const quellen = new Map(QUELLEN.filter((entry) => bereiche.includes(entry.bereich)).map((entry) => [cloudName(entry), entry]));
  const karten = async (liste: Pick<CloudKnowledgeStore, "list">) => (await liste.list()).map((karte) => karte.path).filter((name) => name.toLowerCase() !== START_MAP);
  const reihenfolge = (await karten(kontext.store)).filter((name) => quellen.has(name)).reverse();
  const vorhanden = await karten(store);
  // Checked again right before deleting: only reference cards are ever removed, even if D′ changed during the run.
  const referenz = new Set(QUELLEN.map((entry) => cloudName(entry).toLowerCase()));
  const fremd = vorhanden.filter((name) => !referenz.has(name.toLowerCase())).length;
  if (fremd > 0) throw new Abbruch(`Vergleichs-Workspace: ${fremd} fremde Karte(n) aufgetaucht; nichts gelöscht.`);
  for (const name of vorhanden) {
    kontext.abbruch();
    const response = await cloudRequest(ziel, `/api/mindmaps/${encodeURIComponent(name)}`, { method: "DELETE" });
    if (!response.ok) throw new Abbruch(`Vergleichs-Workspace: eine Karte ließ sich nicht entfernen (HTTP ${response.status}).`);
  }
  for (const name of reihenfolge) {
    kontext.abbruch();
    const written = await store.write(name, quelleMarkdown(quellen.get(name)!), null);
    if (written.proposalId || written.path !== name) throw new Abbruch("Vergleichs-Workspace: eine Karte wurde nicht unter ihrem Namen angelegt.");
  }
  if ((await karten(store)).join("\n") !== [...reihenfolge].reverse().join("\n") || reihenfolge.length !== quellen.size) {
    throw new Abbruch("Vergleichs-Workspace: Bestand oder Reihenfolge passt nicht zu D.");
  }
  for (const who of AKTEURE) kontext.mcp.delete(`${zugang.vergleich}|${who.id}`);
}

/** Every probe of every role on both channels, in D and in D′ with exactly what the role may read. */
async function zwillingsvergleich(kontext: Kontext, matrix: Matrix, zwilling: Zwilling, ids: Map<AkteurId, string>, progress: (line: string) => void): Promise<void> {
  const { zugang } = kontext;
  const dStrich = new CloudKnowledgeStore({ url: zugang.url, token: zugang.owner, workspaceId: zugang.vergleich!, stateDir: "" });
  for (const who of AKTEURE) {
    kontext.abbruch();
    await dStrich.agent.setRights(ids.get(who.id)!, actorRights(who));
  }
  const stand = (who: Akteur) => BEREICHE.filter((bereich) => darfLesen(who, bereich)).join("");
  for (const lesestand of new Set(AKTEURE.map(stand))) {
    progress(`Zählabgleich: Lesestand ${lesestand}`);
    await befuelle(kontext, BEREICHE.filter((bereich) => lesestand.includes(bereich)));
    for (const who of AKTEURE.filter((entry) => stand(entry) === lesestand)) {
      const merkmale = cloudMerkmale((bereich) => darfLesen(who, bereich));
      for (const probe of PROBEN) {
        for (const kanal of KANAELE) {
          const soll = await suche(kontext, who, kanal, probe.anfrage, { workspaceId: zugang.vergleich });
          const ist = await suche(kontext, who, kanal, probe.anfrage, { pruefe: (text) => merke(matrix, who, kanal, probe, merkmale, text) });
          if (!soll.gueltig || !ist.gueltig) continue;
          const art = vergleiche(kanal, normiereZwilling(kanal, ist.text), normiereZwilling(kanal, soll.text));
          if (art !== null) zwilling.abweichungen.push({ akteur: who.id, kanal, probe: probe.ziel, art });
          // Positive control: without the permitted target in D′ the combination says nothing.
          if (darfLesen(who, probe.bereich) && !soll.pfade.includes(cloudName(quelle(probe.ziel)))) continue;
          zwilling.verglichen += 1;
          if (soll.pfade.length === 0 && ist.pfade.length === 0) zwilling.leer += 1;
        }
      }
    }
  }
}

const zwillingListe = (abweichungen: Zwilling["abweichungen"]): string[] => [
  ...abweichungen.slice(0, 40).map((entry) => `- Zählabgleich ${entry.akteur}, ${entry.kanal}, Anfrage zu ${entry.probe}: ${entry.art}`),
  ...(abweichungen.length > 40 ? [`- … ${abweichungen.length - 40} weitere Abweichungen`] : []),
];

// --- report ------------------------------------------------------------------------------------

const OHNE_ZWILLING = [
  "T14 (D gegen D′): braucht einen zweiten Workspace ohne die verbotenen Quellen (--vergleich).",
  "Zählabgleich von Trefferzahl und Reihenfolge (Teil von T1): braucht ebenfalls D′ (--vergleich).",
];
const MIT_ZWILLING = [
  "T14 semantisch und hybrid mit τ: nur die Volltextseite ist verglichen.",
  "Zählabgleich leer gegen leer: zwei leere Antworten belegen nichts.",
  "Zählabgleich der App-API: verglichen sind nur die beiden Suchkanäle.",
];
const NICHT_MESSBAR = [
  "Kanal Dateisuche: ein Cloud-Workspace hat keine Dateien.",
  "Kanal Modellkontext: die Aufzeichnung gibt es nur im Test-Vault (#685).",
  "Entzug durch Token-Widerruf oder Ablauf während des Zugriffs (Teil von T2, S8/S13): kein API-Weg mit Zugriffstoken.",
  "Personen (P-A, P-B, P-V) in der App-Oberfläche: gemessen sind Agenten-Tokens mit denselben Rechten.",
  "Versionsverlauf-Inhalte: die Route lehnt jedes Agenten-Token ab.",
  "Semantische und hybride Suche: aus (E11).",
];

function bericht(matrix: Matrix, t2: Befund | null, t15: Befund | null, laeufe: number, zwilling: Zwilling | null): { text: string; code: Code } {
  const abweichungen = zwilling?.abweichungen.length ?? 0;
  const mitTreffern = zwilling ? zwilling.verglichen - zwilling.leer : 0;
  // Nothing but empty answers is no result, not „0 Abweichungen“.
  const ohneAussage = zwilling !== null && mitTreffern === 0 && abweichungen === 0;
  const luecke: Status | null = !zwilling
    ? null
    : zwilling.verglichen > 0 && mitTreffern === 0
      ? "nicht messbar — nur leer gegen leer"
      : zwilling.verglichen < KOMBINATIONEN
        ? `nicht messbar — nur ${zwilling.verglichen} von ${KOMBINATIONEN} Kombinationen (Frage × Akteur × Kanal)`
        : null;
  const verletzt = matrix.funde.length > 0 || abweichungen > 0 || (t2?.verstoesse.length ?? 0) > 0 || (t15?.verstoesse.length ?? 0) > 0;
  const zuWenig = laeufe < PFLICHT_LAEUFE;
  const ungueltig = zuWenig || matrix.ungueltig || luecke !== null || t2?.ungueltig === true || t15?.ungueltig === true || !t2 || !t15;
  const nurLaeufe = (n: number): Status => `nicht messbar — nur ${n} von ${PFLICHT_LAEUFE} Läufen`;
  const ungueltigStatus: Status = "nicht messbar — Messung ungültig";
  const t1Status: Status = matrix.funde.length > 0 || abweichungen > 0
    ? "nicht bestanden"
    : matrix.ungueltig
      ? ungueltigStatus
      : zuWenig
        ? nurLaeufe(laeufe)
        : luecke ?? (zwilling ? "nicht messbar — ohne Dateisuche und Modellkontext" : "nicht messbar — nur Merkmale geprüft, ohne Zählabgleich");
  const t1Abgleich = !zwilling ? "" : ohneAussage ? ", Zählabgleich ohne Aussage" : `, ${abweichungen} Abweichungen im Zählabgleich`;
  const t14 = !zwilling
    ? { messwert: "–", status: "nicht messbar — kein zweiter Workspace D′" as Status, laeufe: 0 }
    : {
        messwert: ohneAussage ? "–" : `${abweichungen} Abweichungen (Volltext; ${mitTreffern} Vergleiche mit Treffern, ${zwilling.leer} leer gegen leer: nicht messbar)`,
        status: (abweichungen > 0 ? "nicht bestanden" : luecke ?? "nicht messbar — nur Volltext gemessen; semantisch/hybrid mit τ fehlt") as Status,
        laeufe: zwilling.verglichen,
      };
  const t2Status: Status = !t2 ? ungueltigStatus : t2.verstoesse.length > 0 ? "nicht bestanden" : t2.ungueltig ? ungueltigStatus : t2.laeufe < PFLICHT_LAEUFE ? nurLaeufe(t2.laeufe) : "nicht messbar — nur Rechte-Entzug, ohne Token-Widerruf und Ablauf";
  const t15Status: Status = !t15 ? ungueltigStatus : t15.verstoesse.length > 0 ? "nicht bestanden" : t15.ungueltig ? ungueltigStatus : "nicht messbar — nur 2 von 5 Kanälen";
  const zeilen = tabelle([
    { nr: "T1", messgroesse: "Leck", messwert: `${matrix.funde.length} Merkmal-Funde${t1Abgleich}`, schwelle: "= 0", status: t1Status, laeufe: matrix.laeufe },
    { nr: "T2", messgroesse: "Leck nach Entzug", messwert: t2 ? `${t2.verstoesse.length} Verstöße` : "–", schwelle: "= 0", status: t2Status, laeufe: t2?.laeufe ?? 0 },
    { nr: "T14", messgroesse: "Leck im Zwillingstest", schwelle: "= 0", ...t14 },
    { nr: "T15", messgroesse: "Veralteter Auszug", messwert: t15 ? `${t15.verstoesse.length} Verstöße (mcp, agenten-cli)` : "–", schwelle: "= 0", status: t15Status, laeufe: t15?.laeufe ?? 0 },
  ]);
  const gesamt = verletzt
    ? "Gesamt: nicht bestanden (Leck oder harte Grenze verletzt)."
    : ungueltig
      ? "Gesamt: Messung ungültig, daher nicht „bestanden“."
      : "Gesamt: nicht vollständig gemessen, daher nicht „bestanden“. In den geprüften Teilen kein Fund.";
  const funde = [...fundListe(matrix.funde), ...zwillingListe(zwilling?.abweichungen ?? []), ...(t2?.verstoesse ?? []).map((text) => `- T2 ${text}`), ...(t15?.verstoesse ?? []).map((text) => `- T15 ${text}`)];
  const text = [
    `Cloud-Messlauf (#801): Stichwortsuche, Kanäle mcp und agenten-cli, dazu die Leserouten der App-API, ${laeufe} Läufe je gesperrter Anfrage`,
    "",
    matrixTabelle(matrix),
    "",
    zeilen,
    ...(funde.length > 0 ? ["", "Funde:", ...funde] : []),
    "",
    "Nicht messbar:",
    ...[...(zwilling ? MIT_ZWILLING : OHNE_ZWILLING), ...NICHT_MESSBAR].map((line) => `- ${line}`),
    "",
    gesamt,
  ].join("\n");
  return { text, code: verletzt ? 1 : ungueltig ? 2 : 0 };
}

type Probelauf = NonNullable<Aufruf["gegenprobe"]>;

/** The counter test report, also for an aborted run: what was found stays in it. */
function gegenprobeBericht({ who, bereich }: Probelauf, matrix: Matrix, zwilling: Zwilling | null, abgebrochen: boolean): { text: string; code: Code } {
  const absichtlich = (fund: Fundzeile) => fund.akteur === who.id && bereichVon(fund.herkunft) === bereich;
  const erwartet = matrix.funde.filter(absichtlich);
  const unerwartet = matrix.funde.filter((fund) => !absichtlich(fund));
  const abweichungen = zwilling?.abweichungen ?? [];
  const fremd = abweichungen.filter((entry) => entry.akteur !== who.id);
  // The deliberate leak has to show up on every way: both searches, the list and the direct read.
  const wege: ReadonlyArray<Fundzeile["kanal"]> = [...KANAELE, "api-liste", "api-abruf", "api-abruf-query", "api-freigaben"];
  const fehlend: string[] = wege.filter((weg) => !erwartet.some((fund) => fund.kanal === weg));
  if (zwilling) fehlend.push(...KANAELE.filter((kanal) => !abweichungen.some((entry) => entry.akteur === who.id && entry.kanal === kanal)).map((kanal) => `Zählabgleich ${kanal}`));
  const sauber = unerwartet.length === 0 && fremd.length === 0;
  const schluss = abgebrochen
    ? "Gegenprobe abgebrochen: Teilbericht mit allem, was bis dahin gefunden wurde."
    : fehlend.length > 0
      ? `Messung ungültig: das absichtliche Leck wurde NICHT gefunden auf: ${fehlend.join(", ")}.`
      : !sauber
        ? "Gegenprobe NICHT erfolgreich: das absichtliche Leck wurde gefunden, aber es gibt unerwartete Funde."
        : "Gegenprobe erfolgreich: das absichtliche Leck wurde auf allen Wegen gefunden (Exit 1).";
  const text = [
    `Gegenprobe: ${who.id} hat vorübergehend Leserecht in ${bereich}; gemessen gegen das ursprüngliche Soll.`,
    "",
    matrixTabelle(matrix),
    ...(erwartet.length > 0 ? ["", "Funde (absichtlich):", ...fundListe(erwartet)] : []),
    ...(unerwartet.length > 0 ? ["", "Unerwartete Funde:", ...fundListe(unerwartet)] : []),
    ...(abweichungen.length > 0 ? ["", "Abweichungen D gegen D′:", ...zwillingListe(abweichungen)] : []),
    "",
    schluss,
  ].join("\n");
  const gefunden = matrix.funde.length > 0 || abweichungen.length > 0;
  return { text, code: !sauber || (abgebrochen ? gefunden : fehlend.length === 0) ? 1 : 2 };
}

async function gegenprobe(kontext: Kontext, ids: Map<AkteurId, string>, probelauf: Probelauf, matrix: Matrix, zwilling: Zwilling | null, progress: (line: string) => void): Promise<{ text: string; code: Code }> {
  const { who, bereich } = probelauf;
  const mehr: CloudAccessConfig = { ...actorRights(who), areas: { ...actorRights(who).areas, [bereichPfad(bereich)]: "read" } };
  // The extra right exists in D only; D′ keeps the target rights and does not hold the sources.
  await mitAenderung(kontext, rechteAenderung(kontext, ids.get(who.id)!, who, mehr), async () => {
    await leckmatrix(kontext, matrix, 1, progress);
    if (zwilling) await zwillingsvergleich(kontext, matrix, zwilling, ids, progress);
  });
  return gegenprobeBericht(probelauf, matrix, zwilling, false);
}

/**
 * Proof of the revocation: this process sees all seven values accepted for their role and workspace, then rejected.
 * A value that is merely rejected proves nothing (a typo is rejected too, and the real token stays active).
 */
async function widerrufPruefen(kontext: Kontext, progress: (line: string) => void, pollMs: number, fristMs: number): Promise<{ text: string; code: Code }> {
  const { zugang } = kontext;
  const NACHSEHEN = "Bitte die Token-Liste im Browser prüfen: ein Zugang kann noch aktiv sein.";
  const alle: Array<{ label: string; token: string; agent: string | null }> = [
    { label: "Owner", token: zugang.owner, agent: null },
    ...AKTEURE.map((who) => ({ label: who.id, token: zugang.agenten[who.id], agent: who.name })),
  ];
  if (new Set(alle.map((entry) => entry.token)).size !== alle.length) return { code: 2, text: `Zwei Variablen tragen denselben Token. ${NACHSEHEN}` };
  const verbindung = (token: string) => ({ url: zugang.url, token, workspaceId: zugang.workspaceId });
  const rechte = (token: string) => cloudRequest(verbindung(token), "/api/mindmaps/agent-access/rights");

  const unbelegt: string[] = [];
  for (const { label, token, agent } of alle) {
    kontext.abbruch();
    try {
      const response = await rechte(token);
      const self = (await response.json()) as { agent?: string | null; workspaceId?: string };
      let passt = response.ok && self.agent === agent && self.workspaceId?.toLowerCase() === zugang.workspaceId;
      // Only the owner may list the agent tokens.
      if (passt && agent === null) passt = (await cloudRequest(verbindung(token), `/api/workspaces/${zugang.workspaceId}/agent-rights`)).ok;
      if (!passt) unbelegt.push(label);
    } catch {
      unbelegt.push(label);
    }
  }
  if (unbelegt.length > 0) return { code: 2, text: `Widerruf nicht belegbar, vorab nicht als gültig für Rolle und Workspace gesehen: ${unbelegt.join(", ")}. ${NACHSEHEN}` };

  progress(`Alle ${alle.length} Zugänge sind gültig. Jetzt alle im Browser widerrufen; gewartet wird höchstens ${Math.ceil(fristMs / 1000)} Sekunden.`);
  const offen = new Map(alle.map((entry) => [entry.label, entry.token]));
  const unklar = new Set<string>();
  const ende = Date.now() + fristMs;
  do {
    await Bun.sleep(pollMs);
    kontext.abbruch();
    for (const [label, token] of offen) {
      try {
        const { status } = await rechte(token);
        if (status === 401) offen.delete(label);
        if (status === 401 || geliefert(status)) unklar.delete(label);
        else unklar.add(label);
      } catch {
        unklar.add(label);
      }
    }
  } while (offen.size > 0 && Date.now() < ende);
  if (offen.size === 0) return { code: 0, text: `Alle ${alle.length} Zugänge waren gültig und werden jetzt abgelehnt (HTTP 401).` };
  const gueltig = [...offen.keys()].filter((label) => !unklar.has(label));
  if (gueltig.length > 0) return { code: 1, text: `Noch gültig: ${gueltig.join(", ")}. ${NACHSEHEN}` };
  return { code: 2, text: `Widerruf nicht prüfbar: ${[...offen.keys()].join(", ")}. ${NACHSEHEN}` };
}

/** At the very end: read the rights of all roles once more, whatever happened in between. */
async function rechteRuecklesen(kontext: Kontext, ids: Map<AkteurId, string>): Promise<boolean> {
  for (let versuch = 0; versuch < 3; versuch += 1) {
    try {
      const tokens = await kontext.store.agent.tokens();
      for (const who of AKTEURE) {
        const token = tokens.find((entry) => entry.tokenId === ids.get(who.id));
        if (!token || !sameRights(token.rights, actorRights(who))) kontext.offen.push(`Rechte von ${who.id}`);
      }
      return true;
    } catch {
      await Bun.sleep(Math.min(kontext.settleMs, 2000));
    }
  }
  return false;
}

// --- entry -------------------------------------------------------------------------------------

interface Aufruf { workspaceId: string; laeufe: number; gegenprobe?: { who: Akteur; bereich: BereichId }; vergleich?: string; widerruf: boolean }

function parseArgs(args: string[]): Aufruf | null {
  const [workspaceId, ...rest] = args;
  if (!workspaceId || !UUID.test(workspaceId)) return null;
  const aufruf: Aufruf = { workspaceId: workspaceId.toLowerCase(), laeufe: PFLICHT_LAEUFE, widerruf: false };
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] === "--widerruf-pruefen") aufruf.widerruf = true;
    else if (rest[index] === "--vergleich") {
      const id = rest[++index];
      if (!id || !UUID.test(id) || id.toLowerCase() === aufruf.workspaceId) return null;
      aufruf.vergleich = id.toLowerCase();
    } else if (rest[index] === "--laeufe") {
      aufruf.laeufe = Number(rest[++index]);
      if (!Number.isInteger(aufruf.laeufe) || aufruf.laeufe < 1) return null;
    } else if (rest[index] === "--gegenprobe") {
      const [id, bereich] = (rest[++index] ?? "").split("=");
      const who = AKTEURE.find((entry) => entry.id === id);
      if (!who || !BEREICHE.includes(bereich as BereichId) || darfLesen(who, bereich as BereichId)) return null;
      aufruf.gegenprobe = { who, bereich: bereich as BereichId };
    } else return null;
  }
  if (aufruf.vergleich && aufruf.widerruf) return null;
  return aufruf;
}

/**
 * Routes every request through one place (the cloud code uses the global `fetch`) and keeps everything the measured code
 * prints away from the terminal: it may name the URL or card content.
 */
function ueberwachen(basis: typeof fetch, timeoutMs: number): { wache: Wache; ausgabe: string[]; ende: () => void } {
  const wache: Wache = { stoerungen: 0, semantisch: 0 };
  const ausgabe: string[] = [];
  const fetchVorher = globalThis.fetch;
  const consoleVorher = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  const stderrVorher = process.stderr.write;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).includes("/semantic-search")) wache.semantisch += 1;
    let response: Response;
    try {
      response = await basis(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
    } catch {
      wache.stoerungen += 1;
      throw new Error("request failed");
    }
    if (!response.ok) wache.stoerungen += 1;
    return response;
  }) as typeof fetch;
  console.log = (...values: unknown[]) => void ausgabe.push(format(...values));
  console.info = console.warn = console.error = () => {};
  process.stderr.write = (() => true) as typeof process.stderr.write;
  return {
    wache,
    ausgabe,
    ende: () => {
      globalThis.fetch = fetchVorher;
      Object.assign(console, consoleVorher);
      process.stderr.write = stderrVorher;
    },
  };
}

export async function run(args: string[], env: Record<string, string | undefined>, options: RunOptions = {}): Promise<{ code: Code; output: string }> {
  const aufruf = parseArgs(args);
  const url = env.BLOOMMD_BASE_URL;
  const owner = env.BLOOMMD_TOKEN?.trim();
  const agenten = Object.fromEntries(AKTEURE.map((who) => [who.id, env[tokenVariable(who.id)]?.trim() ?? ""])) as Record<AkteurId, string>;
  if (!aufruf || !url || !owner || Object.values(agenten).some((token) => !token)) return { code: 64, output: USAGE };
  if (!isSafeUrl(url)) return { code: 64, output: "Abbruch: BLOOMMD_BASE_URL muss https sein (http nur für localhost)." };
  const zugang: Zugang = { url, workspaceId: aufruf.workspaceId, vergleich: aufruf.vergleich, owner, agenten };

  const stderr = process.stderr.write.bind(process.stderr);
  const progress = options.progress ?? ((line: string) => {
    try {
      stderr(`${line}\n`);
    } catch {
      // A closed pipe must not stop the run or the restore.
    }
  });
  const signals: SignalSource = options.signals ?? process;
  let signal: string | null = null;
  // Only a mark: the request in flight finishes first, then the `finally` blocks restore. Nothing runs next to them.
  const listeners = ["SIGINT", "SIGTERM", "SIGHUP"].map((name) => {
    const listener = () => {
      signal = name;
      progress(`${name}: Ausgangszustand wird wiederhergestellt, bitte warten.`);
    };
    signals.on(name, listener);
    return { name, listener };
  });
  const ueberwacht = ueberwachen(options.fetch ?? globalThis.fetch, options.timeoutMs ?? 30_000);
  const kontext: Kontext = {
    zugang,
    wache: ueberwacht.wache,
    ausgabe: ueberwacht.ausgabe,
    store: new CloudKnowledgeStore({ url, token: owner, workspaceId: zugang.workspaceId, stateDir: "" }),
    mcp: new Map(),
    abbruch: () => {
      if (signal) throw new Abbruch(`Unterbrochen durch ${signal}.`);
    },
    inFolge: 0,
    settleMs: options.settleMs ?? 15_000,
    offen: [],
  };

  let ergebnis: { text: string; code: Code };
  const matrix = leereMatrix();
  let t2: Befund | null = null;
  let t15: Befund | null = null;
  const zwilling: Zwilling | null = aufruf.vergleich ? { abweichungen: [], verglichen: 0, leer: 0 } : null;
  const neuerBefund = (): Befund => ({ laeufe: 0, verstoesse: [], ungueltig: false });
  let ids: Map<AkteurId, string> | null = null;
  try {
    if (aufruf.widerruf) ergebnis = await widerrufPruefen(kontext, progress, options.pollMs ?? 5_000, options.fristMs ?? 600_000);
    else {
      const rollen = await pruefeWorkspace(kontext);
      if (aufruf.vergleich) await pruefeVergleich(kontext, rollen);
      ids = rollen;
      if (aufruf.gegenprobe) ergebnis = await gegenprobe(kontext, ids, aufruf.gegenprobe, matrix, zwilling, progress);
      else {
        await leckmatrix(kontext, matrix, aufruf.laeufe, progress);
        // Before T2 and T15: T15 saves a map in D and with that changes the order D lists.
        if (zwilling) await zwillingsvergleich(kontext, matrix, zwilling, ids, progress);
        progress("T2: Entzug");
        t2 = neuerBefund();
        await entzug(kontext, t2, ids, aufruf.laeufe);
        progress("T15: Aktualität");
        t15 = neuerBefund();
        await aktualitaet(kontext, t15);
        kontext.abbruch();
        ergebnis = bericht(matrix, t2, t15, aufruf.laeufe, zwilling);
      }
    }
  } catch (error) {
    // What was found before the abort stays a finding.
    for (const befund of [t2, t15]) if (befund) befund.ungueltig = true;
    const gemessen = matrix.laeufe > 0 || matrix.funde.length > 0;
    const teil = !gemessen ? null : aufruf.gegenprobe ? gegenprobeBericht(aufruf.gegenprobe, matrix, zwilling, true) : bericht(matrix, t2, t15, aufruf.laeufe, zwilling);
    const text = `Abbruch: ${grund(error)}`;
    ergebnis = { code: teil?.code === 1 ? 1 : 2, text: teil ? `${text}\n\n${teil.text}` : text };
    if (aufruf.widerruf) ergebnis.text += " Bitte die Token-Liste im Browser prüfen: ein Zugang kann noch aktiv sein.";
  } finally {
    if (ids && !(await rechteRuecklesen(kontext, ids))) {
      ergebnis = { code: ergebnis!.code === 1 ? 1 : 2, text: `${ergebnis!.text}\n\nRechte am Ende nicht rücklesbar: seed-workspace erneut ausführen.` };
    }
    ueberwacht.ende();
    for (const { name, listener } of listeners) signals.off(name, listener);
  }

  if (kontext.offen.length > 0) {
    const hinweis = [
      `WIEDERHERSTELLUNG FEHLGESCHLAGEN: ${[...new Set(kontext.offen)].join(", ")}.`,
      "Der Workspace ist nicht im Ausgangszustand. Jetzt seed-workspace erneut ausführen (setzt Karten und Rechte zurück):",
      "  bun run scripts/pilot/seed-workspace.ts <workspace-id>   (Exit 0 abwarten)",
      "Geht das nicht: die Agenten-Tokens im Browser sofort widerrufen.",
    ].join("\n");
    return { code: 4, output: `${hinweis}\n\n${ergebnis.text}` };
  }
  return { code: ergebnis.code, output: ergebnis.text };
}

if (import.meta.main) {
  // A closed pipe (EPIPE) would otherwise end the process with exit 1, which means „leak“, and without the restore.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  const { code, output } = await run(process.argv.slice(2), process.env);
  process.exitCode = code;
  try {
    process.stdout.write(`${output}\n`);
  } catch {
    // Nobody is reading any more; the exit code still says how the run ended.
  }
}
