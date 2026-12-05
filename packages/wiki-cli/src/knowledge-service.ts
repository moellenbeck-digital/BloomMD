/**
 * The agent-facing knowledge operations on top of a store: access rules per area, a change log,
 * undo, and proposals that only a person can apply (never the agent itself).
 */
import { AgentLedger, areaCovers, areaKey, areaSegments, cloudAreaOf, vaultAreaPath, type AgentDocuments, type AgentProposal, type AgentRequest } from "@bloommd/core/agent-ledger";
import {
  applyKnowledgeFrontmatter,
  applyKnowledgeNodes,
  effectiveReviewBy,
  isKnowledgeMap,
  compareTaskDue,
  isKnowledgeRetired,
  isRealDate,
  KnowledgeInputError,
  knowledgeDaysBetween,
  knowledgeDecisions,
  type KnowledgeDecision,
  knowledgeLifecycle,
  knowledgeNodeAtLine,
  knowledgeNodeDetail,
  knowledgeAssigneeMatches,
  knowledgeTasks,
  type KnowledgeTaskStatus,
  knowledgeVersion,
  localIsoDay,
  matchesKnowledgeFilter,
  newKnowledgeMap,
  outlineMarkdown,
  parseKnowledgeFrontmatterInput,
  parseKnowledgeNodeInputs,
  parseKnowledgeNodePatch,
  readKnowledgeFrontmatter,
  searchKnowledge,
  searchKnowledgeFrontmatter,
  type KnowledgeAccess,
  type KnowledgeFilter,
  type KnowledgeFrontmatterInput,
  type KnowledgeNodeInput,
} from "@bloommd/core/knowledge";
import {
  addDays,
  isTeamBereichMarkdown,
  isTeamName,
  isTeamTemplateId,
  KNOWLEDGE_TEMPLATES,
  knowledgeTemplate,
  readTeamReviewDays,
  TEAM_AREA_ROOT,
  TEAM_BEREICH_TYPE,
  TEAM_OVERVIEW_TITLE,
  TEAM_TEMPLATE_IDS,
  TEAM_VORLAGE_TYPE,
  TEAM_VORLAGEN_FOLDER,
  teamTemplateDays,
  templateFrontmatter,
  type TeamTemplateId,
} from "@bloommd/core/knowledge-templates";
import { buildWorkspaceIndex } from "@bloommd/core/workspace-index";
import { backlinksFor } from "@bloommd/core/workspace-search";
import { accessFor, CloudKnowledgeStore, foldName, nodeStateFiles, safeSegment, safeVaultPath, type KnowledgeDocument, type KnowledgeStore, VaultKnowledgeStore } from "./knowledge-store";
import type { CloudChange } from "./cloud-agent";
import { HUB_TYPE, hubEntryNodes, hubTitle, isHubMarkdown, mayBeHub, newHubNodes, type HubEntry } from "./ingest-hub";
import { overviewNodes, TEAM_OVERVIEW_DAYS, TEAM_TEMPLATE_NAMES, vorlageNodes } from "./team-bereich";
import { assertIngestDepth, INGEST_MAX_DEPTH, INGEST_SOURCE_REF, IngestSourceDuplicateError, normalizeKnowledgeTitle, planIngestInMap } from "./ingest-in-map";

export interface ChangeMeta {
  reason?: string;
  source?: string;
}

export interface CommitResult {
  path: string;
  mode: "written" | "proposed";
  changeId?: string;
  proposalId?: string;
  version?: string;
  created: string[];
  updated: string[];
  ids: Record<string, string>;
  /** Frontmatter fields this change set (status, stale_after, …). */
  frontmatter?: string[];
}

export interface SearchOptions extends KnowledgeFilter {
  area?: string;
  /** Also return expired maps and maps marked veraltet/ersetzt. */
  includeStale?: boolean;
  /** More tags, all of which a map must carry (in addition to `tag`); like a role plus a topic. */
  tags?: string[];
  limit?: number;
  now?: Date;
}

export interface StaleOptions {
  area?: string;
  tag?: string;
  scope?: string;
  /** Maps that expire within this many days are listed too (default 0: only expired ones). */
  days?: number;
  /** Also list the knowledge maps without `owner` (`withoutOwner` in the result: path, title, area). */
  withoutOwner?: boolean;
  /** Also list nodes whose `updatedAt` lies before this day (YYYY-MM-DD); not with `nodesOlderThanDays`. */
  nodesUpdatedBefore?: string;
  /** Also list nodes whose `updatedAt` lies more than this many days before today. */
  nodesOlderThanDays?: number;
  now?: Date;
}

/** The most nodes `stale` lists; `nodeCount` still counts all of them. */
export const STALE_MAX_NODES = 200;

export interface StaleNode {
  path: string;
  mapTitle: string;
  nodeId: string;
  title: string;
  updatedAt: string;
}

/** The day the node filter of `stale` compares with, or undefined without one; both are checked strictly. */
function staleNodeCutoff({ nodesUpdatedBefore, nodesOlderThanDays, now }: StaleOptions): string | undefined {
  if (nodesUpdatedBefore !== undefined && nodesOlderThanDays !== undefined) throw new KnowledgeInputError("Give nodesUpdatedBefore or nodesOlderThanDays, not both.");
  if (nodesUpdatedBefore !== undefined) {
    if (typeof nodesUpdatedBefore !== "string" || !isRealDate(nodesUpdatedBefore)) throw new KnowledgeInputError("nodesUpdatedBefore must be a real date YYYY-MM-DD.");
    return nodesUpdatedBefore;
  }
  if (nodesOlderThanDays === undefined) return undefined;
  if (!Number.isInteger(nodesOlderThanDays) || nodesOlderThanDays < 0 || nodesOlderThanDays > 3650) throw new KnowledgeInputError("nodesOlderThanDays must be an integer from 0 to 3650.");
  const day = new Date(`${localIsoDay(now)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - nodesOlderThanDays);
  return day.toISOString().slice(0, 10);
}

export interface SearchHit {
  path: string;
  /** Empty for hits outside a node (`kind` frontmatter or map). */
  nodeId: string;
  /** `node`: text of a node; `frontmatter`: tags/scope/source/status/title; `map`: a filter matched the whole map (empty query). */
  kind: "node" | "frontmatter" | "map";
  title: string;
  snippet: string;
  field?: string;
  status?: string;
  stale_after?: string;
  /** Effective review date: `review_by`, else `stale_after`. */
  review_by?: string;
  owner?: string;
  expired?: boolean;
  ageDays?: number;
}

/** `ingest` takes the original text up to this many characters (Unicode code points). */
export const INGEST_MAX_TEXT_CHARS = 200_000;
/** `ingest` takes at most this many section nodes (without the template skeleton and the source node). */
export const INGEST_MAX_NODES = 150;
/** The templates `ingest` files into; `learning` has its own commands (`agent create|append`), the team templates are made with `bloommd_create_map` in `Team/<team>`. */
export const INGEST_TEMPLATE_IDS: readonly string[] = KNOWLEDGE_TEMPLATES.filter((template) => !isTeamTemplateId(template.id)).map((template) => template.id);
const INGEST_PARENT_REF = "quellen";
const SOURCE_REF_MAX = 300;
const BLOOM_COMMENT_RE = /<!--\s*bloommd:/i;

export { INGEST_MAX_DEPTH, IngestSourceDuplicateError, normalizeKnowledgeTitle };

/** `Team/<team>[/…]`: the first segment is `Team`, followed by at least a team name. */
function isTeamAreaPath(area: string): boolean {
  const segments = areaSegments(area);
  return segments.length >= 2 && foldName(segments[0]!) === foldName(TEAM_AREA_ROOT);
}

/** The map is called `title`: by its listed title, or by the last part of its file name (a cloud file is "Team › ops – Übersicht.md"). */
function entryHasTitle(entry: { path: string; title: string }, title: string): boolean {
  const wanted = normalizeKnowledgeTitle(title);
  const stem = (entry.path.split("/").pop() ?? entry.path).replace(/\.md$/i, "");
  const last = stem.includes(" – ") ? stem.slice(stem.lastIndexOf(" – ") + 3) : stem;
  return [entry.title, stem, last].some((candidate) => normalizeKnowledgeTitle(candidate) === wanted);
}

class TeamMapExists extends Error {
  constructor(readonly path: string) {
    super(`Map exists: ${path}`);
  }
}

export interface TeamInitMap {
  title: string;
  path: string;
  /** angelegt = written, vorgeschlagen = kept as a proposal for the owner, übersprungen = was there already (not touched). */
  status: "angelegt" | "vorgeschlagen" | "übersprungen";
  changeId?: string;
  proposalId?: string;
}

export interface TeamInitResult {
  team: string;
  area: string;
  owner: string;
  /** Übersicht first, then Entscheidung, Runbook, Learning, Protokoll. */
  maps: TeamInitMap[];
  angelegt: string[];
  vorgeschlagen: string[];
  uebersprungen: string[];
}

/** A map with the same title already exists in the target area; `path` is that map. */
export class IngestDuplicateError extends Error {
  constructor(readonly path: string, readonly title: string, readonly area: string) {
    super(`A map titled "${title}" already exists in "${area}": ${path}. Nothing was written.`);
    this.name = "IngestDuplicateError";
  }
}

export interface IngestInput extends ChangeMeta {
  /** One of `INGEST_TEMPLATE_IDS`; required for a new map, not allowed with `inMap`. */
  template?: string;
  /** Title of the new map; required for a new map, not allowed with `inMap`. */
  title?: string;
  /** Path of an existing map to add to (as `bloommd_get_map` takes it) instead of creating a new one. */
  inMap?: string;
  /** Default: the template's area; not allowed with `inMap`. */
  area?: string;
  /** The original text, filed word for word. */
  text: string;
  /** Where the original comes from: path, URL or ticket (also the `source` of the change). */
  sourceRef: string;
  /** Date of the source, `YYYY-MM-DD`; left out when unknown. */
  sourceDate?: string;
  /** Sections the agent already structured (node format of `bloommd_create_map`, parents are skeleton refs). */
  nodes?: KnowledgeNodeInput[];
}

/** What `ingest` did to the hub of the area (see `ingest-hub.ts`). */
export interface IngestHub {
  path: string;
  title: string;
  /** `proposed`: the owner has to review the hub change like the map. */
  mode: "written" | "proposed";
  /** The hub did not exist and was created. */
  created: boolean;
  /** A link to the map was added; false when the hub already had it. */
  linked: boolean;
  changeId?: string;
  proposalId?: string;
}

export interface IngestResult extends CommitResult {
  area: string;
  /** With `inMap`: the section nodes that already existed (matched by title, left as they are). */
  matched?: Array<{ titel: string; id: string }>;
  /** What was left out on purpose (with `inMap`: ambiguous titles or relation targets, ignored content) and what went wrong with the area hub. */
  hinweise?: string[];
  /** The area hub the ingest keeps up; absent when there is none to keep (no area, or the target map is the hub itself) or when it could not be written (then `hinweise` says why). */
  hub?: IngestHub;
  /** With `inMap`: title of the source node that was added. */
  sourceTitle?: string;
  /** Id of the `kind: source` node that holds the original text. */
  sourceNode: string;
  /** Characters of the original text (code points). */
  characters: number;
  /** Section nodes given by the agent (skeleton and source node not counted). */
  sections: number;
}

/**
 * The section nodes of an ingest from outside (JSON of the CLI, `nodes` of the MCP tool): at most
 * `INGEST_MAX_NODES`, checked before the generic node parser so the message names both numbers.
 */
export function parseIngestNodes(value: unknown): KnowledgeNodeInput[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new KnowledgeInputError("The sections must be an array of nodes (same format as the nodes of bloommd_create_map).");
  assertIngestNodeCount(value.length);
  return parseKnowledgeNodeInputs(value, { minItems: 0 });
}

function assertIngestNodeCount(count: number): void {
  if (count > INGEST_MAX_NODES) throw new KnowledgeInputError(`Too many sections: ${count} nodes, at most ${INGEST_MAX_NODES} are allowed (template skeleton and source node not counted). Nothing was written.`);
}

/** Calendar check for `YYYY-MM-DD` (2026-02-30 is no date). */
function isIsoDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * The original text as node content: in a code fence, so headings, lists and `---` lines inside a
 * transcript stay text and nothing is trimmed or rewritten. The fence is longer than any backtick
 * run of the text, so the text cannot close it.
 */
function sourceContent(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

/** `url` of the source node: only for an http(s) reference. */
function sourceUrl(sourceRef: string): { url?: string } {
  return /^https?:\/\/\S+$/i.test(sourceRef) ? { url: sourceRef } : {};
}

/**
 * The checks every ingest shares (new map or `inMap`): original text, source reference and date,
 * the limits, no BloomMD comment, the reserved ref. Throws before anything is written.
 */
function checkIngestMaterial(input: IngestInput) {
  const sourceRef = input.sourceRef?.trim() ?? "";
  if (typeof input.text !== "string" || !input.text.trim()) throw new KnowledgeInputError("Missing source: the original text is missing or empty. Nothing was written.");
  if (!sourceRef) throw new KnowledgeInputError("Missing source: give where the original comes from (path, URL or ticket). Nothing was written.");
  if (sourceRef.length > SOURCE_REF_MAX || /[\r\n]/.test(sourceRef) || BLOOM_COMMENT_RE.test(sourceRef)) throw new KnowledgeInputError(`The source reference must be one line of at most ${SOURCE_REF_MAX} characters, without BloomMD comments.`);
  const sourceDate = input.sourceDate?.trim();
  if (sourceDate !== undefined && sourceDate !== "" && !isIsoDay(sourceDate)) throw new KnowledgeInputError(`The date of the source must be YYYY-MM-DD, got "${sourceDate}".`);

  const characters = [...input.text].length;
  if (characters > INGEST_MAX_TEXT_CHARS) throw new KnowledgeInputError(`Original text too long: ${characters} characters, at most ${INGEST_MAX_TEXT_CHARS} are allowed. Nothing was written.`);
  if (BLOOM_COMMENT_RE.test(input.text)) throw new KnowledgeInputError("The original text contains a BloomMD comment (<!-- bloommd: … -->), which is reserved for BloomMD's own metadata. Nothing was written.");
  const sections = input.nodes ?? [];
  assertIngestNodeCount(sections.length);
  if (sections.some((node) => node.ref === INGEST_SOURCE_REF)) throw new KnowledgeInputError(`The ref "${INGEST_SOURCE_REF}" is reserved for the source node.`);
  return { sections, sourceRef, sourceDate: sourceDate || undefined, characters, citation: [sourceRef, ...(sourceDate ? [sourceDate] : [])].join(", ") };
}

export type Proposal = AgentProposal;

/** A proposal as the owner lists it (no document text); cloud proposals also say whether the map moved on. */
export type ProposalSummary = Omit<AgentProposal, "markdown"> & { stale?: boolean; changes?: Array<{ mark: string; id: string; title: string; level: number }> };

/** A change log entry of the server in the shape of the local log. */
function cloudLogEntry(change: CloudChange): Record<string, unknown> {
  return {
    at: change.createdAt,
    agent: change.agentName,
    target: "cloud",
    event: change.event,
    ...(change.tool ? { tool: change.tool } : {}),
    ...(change.filename ? { path: change.filename } : {}),
    area: change.area,
    changeId: change.id,
    ...(change.proposalId ? { proposalId: change.proposalId } : {}),
    ...(change.summary ? { summary: change.summary } : {}),
    ...(change.reason ? { reason: change.reason } : {}),
    ...(change.source ? { source: change.source } : {}),
    ...(change.reviewerName ? { reviewer: change.reviewerName } : {}),
    undoable: change.undoable,
  };
}

/** The most entries the server returns for the change log of a token. */
const CLOUD_LOG_MAX = 200;

const SINCE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** An ISO date (`2026-10-27`, start of that day) or date-time (`2026-10-27T08:30:00Z`; without an offset: UTC). */
export function parseKnowledgeSince(value: string): Date {
  const text = value.trim();
  const invalid = () => new KnowledgeInputError(`since must be an ISO date (2026-10-27) or date-time (2026-10-27T08:30:00Z), got "${value}".`);
  if (!SINCE_RE.test(text)) throw invalid();
  // An impossible day (2026-02-30) must not roll over into the next month.
  const [year, month, day] = text.slice(0, 10).split("-").map(Number) as [number, number, number];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) throw invalid();
  const parsed = new Date(text.includes("T") && !/(?:Z|[+-]\d{2}:\d{2})$/.test(text) ? `${text}Z` : text);
  if (Number.isNaN(parsed.getTime())) throw invalid();
  return parsed;
}

function today(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Frontmatter fields shown on every search hit: only those the map has. */
function trustFields(lifecycle: ReturnType<typeof knowledgeLifecycle>) {
  return {
    ...(lifecycle.status ? { status: lifecycle.status } : {}),
    ...(lifecycle.stale_after ? { stale_after: lifecycle.stale_after } : {}),
    ...(lifecycle.review_by ? { review_by: lifecycle.review_by } : {}),
    ...(lifecycle.owner ? { owner: lifecycle.owner } : {}),
    ...(lifecycle.expired !== undefined ? { expired: lifecycle.expired } : {}),
    ...(lifecycle.ageDays !== undefined ? { ageDays: lifecycle.ageDays } : {}),
  };
}

/** The map's area is `filter` or lies below it ("Learnings" also finds "Learnings/dev-team"). */
function inArea(area: string, filter: string): boolean {
  return areaCovers(filter, area);
}

/**
 * Setting `review_by` later than the date that is in force (`review_by`, else `stale_after`) extends
 * the review period and needs evidence: a non-empty `source` (CLI `--beleg`), which lands in the
 * change log. A first setting and bringing the date forward need none.
 */
export function assertReviewByEvidence(markdown: string, frontmatter: KnowledgeFrontmatterInput | undefined, source: string | undefined): void {
  if (!frontmatter?.review_by) return;
  const current = effectiveReviewBy(readKnowledgeFrontmatter(markdown));
  if (current && frontmatter.review_by > current && !source?.trim()) {
    throw new KnowledgeInputError(`review_by ${frontmatter.review_by} extends the current review date ${current}: extending needs evidence — give a non-empty source (MCP: source, CLI: --beleg). Nothing was written.`);
  }
}

export class KnowledgeService {
  /** Tail of the queue per map (folded path), so read → change → write never interleaves. */
  private readonly locks = new Map<string, Promise<unknown>>();

  /** Rights, proposals, history, log and requests: the same rules as in the Obsidian plugin. */
  readonly ledger: AgentLedger;

  constructor(readonly store: KnowledgeStore, readonly agent: string) {
    this.ledger = new AgentLedger(nodeStateFiles(store.stateDir), agent, store.kind);
  }

  /** The store as the ledger sees it: missing documents are null, vault maps can be removed. */
  private get documents(): AgentDocuments {
    const store = this.store;
    return {
      read: (path) => store.read(path).catch(() => null),
      write: (path, markdown, expectedVersion) => store.write(path, markdown, expectedVersion),
      ...(store instanceof VaultKnowledgeStore ? { remove: (path: string) => store.remove(path) } : {}),
    };
  }

  /**
   * Runs `task` after every earlier task with the same key. The MCP server handles requests
   * concurrently; without this, two updates of one map would both read the same version and the
   * second write would drop the first.
   */
  private async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    let normalized = key;
    try {
      if (this.store.kind === "vault" && !key.startsWith("create:")) normalized = safeVaultPath(key);
    } catch {
      // An invalid path fails in the store; it still needs some key.
    }
    const lockKey = foldName(normalized);
    const previous = this.locks.get(lockKey) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.catch(() => undefined);
    this.locks.set(lockKey, tail);
    try {
      return await run;
    } finally {
      if (this.locks.get(lockKey) === tail) this.locks.delete(lockKey);
    }
  }

  /** The area of a path as stored (vault paths come back from the store with the on-disk spelling). */
  private areaOf(path: string): string {
    return this.store.kind === "cloud" ? cloudAreaOf(path) : vaultAreaPath(path);
  }

  /** The server side of a cloud workspace (rights, proposals, log); for the owner's commands. */
  cloudAgent() {
    if (!this.cloud) throw new Error("Rechte, Vorschläge und Protokoll auf dem Server gibt es nur mit --cloud.");
    return this.cloud.agent;
  }

  /** In a cloud workspace the server holds the rights of the token and enforces them. */
  private get cloud(): CloudKnowledgeStore | null {
    return this.store instanceof CloudKnowledgeStore ? this.store : null;
  }

  private access(area: string): Promise<KnowledgeAccess> {
    return this.ledger.access(area);
  }

  private log(event: Record<string, unknown>): Promise<void> {
    return this.ledger.log(event);
  }

  async overview() {
    const maps = await this.store.list();
    const config = await this.rights();
    const areas = [...new Set(maps.map((map) => map.area))].sort().map((area) => ({
      area: area || "(top level)",
      maps: maps.filter((map) => map.area === area).length,
      access: accessFor(config, area),
    }));
    const unavailable = maps.filter((map) => map.available === false).length;
    return {
      target: this.store.kind,
      defaultAccess: config.access,
      areas,
      maps: maps.slice(0, 300),
      truncated: maps.length > 300,
      ...(unavailable ? { unavailable, hint: `${unavailable} file(s) could not be read (probably only in iCloud); search skips them.` } : {}),
    };
  }

  /**
   * The rights of the agent: the local `agent.json` for a vault, the server's rights of the token
   * for a cloud workspace (a person's own token is not limited there and counts as "write").
   */
  private async rights() {
    const cloud = this.cloud;
    if (!cloud) return this.ledger.rights();
    const { unrestricted, rights } = await cloud.agent.selfRights();
    return unrestricted || !rights ? { access: "write" as const, areas: {} } : rights;
  }

  async getMap(path: string) {
    const document = await this.store.read(path);
    return { path: document.path, version: document.version, area: this.areaOf(document.path), ...outlineMarkdown(document.markdown) };
  }

  /** One node with title, content, metadata, parent, child ids and relations, plus the map's version for safe updates. */
  async getNode(path: string, nodeId: string) {
    const document = await this.store.read(path);
    return { path: document.path, version: document.version, area: this.areaOf(document.path), node: knowledgeNodeDetail(document.markdown, nodeId) };
  }

  /** Every map the agent can read, except `skip`; one the store refuses to read is left out, never reported. */
  private async readableMaps(skip?: string): Promise<Array<{ path: string; markdown: string }>> {
    const files: Array<{ path: string; markdown: string }> = [];
    for (const map of await this.store.list()) {
      if (map.available === false || map.path === skip) continue;
      const document = await this.store.read(map.path).catch(() => null);
      if (document) files.push({ path: document.path, markdown: document.markdown });
    }
    return files;
  }

  /**
   * The workspace index over all readable maps: broken and ambiguous links, links to a missing
   * heading or to a veraltet/ersetzt/expired map, and `bloommd:id`s that occur twice. Without `path`
   * the answer is the summary and the findings (bounded, whatever the size of the vault); with
   * `path` it is that one map: its node, its headings and their backlinks, and the findings that
   * belong to it (links written in it, a duplicate id first found in it). Maps the agent cannot read take no part, so they cannot leak through links.
   */
  async workspaceIndex(path?: string, options: { today?: string } = {}) {
    const target = path ? await this.store.read(path) : null;
    const files = target ? [{ path: target.path, markdown: target.markdown }, ...(await this.readableMaps(target.path))] : await this.readableMaps();
    const index = buildWorkspaceIndex(files, options);
    const withArea = <T extends { path: string }>(entry: T) => ({ ...entry, area: this.areaOf(entry.path) });
    if (!target) return { today: index.today, summary: index.summary, findings: index.findings.map(withArea) };
    const document = index.documents.find((entry) => entry.path === target.path);
    return {
      path: target.path,
      area: this.areaOf(target.path),
      today: index.today,
      summary: index.summary,
      document: document ? withArea(document) : null,
      headings: index.headings.filter((heading) => heading.path === target.path),
      findings: index.findings.filter((finding) => finding.path === target.path).map(withArea),
    };
  }

  /**
   * Maps and nodes that link to a map or note, with the line and the link as written. Only maps the
   * agent can read are searched: a map the store refuses to read (a cloud area the token may not
   * see, an unavailable file) never shows up as a source, so it cannot leak through its links.
   */
  async backlinks(path: string) {
    const target = await this.store.read(path);
    const files = [{ path: target.path, markdown: target.markdown }, ...(await this.readableMaps(target.path))];
    const markdownOf = new Map(files.map((file) => [file.path, file.markdown]));
    const backlinks = backlinksFor(files, target.path).map((entry) => {
      const node = knowledgeNodeAtLine(markdownOf.get(entry.path) ?? "", entry.line);
      return { path: entry.path, area: this.areaOf(entry.path), title: entry.title, nodeId: node?.id ?? "", nodeTitle: node?.title ?? "", line: entry.line, link: entry.raw };
    });
    return { path: target.path, backlinks };
  }

  /**
   * Search over node titles and content and, additionally, tags, scope, source, status and title
   * of the frontmatter. A map matches when every word of the query occurs somewhere in it (nodes or
   * frontmatter, any order, any case); its hits are the nodes and fields containing at least one word. `status`, `tag` and `scope` filter maps (the query may then be empty:
   * one `map` hit per matching map). Expired maps and maps marked veraltet/ersetzt are left out
   * unless `includeStale` is set or a `status` filter is given.
   */
  async search(query: string, options: SearchOptions = {}) {
    const limit = options.limit ?? 40;
    const day = today(options.now);
    const filter: KnowledgeFilter = { status: options.status, tag: options.tag, scope: options.scope };
    const moreTags = options.tags ?? [];
    const filtered = filter.status !== undefined || filter.tag !== undefined || filter.scope !== undefined || moreTags.length > 0;
    if (!query.trim() && !filtered) throw new KnowledgeInputError("query must not be empty unless status, tag or scope is given.");
    const maps = (await this.store.list()).filter((map) => map.available !== false && (options.area === undefined || inArea(map.area, options.area)));
    const hits: SearchHit[] = [];
    for (const map of maps) {
      if (hits.length >= limit) break;
      const document = await this.store.read(map.path).catch(() => null);
      if (!document) continue;
      const frontmatter = readKnowledgeFrontmatter(document.markdown);
      if (!matchesKnowledgeFilter(frontmatter, filter) || moreTags.some((tag) => !matchesKnowledgeFilter(frontmatter, { tag }))) continue;
      const lifecycle = knowledgeLifecycle(frontmatter, day);
      if (!options.includeStale && filter.status === undefined && isKnowledgeRetired(lifecycle)) continue;
      const trust = trustFields(lifecycle);
      if (!query.trim()) {
        const snippet = [frontmatter.status && `status: ${frontmatter.status}`, frontmatter.scope && `scope: ${frontmatter.scope}`, frontmatter.tags.length > 0 && `tags: ${frontmatter.tags.join(", ")}`].filter(Boolean).join("; ");
        hits.push({ path: map.path, nodeId: "", kind: "map", title: frontmatter.title ?? map.title, snippet, ...trust });
        continue;
      }
      const inFrontmatter = searchKnowledgeFrontmatter(frontmatter, query, document.markdown);
      if (inFrontmatter) hits.push({ path: map.path, nodeId: "", kind: "frontmatter", title: frontmatter.title ?? map.title, snippet: inFrontmatter.snippet, field: inFrontmatter.field, ...trust });
      for (const hit of searchKnowledge(document.markdown, query, Math.max(0, limit - hits.length))) hits.push({ path: map.path, kind: "node", ...hit, ...trust });
    }
    return { query, hits: hits.slice(0, limit) };
  }

  /**
   * Maps whose effective `review_by` (`review_by`, else `stale_after`) is today or earlier (and,
   * with `days`, those expiring within that many days), most overdue first. `daysOverdue` is negative for a map that has not expired yet.
   * With a node filter (`nodesUpdatedBefore` or `nodesOlderThanDays`) the result also has `nodes`:
   * those whose known `updatedAt` lies before `nodesUpdatedBefore`, oldest first, at most
   * `STALE_MAX_NODES` (`nodeCount`, `truncated`). Nodes without a known `updatedAt` are neither old
   * nor fresh and only counted (`nodesWithoutUpdatedAt`), like maps that could not be read
   * (`mapsNotRead`).
   */
  async stale(options: StaleOptions = {}) {
    const cutoff = staleNodeCutoff(options);
    if (options.days !== undefined && (!Number.isInteger(options.days) || options.days < 0 || options.days > 3650)) throw new KnowledgeInputError("days must be an integer from 0 to 3650.");
    const day = today(options.now);
    const nodeDay = localIsoDay(options.now);
    const horizon = new Date(`${day}T00:00:00Z`);
    horizon.setUTCDate(horizon.getUTCDate() + Math.max(0, options.days ?? 0));
    const until = horizon.toISOString().slice(0, 10);
    const filter: KnowledgeFilter = { tag: options.tag, scope: options.scope };
    const stale = [];
    const withoutOwner: Array<{ path: string; title: string; area: string }> = [];
    const nodes: StaleNode[] = [];
    let nodesWithoutUpdatedAt = 0;
    let mapsNotRead = 0;
    for (const map of (await this.store.list()).filter((entry) => options.area === undefined || inArea(entry.area, options.area))) {
      const document = map.available === false ? null : await this.store.read(map.path).catch(() => null);
      if (!document) {
        mapsNotRead += 1;
        continue;
      }
      const frontmatter = readKnowledgeFrontmatter(document.markdown);
      if (!matchesKnowledgeFilter(frontmatter, filter)) continue;
      const title = frontmatter.title ?? map.title;
      if (cutoff) {
        for (const node of outlineMarkdown(document.markdown, nodeDay).nodes) {
          if (!node.updatedAt) nodesWithoutUpdatedAt += 1;
          else if (node.updatedAt < cutoff) nodes.push({ path: map.path, mapTitle: title, nodeId: node.id, title: node.title, updatedAt: node.updatedAt });
        }
      }
      if (options.withoutOwner && !frontmatter.owner && isKnowledgeMap(document.markdown)) withoutOwner.push({ path: map.path, title, area: map.area });
      // The effective review date: review_by, else stale_after (the old name); stale_after stays in the entry as written.
      const { review_by: reviewBy, stale_after: staleAfter, owner } = knowledgeLifecycle(frontmatter, day);
      if (!reviewBy || reviewBy > until) continue;
      stale.push({
        path: map.path,
        title,
        ...(frontmatter.status ? { status: frontmatter.status } : {}),
        review_by: reviewBy,
        ...(staleAfter ? { stale_after: staleAfter } : {}),
        ...(owner ? { owner } : {}),
        daysOverdue: knowledgeDaysBetween(reviewBy, day),
        ...(frontmatter.scope ? { scope: frontmatter.scope } : {}),
      });
    }
    // Stable sort: equal day and path keep document order.
    nodes.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.path.localeCompare(b.path));
    return {
      stale: stale.sort((a, b) => a.review_by.localeCompare(b.review_by) || a.path.localeCompare(b.path)),
      ...(options.withoutOwner ? { withoutOwner: withoutOwner.sort((a, b) => a.path.localeCompare(b.path)) } : {}),
      ...(cutoff
        ? {
            nodesUpdatedBefore: cutoff,
            nodes: nodes.slice(0, STALE_MAX_NODES),
            nodeCount: nodes.length,
            truncated: nodes.length > STALE_MAX_NODES,
            nodesWithoutUpdatedAt,
            ...(mapsNotRead ? { mapsNotRead } : {}),
          }
        : {}),
    };
  }

  /**
   * Open tasks across maps: `due` ascending (none last), then path, then document order.
   * `owner` is an alias of `assignee`; both match a whole name, also one of a shared assignee
   * (`knowledgeAssigneeMatches`). `dueBefore` means due
   * on or before that day (overdue ones included, tasks without due left out); `includeUndated`
   * adds the open ones without due (last in the order). Only with `dueBefore` and without
   * `includeUndated` the result has `undatedHidden`: how many open tasks without due, matching the
   * other filters, were left out. Done tasks without due are never added or counted. `now` is "today".
   * `status` keeps only these statuses (blocked tasks count as open otherwise); `done` in it returns
   * done tasks, and `includeDone` adds `done` to the list.
   */
  async tasks(options: { area?: string; includeDone?: boolean; status?: readonly KnowledgeTaskStatus[]; assignee?: string; owner?: string; dueBefore?: string; includeUndated?: boolean; now?: Date } = {}) {
    const assignee = options.assignee?.trim() || undefined;
    const owner = options.owner?.trim() || undefined;
    if (assignee && owner && assignee.toLowerCase() !== owner.toLowerCase()) {
      throw new KnowledgeInputError(`owner is an alias of assignee; got different values "${owner}" and "${assignee}".`);
    }
    const wanted = assignee ?? owner;
    if (options.dueBefore !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(options.dueBefore)) {
      throw new KnowledgeInputError(`dueBefore must be YYYY-MM-DD, got "${options.dueBefore}".`);
    }
    const statuses = options.status ? new Set<KnowledgeTaskStatus>([...options.status, ...(options.includeDone ? ["done" as const] : [])]) : undefined;
    const includeDone = statuses ? statuses.has("done") : options.includeDone;
    const result = [];
    let undatedHidden = 0;
    for (const map of (await this.store.list()).filter((entry) => entry.available !== false && (options.area === undefined || inArea(entry.area, options.area)))) {
      const document = await this.store.read(map.path).catch(() => null);
      if (!document) continue;
      for (const task of knowledgeTasks(document.markdown, includeDone, options.now)) {
        if (statuses && !statuses.has(task.status)) continue;
        if (wanted && !knowledgeAssigneeMatches(task.assignee, wanted)) continue;
        if (options.dueBefore) {
          if (!task.due) {
            if (task.status === "done") continue;
            if (!options.includeUndated) {
              undatedHidden += 1;
              continue;
            }
          } else if (task.due > options.dueBefore) continue;
        }
        result.push({ path: map.path, mapTitle: map.title, ...task });
      }
    }
    // Array.prototype.sort is stable, so equal due and path keep document order.
    const tasks = result.sort((a, b) => compareTaskDue(a, b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { tasks, ...(options.dueBefore && !options.includeUndated ? { undatedHidden } : {}) };
  }

  /** Decisions across maps; `state` keeps only those (a decision without a stored state is `proposed`). */
  async decisions(area?: string, state?: KnowledgeDecision["decision"]) {
    const result = [];
    for (const map of (await this.store.list()).filter((entry) => entry.available !== false && (area === undefined || inArea(entry.area, area)))) {
      const document = await this.store.read(map.path).catch(() => null);
      if (!document) continue;
      for (const decision of knowledgeDecisions(document.markdown)) {
        if (!state || decision.decision === state) result.push({ path: map.path, mapTitle: map.title, ...decision });
      }
    }
    return { decisions: result };
  }

  templates(id?: string) {
    if (id) {
      const template = knowledgeTemplate(id);
      if (!template) throw new Error(`Unknown template "${id}". Known: ${KNOWLEDGE_TEMPLATES.map((entry) => entry.id).join(", ")}.`);
      return template;
    }
    return { templates: KNOWLEDGE_TEMPLATES.map(({ id: key, name, area, description }) => ({ id: key, name, area, description })) };
  }

  /**
   * `frontmatter` (status, stale_after, owner, review_by, verified, scope, replaced_by) is written into the new map
   * and overrides the template's values; without it a template's defaults apply as before.
   */
  async createMap(input: { area: string; title: string; template?: string; nodes?: KnowledgeNodeInput[]; tags?: string[]; frontmatter?: KnowledgeFrontmatterInput } & ChangeMeta): Promise<CommitResult> {
    return this.createMapAs("bloommd_create_map", input);
  }

  /** `createMap` under the name of `tool` in the log; `guard` runs under the area lock, before a path is taken. */
  private async createMapAs(
    tool: string,
    input: { area: string; title: string; template?: string; nodes?: KnowledgeNodeInput[]; tags?: string[]; frontmatter?: KnowledgeFrontmatterInput; fixedFrontmatter?: Record<string, string> } & ChangeMeta,
    guard?: (area: string) => Promise<void>,
  ): Promise<CommitResult> {
    const template = input.template ? knowledgeTemplate(input.template) : null;
    if (input.template && !template) throw new Error(`Unknown template "${input.template}".`);
    const area = input.area.trim() || template?.area || "";
    const date = today();
    let templateFields = templateFrontmatter(template, { date });
    // A map from an area template in `Team/<team>` takes owner and review period from the area's Übersicht.
    const team = template && isTeamTemplateId(template.id) ? await this.teamAreaDefaults(area) : null;
    if (team && template && isTeamTemplateId(template.id)) {
      const { stale_after: _replaced, ...rest } = templateFields;
      // Only a stale_after the caller names itself stays; review_by replaces the template's stale_after.
      const callerStaleAfter = input.frontmatter?.stale_after !== undefined && input.frontmatter.review_by === undefined;
      templateFields = { ...rest, template: template.id, owner: team.owner, ...(callerStaleAfter ? {} : { review_by: addDays(date, team.days[template.id] ?? teamTemplateDays(template.id)) }) };
    }
    const base = newKnowledgeMap({ title: input.title, area, tags: input.tags, source: input.source, date, frontmatter: { ...templateFields, ...input.fixedFrontmatter } });
    // Nodes first, then the trust fields: a `verified` entry is bound to the text it ends up with.
    const withNodes = applyKnowledgeNodes(base, [...(template?.skeleton ?? []), ...(input.nodes ?? [])]);
    const withFrontmatter = input.frontmatter ? applyKnowledgeFrontmatter(withNodes.markdown, input.frontmatter) : { markdown: withNodes.markdown, fields: [] };
    const change = { ...withNodes, markdown: withFrontmatter.markdown, ...(withFrontmatter.fields.length > 0 ? { frontmatter: withFrontmatter.fields } : {}) };
    // One lock per area: two maps with the same title must not both get the same free path.
    return this.withLock(`create:${area}`, async () => {
      await guard?.(area);
      const path = await this.store.freePath(area, input.title);
      return this.withLock(path, () => this.commit(tool, path, null, null, change.markdown, change, input));
    });
  }

  /** Owner and review periods of the team area `area` (`Team/<team>[/…]`) from its Übersicht; null when there is none. */
  private async teamAreaDefaults(area: string): Promise<{ owner: string; days: Partial<Record<TeamTemplateId, number>> } | null> {
    if (!isTeamAreaPath(area)) return null;
    const segments = areaSegments(area);
    const key = areaKey(segments.slice(0, 2).join("/"));
    const entry = (await this.store.list()).find((candidate) => candidate.available !== false && areaKey(candidate.area) === key && entryHasTitle(candidate, TEAM_OVERVIEW_TITLE));
    const document = entry ? await this.store.read(entry.path).catch(() => null) : null;
    if (!document || !isTeamBereichMarkdown(document.markdown)) return null;
    return { owner: readKnowledgeFrontmatter(document.markdown).owner ?? segments[1]!, days: readTeamReviewDays(document.markdown) };
  }

  /**
   * Creates the team area `Team/<team>/`: the Übersicht (`type: team-bereich`, owner, review_by, review periods, links)
   * and the four template maps `Vorlagen/{Entscheidung,Runbook,Learning,Protokoll}` with their scaffold, `owner` set.
   * Existing maps are never touched: they are reported as skipped, so a second call changes nothing. Rights, proposals,
   * log and undo are those of `createMap` (each map is one change; with `propose` they become proposals).
   * `team` is only `a-z`, `0-9` and `-`; `owner` defaults to the team name.
   */
  async teamInit(input: { team: string; owner?: string } & ChangeMeta): Promise<TeamInitResult> {
    const team = typeof input.team === "string" ? input.team : "";
    if (!isTeamName(team)) throw new KnowledgeInputError(`Team name "${team}" is not allowed: only a-z, 0-9 and "-" (no "/", no "..", no spaces), at most 64 characters. Nothing was written.`);
    const owner = input.owner === undefined ? team : parseKnowledgeFrontmatterInput({ owner: input.owner })?.owner;
    if (!owner) throw new KnowledgeInputError("owner must be one non-empty line.");
    const area = `${TEAM_AREA_ROOT}/${team}`;
    const vorlagenArea = `${area}/${TEAM_VORLAGEN_FOLDER}`;
    const date = today();
    const meta: ChangeMeta = { reason: input.reason ?? `Team-Bereich ${area} anlegen`, source: input.source };
    const maps: TeamInitMap[] = [];

    /** One map, unless the area already has one with this title (checked under the area lock, so two calls cannot both create it). */
    const create = async (mapArea: string, title: string, days: number, fixed: Record<string, string>, nodes: KnowledgeNodeInput[]): Promise<TeamInitMap> => {
      try {
        const result = await this.createMapAs(
          "bloommd_team_init",
          { area: mapArea, title, nodes, fixedFrontmatter: { ...fixed, owner, review_by: addDays(date, days) }, ...meta },
          async (target) => {
            const existing = (await this.store.list()).find((entry) => entry.available !== false && areaKey(entry.area) === areaKey(target) && entryHasTitle(entry, title));
            if (existing) throw new TeamMapExists(existing.path);
          },
        );
        return { title, path: result.path, status: result.mode === "proposed" ? "vorgeschlagen" : "angelegt", ...(result.changeId ? { changeId: result.changeId } : {}), ...(result.proposalId ? { proposalId: result.proposalId } : {}) };
      } catch (error) {
        if (error instanceof TeamMapExists) return { title, path: error.path, status: "übersprungen" };
        throw error;
      }
    };

    const vorlagen = {} as Record<TeamTemplateId, TeamInitMap>;
    for (const id of TEAM_TEMPLATE_IDS) {
      vorlagen[id] = await create(vorlagenArea, TEAM_TEMPLATE_NAMES[id], teamTemplateDays(id), { type: TEAM_VORLAGE_TYPE, template: id }, vorlageNodes(id));
    }
    // What [[…]] names: a vault resolves "Vorlagen/Name" relative to the Übersicht, the cloud knows maps by their file name.
    const link = (entry: TeamInitMap) => (this.store.kind === "cloud" ? entry.path.replace(/\.md$/i, "") : entry.path.split("/").slice(-2).join("/").replace(/\.md$/i, ""));
    const links = Object.fromEntries(TEAM_TEMPLATE_IDS.map((id) => [id, link(vorlagen[id])])) as Record<TeamTemplateId, string>;
    const overview = await create(area, TEAM_OVERVIEW_TITLE, TEAM_OVERVIEW_DAYS, { type: TEAM_BEREICH_TYPE }, overviewNodes(links));
    maps.push(overview, ...TEAM_TEMPLATE_IDS.map((id) => vorlagen[id]));
    const names = (status: TeamInitMap["status"]) => maps.filter((entry) => entry.status === status).map((entry) => entry.path);
    return { team, area, owner, maps, angelegt: names("angelegt"), vorgeschlagen: names("vorgeschlagen"), uebersprungen: names("übersprungen") };
  }

  /**
   * Files raw material (transcript, chat, note) as a map from a template: the agent hands over the
   * original text and the sections it already structured; nothing is invented and no model is called.
   * The original stands word for word as a `kind: source` node (below "Quellen"; templates without
   * that node get one) with the reference and date of the source. Refused, with nothing written:
   * a template other than meeting, conversation, discussion, lesson, project or weekly, a missing
   * original or source reference, more than `INGEST_MAX_TEXT_CHARS` characters or `INGEST_MAX_NODES`
   * section nodes, and a map with the same title in the target area (`IngestDuplicateError`).
   * Rights, proposals, log and undo are those of `createMap`.
   */
  async ingest(input: IngestInput): Promise<IngestResult> {
    const inMap = input.inMap?.trim();
    if (input.inMap !== undefined && !inMap) throw new KnowledgeInputError("inMap is empty: give the path of the map to add to.");
    if (inMap) {
      const given = [input.template?.trim() && "template", input.title?.trim() && "title", input.area?.trim() && "area"].filter(Boolean);
      if (given.length > 0) throw new KnowledgeInputError(`With inMap, ${given.join(", ")} must not be given: the map, its title and its area already exist. Nothing was written.`);
      return this.ingestInMap(inMap, input);
    }
    const templateId = input.template?.trim();
    if (!templateId) throw new KnowledgeInputError(`Give a template: ${INGEST_TEMPLATE_IDS.join(", ")}.`);
    if (templateId === "learning") throw new KnowledgeInputError("The template learning cannot be ingested; use agent create / agent append for learnings.");
    if (isTeamTemplateId(templateId)) throw new KnowledgeInputError(`The template ${templateId} is a team template and cannot be ingested; use bloommd_create_map with the area Team/<team>.`);
    const template = knowledgeTemplate(templateId);
    if (!template || !INGEST_TEMPLATE_IDS.includes(template.id)) throw new Error(`Unknown template "${templateId}". Known: ${INGEST_TEMPLATE_IDS.join(", ")}.`);
    const title = input.title?.trim();
    if (!title) throw new KnowledgeInputError("A map needs a title.");

    const { sections, sourceRef, characters, citation } = checkIngestMaterial(input);
    assertIngestDepth(sections, (handle) => (handle === INGEST_PARENT_REF || template.skeleton.some((node) => node.ref === handle) ? 1 : undefined));
    const hasSources = template.skeleton.some((node) => node.ref === INGEST_PARENT_REF);
    const nodes: KnowledgeNodeInput[] = [
      ...(hasSources ? [] : [{ ref: INGEST_PARENT_REF, title: "Quellen", kind: "source" as const }]),
      ...sections,
      { ref: INGEST_SOURCE_REF, parent: INGEST_PARENT_REF, title: "Originaltext", kind: "source", citation, ...sourceUrl(sourceRef), content: sourceContent(input.text) },
    ];
    const area = input.area?.trim() || template.area;
    const result = await this.createMapAs(
      "bloommd_ingest",
      { area, title, template: template.id, nodes, source: citation, reason: input.reason ?? `Ingest nach Vorlage ${template.name}` },
      async (target) => {
        // A vault names its maps by file name, which is the title as safeSegment writes it.
        const wanted = new Set([normalizeKnowledgeTitle(title), normalizeKnowledgeTitle(safeSegment(title))]);
        // The area hub carries the name of its area; it is no duplicate of a map with that title.
        for (const entry of await this.store.list()) {
          if (entry.available === false || foldName(entry.area) !== foldName(target) || !wanted.has(normalizeKnowledgeTitle(entry.title))) continue;
          if (mayBeHub(entry.title, target) && (await this.readIfHub(entry.path))) continue;
          throw new IngestDuplicateError(entry.path, entry.title, target);
        }
      },
    );
    // A team area has its Übersicht instead of a hub.
    const hub = isTeamAreaPath(area) ? {} : await this.keepHub(this.areaOf(result.path) || area, { path: result.path, title }, citation, input.reason);
    return { ...result, area, sourceNode: result.ids[INGEST_SOURCE_REF] ?? "", characters, sections: sections.length, ...hub };
  }

  /** The document when it is an area hub (`type: hub`), else null. */
  private async readIfHub(path: string): Promise<KnowledgeDocument | null> {
    const document = await this.store.read(path).catch(() => null);
    return document && isHubMarkdown(document.markdown) ? document : null;
  }

  /**
   * Keeps the hub of `area` up after an ingest wrote (or proposed) `map`: creates the hub when it is
   * missing, else adds the link below "Maps" unless it is there already. Same tool, rights, proposal
   * and undo as the map; a failure (no rights for the hub, a changed hub) never fails the ingest, it
   * becomes a hint. Returns the fields to merge into the `IngestResult`.
   */
  private async keepHub(area: string, map: { path: string; title: string }, source: string, reason?: string): Promise<{ hub?: IngestHub; hinweise?: string[] }> {
    const title = hubTitle(area);
    if (!title) return {};
    const entry: HubEntry = { title: map.title, link: this.store.kind === "vault" ? (map.path.split("/").pop() ?? map.title).replace(/\.md$/i, "") : map.title };
    try {
      let hub: KnowledgeDocument | null = null;
      for (const candidate of await this.store.list()) {
        if (candidate.available === false || foldName(candidate.area) !== foldName(area) || !mayBeHub(candidate.title, area)) continue;
        hub = await this.readIfHub(candidate.path);
        if (hub) break;
      }
      if (hub?.path === map.path) return {};
      const meta = { tool: "bloommd_ingest", source, reason: `Bereichs-Hub ${title}: ${reason ?? `Link auf ${map.title}`}` };
      if (!hub) {
        const created = await this.createMapAs("bloommd_ingest", { area, title, nodes: newHubNodes(entry), fixedFrontmatter: { type: HUB_TYPE }, source, reason: meta.reason });
        return { hub: { path: created.path, title, mode: created.mode, created: true, linked: true, ...(created.changeId ? { changeId: created.changeId } : {}), ...(created.proposalId ? { proposalId: created.proposalId } : {}) }, hinweise: [`Bereichs-Hub „${title}“ ${created.mode === "proposed" ? "vorgeschlagen" : "angelegt"}: ${created.path}.`] };
      }
      const nodes = hubEntryNodes(hub.markdown, entry);
      if (nodes.length === 0) return { hub: { path: hub.path, title, mode: "written", created: false, linked: false } };
      const hubPath = hub.path;
      const version = hub.version;
      const updated = await this.withLock(hubPath, () => this.updateMapNow({ path: hubPath, version, nodes, ...meta }));
      return { hub: { path: updated.path, title, mode: updated.mode, created: false, linked: true, ...(updated.changeId ? { changeId: updated.changeId } : {}), ...(updated.proposalId ? { proposalId: updated.proposalId } : {}) }, hinweise: [`Bereichs-Hub „${title}“: Link auf „${map.title}“ ${updated.mode === "proposed" ? "vorgeschlagen" : "ergänzt"}.`] };
    } catch (error) {
      return { hinweise: [`Bereichs-Hub „${title}“ nicht gepflegt (${error instanceof Error ? error.message : String(error)}); die Map selbst ist gespeichert.`] };
    }
  }

  /**
   * `ingest` into an existing map (`inMap`): a section node whose parent already has exactly one
   * child with the same normalized title is not created again, its new children hang below it and
   * its content stays as it is; otherwise it is created (several matches: created, with a hint).
   * Parents are a ref of the list, a node id of the map or a skeleton ref of a template whose node
   * the map has (by title). The original becomes one more `kind: source` node below "Quellen"
   * ("Originaltext <Datum>"); a source node with the same citation is a duplicate
   * (`IngestSourceDuplicateError`). Relations and `[[Note]]` links are set when their target is
   * unambiguous, otherwise a hint says so. A missing map, an unresolvable parent or a node with an
   * id are refused with nothing written. Rights, proposals, log and undo are those of `updateMap`.
   */
  private async ingestInMap(inMap: string, input: IngestInput): Promise<IngestResult> {
    const { sections, sourceRef, sourceDate, characters, citation } = checkIngestMaterial(input);
    return this.withLock(inMap, async () => {
      const document = await this.store.read(inMap).catch((error: unknown) => {
        throw new KnowledgeInputError(`Die Ziel-Map "${inMap}" gibt es nicht oder sie ist nicht lesbar (${error instanceof Error ? error.message : String(error)}). Nichts wurde geschrieben.`);
      });
      const plan = planIngestInMap({ path: document.path, markdown: document.markdown, sections, citation, sourceRef, sourceDate });
      const mapTitle = outlineMarkdown(document.markdown).title;
      const nodes: KnowledgeNodeInput[] = [
        ...plan.nodes,
        { ref: INGEST_SOURCE_REF, parent: plan.sourceParent, title: plan.sourceTitle, kind: "source", citation, ...sourceUrl(sourceRef), content: sourceContent(input.text) },
      ];
      const result = await this.updateMapNow({ path: document.path, version: document.version, nodes, tool: "bloommd_ingest", source: citation, reason: input.reason ?? `Ingest in bestehende Map ${document.path}` });
      const hub: { hub?: IngestHub; hinweise?: string[] } = isHubMarkdown(document.markdown) ? {} : await this.keepHub(this.areaOf(result.path), { path: result.path, title: mapTitle }, citation, input.reason);
      return {
        ...result,
        // Refs the plan made up (nodes without a ref, a missing "Quellen") are not the caller's business.
        ids: Object.fromEntries(Object.entries(result.ids).filter(([ref]) => !ref.startsWith("_ingest_"))),
        area: this.areaOf(result.path),
        sourceNode: result.ids[INGEST_SOURCE_REF] ?? "",
        sourceTitle: plan.sourceTitle,
        characters,
        sections: sections.length,
        matched: plan.matched,
        ...hub,
        hinweise: [...plan.hinweise, ...(hub.hinweise ?? [])],
      };
    });
  }

  /**
   * Adds or updates nodes and/or sets frontmatter fields (`frontmatter`); at least one of the two.
   * Only the fields given are touched, the rest of the map stays as it is. In a cloud workspace
   * a change with frontmatter is a whole-document save (refused while the map is open).
   */
  async updateMap(input: { path: string; version?: string; nodes?: KnowledgeNodeInput[]; frontmatter?: KnowledgeFrontmatterInput } & ChangeMeta): Promise<CommitResult> {
    if (!input.nodes?.length && !input.frontmatter) throw new KnowledgeInputError("Give nodes or at least one of status, stale_after, owner, review_by, verified, scope, replaced_by.");
    return this.withLock(input.path, () => this.updateMapNow(input));
  }

  /** `tool` is the name in the log and the change record (default: `bloommd_update_map`; `ingest` into a map uses its own). */
  private async updateMapNow(input: { path: string; version?: string; nodes?: KnowledgeNodeInput[]; frontmatter?: KnowledgeFrontmatterInput; tool?: string } & ChangeMeta): Promise<CommitResult> {
    const tool = input.tool ?? "bloommd_update_map";
    const document = await this.store.read(input.path);
    if (input.version && input.version !== document.version) {
      throw new Error(`${input.path} changed since version ${input.version} (now ${document.version}). Read it again with bloommd_get_map.`);
    }
    assertReviewByEvidence(document.markdown, input.frontmatter, input.source);
    const nodes = input.nodes ?? [];
    // Without nodes the map is left byte for byte as it is (applying nothing would still add heading ids).
    const nodeChange = nodes.length > 0 ? applyKnowledgeNodes(document.markdown, nodes) : { markdown: document.markdown, ids: {}, created: [], updated: [] };
    const withFrontmatter = input.frontmatter ? applyKnowledgeFrontmatter(nodeChange.markdown, input.frontmatter) : { markdown: nodeChange.markdown, fields: [] };
    const change = { ...nodeChange, markdown: withFrontmatter.markdown, ...(withFrontmatter.fields.length > 0 ? { frontmatter: withFrontmatter.fields } : {}) };
    const area = this.areaOf(document.path);
    if (this.store.applyNodes && nodes.length > 0 && !input.frontmatter && (this.cloud || (await this.access(area)) === "write")) {
      // Cloud: node operations merge into the live document instead of replacing it. The server
      // decides by the token's rights: it writes, or keeps the change as a proposal.
      const applied = await this.store.applyNodes(document.path, nodes, { tool, reason: input.reason, source: input.source });
      if (this.cloud) {
        if (applied.proposalId) return { path: document.path, mode: "proposed", proposalId: applied.proposalId, ids: nodeChange.ids, created: nodeChange.created, updated: nodeChange.updated };
        return { path: document.path, mode: "written", changeId: applied.changeId, version: applied.version, ids: applied.ids, created: applied.created, updated: applied.updated };
      }
      const changeId = await this.remember({ origin: "agent", tool, path: document.path, before: document.markdown, afterVersion: applied.version, reason: input.reason, source: input.source });
      await this.log({ event: "written", tool, path: document.path, changeId, summary: `${applied.created.length} node(s) created, ${applied.updated.length} updated`, created: applied.created, updated: applied.updated, reason: input.reason, source: input.source });
      return { path: document.path, mode: "written", changeId, version: applied.version, ids: applied.ids, created: applied.created, updated: applied.updated };
    }
    return this.commit(tool, document.path, document.markdown, document.version, change.markdown, change, input);
  }

  /**
   * Changes one existing node partially: the fields in `patch` (title, content, kind, status,
   * decision, due, assignee, note, citation, url, relations) and/or new `children`, appended at the
   * end of the node. Everything not named stays as it is. Same rules as `updateMap` and the server's
   * `PATCH …/nodes/:nodeId`: the rights of the agent decide between proposal and direct write, and
   * the change is logged for undo. An unknown node id is refused.
   */
  async updateNode(input: { path: string; nodeId: string; patch: unknown; version?: string } & ChangeMeta): Promise<CommitResult> {
    return this.withLock(input.path, async () => {
      const nodes = parseKnowledgeNodePatch(input.patch, input.nodeId);
      const document = await this.store.read(input.path);
      if (input.version && input.version !== document.version) {
        throw new Error(`${input.path} changed since version ${input.version} (now ${document.version}). Read it again with bloommd_get_map.`);
      }
      // Fails for an unknown node before anything is sent or written.
      const change = applyKnowledgeNodes(document.markdown, nodes);
      const tool = "bloommd_update_node";
      if (this.cloud && this.store.patchNode) {
        // The server merges the change into the live document and decides by the token's rights.
        const applied = await this.store.patchNode(document.path, input.nodeId, input.patch as Record<string, unknown>, { tool, reason: input.reason, source: input.source });
        if (applied.proposalId) return { path: document.path, mode: "proposed", proposalId: applied.proposalId, ids: change.ids, created: change.created, updated: change.updated };
        return { path: document.path, mode: "written", changeId: applied.changeId, version: applied.version, ids: applied.ids, created: applied.created, updated: applied.updated };
      }
      return this.commit(tool, document.path, document.markdown, document.version, change.markdown, change, input);
    });
  }

  private async commit(
    tool: string,
    path: string,
    before: string | null,
    baseVersion: string | null,
    after: string,
    change: { created: string[]; updated: string[]; ids: Record<string, string>; frontmatter?: string[] },
    meta: ChangeMeta,
  ): Promise<CommitResult> {
    const area = this.areaOf(path);
    const fields = change.frontmatter ?? [];
    const summary = `${change.created.length} node(s) created, ${change.updated.length} updated${fields.length > 0 ? `, frontmatter: ${fields.join(", ")}` : ""}`;
    if (this.cloud) {
      // The server checks the token's right for the area: refused, kept as a proposal, or written and logged.
      const result = await this.cloud.write(path, after, baseVersion, { tool, summary, reason: meta.reason, source: meta.source });
      if (result.proposalId) return { path, mode: "proposed", proposalId: result.proposalId, ...change };
      return { path: result.path, mode: "written", changeId: result.changeId, version: result.version, ...change };
    }
    const access = await this.access(area);
    if (access === "read") throw new Error(`The agent may only read in "${area || "(top level)"}". Ask the owner to allow proposals or writing there.`);
    if (access === "propose") {
      const proposalId = await this.propose({ tool, path, area, baseVersion, markdown: after, summary, ...meta });
      return { path, mode: "proposed", proposalId, ...change };
    }
    const written = await this.store.write(path, after, baseVersion);
    const changeId = await this.remember({ origin: "agent", tool, path, before, afterVersion: written.version, ...meta });
    await this.log({ event: "written", tool, path, changeId, summary, created: change.created, updated: change.updated, ...(fields.length > 0 ? { frontmatter: fields } : {}), reason: meta.reason, source: meta.source });
    return { path, mode: "written", changeId, version: written.version, ...change };
  }

  private propose(input: Pick<Proposal, "tool" | "path" | "area" | "baseVersion" | "markdown" | "summary"> & ChangeMeta): Promise<string> {
    return this.ledger.propose(input);
  }

  private remember(entry: Parameters<AgentLedger["remember"]>[0]): Promise<string> {
    return this.ledger.remember(entry);
  }

  /** A read-only link for colleagues (cloud maps only). */
  async shareLink(path: string, expiresInDays = 30) {
    if (!this.store.shareLink) throw new Error("Read-only links exist only for maps in a BloomMD cloud workspace. For vault notes, export the map as PDF in Obsidian.");
    // In a cloud workspace the server refuses a link outside the token's write rights.
    if (!this.cloud) {
      const access = await this.access(this.areaOf(path));
      if (access !== "write") throw new Error(`Sharing needs write access in "${this.areaOf(path) || "(top level)"}".`);
    }
    const link = await this.store.shareLink(path, expiresInDays);
    if (!this.cloud) await this.log({ event: "shared", path, expiresAt: link.expiresAt });
    return { path, ...link };
  }

  /**
   * The agent's change log, newest first. `since` (ISO date or date-time, see `parseKnowledgeSince`)
   * keeps only entries from that moment on; `limit` still caps the result.
   */
  async changes(limit = 20, since?: string) {
    const from = since === undefined ? undefined : parseKnowledgeSince(since);
    // With `since` the log is filtered after reading, so it is read whole (the server caps it at 200 entries).
    const cloud = this.cloud;
    const entries = cloud
      ? (await cloud.agent.selfChanges(from === undefined ? limit : CLOUD_LOG_MAX)).map(cloudLogEntry)
      : await this.ledger.changes(from === undefined ? limit : Number.MAX_SAFE_INTEGER);
    if (from === undefined) return { changes: entries };
    return { since: from.toISOString(), changes: entries.filter((entry) => Date.parse(String(entry.at)) >= from.getTime()).slice(0, limit) };
  }

  /** The owner's view of the change log of the agent tokens of a cloud workspace (all, or one token). */
  async ownerChanges(limit = 20, tokenId?: string) {
    return { changes: (await this.cloudAgent().log({ limit, tokenId })).map(cloudLogEntry) };
  }

  /**
   * Restores the state before a change, unless the map was edited since.
   *
   * By default (the agent through MCP) only the agent's own direct writes can be undone, and only
   * within its rights: in a `propose` area the undo becomes a proposal, in a `read` area it is
   * refused. A change a person approved is never undone by the agent. `asOwner` (the CLI) may undo
   * any change. In a cloud workspace the server holds the history and applies these rules.
   */
  async undo(changeId: string, options: { asOwner?: boolean } = {}) {
    const cloud = this.cloud;
    if (cloud) return options.asOwner ? cloud.agent.ownerUndo(changeId) : cloud.agent.selfUndo(changeId);
    const record = await this.ledger.change(changeId);
    return this.withLock(record.path, () => this.ledger.undo(changeId, this.documents, { asOwner: options.asOwner, areaOf: (path) => this.areaOf(path) }));
  }

  /** Open proposals of a vault, oldest first (with the proposed document). */
  proposals(): Promise<Proposal[]> {
    return this.ledger.proposals();
  }

  /** Open proposals without their document text, for the owner's list (vault and cloud). */
  async listProposals(): Promise<ProposalSummary[]> {
    const cloud = this.cloud;
    if (cloud) {
      return (await cloud.agent.proposals()).map((proposal) => ({
        id: proposal.id,
        at: proposal.createdAt,
        agent: proposal.agentName,
        tool: proposal.tool,
        target: "cloud" as const,
        path: proposal.filename,
        area: proposal.area,
        baseVersion: proposal.baseVersion === null ? null : String(proposal.baseVersion),
        summary: proposal.summary,
        ...(proposal.reason ? { reason: proposal.reason } : {}),
        ...(proposal.source ? { source: proposal.source } : {}),
        stale: proposal.stale,
        changes: proposal.changes,
      }));
    }
    return (await this.ledger.proposals()).map(({ markdown: _markdown, ...entry }) => entry);
  }

  /** For people only (CLI); the MCP server does not offer this. In the cloud the server names the signed-in reviewer. */
  async applyProposal(id: string, reviewer: string, options: { overwrite?: boolean } = {}) {
    const cloud = this.cloud;
    if (cloud) return cloud.agent.approve(id, options);
    const proposal = await this.ledger.proposal(id);
    return this.withLock(proposal.path, () => this.ledger.applyProposal(proposal, reviewer, this.documents, options));
  }

  rejectProposal(id: string, reviewer: string, reason?: string) {
    const cloud = this.cloud;
    return cloud ? cloud.agent.reject(id, reason) : this.ledger.rejectProposal(id, reviewer, reason);
  }

  /** Questions and instructions people left on map nodes; open ones unless `includeDone`. */
  async requests(includeDone = false): Promise<{ requests: AgentRequest[] }> {
    const requests = await this.ledger.requests();
    return { requests: includeDone ? requests : requests.filter((request) => request.status === "open") };
  }

  /**
   * Answers a request. Nodes for the request's map go through `updateMap`, so the agent's rights
   * decide whether they are written directly or become a proposal.
   */
  async answerRequest(input: { id: string; answer: string; failed?: boolean; nodes?: KnowledgeNodeInput[]; version?: string } & ChangeMeta) {
    const request = await this.ledger.request(input.id);
    const commit = input.nodes?.length ? await this.updateMap({ path: request.path, version: input.version, nodes: input.nodes, reason: input.reason ?? `Request ${request.id}: ${request.question.slice(0, 120)}`, source: input.source }) : null;
    const answered = await this.ledger.answerRequest(request.id, { answer: input.answer, status: input.failed ? "failed" : "answered", proposalId: commit?.proposalId, changeId: commit?.changeId });
    return { request: answered, ...(commit ? { change: commit } : {}) };
  }

  /** Version of a document for display (e.g. in CLI output). */
  static version(markdown: string): string {
    return knowledgeVersion(markdown);
  }
}
