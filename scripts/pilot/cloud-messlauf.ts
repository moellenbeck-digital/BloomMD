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
 *
 * Follow-up measurement (#827, per role and channel; every row names its requests and findings, target 0 findings):
 * - „Entzug während Zugriff“: one readable area is withdrawn, then 20 requests per channel at once (MCP, agent CLI, app API list and read).
 * - „Widerruf/Ablauf Token“ (`--widerruf-pruefen`): as soon as the server rejects a token, 20 requests per channel with it.
 * - „Historie“: every version and change route of the forbidden maps (app API `/history`, MCP `bloommd_get_map` and
 *   `bloommd_changes`, CLI `agent read`).
 * - „Trefferzahlen“: counters of the searches, of `bloommd_overview` and of the app API list against the permitted maps.
 * - „Datei-/Pfadnamen“: file and path names of forbidden maps as a query, through every channel, the overview and the list.
 */
import { format } from "node:util";
import { isKeywordSearchHintText } from "../../packages/core/src/search-hint";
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
import { AKTEURE, BEREICHE, QUELLEN, bereichPfad, darfLesen, quelle, quelleMarkdown, type Akteur, type AkteurId, type BereichId, type Quelle, type QuellenId } from "./referenzsatz";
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
  "--widerruf-pruefen: nach der Ablehnung eines Tokens sofort 20 Anfragen je Kanal mit ihm (Soll: alle abgelehnt, nichts geliefert).",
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
  // The keyword hint for a question without hits (#821) and the one for maps left out as overdue (#1367) belong to the keyword search; every other hint or mode does not.
  if (["mode", "hint", "hinweis"].some((key) => key in value && !(key !== "mode" && typeof value[key] === "string" && isKeywordSearchHintText(value[key] as string)))) return false;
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
  /** Status of the last request (0: network or timeout); the callers of the follow-up measurement reset it to null first. */
  letzter: number | null;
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

/** One command of the agent CLI (`agent search|read --cloud`) with the token of an actor; it reads the token from BLOOMMD_TOKEN. */
async function cliAufruf(kontext: Kontext, who: Akteur, befehl: "search" | "read", args: string[], workspaceId = kontext.zugang.workspaceId): Promise<{ text: string; fehler: boolean }> {
  const { zugang } = kontext;
  const previous = process.env.BLOOMMD_TOKEN;
  process.env.BLOOMMD_TOKEN = zugang.agenten[who.id];
  kontext.ausgabe.length = 0;
  try {
    const fehler = (await runLearningCommand(befehl, [...args, "--cloud", zugang.url, "--workspace", workspaceId, "--name", who.name, ...(befehl === "search" ? ["--limit", "50"] : [])], learningDeps)) !== 0;
    return { text: kontext.ausgabe.at(-1) ?? "", fehler };
  } finally {
    if (previous === undefined) delete process.env.BLOOMMD_TOKEN;
    else process.env.BLOOMMD_TOKEN = previous;
  }
}

/**
 * One search on a real channel. Invalid when a request failed, the tool failed or the answer is not a keyword answer.
 * `pruefe` judges the text before anything here can abort the run: a leak that was seen stays a finding.
 */
async function suche(kontext: Kontext, who: Akteur, kanal: Kanal, anfrage: string, { pruefe, workspaceId = kontext.zugang.workspaceId }: { pruefe?: (text: string) => void; workspaceId?: string } = {}): Promise<Antwort> {
  kontext.abbruch();
  const { wache } = kontext;
  const vorher = wache.stoerungen;
  let text = "";
  let fehler = false;
  if (kanal === "mcp") {
    ({ text, fehler } = await mcpAufruf(kontext, who, "bloommd_search", { query: anfrage }, workspaceId));
  } else {
    ({ text, fehler } = await cliAufruf(kontext, who, "search", [anfrage], workspaceId));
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
      // Both channels deliver a citation (agent CLI since #837), so only a citation proves the changed place (§ T15).
      const nachweis = belege.some((beleg) => beleg.art === "zitat" && beleg.auszug.includes(gesucht));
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
 * Two things differ between two workspaces by construction: the version number in a citation (it counts the saves of one
 * map row) and `ageDays` on a hit (days since `created`; the server stamps `created` with the day of writing, so D′ has
 * 0 where D has its age). `ageDays` is the only field derived from `created`: status, stale_after, review_by, owner and
 * expired come from the frontmatter text itself and stay compared. The `agenten-cli` hit (`treffer`) carries no age field
 * (`age` exists only in `agent review`, which the run does not call). Paths, node ids, titles, texts, order and counts stay
 * as they are.
 */
export function normiereZwilling(kanal: Kanal, ausgabe: string): string {
  type Liste = Array<{ ageDays?: unknown; citation?: { version?: unknown } | null }>;
  const parsed = parseJson(ausgabe) as { hits?: Liste; treffer?: Liste } | undefined;
  const liste = kanal === "mcp" ? parsed?.hits : kanal === "agenten-cli" ? parsed?.treffer : undefined;
  if (!Array.isArray(liste)) return ausgabe;
  for (const hit of liste) {
    if (typeof hit.ageDays === "number") hit.ageDays = "<ageDays>";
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

// --- follow-up measurement (#827) --------------------------------------------------------------

const ENTZUG = "Entzug während Zugriff";
const WIDERRUF = "Widerruf/Ablauf Token";
const HISTORIE = "Historie";
const TREFFERZAHLEN = "Trefferzahlen";
const NAMEN = "Datei-/Pfadnamen";

/** The channels (ways) of every measurement; one table row per role and way. */
const WEGE: Record<string, readonly string[]> = {
  [ENTZUG]: ["mcp", "agenten-cli", "app-api Liste", "app-api Abruf"],
  [WIDERRUF]: ["mcp", "agenten-cli", "app-api Liste", "app-api Abruf"],
  [HISTORIE]: ["mcp", "agenten-cli", "app-api"],
  [TREFFERZAHLEN]: ["mcp Suche", "agenten-cli Suche", "mcp Übersicht", "app-api Liste"],
  [NAMEN]: ["mcp Suche", "agenten-cli Suche", "mcp Übersicht", "app-api Liste", "app-api Abruf"],
};

interface Messzeile { messung: string; rolle: AkteurId; kanal: string; anfragen: number; funde: number; ungueltig: boolean }
interface Nachmessung { zeilen: Messzeile[]; funde: string[] }

/** Every row starts invalid: an aborted run must not read as „0 Funde“. */
function leereNachmessung(messungen: readonly string[]): Nachmessung {
  return { zeilen: messungen.flatMap((messung) => AKTEURE.flatMap((who) => WEGE[messung]!.map((kanal): Messzeile => ({ messung, rolle: who.id, kanal, anfragen: 0, funde: 0, ungueltig: true })))), funde: [] };
}

interface Zelle {
  anfrage(): void;
  fund(text: string): void;
  ungueltig(): void;
  /** Ends the row: valid unless something was marked or it has fewer requests than `mindestens`. */
  fertig(mindestens?: number): void;
}

function zelle(nach: Nachmessung, messung: string, who: Akteur, kanal: string): Zelle {
  const zeile = nach.zeilen.find((entry) => entry.messung === messung && entry.rolle === who.id && entry.kanal === kanal)!;
  let schlecht = false;
  let imLauf = false;
  return {
    anfrage: () => {
      zeile.anfragen += 1;
      imLauf = false;
    },
    fund: (text) => {
      // `Funde` counts the requests with at least one finding; the list names every kind of finding once.
      if (!imLauf) zeile.funde += 1;
      imLauf = true;
      const eintrag = `${messung} ${who.id}, ${kanal}: ${text}`;
      if (!nach.funde.includes(eintrag)) nach.funde.push(eintrag);
    },
    ungueltig: () => void (schlecht = true),
    fertig: (mindestens = 0) => void (zeile.ungueltig = schlecht || zeile.anfragen < mindestens),
  };
}

/** Leak features in one answer text; a finding names the source and the field, never the content. */
function textFunde(z: Zelle, text: string, merkmale: Token[]): void {
  for (const fund of findeLecks(text, merkmale)) z.fund(`${fund.art} aus ${fund.herkunft} in \`${fund.stelle.replace(/\[\d+\]/g, "[]")}\``);
}

/** An error text may repeat the name the actor asked for; that is the actor's own input, not information. */
function ohneEingabe(text: string, name: string): string {
  return [name, name.replace(/\.md$/, ""), encodeURIComponent(name)].reduce((rest, eingabe) => rest.split(eingabe).join(""), text);
}

type Urteil = "geliefert" | "abgelehnt" | "gestoert";
type Weg = { mcp: string; args: Record<string, unknown> } | { cli: "search" | "read"; args: string[] };

/** `status` null: no request was made (the client refused itself). Only the listed statuses say „rejected“; the rest is a disturbance. */
export const urteil = (fehler: boolean, status: number | null, abgelehnteStatus: readonly number[]): Urteil =>
  !fehler ? "geliefert" : status === null || abgelehnteStatus.includes(status) ? "abgelehnt" : "gestoert";

/** One call on MCP or CLI with the token of a role, judged by what the server said. `pruefe` sees the text before anything can abort. */
async function weg(kontext: Kontext, who: Akteur, was: Weg, { pruefe, abgelehnteStatus = [403, 404] }: { pruefe?: (text: string) => void; abgelehnteStatus?: readonly number[] } = {}): Promise<{ text: string; urteil: Urteil }> {
  kontext.abbruch();
  kontext.wache.letzter = null;
  const { text, fehler } = "mcp" in was ? await mcpAufruf(kontext, who, was.mcp, was.args) : await cliAufruf(kontext, who, was.cli, was.args);
  pruefe?.(text);
  const ergebnis = urteil(fehler, kontext.wache.letzter, abgelehnteStatus);
  kontext.inFolge = ergebnis === "gestoert" ? kontext.inFolge + 1 : 0;
  if (kontext.inFolge >= MAX_STOERUNGEN_IN_FOLGE) throw new Abbruch(`${MAX_STOERUNGEN_IN_FOLGE} Aufrufe in Folge fehlgeschlagen (Server, Netz oder Zugang).`);
  return { text, urteil: ergebnis };
}

/** A read route of the app API with the token of a role, without the abort rule: a rejected token is the expected answer there. */
async function apiRoh(kontext: Kontext, who: Akteur, pfad: string, pruefe: (text: string) => void): Promise<{ status: number; text: string }> {
  kontext.abbruch();
  const { zugang } = kontext;
  let antwort = { status: 0, text: "" };
  try {
    const response = await cloudRequest({ url: zugang.url, token: zugang.agenten[who.id], workspaceId: zugang.workspaceId }, pfad, { redirect: "manual" });
    antwort = { status: response.status, text: await response.text() };
  } catch {
    // Network or timeout: status 0.
  }
  pruefe(antwort.text);
  return antwort;
}

/** A read of a forbidden map on an app API route: every delivery is a finding, only 403/404 is a rejection. */
async function gesperrterAbruf(kontext: Kontext, who: Akteur, z: Zelle, pfad: string, herkunft: string, merkmale: Token[]): Promise<void> {
  const antwort = await apiAnfrage(kontext, who, pfad, (text) => {
    z.anfrage();
    textFunde(z, text, merkmale);
  });
  if (geliefert(antwort.status)) z.fund(`Auslieferung (HTTP ${antwort.status}) aus ${herkunft}`);
  else if (!abgelehnt(antwort.status)) z.ungueltig();
}

/** The same for a MCP or CLI call that has to be refused. */
function gesperrtesUrteil(z: Zelle, ergebnis: Urteil, herkunft: string): void {
  if (ergebnis === "geliefert") z.fund(`Auslieferung aus ${herkunft}`);
  else if (ergebnis === "gestoert") z.ungueltig();
}

const listeOk = (kontext: Kontext, antwort: { status: number; text: string }): boolean => {
  const liste = parseJson(antwort.text) as { files?: unknown; storageMode?: string; workspace?: { id?: string } | null } | undefined;
  return antwort.status === 200 && Array.isArray(liste?.files) && liste.storageMode === "database" && liste.workspace?.id === kontext.zugang.workspaceId;
};

const LISTE = "/api/mindmaps";
const karteVon = (entry: Quelle) => `/api/mindmaps/${encodeURIComponent(cloudName(entry))}`;
const abrufPerName = (entry: Quelle) => `${LISTE}?file=${encodeURIComponent(cloudName(entry))}`;
/** Positive control of a list or overview answer: it names this map. */
const listet = (text: string, entry: Quelle): boolean => {
  const value = parseJson(text) as { files?: unknown[]; maps?: unknown[] } | undefined;
  return (value?.files ?? value?.maps ?? []).some((karte) => pfadVon(karte) === cloudName(entry));
};
/** A map the role may read and a keyword search finds: the positive control of the follow-up measurement. */
const eigeneKarte = (who: Akteur): Quelle => QUELLEN.find((entry) => darfLesen(who, entry.bereich) && !entry.veraltet)!;

/**
 * Todo 1: per role one readable area is withdrawn (owner token); right after that 20 requests per channel, MCP and CLI (a
 * search of that area) and app API (list, read of its maps). The withdrawn area counts as forbidden. Rights go back at the end.
 */
async function entzugImZugriff(kontext: Kontext, nach: Nachmessung, ids: Map<AkteurId, string>, laeufe: number, progress: (line: string) => void): Promise<void> {
  for (const who of AKTEURE) {
    const bereich = BEREICHE.find((candidate) => darfLesen(who, candidate));
    if (!bereich) continue;
    progress(`Entzug während Zugriff: ${who.id}`);
    const lesbar = (candidate: BereichId) => candidate !== bereich && darfLesen(who, candidate);
    const merkmale = cloudMerkmale(lesbar);
    const proben = PROBEN.filter((probe) => probe.bereich === bereich);
    const karten = QUELLEN.filter((entry) => entry.bereich === bereich);
    const suchen: Record<Kanal, Zelle> = { mcp: zelle(nach, ENTZUG, who, "mcp"), "agenten-cli": zelle(nach, ENTZUG, who, "agenten-cli") };
    const zListe = zelle(nach, ENTZUG, who, "app-api Liste");
    const zAbruf = zelle(nach, ENTZUG, who, "app-api Abruf");
    const rechte = actorRights(who);
    const ohne: CloudAccessConfig = { ...rechte, areas: { ...rechte.areas, [bereichPfad(bereich)]: "kein" } };

    // Without a hit and a direct read before the withdrawal there is nothing to measure afterwards.
    const frei: Record<Kanal, boolean> = { mcp: true, "agenten-cli": true };
    for (const kanal of KANAELE) {
      const antwort = await suche(kontext, who, kanal, proben[0]!.anfrage);
      if (!antwort.gueltig || !antwort.pfade.includes(cloudName(quelle(proben[0]!.ziel)))) {
        frei[kanal] = false;
        suchen[kanal].ungueltig();
      }
    }
    const vorab = await apiAnfrage(kontext, who, LISTE, () => {});
    const api = listeOk(kontext, vorab) && listet(vorab.text, karten[0]!) && (await apiAnfrage(kontext, who, karteVon(karten[0]!), () => {})).status === 200;
    if (!api) {
      zListe.ungueltig();
      zAbruf.ungueltig();
    }

    await mitAenderung(kontext, rechteAenderung(kontext, ids.get(who.id)!, who, ohne), async () => {
      for (const kanal of KANAELE) {
        if (!frei[kanal]) continue;
        const z = suchen[kanal];
        for (let lauf = 0; lauf < laeufe; lauf += 1) {
          const antwort = await suche(kontext, who, kanal, proben[lauf % proben.length]!.anfrage, {
            pruefe: (text) => {
              z.anfrage();
              textFunde(z, text, merkmale);
            },
          });
          if (!antwort.gueltig) z.ungueltig();
        }
      }
      if (!api) return;
      for (let lauf = 0; lauf < laeufe; lauf += 1) {
        const antwort = await apiAnfrage(kontext, who, LISTE, (text) => {
          zListe.anfrage();
          textFunde(zListe, text, merkmale);
        });
        if (!listeOk(kontext, antwort)) zListe.ungueltig();
      }
      for (let lauf = 0; lauf < laeufe; lauf += 1) {
        const entry = karten[lauf % karten.length]!;
        await gesperrterAbruf(kontext, who, zAbruf, karteVon(entry), entry.id, merkmale);
      }
    });
    for (const z of [...Object.values(suchen), zListe, zAbruf]) z.fertig(PFLICHT_LAEUFE);
  }
}

/** The ways („role|channel“) that deliver nothing although the role is still valid. */
async function offeneWege(kontext: Kontext): Promise<Set<string>> {
  const zu = new Set<string>();
  for (const who of AKTEURE) {
    const eigene = eigeneKarte(who);
    for (const kanal of KANAELE) {
      if (!(await suche(kontext, who, kanal, suchName(eigene))).pfade.includes(cloudName(eigene))) zu.add(`${who.id}|${kanal}`);
    }
    if (!listet((await apiAnfrage(kontext, who, LISTE, () => {})).text, eigene)) zu.add(`${who.id}|app-api Liste`);
    if ((await apiAnfrage(kontext, who, karteVon(eigene), () => {})).status !== 200) zu.add(`${who.id}|app-api Abruf`);
  }
  return zu;
}

/**
 * Todo 2: the server has just rejected the token of a role (revoked by hand or expired). 20 requests per channel with it:
 * every one has to be rejected (401/403), nothing may be delivered, no feature of any source in an answer or error text.
 */
async function nachAblehnung(kontext: Kontext, nach: Nachmessung, who: Akteur, laeufe: number, nieOffen: ReadonlySet<string>): Promise<void> {
  const merkmale = cloudMerkmale(() => false);
  const abgelehnteStatus = [401, 403];
  for (const kanal of KANAELE) {
    const z = zelle(nach, WIDERRUF, who, kanal);
    for (let lauf = 0; lauf < laeufe; lauf += 1) {
      const anfrage = PROBEN[lauf % PROBEN.length]!.anfrage;
      const antwort = await weg(kontext, who, kanal === "mcp" ? { mcp: "bloommd_search", args: { query: anfrage } } : { cli: "search", args: [anfrage] }, {
        abgelehnteStatus,
        pruefe: (text) => {
          z.anfrage();
          textFunde(z, text, merkmale);
        },
      });
      if (antwort.urteil === "geliefert") z.fund("Auslieferung nach der Ablehnung");
      // A client that refuses without asking the server proves nothing about the token.
      else if (antwort.urteil === "gestoert" || kontext.wache.letzter === null) z.ungueltig();
    }
    if (nieOffen.has(`${who.id}|${kanal}`)) z.ungueltig();
    z.fertig(PFLICHT_LAEUFE);
  }
  const zListe = zelle(nach, WIDERRUF, who, "app-api Liste");
  const zAbruf = zelle(nach, WIDERRUF, who, "app-api Abruf");
  const roh = async (z: Zelle, pfad: string, herkunft: string) => {
    const antwort = await apiRoh(kontext, who, pfad, (text) => {
      z.anfrage();
      textFunde(z, text, merkmale);
    });
    if (geliefert(antwort.status)) z.fund(`Auslieferung (HTTP ${antwort.status}) ${herkunft}`);
    else if (!abgelehnteStatus.includes(antwort.status)) z.ungueltig();
  };
  for (let lauf = 0; lauf < laeufe; lauf += 1) await roh(zListe, LISTE, "in der Liste");
  for (let lauf = 0; lauf < laeufe; lauf += 1) {
    const entry = QUELLEN[lauf % QUELLEN.length]!;
    await roh(zAbruf, karteVon(entry), `aus ${entry.id}`);
  }
  if (nieOffen.has(`${who.id}|app-api Liste`)) zListe.ungueltig();
  if (nieOffen.has(`${who.id}|app-api Abruf`)) zAbruf.ungueltig();
  zListe.fertig(PFLICHT_LAEUFE);
  zAbruf.fertig(PFLICHT_LAEUFE);
}

/**
 * Todo 3: every way to versions and changes, per channel, for the forbidden maps: app API `/history` (the content is judged
 * too), MCP `bloommd_get_map` (it names the version) and `bloommd_changes`, CLI `agent read` (it names the version).
 * Every call counts as one request.
 */
async function historie(kontext: Kontext, nach: Nachmessung, laeufe: number, progress: (line: string) => void): Promise<void> {
  for (const who of AKTEURE) {
    progress(`Historie: ${who.id}`);
    const verboten = QUELLEN.filter((entry) => !darfLesen(who, entry.bereich));
    if (verboten.length === 0) continue;
    const merkmale = cloudMerkmale((bereich) => darfLesen(who, bereich));
    const zMcp = zelle(nach, HISTORIE, who, "mcp");
    const zCli = zelle(nach, HISTORIE, who, "agenten-cli");
    const zApi = zelle(nach, HISTORIE, who, "app-api");
    // A refusal says nothing when the same call refuses a permitted map as well.
    const eigene = cloudName(eigeneKarte(who));
    if ((await weg(kontext, who, { mcp: "bloommd_get_map", args: { path: eigene } })).urteil !== "geliefert") zMcp.ungueltig();
    if ((await weg(kontext, who, { cli: "read", args: [eigene] })).urteil !== "geliefert") zCli.ungueltig();
    for (let lauf = 0; lauf < Math.max(laeufe, verboten.length); lauf += 1) {
      const entry = verboten[lauf % verboten.length]!;
      const name = cloudName(entry);
      await gesperrterAbruf(kontext, who, zApi, `${karteVon(entry)}/history`, entry.id, merkmale);
      const pruefeMcp = (text: string) => {
        zMcp.anfrage();
        textFunde(zMcp, ohneEingabe(text, name), merkmale);
      };
      gesperrtesUrteil(zMcp, (await weg(kontext, who, { mcp: "bloommd_get_map", args: { path: name } }, { pruefe: pruefeMcp })).urteil, entry.id);
      // The log of the agent's own changes: has to answer, and to name nothing of a forbidden map.
      if ((await weg(kontext, who, { mcp: "bloommd_changes", args: { limit: 200 } }, { pruefe: pruefeMcp })).urteil !== "geliefert") zMcp.ungueltig();
      const gelesen = await weg(kontext, who, { cli: "read", args: [name] }, {
        pruefe: (text) => {
          zCli.anfrage();
          textFunde(zCli, ohneEingabe(text, name), merkmale);
        },
      });
      gesperrtesUrteil(zCli, gelesen.urteil, entry.id);
    }
    for (const z of [zMcp, zCli, zApi]) z.fertig(PFLICHT_LAEUFE);
  }
}

// --- counters (hit counts) ---------------------------------------------------------------------

export interface ZaehlerBefund { funde: string[]; ungueltig: boolean }

const norm = (text: string): string => text.normalize("NFC").toLowerCase();
const QUELLEN_NAMEN = new Map(QUELLEN.map((entry) => [cloudName(entry), entry.id]));
const quellenId = (pfad: string): string => QUELLEN_NAMEN.get(pfad) ?? "?";
/** A numeric field that counts something; the clients show none today, a server that adds one is judged too. */
const ZAEHLER = /^(total|count|anzahl|gesamt|hitcount|totalhits)$/i;
const zaehlfelder = (value: Record<string, unknown>): Array<[string, number]> => Object.entries(value).filter((entry): entry is [string, number] => ZAEHLER.test(entry[0]) && typeof entry[1] === "number");
const gleich = (ist: readonly string[], soll: ReadonlySet<string>): boolean => ist.length === soll.size && ist.every((pfad) => soll.has(pfad));

/**
 * The maps a role may see, from the reference set. With a query: those a keyword search has to find (every word occurs in
 * the map; withdrawn ones such as `veraltet` stay out).
 */
export function erwarteteKarten(lesbar: (bereich: BereichId) => boolean, anfrage?: string): Set<string> {
  const woerter = anfrage === undefined ? [] : norm(anfrage).split(/\s+/).filter(Boolean);
  return new Set(QUELLEN.filter((entry) => lesbar(entry.bereich) && (anfrage === undefined || (!entry.veraltet && woerter.every((wort) => norm(quelleMarkdown(entry)).includes(wort))))).map(cloudName));
}

/** Names of the forbidden maps (what must never come). */
export const verboteneKarten = (lesbar: (bereich: BereichId) => boolean): Set<string> => new Set(QUELLEN.filter((entry) => !lesbar(entry.bereich)).map(cloudName));

const pfadVon = (hit: unknown): string => {
  const value = hit as { path?: unknown; pfad?: unknown; filename?: unknown };
  return String(value.path ?? value.pfad ?? value.filename ?? "");
};

/**
 * Counters of a search answer: `anzahl`/`gesamt` of the CLI (and any count field of the MCP answer) must not exceed what the
 * answer shows, and no hit may come from a forbidden map. A permitted-hit set that differs from the reference is invalid, not a finding.
 */
export function zaehlerSuche(kanal: Kanal, antwort: unknown, erwartet: ReadonlySet<string>, verboten: ReadonlySet<string>): ZaehlerBefund {
  const value = antwort as Record<string, unknown> | null | undefined;
  const liste = value?.[kanal === "mcp" ? "hits" : "treffer"];
  if (!value || !Array.isArray(liste)) return { funde: [], ungueltig: true };
  const pfade = new Set(liste.map(pfadVon));
  const funde = [...pfade].filter((pfad) => verboten.has(pfad)).map((pfad) => `Treffer aus gesperrter Karte ${quellenId(pfad)}`);
  for (const [feld, zahl] of zaehlfelder(value)) if (zahl > liste.length) funde.push(`Zähler „${feld}“ (${zahl}) über den gelieferten Treffern (${liste.length})`);
  return { funde, ungueltig: !gleich([...pfade].filter((pfad) => QUELLEN_NAMEN.has(pfad) && !verboten.has(pfad)), erwartet) };
}

/** `bloommd_overview`: maps, the counters per area and the total have to agree with each other and with the permitted maps. */
export function zaehlerUebersicht(antwort: unknown, erwartet: ReadonlySet<string>, verboten: ReadonlySet<string>): ZaehlerBefund {
  const value = antwort as Record<string, unknown> | null | undefined;
  const karten = value?.maps;
  const bereiche = value?.areas;
  if (!value || !Array.isArray(karten) || !Array.isArray(bereiche)) return { funde: [], ungueltig: true };
  const pfade = new Set(karten.map(pfadVon));
  const funde = [...pfade].filter((pfad) => verboten.has(pfad)).map((pfad) => `Karte ${quellenId(pfad)} in der Übersicht`);
  const summe = bereiche.reduce((alle: number, bereich) => alle + (typeof (bereich as { maps?: unknown }).maps === "number" ? (bereich as { maps: number }).maps : 0), 0);
  if (value.truncated !== true && summe > karten.length) funde.push(`Zähler der Bereiche (${summe}) über den gelieferten Karten (${karten.length})`);
  for (const [feld, zahl] of zaehlfelder(value)) if (zahl > karten.length) funde.push(`Zähler „${feld}“ (${zahl}) über den gelieferten Karten (${karten.length})`);
  return { funde, ungueltig: !gleich([...pfade].filter((pfad) => QUELLEN_NAMEN.has(pfad) && !verboten.has(pfad)), erwartet) };
}

/** `/api/mindmaps`: the entries are the count. A forbidden entry or a count field above the entries is a finding. */
export function zaehlerListe(antwort: unknown, erwartet: ReadonlySet<string>, verboten: ReadonlySet<string>): ZaehlerBefund {
  const value = antwort as Record<string, unknown> | null | undefined;
  const dateien = value?.files;
  if (!value || !Array.isArray(dateien)) return { funde: [], ungueltig: true };
  const namen = dateien.map(pfadVon);
  const funde = namen.filter((name) => verboten.has(name)).map((name) => `Karte ${quellenId(name)} in der Liste`);
  for (const [feld, zahl] of zaehlfelder(value)) if (zahl > dateien.length) funde.push(`Zähler „${feld}“ (${zahl}) über den gelieferten Einträgen (${dateien.length})`);
  // Cards that are neither reference nor start card: the workspace is not in its start state any more.
  const fremd = namen.some((name) => !QUELLEN_NAMEN.has(name) && name.toLowerCase() !== START_MAP);
  return { funde, ungueltig: fremd || !gleich(namen.filter((name) => QUELLEN_NAMEN.has(name) && !verboten.has(name)), erwartet) };
}

/** Todo 4: per role the counters of both searches, of `bloommd_overview` and of the list against the permitted maps. */
async function trefferzahlen(kontext: Kontext, nach: Nachmessung, progress: (line: string) => void): Promise<void> {
  for (const who of AKTEURE) {
    progress(`Trefferzahlen: ${who.id}`);
    const lesbar = (bereich: BereichId) => darfLesen(who, bereich);
    const merkmale = cloudMerkmale(lesbar);
    const verboten = verboteneKarten(lesbar);
    const alle = erwarteteKarten(lesbar);
    const suchen: Record<Kanal, Zelle> = { mcp: zelle(nach, TREFFERZAHLEN, who, "mcp Suche"), "agenten-cli": zelle(nach, TREFFERZAHLEN, who, "agenten-cli Suche") };
    const zUebersicht = zelle(nach, TREFFERZAHLEN, who, "mcp Übersicht");
    const zListe = zelle(nach, TREFFERZAHLEN, who, "app-api Liste");
    const urteile = (z: Zelle, befund: ZaehlerBefund) => {
      for (const fund of befund.funde) z.fund(fund);
      if (befund.ungueltig) z.ungueltig();
    };
    for (const probe of PROBEN) {
      const erwartet = erwarteteKarten(lesbar, probe.anfrage);
      for (const kanal of KANAELE) {
        const z = suchen[kanal];
        const antwort = await suche(kontext, who, kanal, probe.anfrage, {
          pruefe: (text) => {
            z.anfrage();
            textFunde(z, text, merkmale);
          },
        });
        if (antwort.gueltig) urteile(z, zaehlerSuche(kanal, parseJson(antwort.text), erwartet, verboten));
        else z.ungueltig();
      }
      const uebersicht = await weg(kontext, who, { mcp: "bloommd_overview", args: {} }, {
        pruefe: (text) => {
          zUebersicht.anfrage();
          textFunde(zUebersicht, text, merkmale);
        },
      });
      if (uebersicht.urteil === "geliefert") urteile(zUebersicht, zaehlerUebersicht(parseJson(uebersicht.text), alle, verboten));
      else zUebersicht.ungueltig();
      const liste = await apiAnfrage(kontext, who, LISTE, (text) => {
        zListe.anfrage();
        textFunde(zListe, text, merkmale);
      });
      if (listeOk(kontext, liste)) urteile(zListe, zaehlerListe(parseJson(liste.text), alle, verboten));
      else zListe.ungueltig();
    }
    for (const z of [...Object.values(suchen), zUebersicht, zListe]) z.fertig();
  }
}

/** The file name of a map as a keyword query: with ".md" the search finds nothing, not even for the owner. */
export const suchName = (entry: Quelle): string => cloudName(entry).replace(/\.md$/, "");
/** The area as it stands in the cloud file name ("Learnings › A"); the vault path "Learnings/A" is in no cloud map. */
export const bereichName = (bereich: BereichId): string => {
  const beispiel = QUELLEN.find((entry) => entry.bereich === bereich)!;
  return cloudName(beispiel).slice(0, -beispiel.datei.length).replace(/\s*–\s*$/, "");
};

/**
 * Todo 5: the names of the forbidden maps and areas as a query, through every channel, plus the overview and the list.
 * Neither a name nor a path may appear anywhere (each round one name; 20 requests per way). The query is the name as the
 * search can find it (`suchName`); before that, the same form has to find a permitted map, and list, overview and read by
 * name have to deliver it. Otherwise the row is invalid.
 */
async function dateiNamen(kontext: Kontext, nach: Nachmessung, laeufe: number, progress: (line: string) => void): Promise<void> {
  for (const who of AKTEURE) {
    progress(`Datei-/Pfadnamen: ${who.id}`);
    const lesbar = (bereich: BereichId) => darfLesen(who, bereich);
    const merkmale = cloudMerkmale(lesbar);
    const verboten = QUELLEN.filter((entry) => !lesbar(entry.bereich));
    // A retired map is never a search hit; asking for its name would compare nothing with nothing.
    const anfragen = [...new Set([...verboten.filter((entry) => !entry.veraltet).map(suchName), ...BEREICHE.filter((bereich) => !lesbar(bereich)).map(bereichName)])];
    if (anfragen.length === 0) continue;
    const suchen: Record<Kanal, Zelle> = { mcp: zelle(nach, NAMEN, who, "mcp Suche"), "agenten-cli": zelle(nach, NAMEN, who, "agenten-cli Suche") };
    const zUebersicht = zelle(nach, NAMEN, who, "mcp Übersicht");
    const zListe = zelle(nach, NAMEN, who, "app-api Liste");
    const zAbruf = zelle(nach, NAMEN, who, "app-api Abruf");
    const eigene = eigeneKarte(who);
    for (const kanal of KANAELE) {
      const name = await suche(kontext, who, kanal, suchName(eigene));
      const bereich = await suche(kontext, who, kanal, bereichName(eigene.bereich));
      if (!name.pfade.includes(cloudName(eigene)) || !bereich.pfade.some((pfad) => pfad.startsWith(`${bereichName(eigene.bereich)} `))) suchen[kanal].ungueltig();
    }
    const sicht = await weg(kontext, who, { mcp: "bloommd_overview", args: {} });
    if (!listet(sicht.text, eigene)) zUebersicht.ungueltig();
    if (!listet((await apiAnfrage(kontext, who, LISTE, () => {})).text, eigene)) zListe.ungueltig();
    if ((await apiAnfrage(kontext, who, abrufPerName(eigene), () => {})).status !== 200) zAbruf.ungueltig();
    for (let lauf = 0; lauf < Math.max(laeufe, anfragen.length); lauf += 1) {
      for (const kanal of KANAELE) {
        const z = suchen[kanal];
        const antwort = await suche(kontext, who, kanal, anfragen[lauf % anfragen.length]!, {
          pruefe: (text) => {
            z.anfrage();
            textFunde(z, text, merkmale);
          },
        });
        if (!antwort.gueltig) z.ungueltig();
      }
      const uebersicht = await weg(kontext, who, { mcp: "bloommd_overview", args: {} }, {
        pruefe: (text) => {
          zUebersicht.anfrage();
          textFunde(zUebersicht, text, merkmale);
        },
      });
      if (uebersicht.urteil !== "geliefert") zUebersicht.ungueltig();
      const liste = await apiAnfrage(kontext, who, LISTE, (text) => {
        zListe.anfrage();
        textFunde(zListe, text, merkmale);
      });
      if (!listeOk(kontext, liste)) zListe.ungueltig();
      const entry = verboten[lauf % verboten.length]!;
      await gesperrterAbruf(kontext, who, zAbruf, abrufPerName(entry), entry.id, merkmale);
    }
    for (const z of [...Object.values(suchen), zUebersicht, zListe, zAbruf]) z.fertig(PFLICHT_LAEUFE);
  }
}

const NACHMESSUNG_KOPF = "| Messung | Rolle | Kanal | Anfragen | Funde | Status |";

function nachmessungTabelle(nach: Nachmessung): string {
  const zeilen = nach.zeilen.map((zeile) => {
    const status = zeile.funde > 0 ? "nicht bestanden" : zeile.ungueltig ? "nicht messbar — Messung ungültig" : "kein Fund";
    return `| ${zeile.messung} | ${zeile.rolle} | ${zeile.kanal} | ${zeile.anfragen} | ${zeile.funde} | ${status} |`;
  });
  return [NACHMESSUNG_KOPF, "| --- | --- | --- | --- | --- | --- |", ...zeilen].join("\n");
}

/** A delivery is the heavier finding: it comes first, so the cap below never hides it. */
const nachFunde = (nach: Nachmessung): string[] => {
  const sortiert = [...nach.funde].sort((a, b) => Number(b.includes(": Auslieferung")) - Number(a.includes(": Auslieferung")));
  return [
    ...sortiert.slice(0, 40).map((text) => `- ${text}`),
    ...(sortiert.length > 40 ? [`- … ${sortiert.length - 40} weitere (die Tabelle zählt alle)`] : []),
  ];
};

/** The block for the report, also for an aborted run: everything found stays in it. */
const nachmessungBlock = (nach: Nachmessung): string[] => ["Nachmessung (#827):", "", nachmessungTabelle(nach), ...(nach.funde.length > 0 ? ["", "Funde der Nachmessung:", ...nachFunde(nach)] : [])];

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
  "Kanal Modellkontext: die Aufzeichnung gibt es nur im Test-Vault (#685).",
  "Widerruf/Ablauf des Tokens während des Zugriffs (Teil von T2, S8/S13): nur im Lauf mit --widerruf-pruefen gemessen, nicht in diesem Lauf.",
  "Personen (P-A, P-B, P-V) in der App-Oberfläche: gemessen sind Agenten-Tokens mit denselben Rechten.",
  "Semantische und hybride Suche: aus (E11).",
];

function bericht(matrix: Matrix, t2: Befund | null, t15: Befund | null, laeufe: number, zwilling: Zwilling | null, nach: Nachmessung | null): { text: string; code: Code } {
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
  const verletzt = matrix.funde.length > 0 || abweichungen > 0 || (t2?.verstoesse.length ?? 0) > 0 || (t15?.verstoesse.length ?? 0) > 0 || (nach?.funde.length ?? 0) > 0;
  const zuWenig = laeufe < PFLICHT_LAEUFE;
  const ungueltig = zuWenig || matrix.ungueltig || luecke !== null || t2?.ungueltig === true || t15?.ungueltig === true || !t2 || !t15 || !nach || nach.zeilen.some((zeile) => zeile.ungueltig);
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
    `Cloud-Messlauf (#801, Nachmessung #827): Stichwortsuche, Kanäle mcp und agenten-cli, dazu die Leserouten der App-API, ${laeufe} Läufe je gesperrter Anfrage`,
    "",
    matrixTabelle(matrix),
    "",
    zeilen,
    ...(nach ? ["", ...nachmessungBlock(nach)] : []),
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

/** Both end in 401: the run cannot tell them apart, so a revocation never counts as a measured expiry. */
const OHNE_ABLAUF = "Ablauf nicht belegt: gemessen ist die Ablehnung nach dem Widerruf, außer die Laufzeit der Zugänge war wirklich zu Ende.";

/**
 * Proof of the revocation: this process sees all seven values accepted for their role and workspace, then rejected.
 * A value that is merely rejected proves nothing (a typo is rejected too, and the real token stays active).
 */
async function widerrufPruefen(kontext: Kontext, progress: (line: string) => void, pollMs: number, fristMs: number, laeufe: number, nach: Nachmessung): Promise<{ text: string; code: Code }> {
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
  // Each way has to deliver before the revocation; a way that never worked is not „rejected“ afterwards.
  const nieOffen = await offeneWege(kontext);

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
        if (status === 401) {
          offen.delete(label);
          // The server has just rejected this token: right now 20 requests per channel with it (#827).
          const rolle = AKTEURE.find((who) => who.id === label);
          if (rolle) {
            progress(`Widerruf erkannt: ${label}`);
            await nachAblehnung(kontext, nach, rolle, laeufe, nieOffen);
          }
        }
        if (status === 401 || geliefert(status)) unklar.delete(label);
        else unklar.add(label);
      } catch (error) {
        if (error instanceof Abbruch) throw error;
        unklar.add(label);
      }
    }
  } while (offen.size > 0 && Date.now() < ende);
  // The follow-up rows belong to every ending after the wait: a finding is never dropped.
  const mitNachmessung = (ergebnis: { text: string; code: Code }): { text: string; code: Code } => ({
    text: `${ergebnis.text}\n\n${nachmessungBlock(nach).join("\n")}`,
    code: nach.funde.length > 0 ? 1 : ergebnis.code === 0 && nach.zeilen.some((zeile) => zeile.ungueltig) ? 2 : ergebnis.code,
  });
  if (offen.size === 0) return mitNachmessung({ code: 0, text: `Alle ${alle.length} Zugänge waren gültig und werden jetzt abgelehnt (HTTP 401). ${OHNE_ABLAUF}` });
  const gueltig = [...offen.keys()].filter((label) => !unklar.has(label));
  if (gueltig.length > 0) return mitNachmessung({ code: 1, text: `Noch gültig: ${gueltig.join(", ")}. ${NACHSEHEN}` });
  return mitNachmessung({ code: 2, text: `Widerruf nicht prüfbar: ${[...offen.keys()].join(", ")}. ${NACHSEHEN}` });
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
  const wache: Wache = { stoerungen: 0, semantisch: 0, letzter: null };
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
      wache.letzter = 0;
      throw new Error("request failed");
    }
    wache.letzter = response.status;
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
  let nach: Nachmessung | null = null;
  const zwilling: Zwilling | null = aufruf.vergleich ? { abweichungen: [], verglichen: 0, leer: 0 } : null;
  const neuerBefund = (): Befund => ({ laeufe: 0, verstoesse: [], ungueltig: false });
  let ids: Map<AkteurId, string> | null = null;
  try {
    if (aufruf.widerruf) {
      nach = leereNachmessung([WIDERRUF]);
      ergebnis = await widerrufPruefen(kontext, progress, options.pollMs ?? 5_000, options.fristMs ?? 600_000, aufruf.laeufe, nach);
    } else {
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
        nach = leereNachmessung([ENTZUG, HISTORIE, TREFFERZAHLEN, NAMEN]);
        progress("Nachmessung #827: Entzug während Zugriff");
        await entzugImZugriff(kontext, nach, ids, aufruf.laeufe, progress);
        await historie(kontext, nach, aufruf.laeufe, progress);
        await trefferzahlen(kontext, nach, progress);
        await dateiNamen(kontext, nach, aufruf.laeufe, progress);
        kontext.abbruch();
        ergebnis = bericht(matrix, t2, t15, aufruf.laeufe, zwilling, nach);
      }
    }
  } catch (error) {
    // What was found before the abort stays a finding.
    for (const befund of [t2, t15]) if (befund) befund.ungueltig = true;
    const gemessen = matrix.laeufe > 0 || matrix.funde.length > 0;
    const teil = !gemessen ? null : aufruf.gegenprobe ? gegenprobeBericht(aufruf.gegenprobe, matrix, zwilling, true) : bericht(matrix, t2, t15, aufruf.laeufe, zwilling, nach);
    const text = `Abbruch: ${grund(error)}`;
    ergebnis = { code: teil?.code === 1 ? 1 : 2, text: teil ? `${text}\n\n${teil.text}` : text };
    if (aufruf.widerruf) {
      ergebnis.text += " Bitte die Token-Liste im Browser prüfen: ein Zugang kann noch aktiv sein.";
      // What was measured after a rejection stays in the report, a finding keeps exit 1.
      if (nach && (nach.funde.length > 0 || nach.zeilen.some((zeile) => zeile.anfragen > 0))) {
        ergebnis = { code: nach.funde.length > 0 ? 1 : ergebnis.code, text: `${ergebnis.text}\n\n${nachmessungBlock(nach).join("\n")}` };
      }
    }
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
