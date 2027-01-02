/**
 * The agent-facing knowledge operations on top of a store: access rules per area, a change log,
 * undo, and proposals that only a person can apply (never the agent itself).
 */
import { parseFile } from "@bloommd/core/parser";
import { resolveCrossMapNode } from "@bloommd/core/obsidian-markdown";
import { hasReadableFrontmatter, parseFrontmatter } from "@bloommd/core/frontmatter";
import { lesestandExclusion, unreadableReviewDates } from "@bloommd/core/knowledge-lesestand";
import { AgentLedger, areaCovers, areaKey, areaSegments, cloudAreaOf, isUnfinishedArea, MAX_TITLE_LENGTH, newAgentId, normalizeAreaPath, shortenTitle, stricter, stripAreaPrefix, vaultAreaPath, type AgentDocuments, type AgentProposal, type AgentRequest, type VaultAccess, type VaultAccessConfig } from "@bloommd/core/agent-ledger";
import {
  applyKnowledgeFrontmatter,
  applyKnowledgeNodes,
  knowledgeProposalIds,
  crossMapTarget,
  crossMapTargets,
  type CrossMapTarget,
  effectiveReviewBy,
  isKnowledgeMap,
  compareTaskDue,
  isKnowledgeRetired,
  isRealDate,
  knowledgeStaleMark,
  KnowledgeInputError,
  knowledgeDaysBetween,
  knowledgeDecisions,
  type KnowledgeDecision,
  knowledgeLifecycle,
  knowledgeValidityDay,
  knowledgeNodeAtLine,
  knowledgeNodeDetail,
  knowledgeAssigneeMatches,
  knowledgeTasks,
  type KnowledgeTask,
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
  knowledgeSearchTerms,
  searchKnowledge,
  searchKnowledgeFrontmatter,
  type KnowledgeFilter,
  type KnowledgeFrontmatterInput,
  type KnowledgeNodeInput,
  type KnowledgeNodeView, KnowledgeNodeNotFoundError } from "@bloommd/core/knowledge";
import type { AgentLoopLook } from "@bloommd/core/agent-loop";
import { readBoundaryFromRights, unrestrictedReadBoundary, type ReadBoundary } from "@bloommd/core/read-boundary";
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
import {
  applyKnowledgeRelease,
  decideKnowledgeRelease,
  effectiveKnowledgeRelease,
  needsKnowledgeSubmission,
  readKnowledgeRelease,
  stampKnowledgeWrite,
  type KnowledgeReleaseChange,
  type KnowledgeReleaseDecision,
  type KnowledgeReleaseRefusal,
  type KnowledgeReleaseState,
} from "@bloommd/core/knowledge-release";
import { isKnowledgeIndexPath, KnowledgeReviewersError, resolveKnowledgeReviewers } from "@bloommd/core/knowledge-reviewers";
import { backlinksFor } from "@bloommd/core/workspace-search";
import { buildWorkspaceGraph, extractLinks, fileNodeId } from "@bloommd/core";
import { collectChangedMaps } from "./changed-maps";
import { frontmatterCitation, nodeCitations, type Citation } from "@bloommd/core/citation";
import { chunkContentHash, chunkMap } from "@bloommd/core/chunking";
import { rankMaps, similarMaps, type SimilarMap, type SimilarMapInput } from "@bloommd/core/knowledge-similar";
import { keywordSearchHint, retiredSearchHint } from "@bloommd/core/search-hint";
import { readAhead, readInBatches, SEARCH_READ_CONCURRENCY } from "./read-ahead";
import { reciprocalRankFusion, SEARCH_MODES, SEMANTIC_NOT_AVAILABLE_HINT, type FoundBy, type RankedNode, type SearchMode, type SemanticBackend, type SemanticBackendAnswer, type SemanticBackendHit } from "@bloommd/core/hybrid-ranking";
import { accessFor, CloudKnowledgeStore, READ_MANY_BATCH, foldName, KnowledgeConflictError, KnowledgeVersionConflictError, KnowledgeMapOpenError, nodeStateFiles, safeSegment, safeVaultPath, type KnowledgeDocument, type KnowledgeMapEntry, type KnowledgeStore } from "./knowledge-store";
import { agentRightsByName, isBoundToPerson, NarrowedVaultStore, onBehalfEntry, readAccessLog, type AccessAction, type AccessDecision, type AccessLogEntry, type VaultIdentityKind } from "./vault-agents";
import { CloudAgentError, type CloudAreaRequest, type CloudChange, type CloudOwnProposal } from "./cloud-agent";
import { HUB_TYPE, hubEntryNodes, hubTitle, isHubMarkdown, mayBeHub, newHubNodes, type HubEntry } from "./ingest-hub";
import { AgentContextError, contextCard, CONTEXT_START_TITLE, fitCards, judgeContextCard, linkCandidatePaths, maskHiddenLinks, parseContextInput, type ContextCard, type ContextReason } from "./agent-context";
import { agentKey, findGateStart, GATE_START_EVENT, GateAccessDeniedError, parseGateFinishInput, parseGateStartInput, type GateFinishResult, type GateMap, type GateStartNote, type GateStartResult } from "./agent-gate";
import { evaluateGateFinish, GATE_FINISH_EVENT, gateFinishSummary, type GateFinishChange } from "@bloommd/core/agent-gate-finish";
import { indexNodes, normalizeTeamReviewers, overviewNodes, TEAM_INDEX_TITLE, TEAM_OVERVIEW_DAYS, TEAM_TEMPLATE_NAMES, vorlageNodes } from "./team-bereich";
import { assertIngestDepth, INGEST_MAX_DEPTH, INGEST_SOURCE_REF, IngestSourceDuplicateError, normalizeKnowledgeTitle, planIngestInMap } from "./ingest-in-map";

/** The answer of `agentContext` (#1300). */
export interface AgentContextResult {
  ok: true;
  bereich: string;
  startseite: string;
  /** The released cards, the start page first. */
  karten: ContextCard[];
  /** Released cards that did not fit `max_zeichen`; never shown in part. */
  abgeschnitten: Array<{ pfad: string; zeichen: number }>;
  /** Linked cards that are not released: path and reason, no content. */
  hinweise: Array<{ pfad: string; grund: ContextReason }>;
  /** Links into areas the caller may not read: only the number. */
  ausgeblendet?: number;
  zeichen: number;
  max_zeichen: number;
}

export interface AgentContextRefusal {
  ok: false;
  code: string;
  fehler: string;
  [extra: string]: unknown;
}

export interface ChangeMeta {
  reason?: string;
  source?: string;
}

/**
 * Answer of a write (#1256): compact on purpose — only the created and changed nodes, never the whole map
 * (large maps broke the caller's size limit). `getMap` reads the map.
 */
export interface CommitResult {
  /** `proposed`: nothing is written yet, the owner reviews the change. Same meaning as `mode`, first in the answer. */
  status: "applied" | "proposed";
  changeId?: string;
  proposalId?: string;
  version?: string;
  /** The created and changed nodes as `getMap` shows them (for a proposal: as proposed). */
  nodes: KnowledgeNodeView[];
  path: string;
  mode: "written" | "proposed";
  created: string[];
  updated: string[];
  ids: Record<string, string>;
  /** Frontmatter fields this change set (status, stale_after, …). */
  frontmatter?: string[];
  /** What was changed on the way, e.g. a title cut to 80 characters (#1297). */
  warnings?: string[];
}

/** The answer of a write, `status` first. `markdown` is the map after the change (null: could not be read back). */
function commitResult(result: Omit<CommitResult, "status" | "nodes">, markdown: string | null): CommitResult {
  const { path, mode, changeId, proposalId, version, created, updated, ids, frontmatter } = result;
  const touched = new Set([...created, ...updated]);
  return {
    status: mode === "written" ? "applied" : "proposed",
    ...(changeId ? { changeId } : {}),
    ...(proposalId ? { proposalId } : {}),
    ...(version ? { version } : {}),
    nodes: markdown === null ? [] : outlineMarkdown(markdown).nodes.filter((node) => touched.has(node.id)),
    path,
    mode,
    created,
    updated,
    ids,
    ...(frontmatter ? { frontmatter } : {}),
  };
}

/** A proposal is not in the map yet: name the nodes the map already has by the ids it has now (#1270). */
function inCurrentIds(result: CommitResult, current: string, proposed: string, inputs: KnowledgeNodeInput[]): CommitResult {
  if (result.mode !== "proposed" || inputs.length === 0) return result;
  const known = knowledgeProposalIds(current, proposed, inputs);
  const now = (id: string) => known.get(id) ?? id;
  const metadataNow = (metadata: NonNullable<CommitResult["nodes"][number]["metadata"]>) => ({
    ...metadata,
    ...(metadata.relations ? { relations: metadata.relations.map((relation) => ({ ...relation, target: now(relation.target) })) } : {}),
    // Free text stays as it is: only the id of a node of the map is in `known`.
    ...(metadata.blockedBy ? { blockedBy: now(metadata.blockedBy) } : {}),
  });
  return {
    ...result,
    nodes: result.nodes.map((node) => ({ ...node, id: now(node.id), ...(node.parentId ? { parentId: now(node.parentId) } : {}), ...(node.metadata ? { metadata: metadataNow(node.metadata) } : {}) })),
    created: result.created.map(now),
    updated: result.updated.map(now),
    ids: Object.fromEntries(Object.entries(result.ids).map(([key, id]) => [key, now(id)])),
  };
}

export interface SearchOptions extends KnowledgeFilter {
  area?: string;
  /** Also return expired maps and maps marked veraltet/ersetzt. */
  includeStale?: boolean;
  /** Only released and valid maps (`lesestandExclusion`), sorted out before any `limit`; a pending proposal is not one. */
  onlyReleased?: boolean;
  /** More tags, all of which a map must carry (in addition to `tag`); like a role plus a topic. */
  tags?: string[];
  limit?: number;
  /** The `limit` of the keyword hits `hybrid` answers with when there is no semantic side; without it `limit` counts. */
  fallbackLimit?: number;
  /**
   * Internal (#1365), set by `hybrid` for its keyword list L only: order the maps by fit even when all hits fit into `limit`,
   * so the rank in the fusion is the fit and not the file order. Without it (mode `keyword`) file order holds while everything fits.
   */
  rankByFit?: boolean;
  now?: Date;
  /**
   * `keyword` (default, the search as it always was), `semantic` or `hybrid` (#695). Anything else is refused. Without a
   * semantic side (a vault, the workspace switch off, no embedding) `hybrid` answers with the keyword hits and a hint,
   * `semantic` with an empty list and the same hint.
   */
  mode?: unknown;
}

/** `limit` of `semantic` and `hybrid` when none is given: the nodes that go through the citation path (3.1, step 6). */
export const HYBRID_DEFAULT_LIMIT = 5;
/** The most nodes of either list (L, S) and the most `limit` of `semantic` and `hybrid` (3.1, steps 3 and 4). */
export const HYBRID_LIST_LIMIT = 50;

/** The mode of a search: `undefined` is `keyword`; anything that is not one of the three is refused with the allowed values. */
export function parseSearchMode(value: unknown): SearchMode {
  if (value === undefined || value === null) return "keyword";
  if (typeof value === "string" && (SEARCH_MODES as readonly string[]).includes(value)) return value as SearchMode;
  throw new KnowledgeInputError(`Invalid mode ${typeof value === "string" ? JSON.stringify(value) : `of type ${typeof value}`}. Allowed: ${SEARCH_MODES.join(", ")}.`);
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

/** A map whose review date (or whole frontmatter) cannot be read, so it never shows up as due. */
export interface StaleUnreadable {
  path: string;
  title: string;
  area: string;
  field: "review_by" | "stale_after" | "frontmatter";
  /** The stored value, shortened; not for a broken frontmatter. */
  value?: string;
}

function shortValue(value: unknown): string {
  const text = Array.from(typeof value === "string" ? value : (JSON.stringify(value) ?? String(value)));
  return text.length > 40 ? `${text.slice(0, 40).join("")}…` : text.join("");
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
  /** Path of the successor map (#743); on every hit of a map that names one, node, frontmatter and map hits alike. */
  replaced_by?: string;
  ageDays?: number;
  /**
   * The citation of a node hit (#667): path, section (heading and node id), the version of the map
   * (the one `bloommd_get_map` shows) and the passage word for word. Only for a map the caller may
   * read. A frontmatter hit (#770) has one too (empty section, the matched frontmatter line as excerpt); a `map` hit has none
   * (an empty query has no passage to quote).
   */
  citation?: Citation;
  /** Only in `semantic` and `hybrid`: the place of the hit in the answer (1 = best). */
  rank?: number;
  /** Only in `semantic` and `hybrid`: which list(s) found the node. */
  foundBy?: FoundBy;
  /** Cloud only (#1298): the map is an open proposal of this agent token, "nicht freigegeben". Others never see it. You may link to it. */
  proposed?: true;
  notice?: string;
}

/** What marks a map that is still an open proposal of the calling agent token (#1298). */
export const PROPOSED_NOTICE = "nicht freigegeben / not released: waits for the review of the workspace owner; the content may still change or be rejected";
const proposedMark = (document: { proposed?: true }) => (document.proposed ? { proposed: true as const, notice: PROPOSED_NOTICE } : {});

/** The most maps one page of the release list may ask for. */
export const RELEASE_PAGE_MAX = 500;
/** Order of the release list; the code units break the tie of two spellings that `localeCompare` calls equal. */
/** `freigabe` as the gate sees it; who released it and when only while that release holds. */
function releaseFields(markdown: string) {
  const freigabe = effectiveKnowledgeRelease(markdown);
  if (freigabe !== "freigegeben") return { freigabe };
  const { freigegeben_von, freigegeben_am } = readKnowledgeRelease(markdown);
  return { freigabe, ...(freigegeben_von ? { freigegeben_von } : {}), ...(freigegeben_am ? { freigegeben_am } : {}) };
}
const comparePaths = (a: string, b: string): number => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
const isReleasedAndValid = (document: KnowledgeDocument, now: Date): boolean => !document.proposed && lesestandExclusion(document.markdown, now) === null;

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
  /** The names asked for under `reviewers` of a new `index.md` (empty: `reviewers: []`). */
  reviewers: string[];
  /** Übersicht first, then Entscheidung, Runbook, Learning, Protokoll, last the `index.md` with the reviewer list. */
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
    ...(change.details ? change.details : {}),
    ...(change.event === GATE_START_EVENT ? { startId: change.id } : {}),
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
function trustFields(lifecycle: ReturnType<typeof knowledgeLifecycle>, frontmatter: { replaced_by?: string }) {
  return {
    ...(lifecycle.status ? { status: lifecycle.status } : {}),
    ...(lifecycle.stale_after ? { stale_after: lifecycle.stale_after } : {}),
    ...(lifecycle.review_by ? { review_by: lifecycle.review_by } : {}),
    ...(lifecycle.owner ? { owner: lifecycle.owner } : {}),
    ...(lifecycle.expired !== undefined ? { expired: lifecycle.expired } : {}),
    ...(frontmatter.replaced_by ? { replaced_by: frontmatter.replaced_by } : {}),
    ...(lifecycle.ageDays !== undefined ? { ageDays: lifecycle.ageDays } : {}),
  };
}

/** What an answer says when folders are missing from it (#1291); `existing` is the hint it has already. */
function unavailableFolderNote(folders: string[], existing?: string): { unavailableFolders?: string[]; hint?: string } {
  if (folders.length === 0) return {};
  const note = `${folders.length} folder(s) could not be loaded (probably only in iCloud): ${folders.join(", ")}. Their maps are missing from this answer.`;
  return { unavailableFolders: folders, hint: existing ? `${existing} · ${note}` : note };
}

/** The map's area is `filter` or lies below it ("Learnings" also finds "Learnings/dev-team"). */
function inArea(area: string, filter: string): boolean {
  return areaCovers(filter, area);
}

/**
 * The citation of a semantic hit, from the living card: the chunk `(nodeId, chunkNo)` is cut from the text that was just read and
 * its hash is compared with the one the index stored. Null when the boundary does not allow the map, the chunk is gone or the
 * hash differs (the index is behind the card): then there is no quote and no hit (3.4, point 1).
 */
function chunkCitation(boundary: ReadBoundary, document: KnowledgeDocument, hit: SemanticBackendHit, modelId: string): Citation | null {
  if (!boundary.canRead(document.path)) return null;
  const chunk = chunkMap({ path: document.path, version: document.version, markdown: document.markdown }).find((entry) => entry.nodeId === hit.nodeId && entry.chunkNo === hit.chunkNo);
  if (!chunk || chunkContentHash(chunk, modelId) !== hit.contentHash) return null;
  const stale = knowledgeStaleMark(document.markdown, boundary.now);
  return { ...chunk.citation, ...(stale ? { stale } : {}) };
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

/** A map named by `similar`: where to look, never an echo of the query. */
export type SimilarSuggestion = Pick<SimilarMap, "path" | "title">;

/** What a vault with one key per agent hands the service (ticket #597); without it the single `agent.json` decides, as before. */
export interface KnowledgeServiceOptions {
  /** Who is calling and what that caller may do. Called on every operation, so a change by the owner takes effect at once. */
  identity?: () => Promise<{ agent: string; rights: VaultAccessConfig; kind?: VaultIdentityKind }>;
  /** Set by `forAgent`: reads are additionally limited to these rights. */
  readLimit?: () => Promise<VaultAccessConfig>;
  /** Logs a decision the store cannot see itself: a proposal, a write refused by the right, or a gate start refused for an area. */
  audit?: (area: string, action: Extract<AccessAction, "read" | "write" | "propose">, decision: AccessDecision) => Promise<void>;
  /**
   * The semantic side of `mode: "semantic" | "hybrid"` (#695): the question goes in, the nodes nearest to it among the cards the
   * caller may read come out. Not set (a vault, no embedding service): there is no semantic side.
   */
  semantic?: SemanticBackend;
}

/** A map that waits for its release (`freigabe: zur-freigabe`), as `release list` shows it. */
export interface ReleaseQueueEntry {
  path: string;
  title: string;
  area: string;
  version: string;
  /** The agent that created the map or last changed its text (`autor`); null for a map from before. */
  autor: string | null;
  /** Whether the caller may release or reject it now; otherwise `grund` says why not. */
  darfFreigeben: boolean;
  grund?: KnowledgeReleaseRefusal;
}

export type ReleaseResult =
  | { ok: true; path: string; freigabe: KnowledgeReleaseState; unchanged?: true; mode?: "written" | "proposed"; changeId?: string; proposalId?: string; version?: string; freigegeben_von?: string; freigegeben_am?: string }
  | { ok: false; path: string; code: KnowledgeReleaseRefusal; message: string };

/** Where a relation into another map leads, for the reader: see `KnowledgeService.getNode`. */
export type CrossMapResolution =
  | { state: "ok"; path: string; nodeId: string; title: string; /** Only where asked for (`bloommd_tasks`) and only when the target is a task. */ status?: KnowledgeTaskStatus }
  | { state: "missing" }
  | { state: "unavailable" };

/** A task of `KnowledgeService.tasks`: its relations, if it has any, with where each one leads. */
export type ListedTask = { path: string; mapTitle: string } & Omit<KnowledgeTask, "relations"> & { relations?: Array<{ target: string; label?: string; resolved: CrossMapResolution }> };

/** `ok` with the node `nodeId` among `nodes` of the map `path`, else `missing`; `status` only for a task node and when asked for. */
function resolvedNode(path: string, nodes: readonly KnowledgeNodeView[], nodeId: string, withStatus: boolean): CrossMapResolution {
  const found = resolveCrossMapNode(path, nodes, nodeId);
  if (found.state !== "ok") return found;
  const node = nodes.find((entry) => entry.id === nodeId);
  const status = withStatus && node?.metadata?.kind === "task" ? { status: node.metadata.status ?? ("open" as const) } : {};
  return { ...found, ...status };
}

/** The cross-map target of a stored relation; a hand-written malformed one (`#x`, `x#`) is no target. */
function safeCrossMapTarget(target: string): CrossMapTarget | null {
  try {
    return crossMapTarget(target);
  } catch {
    return null;
  }
}

function notKnowledgeMap(path: string): ReleaseResult {
  return { ok: false, path, code: "keine_wissens_map", message: "Die Map ist keine Wissens-Map (kein Vertrauensfeld wie status, owner oder verified)." };
}

export class KnowledgeService {
  /** Tail of the queue per map (folded path), so read → change → write never interleaves. */
  private readonly locks = new Map<string, Promise<unknown>>();

  /** Rights, proposals, history, log and requests: the same rules as in the Obsidian plugin. */
  readonly ledger: AgentLedger;

  constructor(readonly store: KnowledgeStore, readonly agent: string, private readonly options: KnowledgeServiceOptions = {}) {
    const { identity } = options;
    this.ledger = new AgentLedger(nodeStateFiles(store.stateDir), agent, store.kind, undefined, identity ? async () => (await identity()).rights : undefined);
  }

  /**
   * This service for one read on behalf of `name`: own rights ∩ that agent's rights, looked up again on every call.
   * Only a vault knows other agents by name; a cloud workspace refuses instead of answering unfiltered.
   */
  forAgent(name: string): KnowledgeService {
    if (this.store.kind !== "vault") throw new KnowledgeInputError('"forAgent" works only with target vault. Nothing was read.');
    const readLimit = () => agentRightsByName(this.store.stateDir, name);
    return new KnowledgeService(new NarrowedVaultStore(this.store, readLimit, this.options.audit), this.agent, { ...this.options, readLimit });
  }

  /** The store as the ledger sees it: missing documents are null, vault maps can be removed. */
  private get documents(): AgentDocuments {
    const store = this.store;
    return {
      read: (path) => store.read(path).catch(() => null),
      write: (path, markdown, expectedVersion) => store.write(path, markdown, expectedVersion),
      ...(store.remove ? { remove: (path: string, expectedVersion?: string) => store.remove!(path, expectedVersion) } : {}),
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
    // Verknüpfte Dateien: Änderung landet in der verknüpften Datei.
    if (!key.startsWith("create:")) normalized = (await this.store.canonicalPath?.(normalized).catch(() => null)) ?? normalized;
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

  private access(area: string): Promise<VaultAccess> {
    return this.ledger.access(area);
  }

  /** Whether the caller may know the area exists: everything but `kein`. Only a vault with rights per agent says no. */
  private async visible(area: string): Promise<boolean> {
    return !this.options.identity || (await this.access(area)) !== "kein";
  }

  private log(event: Record<string, unknown>): Promise<void> {
    return this.ledger.log({ ...event, ...(this.cloud ? {} : onBehalfEntry()) });
  }

  async overview() {
    const { maps, folders } = await this.listWithFolders();
    const config = await this.rights();
    const limit = await this.options.readLimit?.();
    const areas = [...new Set(maps.map((map) => map.area))].sort().map((area) => ({
      area: area || "(top level)",
      maps: maps.filter((map) => map.area === area).length,
      access: limit ? stricter(accessFor(config, area), accessFor(limit, area)) : accessFor(config, area),
    }));
    const unavailable = maps.filter((map) => map.available === false).length;
    const unreadHint = `${unavailable} file(s) could not be read (probably only in iCloud); search skips them.`;
    return {
      target: this.store.kind,
      defaultAccess: limit ? stricter(config.access, limit.access) : config.access,
      areas,
      maps: maps.slice(0, 300),
      truncated: maps.length > 300,
      ...(unavailable ? { unavailable, hint: unreadHint } : {}),
      ...unavailableFolderNote(folders, unavailable ? unreadHint : undefined),
    };
  }

  /** The listing, and the folders that could not be loaded (#1291), limited to `area` and what lies around it. */
  private async listWithFolders(options: { area?: string } = {}): Promise<{ maps: KnowledgeMapEntry[]; folders: string[] }> {
    const folders: string[] = [];
    const maps = await this.store.list({ onUnavailableFolder: (folder) => {
      if (options.area === undefined || inArea(folder, options.area) || inArea(options.area, folder)) folders.push(folder);
    } });
    return { maps, folders: folders.sort() };
  }

  /**
   * The rights of the agent: the local `agent.json` for a vault, the server's rights of the token
   * for a cloud workspace (a person's own token is not limited there and counts as "write").
   */
  private async rights(): Promise<VaultAccessConfig> {
    const cloud = this.cloud;
    if (this.options.identity) return (await this.options.identity()).rights;
    if (!cloud) return this.ledger.rights();
    const { unrestricted, rights } = await cloud.agent.selfRights();
    return unrestricted || !rights ? { access: "write" as const, areas: {} } : rights;
  }

  /**
   * The read boundary of this request (#668): who asks and what they may read right now. The rights
   * are looked up again on every call (vault: `agents.json`, cloud: the server's rights of the token), never
   * kept between requests, so a change or revocation applies to the very next search. A person's own
   * access (no identity in a vault, an unrestricted cloud token) is not limited. The rules are those
   * of the store's own boundary (`kein` = hidden); this method only asks them.
   */
  async readBoundary(now: Date = new Date()): Promise<ReadBoundary> {
    const own = await this.ownReadBoundary(now);
    if (!this.options.readLimit) return own;
    const other = readBoundaryFromRights(own.actor, await this.options.readLimit(), (path) => this.areaOf(path), now);
    return { actor: own.actor, now, canRead: (path) => own.canRead(path) && other.canRead(path) };
  }

  private async ownReadBoundary(now: Date): Promise<ReadBoundary> {
    const identity = this.options.identity ? await this.options.identity() : null;
    const actor = identity?.agent ?? this.agent;
    if (!identity && !this.cloud) return unrestrictedReadBoundary(actor, now);
    return readBoundaryFromRights(actor, identity?.rights ?? (await this.rights()), (path) => this.areaOf(path), now);
  }

  /**
   * One look for the loop guard (#683): who asks, whether their key or token still counts, and the read boundary as of `now`.
   * Like `readBoundary`, nothing of it is kept. A key the vault does not know (replaced, revoked) and a cloud token the server
   * does not answer for are not valid; the cloud call that fails makes the guard fail closed.
   */
  async loopLook(now: Date = new Date()): Promise<AgentLoopLook> {
    if (this.options.identity) {
      const identity = await this.options.identity();
      return { actor: identity.agent, valid: identity.kind !== "unbekannter-schluessel", boundary: readBoundaryFromRights(identity.agent, identity.rights, (path) => this.areaOf(path), now) };
    }
    const cloud = this.cloud;
    if (!cloud) return { actor: this.agent, valid: true, boundary: unrestrictedReadBoundary(this.agent, now) };
    const self = await cloud.agent.selfRights();
    const actor = self.agent ?? this.agent;
    if (!self.unrestricted && !self.rights) return { actor, valid: false, boundary: readBoundaryFromRights(actor, { access: "kein", areas: {} }, (path) => this.areaOf(path), now) };
    const rights = self.unrestricted || !self.rights ? { access: "write" as const, areas: {} } : self.rights;
    return { actor, valid: true, boundary: readBoundaryFromRights(actor, rights, (path) => this.areaOf(path), now) };
  }

  /** A refused loop step (#683) goes to the access log like any other refused read: per area of the loop's paths, never a title or content. */
  async logLoopRefusal(paths: string[]): Promise<void> {
    const areas = [...new Set(paths.map((path) => this.areaOf(path)))];
    for (const area of areas.length ? areas : [""]) await this.options.audit?.(area, "read", "denied");
  }

  /** The paths the caller may read under `boundary` (for the loop guard: what a loop could read at its start). */
  async readablePaths(boundary: ReadBoundary): Promise<string[]> {
    return (await this.store.list()).filter((map) => map.available !== false && boundary.canRead(map.path)).map((map) => map.path);
  }

  /**
   * The map as outline; with `nodeId` only that node and everything below it (#1256). On top level the map's own trust fields
   * as a search hit shows them (`trustFields`: status, review_by, stale_after, owner, expired, replaced_by, ageDays — only
   * those the map has) and, for a knowledge map, `freigabe` as the gate sees it (`effectiveKnowledgeRelease`) (#1366).
   */
  async getMap(path: string, nodeId?: string, now: Date = new Date()) {
    const document = await this.store.read(path);
    const outline = outlineMarkdown(document.markdown);
    const frontmatter = readKnowledgeFrontmatter(document.markdown);
    const trust = {
      ...trustFields(knowledgeLifecycle(frontmatter, knowledgeValidityDay(now)), frontmatter),
      ...(isKnowledgeMap(document.markdown) ? releaseFields(document.markdown) : {}),
    };
    const map = { path: document.path, version: document.version, area: this.areaOf(document.path), ...trust, ...proposedMark(document), ...outline };
    if (nodeId === undefined) return map;
    // Outline order is depth first: a parent always comes before its children.
    const subtree = new Set([nodeId]);
    for (const node of outline.nodes) if (node.parentId && subtree.has(node.parentId)) subtree.add(node.id);
    const nodes = outline.nodes.filter((node) => subtree.has(node.id));
    if (nodes.length === 0) throw new KnowledgeNodeNotFoundError(nodeId);
    return { ...map, nodes };
  }

  /**
   * One node with title, content, metadata, parent, child ids and relations, plus the map's version for safe updates.
   * A relation into another map (`<map>#<nodeId>`) is resolved: `ok` with path, nodeId and title, `missing` (the map or
   * the node is gone) or `unavailable` (the map is in an area the caller may not read; no title, no status).
   */
  async getNode(path: string, nodeId: string) {
    const document = await this.store.read(path);
    const node = knowledgeNodeDetail(document.markdown, nodeId);
    const boundary = node.relations.some((relation) => relation.target.includes("#")) ? await this.readBoundary() : null;
    const relations = await Promise.all(node.relations.map(async (relation) => {
      const target = boundary ? safeCrossMapTarget(relation.target) : null;
      if (!target || !boundary) return relation;
      return { ...relation, resolved: await this.resolveCrossMapTarget(target, boundary) };
    }));
    return { path: document.path, version: document.version, area: this.areaOf(document.path), ...proposedMark(document), node: { ...node, relations } };
  }

  /**
   * Where a relation target in another map leads, as far as the caller may know. A map in an area the caller
   * may not read is `unavailable` whether it exists or not, so nothing about it is revealed.
   */
  private async resolveCrossMapTarget(target: CrossMapTarget, boundary: ReadBoundary, withStatus = false, outlineOf?: (path: string) => Promise<{ path: string; nodes: KnowledgeNodeView[] } | null>): Promise<CrossMapResolution> {
    if (!boundary.canRead(target.path)) return { state: "unavailable" };
    const found = outlineOf
      ? await outlineOf(target.path)
      : await this.linkTarget(target.path).then((document) => ({ path: document.path, nodes: outlineMarkdown(document.markdown).nodes }), () => null);
    if (!found) return { state: "missing" };
    return resolvedNode(found.path, found.nodes, target.nodeId, withStatus);
  }

  /**
   * Refuses, before anything is written, a relation into another map (`<map>#<nodeId>`) whose map or node does not exist
   * or whose map the caller may not read. An unreadable map gets the very message of a missing one.
   */
  private async assertRelationTargets(inputs: readonly KnowledgeNodeInput[] | undefined): Promise<void> {
    const targets = crossMapTargets(inputs ?? []);
    if (targets.length === 0) return;
    const boundary = await this.readBoundary();
    for (const target of targets) {
      const written = `${target.path}#${target.nodeId}`;
      const resolved = await this.resolveCrossMapTarget(target, boundary);
      if (resolved.state === "ok") continue;
      if (resolved.state === "unavailable" || (await this.mapMissing(target.path))) throw new KnowledgeInputError(`Relation target "${written}": the map "${target.path}" does not exist.`);
      throw new KnowledgeInputError(`Relation target "${written}": the node "${target.nodeId}" does not exist in that map.`);
    }
  }

  private async mapMissing(path: string): Promise<boolean> {
    return !(await this.linkTarget(path).catch(() => null));
  }

  /**
   * The maps of a `list()` with their text, in the order of `maps`; `document` is null for a map that cannot be read (#1411).
   * Read in bulk like the keyword search (#1364): in packages when the store can (`readMany`), else a bounded number at once.
   * For callers that need every map; nothing is kept for the next call.
   */
  async *readListed(maps: readonly KnowledgeMapEntry[]): AsyncGenerator<{ map: KnowledgeMapEntry; document: KnowledgeDocument | null }> {
    const reads = this.store.readMany
      ? readInBatches(maps.map((map) => map.path), (paths) => this.store.readMany!(paths))
      : readAhead(maps, (map) => this.store.read(map.path));
    try {
      for (let index = 0; index < maps.length; index++) yield { map: maps[index]!, document: await reads.get(index) };
    } finally {
      reads.stop();
    }
  }

  /**
   * Every map the agent can read, except `skip`; one the store refuses to read is left out, never reported.
   * `unread` holds those of them the rights do allow (a failed request): link resolution must not
   * treat a title as unique because one of its maps is missing for the moment.
   */
  private async readableMaps(skip?: string): Promise<{ files: Array<{ path: string; markdown: string }>; unread: string[] }> {
    const files: Array<{ path: string; markdown: string }> = [];
    const failed: string[] = [];
    for await (const { map, document } of this.readListed((await this.store.list()).filter((entry) => entry.available !== false && entry.path !== skip))) {
      if (document) files.push({ path: document.path, markdown: document.markdown });
      else failed.push(map.path);
    }
    if (this.store.kind !== "cloud" || failed.length === 0) return { files, unread: [] };
    const boundary = await this.readBoundary();
    return { files, unread: failed.filter((path) => boundary.canRead(path)) };
  }

  /**
   * A map that links are resolved against, under the name the store has for it. The cloud also finds
   * a name without `.md` or in another case; the read itself, and with it the rights, stays the same.
   */
  private async linkTarget(path: string) {
    const document = await this.store.read(path);
    // A server with file storage answers with its absolute path; only a plain file name is a map name.
    const name = document.storedPath;
    return { ...document, path: name && !/[/\\]/.test(name) ? name : document.path };
  }

  /** The target (when one is asked for) and all other readable maps, with how links between them resolve. */
  private async linkedMaps(target: { path: string; markdown: string } | null) {
    const others = await this.readableMaps(target?.path);
    return {
      files: target ? [{ path: target.path, markdown: target.markdown }, ...others.files] : others.files,
      links: { cloudTitles: this.store.kind === "cloud", unreadPaths: others.unread },
    };
  }

  /**
   * The workspace index over all readable maps: broken and ambiguous links, links to a missing
   * heading or to a veraltet/ersetzt/expired map, and `bloommd:id`s that occur twice. Without `path`
   * the answer is the summary and the findings (bounded, whatever the size of the vault); with
   * `path` it is that one map: its node, its headings and their backlinks, and the findings that
   * belong to it (links written in it, a duplicate id first found in it). Maps the agent cannot read take no part, so they cannot leak through links.
   */
  async workspaceIndex(path?: string, options: { today?: string } = {}) {
    const target = path ? await this.linkTarget(path) : null;
    const { files, links } = await this.linkedMaps(target);
    // A relation into a map the caller may not read cannot be judged (the map is not among the files): it is not reported.
    const boundary = await this.readBoundary();
    const index = buildWorkspaceIndex(files, { ...options, ...links, unreadableRelationTargets: (relationPath) => !boundary.canRead(relationPath) });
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
    const target = await this.linkTarget(path);
    const { files, links } = await this.linkedMaps(target);
    const markdownOf = new Map(files.map((file) => [file.path, file.markdown]));
    const backlinks = backlinksFor(files, target.path, links).map((entry) => {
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
  async search(query: string, options: SearchOptions = {}): Promise<{ query: string; hits: SearchHit[]; similar?: SimilarSuggestion[]; mode?: SearchMode; hint?: string }> {
    const mode = parseSearchMode(options.mode);
    // `keyword` is the search as it was: the same code, the same answer, no new key.
    const answer: { query: string; hits: SearchHit[]; similar?: SimilarSuggestion[]; mode?: SearchMode; hint?: string } = mode === "keyword" ? await this.keywordSearch(query, options) : await this.rankedSearch(query, options, mode);
    // #821 (E11, lexical pilot): 0 hits for an input written as a question get the keyword hint. In `semantic` and `hybrid` a question is the
    // intended input, so the hint comes only where the semantic side is missing (there it is added to `semantisch nicht verfügbar`).
    const hint = mode === "keyword" || answer.hint !== undefined ? keywordSearchHint(query, answer.hits.length, answer.hint) : undefined;
    return hint === undefined ? answer : { ...answer, hint };
  }

  /** `similar` only where nothing was found: maps that cover most of the query in other word forms. Never mixed into `hits`. */
  private async keywordSearch(query: string, options: SearchOptions): Promise<{ query: string; hits: SearchHit[]; similar?: SimilarSuggestion[]; hint?: string; unavailableFolders?: string[] }> {
    const limit = options.limit ?? 40;
    const filter: KnowledgeFilter = { status: options.status, tag: options.tag, scope: options.scope };
    const moreTags = options.tags ?? [];
    const filtered = filter.status !== undefined || filter.tag !== undefined || filter.scope !== undefined || moreTags.length > 0;
    if (!query.trim() && !filtered) throw new KnowledgeInputError("query must not be empty unless status, tag or scope is given.");
    // The boundary first: a map the caller may not read is not a candidate — before it is read, before
    // the validity filter (so it is never reported as "expired") and before the `limit`.
    const boundary = await this.readBoundary(options.now);
    // Z2 judges as of the same moment as the rights (#666): `boundary.now`, never a second clock read.
    const day = knowledgeValidityDay(boundary.now);
    const listing = await this.listWithFolders({ area: options.area });
    const maps = listing.maps.filter((map) => boundary.canRead(map.path) && map.available !== false && (options.area === undefined || inArea(map.area, options.area)));
    const hits: SearchHit[] = [];
    // #1367: readable maps that fit the query and the filters and are left out only because they are expired or retired.
    let retired = 0;
    // What the search looked at: readable, valid and within the filters, so a suggestion cannot name anything else.
    const candidates: Array<SimilarMapInput & { hits: Array<() => SearchHit> }> = [];
    // #1364: the readable maps are read in bulk when the store can (`readMany`: a cloud store asks the server for packages of maps), else
    // up to SEARCH_READ_CONCURRENCY at a time. Either way they are evaluated below one after the other in the order of the list: hits,
    // `similar` and their order are those of reading one by one. A map that cannot be read is skipped as before. A search with a word
    // needs every map; a filter-only search that stops at `limit` asks for one package at a time (about `limit` maps) and reads ahead
    // by no more than that package, or by SEARCH_READ_CONCURRENCY maps when the store reads map by map.
    const wordSearch = query.trim() !== "";
    const reads = this.store.readMany
      ? readInBatches(maps.map((map) => map.path), (paths) => this.store.readMany!(paths), { batch: wordSearch ? maps.length : Math.min(READ_MANY_BATCH, Math.max(10, limit)) })
      : readAhead(maps, (map) => this.store.read(map.path), { concurrency: SEARCH_READ_CONCURRENCY, ...(wordSearch ? {} : { ahead: SEARCH_READ_CONCURRENCY }) });
    try {
      for (let index = 0; index < maps.length; index++) {
        const map = maps[index]!;
        if (!query.trim() && hits.length >= limit) break;
        const document = await reads.get(index);
        if (!document) continue;
        const frontmatter = readKnowledgeFrontmatter(document.markdown);
        if (!matchesKnowledgeFilter(frontmatter, filter) || moreTags.some((tag) => !matchesKnowledgeFilter(frontmatter, { tag }))) continue;
        if (options.onlyReleased && !isReleasedAndValid(document, boundary.now)) continue;
        const lifecycle = knowledgeLifecycle(frontmatter, day);
        if (!options.includeStale && filter.status === undefined && isKnowledgeRetired(lifecycle)) {
          // Counted by the rule of a hit: the map must have one (frontmatter or node) for this query. A search without a word lists by filter only and stops at `limit`, so it has no count.
          if (query.trim() && (searchKnowledgeFrontmatter(frontmatter, query, document.markdown) || searchKnowledge(document.markdown, query, 1).length > 0)) retired++;
          continue;
        }
        const trust = trustFields(lifecycle, frontmatter);
        if (!query.trim()) {
          const snippet = [frontmatter.status && `status: ${frontmatter.status}`, frontmatter.scope && `scope: ${frontmatter.scope}`, frontmatter.tags.length > 0 && `tags: ${frontmatter.tags.join(", ")}`].filter(Boolean).join("; ");
          hits.push({ path: map.path, nodeId: "", kind: "map", title: frontmatter.title ?? map.title, snippet, ...trust, ...proposedMark(document) });
          continue;
        }
        const found: Array<() => SearchHit> = [];
        candidates.push({ path: map.path, title: frontmatter.title ?? map.title, markdown: document.markdown, hits: found });
        const terms = knowledgeSearchTerms(query);
        // The citation comes from the document that was just read — its version is the one of `getMap`, no second read.
        const inFrontmatter = searchKnowledgeFrontmatter(frontmatter, query, document.markdown);
        if (inFrontmatter) {
          // #770: the frontmatter hit is quoted like the others (same build, same boundary): empty section, the matched line as excerpt.
          found.push(() => {
            const citation = frontmatterCitation(boundary, document, terms, inFrontmatter.field);
            return { path: map.path, nodeId: "", kind: "frontmatter", title: frontmatter.title ?? map.title, snippet: inFrontmatter.snippet, field: inFrontmatter.field, ...trust, ...proposedMark(document), ...(citation ? { citation } : {}) };
          });
        }
        let cite: ReturnType<typeof nodeCitations> | undefined;
        for (const hit of searchKnowledge(document.markdown, query, limit)) {
          found.push(() => {
            const citation = (cite ??= nodeCitations(boundary, document))(hit.nodeId, terms);
            return { path: map.path, kind: "node", ...hit, ...trust, ...proposedMark(document), ...(citation ? { citation } : {}) };
          });
        }
      }
    } finally {
      reads.stop();
    }
    hits.push(...pickHits(query, candidates.filter((candidate) => candidate.hits.length > 0), limit, options.rankByFit === true).map((hit) => hit()));
    // Only path and title leave: `matched` would repeat words of the query, which the actor typed but a measurement of leaks cannot tell from a forbidden text.
    const similar: SimilarSuggestion[] = hits.length === 0 ? similarMaps(query, candidates).map(({ path, title }) => ({ path, title })) : [];
    const hint = retiredSearchHint(retired);
    return { query, hits: hits.slice(0, limit), ...(similar.length > 0 ? { similar } : {}), ...(hint ? { hint } : {}), ...unavailableFolderNote(listing.folders, hint) };
  }

  /**
   * `semantic` and `hybrid` (#695, docs/SEMANTISCHE-SUCHE.md 3.1, 3.3, 3.4). The keyword list L (best 50 nodes, the search as it
   * is) and the semantic list S (best 50 nodes, from the backend) are fused by RRF (k = 60); only the best `limit` (default 5)
   * go through the citation path, and only they leave:
   *
   * - A semantic hit is quoted from the LIVING text: the map is read again through the store (a cloud map the token may no
   *   longer read does not come back), cut with the chunker and the chunk `(nodeId, chunkNo)` is checked against the hash the
   *   index stored. A different hash means the index is behind: the semantic part of the hit is gone, it is not quoted from old
   *   text (a node that the keyword list found as well stays, as a keyword hit with its own citation).
   * - A keyword hit keeps its citation of #667.
   * - Before anything leaves, the boundary is asked once more (F5): a hit whose map can no longer be read is dropped, and when
   *   nothing is left the answer is the one of a search that found nothing, byte for byte.
   * - Without a semantic side `hybrid` answers with the keyword hits and a hint; `semantic` with no hit and the hint.
   * - No value of the ranking leaves, only `rank` and `foundBy`.
   */
  private async rankedSearch(query: string, options: SearchOptions, mode: Exclude<SearchMode, "keyword">): Promise<{ query: string; hits: SearchHit[]; mode: SearchMode; similar?: SimilarSuggestion[]; hint?: string }> {
    if (!query.trim()) throw new KnowledgeInputError(`query must not be empty for mode ${mode}.`);
    const includeStale = options.includeStale === true;
    // With `onlyReleased` an expired or retired map can never be a hit, so the backend need not spend its list on one.
    const answer = await this.semanticAnswer(query, includeStale && !options.onlyReleased);
    const unavailable = !answer;
    if (unavailable && mode === "semantic") return { query, mode, hits: [], hint: SEMANTIC_NOT_AVAILABLE_HINT };
    if (unavailable) {
      // Keyword hits only, as the keyword search gives them, and the hint that the other half is missing.
      const keyword = await this.keywordSearch(query, { ...options, limit: options.fallbackLimit ?? options.limit });
      return { query, mode, hits: await this.stillReadable(keyword.hits), ...(keyword.similar ? { similar: keyword.similar } : {}), hint: SEMANTIC_NOT_AVAILABLE_HINT, ...unavailableFolderNote(keyword.unavailableFolders ?? [], SEMANTIC_NOT_AVAILABLE_HINT) };
    }

    const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? HYBRID_DEFAULT_LIMIT)), HYBRID_LIST_LIMIT);
    const lexical = mode === "hybrid" ? (await this.keywordSearch(query, { ...options, limit: HYBRID_LIST_LIMIT, rankByFit: true })).hits : [];
    const boundary = await this.readBoundary(options.now);
    const documents = new Map<string, KnowledgeDocument | null>();
    const read = async (path: string) => {
      if (!documents.has(path)) documents.set(path, boundary.canRead(path) ? await this.store.read(path).catch(() => null) : null);
      return documents.get(path) ?? null;
    };
    let semantic = answer.hits.filter((hit) => options.area === undefined || inArea(this.areaOf(hit.path), options.area));
    if (options.onlyReleased) {
      // Before the cap and the fusion, so a map that is not released takes no place from a released one.
      const released: SemanticBackendHit[] = [];
      for (const hit of semantic) {
        if (released.length >= HYBRID_LIST_LIMIT) break;
        const document = await read(hit.path);
        if (document && isReleasedAndValid(document, boundary.now)) released.push(hit);
      }
      semantic = released;
    }
    semantic = semantic.slice(0, HYBRID_LIST_LIMIT);

    const key = (node: RankedNode) => `${node.path}\u0000${node.nodeId}`;
    const lexicalByNode = new Map<string, SearchHit>();
    for (const hit of lexical) {
      const known = lexicalByNode.get(key(hit));
      // The node hit (it has the citation) wins over a frontmatter or map hit of the same unit.
      if (!known || (hit.citation && !known.citation) || (hit.kind === "node" && known.kind !== "node")) lexicalByNode.set(key(hit), hit);
    }
    const semanticByNode = new Map<string, SemanticBackendHit>();
    for (const hit of semantic) if (!semanticByNode.has(key(hit))) semanticByNode.set(key(hit), hit);

    const fused = reciprocalRankFusion(
      lexical.map(({ path, nodeId }) => ({ path, nodeId })),
      semantic.map(({ path, nodeId }) => ({ path, nodeId })),
    ).slice(0, limit);

    const day = knowledgeValidityDay(boundary.now);
    const filter: KnowledgeFilter = { status: options.status, tag: options.tag, scope: options.scope };
    const moreTags = options.tags ?? [];

    const hits: SearchHit[] = [];
    for (const node of fused) {
      const keywordHit = lexicalByNode.get(key(node));
      const semanticHit = semanticByNode.get(key(node));
      let foundBy: FoundBy = node.foundBy;
      let cited: SearchHit | null = null;
      if (semanticHit) {
        const document = await read(semanticHit.path);
        const citation = document ? chunkCitation(boundary, document, semanticHit, answer.modelId) : null;
        const frontmatter = document ? readKnowledgeFrontmatter(document.markdown) : null;
        const lifecycle = frontmatter ? knowledgeLifecycle(frontmatter, day) : null;
        const passes =
          document &&
          frontmatter &&
          lifecycle &&
          matchesKnowledgeFilter(frontmatter, filter) &&
          !moreTags.some((tag) => !matchesKnowledgeFilter(frontmatter, { tag })) &&
          (includeStale || filter.status !== undefined || !isKnowledgeRetired(lifecycle));
        if (citation && passes) {
          const text = citation.excerpt;
          cited = { path: document.path, nodeId: citation.section.nodeId, kind: "node", title: citation.section.heading || frontmatter.title || document.path, snippet: Array.from(text).slice(0, 200).join(""), ...trustFields(lifecycle, frontmatter), citation };
        }
      }
      if (keywordHit) {
        // The keyword hit keeps its own citation (#667); a node that only the card level has (frontmatter) takes the quote of the chunk.
        // A frontmatter hit keeps the quote of the chunk where there is one (#695, unchanged by #770); else its own.
        const citation = (keywordHit.kind === "frontmatter" ? (cited?.citation ?? keywordHit.citation) : keywordHit.citation ?? cited?.citation);
        if (!semanticHit || !cited) foundBy = "lexikalisch";
        hits.push({ ...keywordHit, ...(citation ? { citation } : {}), rank: hits.length + 1, foundBy });
      } else if (cited) {
        hits.push({ ...cited, rank: hits.length + 1, foundBy: "semantisch" });
      }
    }
    return { query, mode, hits: await this.stillReadable(hits) };
  }

  /** The semantic list for a question, or null when there is no semantic side (never throws). */
  private async semanticAnswer(query: string, includeStale: boolean): Promise<SemanticBackendAnswer | null> {
    const backend = this.options.semantic;
    if (!backend) return null;
    try {
      const answer = await backend.search(query, { includeStale });
      return answer?.available && Array.isArray(answer.hits) && typeof answer.modelId === "string" && answer.modelId ? answer : null;
    } catch {
      return null;
    }
  }

  /**
   * The second check of the rights before anything leaves (F5): the boundary is asked again, as of now, and a hit whose map the
   * caller may no longer read is dropped. The hits that stay are renumbered.
   */
  private async stillReadable(hits: SearchHit[]): Promise<SearchHit[]> {
    if (hits.length === 0) return hits;
    const boundary = await this.readBoundary();
    const kept = hits.filter((hit) => boundary.canRead(hit.path));
    if (kept.length === hits.length) return hits;
    return kept.map((hit, index) => (hit.rank === undefined ? hit : { ...hit, rank: index + 1 }));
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
    const unreadable: StaleUnreadable[] = [];
    let nodesWithoutUpdatedAt = 0;
    const listing = await this.listWithFolders({ area: options.area });
    const listed = listing.maps.filter((entry) => options.area === undefined || inArea(entry.area, options.area));
    const available = listed.filter((entry) => entry.available !== false);
    let mapsNotRead = listed.length - available.length;
    for await (const { map, document } of this.readListed(available)) {
      if (!document) {
        mapsNotRead += 1;
        continue;
      }
      const frontmatter = readKnowledgeFrontmatter(document.markdown);
      // Before the filters for a broken head: its tags and scope are unknown, and no other list would ever name it.
      if (!hasReadableFrontmatter(document.markdown)) unreadable.push({ path: map.path, title: map.title, area: map.area, field: "frontmatter" });
      if (!matchesKnowledgeFilter(frontmatter, filter)) continue;
      const title = frontmatter.title ?? map.title;
      if (hasReadableFrontmatter(document.markdown)) {
        for (const { field, value } of unreadableReviewDates(parseFrontmatter(document.markdown).data)) {
          unreadable.push({ path: map.path, title, area: map.area, field, value: shortValue(value) });
        }
      }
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
      ...(unreadable.length ? { unreadable: unreadable.sort((a, b) => a.path.localeCompare(b.path)) } : {}),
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
      ...unavailableFolderNote(listing.folders),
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
    const result: Array<{ path: string; mapTitle: string } & KnowledgeTask> = [];
    // Each map is read once per call, target maps included; the read boundary is fetched once, and only when a relation needs it.
    const documents = new Map<string, { path: string; markdown: string }>();
    const outlines = new Map<string, Promise<{ path: string; nodes: KnowledgeNodeView[] } | null>>();
    const outlineOf = (path: string) => outlines.get(path) ?? outlines.set(path, (async () => {
      const found = documents.get(path) ?? (await this.linkTarget(path).catch(() => null));
      return found ? { path: found.path, nodes: outlineMarkdown(found.markdown).nodes } : null;
    })()).get(path)!;
    let boundary: Promise<ReadBoundary> | undefined;
    let undatedHidden = 0;
    const listing = await this.listWithFolders({ area: options.area });
    for await (const { map, document } of this.readListed(listing.maps.filter((entry) => entry.available !== false && (options.area === undefined || inArea(entry.area, options.area))))) {
      if (!document) continue;
      documents.set(map.path, document);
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
    // Relations last, for the tasks that are listed: by then every map of the area is read.
    const resolveRelations = (task: (typeof result)[number]) => Promise.all((task.relations ?? []).map(async (relation) => {
      const own = relation.target.includes("#") ? null : await outlineOf(task.path);
      const target = own ? null : safeCrossMapTarget(relation.target);
      const resolved: CrossMapResolution = own
        ? resolvedNode(own.path, own.nodes, relation.target.trim(), true)
        : target
          ? await this.resolveCrossMapTarget(target, await (boundary ??= this.readBoundary(options.now)), true, outlineOf)
          : { state: "missing" };
      return { ...relation, resolved };
    }));
    const listed: ListedTask[] = await Promise.all(result.map(async (task): Promise<ListedTask> => (task.relations ? { ...task, relations: await resolveRelations(task) } : (task as ListedTask))));
    // Array.prototype.sort is stable, so equal due and path keep document order.
    const tasks = listed.sort((a, b) => compareTaskDue(a, b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { tasks, ...(options.dueBefore && !options.includeUndated ? { undatedHidden } : {}), ...unavailableFolderNote(listing.folders) };
  }

  /** Decisions across maps; `state` keeps only those (a decision without a stored state is `proposed`). */
  async decisions(area?: string, state?: KnowledgeDecision["decision"]) {
    const result = [];
    const listing = await this.listWithFolders({ area });
    for await (const { map, document } of this.readListed(listing.maps.filter((entry) => entry.available !== false && (area === undefined || inArea(entry.area, area))))) {
      if (!document) continue;
      for (const decision of knowledgeDecisions(document.markdown)) {
        if (!state || decision.decision === state) result.push({ path: map.path, mapTitle: map.title, ...decision });
      }
    }
    return { decisions: result, ...unavailableFolderNote(listing.folders) };
  }

  /**
   * The preflight before work on a task (`agent gate start`, #599): checks the agent's right for
   * `area` (longest matching area, see `accessFor`), returns the confirmed, not yet expired maps of
   * the area and its sub-areas (newest confirmation first, at most `limit`) and writes a start note
   * with agent, task, area, time and the maps read (path and version) to the log, where
   * `gate finish` finds it (`lastGateStart`).
   *
   * `kein` refuses with `GateAccessDeniedError`: no maps, no start note, and the refusal goes to the
   * access log (vault) or the server log (cloud). The refusal is the same whether the area exists or not.
   * A map without `review_by` and `stale_after` does not expire (as in `search`).
   */
  async gateStart(input: { task?: unknown; area?: unknown; limit?: unknown }, options: { now?: Date } = {}): Promise<GateStartResult> {
    const { task, area, limit } = parseGateStartInput(input);
    const now = options.now ?? new Date();
    const at = now.toISOString();
    const cloud = this.cloud;
    const access = accessFor(await this.rights(), area);
    if (access === "kein") {
      // The server writes the refusal into the log of the token, the vault into its access log.
      if (cloud) await cloud.agent.gateStart({ task, area, maps: [] }).catch((error: unknown) => {
        if (!(error instanceof CloudAgentError) || error.status !== 403) throw error;
      });
      else await this.options.audit?.(area, "read", "denied");
      throw new GateAccessDeniedError();
    }
    const found = await this.gateMaps(area, today(now));
    const maps = found.slice(0, limit);
    const refs = maps.map(({ path, version }) => ({ path, version }));
    if (cloud) {
      try {
        const noted = await cloud.agent.gateStart({ task, area, maps: refs, limit });
        return { gate: "start", startId: noted.startId, agent: noted.agent, task, area, access: noted.access, at: noted.at, total: found.length, maps };
      } catch (error) {
        // The rights changed between the two calls: the server decides.
        if (error instanceof CloudAgentError && error.status === 403) throw new GateAccessDeniedError();
        throw error;
      }
    }
    const startId = newAgentId("g");
    await this.log({ event: GATE_START_EVENT, at, startId, task, area, access, maps: refs });
    return { gate: "start", startId, agent: this.agent, task, area, access, at, total: found.length, maps };
  }

/**
 * Released (`freigabe: freigegeben`, or an existing map without `freigabe` that counts as released), not expired maps
 * in `area` and below that the agent may see, newest confirmation first (then by path).
 * `version` is the one `bloommd_get_map` shows: in a vault `knowledgeVersion` of the Markdown, in the cloud the stored version.
 */
  private async gateMaps(area: string, day: string): Promise<GateMap[]> {
    const found: GateMap[] = [];
    const visible: KnowledgeMapEntry[] = [];
    for (const entry of await this.store.list()) {
      if (entry.available !== false && inArea(entry.area, area) && (await this.visible(entry.area))) visible.push(entry);
    }
    for await (const { map: entry, document } of this.readListed(visible)) {
      if (!document) continue;
      // Only what is released counts (#636): `freigegeben`, or an existing map that the old rule counts as released.
      if (effectiveKnowledgeRelease(document.markdown) !== "freigegeben") continue;
      const frontmatter = readKnowledgeFrontmatter(document.markdown);
      const lifecycle = knowledgeLifecycle(frontmatter, day);
      if (isKnowledgeRetired(lifecycle)) continue;
      const verifiedAt = frontmatter.verified.flatMap((verified) => verified.at.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? []).sort().pop();
      const release = readKnowledgeRelease(document.markdown);
      const releasedAt = release.freigegeben_am?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
      found.push({ path: document.path, title: frontmatter.title ?? entry.title, version: document.version, review_by: lifecycle.review_by ?? null, verified_at: verifiedAt ?? releasedAt ?? null, freigabe: "freigegeben" });
    }
    return found.sort((a, b) => (b.verified_at ?? "").localeCompare(a.verified_at ?? "") || a.path.localeCompare(b.path));
  }

  /**
   * `agent context`, MCP `bloommd_agent_context` (#1300): the start knowledge of an agent in one call. The start page
   * (`<bereich>/Übersicht`, default: the team area of the agent) and the cards it links to directly (one level, in the
   * order of the links). Only released cards are instructions (`judgeContextCard`: status stable, trust tier verified and
   * not set by the asking agent itself, `effectiveKnowledgeRelease` freigegeben, not expired); each comes with path,
   * title, `typ`, version, hash and its outline. Every other linked card is only a hint with path and reason, never with
   * content. What does not fit `maxZeichen` completely is listed as `abgeschnitten`, never shown in part. A link into an area
   * the caller may not read is not followed and only counted (`ausgeblendet`). A missing (or unreadable) start page is
   * `startseite_fehlt`, an unreleased one `startseite_nicht_freigegeben`; both come as `{ ok: false, code, fehler }`.
   */
  async agentContext(input: { bereich?: unknown; maxZeichen?: unknown }, options: { now?: Date } = {}): Promise<AgentContextResult | AgentContextRefusal> {
    try {
      return await this.buildAgentContext(input, options);
    } catch (error) {
      if (!(error instanceof AgentContextError)) throw error;
      return { ok: false, code: error.code, fehler: error.message, ...error.extra };
    }
  }

  private async buildAgentContext(input: { bereich?: unknown; maxZeichen?: unknown }, options: { now?: Date }): Promise<AgentContextResult> {
    const { bereich, maxZeichen } = parseContextInput(input);
    const boundary = await this.readBoundary(options.now);
    const day = knowledgeValidityDay(boundary.now);
    const entries = (await this.store.list()).filter((entry) => entry.available !== false);
    const area = bereich ? normalizeAreaPath(bereich) : await this.defaultContextArea(entries);
    const startEntry = entries.find((entry) => areaKey(entry.area) === areaKey(area) && entryHasTitle(entry, CONTEXT_START_TITLE));
    // The same answer for an area that does not exist and one the caller may not read.
    const start = startEntry && boundary.canRead(startEntry.path) ? await this.store.read(startEntry.path).catch(() => null) : null;
    if (!startEntry || !start) throw new AgentContextError("startseite_fehlt", `Im Bereich „${area}“ gibt es keine lesbare Startseite („${CONTEXT_START_TITLE}“).`, { bereich: area });
    const visible = new Set(entries.map((entry) => entry.path));
    const actorNames = [...new Set([this.agent, boundary.actor, ...(await this.cloudAgentName())])];
    const judge = (path: string, markdown: string) => judgeContextCard(markdown, { actorNames, day, path });
    const card = (document: { path: string; markdown: string; version: string }, entryTitle: string, typ: string): ContextCard =>
      contextCard({ path: document.path, titel: readKnowledgeFrontmatter(document.markdown).title ?? (outlineMarkdown(document.markdown).title || entryTitle), typ, version: document.version, markdown: document.markdown, shown: maskHiddenLinks(document.markdown, document.path, { canRead: (path) => boundary.canRead(path), visible }) });
    const startVerdict = judge(start.path, start.markdown);
    // An unreleased start page is no instruction, and the links of such a page are not followed.
    if (!startVerdict.frei) throw new AgentContextError("startseite_nicht_freigegeben", `Die Startseite ${start.path} ist nicht freigegeben (${startVerdict.grund}); es wird nichts geladen.`, { pfad: start.path, grund: startVerdict.grund });
    const cards: ContextCard[] = [card(start, startEntry.title, startVerdict.typ)];
    const hinweise: Array<{ pfad: string; grund: ContextReason }> = [];

    // Links resolve among the maps the caller can see (names only: the graph needs paths, not texts).
    const graph = buildWorkspaceGraph([{ path: startEntry.path, markdown: start.markdown }, ...entries.filter((entry) => entry.path !== startEntry.path).map((entry) => ({ path: entry.path, markdown: "" }))], undefined, { cloudTitles: this.store.kind === "cloud" });
    const pathById = new Map(graph.nodes.map((node) => [node.id, node.path]));
    const rawLinks = extractLinks(start.markdown);
    const hidden = new Set<string>();
    const followed = new Set<string>([startEntry.path]);
    const edges = graph.edges.flatMap((edge) => (edge.kind === "reference" && edge.source === fileNodeId(startEntry.path) ? [edge] : [])).sort((a, b) => a.line - b.line);
    for (const edge of edges) {
      const target = edge.target ? pathById.get(edge.target) : undefined;
      if (!target) {
        // Unresolved among the visible maps: a link into an area without the right to read is only counted.
        const written = rawLinks.find((link) => link.line === edge.line && link.raw === edge.raw)?.target;
        if (written && linkCandidatePaths(written, startEntry.path).some((candidate) => !boundary.canRead(candidate))) hidden.add(written);
        continue;
      }
      if (followed.has(target)) continue;
      followed.add(target);
      if (!boundary.canRead(target)) {
        hidden.add(target);
        continue;
      }
      const document = await this.store.read(target).catch(() => null);
      if (!document) continue;
      const verdict = judge(document.path, document.markdown);
      if (verdict.frei) cards.push(card(document, entries.find((entry) => entry.path === target)?.title ?? target, verdict.typ));
      else hinweise.push({ pfad: document.path, grund: verdict.grund });
    }
    const fitted = fitCards(cards, maxZeichen);
    if (fitted.karten.length === 0) throw new AgentContextError("limit_zu_klein", `Die Startseite allein braucht ${fitted.abgeschnitten[0]?.zeichen ?? 0} Zeichen, mehr als --max-zeichen ${maxZeichen}. Es wird nichts halb ausgegeben.`, { pfad: start.path, zeichen: fitted.abgeschnitten[0]?.zeichen ?? 0, max_zeichen: maxZeichen });
    return { ok: true, bereich: area, startseite: start.path, karten: fitted.karten, abgeschnitten: fitted.abgeschnitten, hinweise, ...(hidden.size > 0 ? { ausgeblendet: hidden.size } : {}), zeichen: fitted.zeichen, max_zeichen: maxZeichen };
  }

  /** The team area of this agent: `Team/<name>` when its start page exists, else the one `Team/<x>` area its rights name; otherwise `bereich_fehlt`. */
  private async defaultContextArea(entries: ReadonlyArray<{ area: string; path: string; title: string }>): Promise<string> {
    const own = `${TEAM_AREA_ROOT}/${agentKey(this.agent)}`;
    if (isTeamName(agentKey(this.agent)) && entries.some((entry) => areaKey(entry.area) === areaKey(own) && entryHasTitle(entry, CONTEXT_START_TITLE))) return own;
    const teams = new Set<string>();
    for (const [area, access] of Object.entries((await this.rights()).areas ?? {})) {
      if (access !== "kein" && isTeamAreaPath(area)) teams.add(areaSegments(area).slice(0, 2).join("/"));
    }
    if (teams.size === 1) return [...teams][0]!;
    throw new AgentContextError("bereich_fehlt", "Kein Team-Bereich des Agenten gefunden: agent context --bereich Team/<bereich> angeben.");
  }

  /** The name the server knows this token by (a cloud agent may be called otherwise than the label of the call). */
  private async cloudAgentName(): Promise<string[]> {
    const self = this.cloud ? await this.cloud.agent.selfRights().catch(() => null) : null;
    return self?.agent ? [self.agent] : [];
  }

  /**
   * The newest start note of this agent for `task`, or null: the lookup for `gate finish` (W9-6).
   * In a cloud workspace it searches the newest entries of the agent's own log; the server's
   * `findAgentGateStart` (apps/app) is the complete lookup.
   */
  async lastGateStart(task: string): Promise<GateStartNote | null> {
    const { changes } = await this.changes(this.cloud ? CLOUD_LOG_MAX : Number.MAX_SAFE_INTEGER);
    // The log of a token holds only its own notes, and its agent name is the server's (not the label of this call).
    return findGateStart(changes, { agent: this.cloud ? undefined : this.agent, task });
  }

  /**
   * The check after the work on a task (`agent gate finish`, #600). Looks up the start note of this agent
   * for `task` (without one: finding `kein_startvermerk`), collects the maps the agent wrote or proposed
   * since (per the log; a write that was undone does not count), and judges them with `evaluateGateFinish`:
   * a changed knowledge map (or a reason for "nothing new"), `owner`, `review_by` and `source` on every
   * changed knowledge map, at least `propose` in the area of every changed map (checked now, so a right
   * taken away after the change turns it red). A proposal is checked in the proposed state.
   * A finish note (agent, task, time, result, maps, findings or reason) goes to the log on every call.
   * In a cloud workspace the server does all of it with the rights and the log of the token.
   *
   * The lookup reads the whole log of the agent, also entries in areas it may no longer see: they only
   * count, they are never named (`kein_recht` has no path for `kein`).
   */
  async gateFinish(input: { task?: unknown; nothingNew?: unknown }, options: { now?: Date } = {}): Promise<GateFinishResult> {
    const { task, nothingNew } = parseGateFinishInput(input);
    const cloud = this.cloud;
    if (cloud) return { gate: "finish", task, ...(await cloud.agent.gateFinish({ task, ...(nothingNew === undefined ? {} : { nothingNew }) })) };
    const at = (options.now ?? new Date()).toISOString();
    const entries = await this.ledger.changes(Number.MAX_SAFE_INTEGER);
    const start = findGateStart(entries, { agent: this.agent, task });
    const changes = start ? await this.gateChanges(entries, start) : [];
    const evaluation = evaluateGateFinish({ started: start !== null, changes, nothingNew });
    // New or changed knowledge maps wait for their release (#636).
    const zurFreigabe = start ? await this.submitForRelease(evaluation.maps) : [];
    const finishId = newAgentId("f");
    await this.log({
      event: GATE_FINISH_EVENT,
      at,
      finishId,
      startId: start?.startId ?? null,
      task,
      ...(start ? { area: start.area } : {}),
      ok: evaluation.ok,
      summary: gateFinishSummary(task, evaluation),
      maps: evaluation.maps,
      findings: evaluation.findings,
      nothingNew: evaluation.nothingNew,
      zur_freigabe: zurFreigabe,
    });
    return { gate: "finish", finishId, agent: this.agent, task, startId: start?.startId ?? null, at, ...evaluation, zur_freigabe: zurFreigabe };
  }

  /** The maps this agent wrote or proposed after `start` (oldest first) with its right in their area now and the state to check. */
  private async gateChanges(entries: ReadonlyArray<Record<string, unknown>>, start: GateStartNote): Promise<GateFinishChange[]> {
    const since = Date.parse(start.at);
    const agent = agentKey(this.agent);
    const undone = new Set(entries.flatMap((entry) => (entry.event === "undone" && typeof entry.changeId === "string" ? [entry.changeId] : [])));
    const found: GateFinishChange[] = [];
    for (const entry of [...entries].reverse()) {
      const via = entry.event === "written" ? "written" : entry.event === "proposed" ? "proposed" : null;
      if (!via || typeof entry.path !== "string" || typeof entry.agent !== "string" || agentKey(entry.agent) !== agent || !(Date.parse(String(entry.at)) >= since)) continue;
      if (via === "written" && typeof entry.changeId === "string" && undone.has(entry.changeId)) continue;
      const access = await this.access(this.areaOf(entry.path));
      if (access !== "propose" && access !== "write") {
        found.push({ path: entry.path, via, access, markdown: null });
        continue;
      }
      let markdown: string | null = null;
      if (via === "proposed" && typeof entry.proposalId === "string") markdown = (await this.ledger.proposal(entry.proposalId).catch(() => null))?.markdown ?? null;
      // A proposal a person has decided on is gone: what stands in the map is then what counts.
      markdown ??= (await this.store.read(entry.path).catch(() => null))?.markdown ?? null;
      found.push({ path: entry.path, via, access, markdown });
    }
    return found;
  }

  /**
   * After a write that did not go through `commit` (cloud node operations are merged by the server): marks the author and
   * takes back a release of the old text. A map that is open on a device cannot be saved as a whole; the effective state
   * (`freigegeben_hash`) holds anyway, so a refused save is no failure of the change itself.
   * `version` is the one to report: the second save's, but only when nothing came in between the change (`applied`)
   * and that save; otherwise `applied` stays, so that a follow-up write still hits the conflict (#1275).
   */
  private async reconcileRelease(path: string, before: string, applied: string): Promise<{ after: string | null; version: string }> {
    let after: string | null = null;
    let version = applied;
    try {
      const current = await this.store.read(path);
      after = current.markdown;
      const next = stampKnowledgeWrite(before, current.markdown, this.agent);
      if (next !== current.markdown) {
        const saved = await this.store.write(path, next, current.version);
        if (current.version === applied && !saved.proposalId) version = saved.writtenVersion ?? applied;
      }
    } catch (error) {
      if (error instanceof KnowledgeMapOpenError || error instanceof KnowledgeConflictError) return { after, version };
      process.stderr.write(`Freigabe von ${path} konnte nicht nachgezogen werden: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    return { after, version };
  }

  /**
   * The reviewers that count for `area`: `reviewers` in the head of its `index.md`; an area without a list takes the
   * nearest list above (sub-areas inherit, up to the top level). `null` means there is no list.
   */
  async reviewersFor(area: string): Promise<{ reviewers: string[] | null; from: string | null }> {
    const maps = (await this.store.list()).filter((entry) => entry.available !== false);
    try {
      return await resolveKnowledgeReviewers(area, maps, async (path) => (await this.store.read(path).catch(() => null))?.markdown ?? null);
    } catch (error) {
      if (error instanceof KnowledgeReviewersError) throw new KnowledgeInputError(error.message);
      throw error;
    }
  }

  /** Whether the caller may release the map `markdown` in `area` (right to write, reviewer list, author). */
  private async releaseDecision(area: string, markdown: string): Promise<KnowledgeReleaseDecision> {
    if ((await this.access(area)) !== "write") return { ok: false, code: "kein_recht", message: `Freigeben und Ablehnen brauchen das Recht zum Schreiben in „${area || "(oberste Ebene)"}“.` };
    const { reviewers } = await this.reviewersFor(area);
    return decideKnowledgeRelease({ actor: { kind: "agent", names: [this.agent] }, reviewers, author: readKnowledgeRelease(markdown).autor ?? null });
  }

  /**
   * Maps in `area` and below that wait for their release (`freigabe: zur-freigabe`, #636), by path. Each entry says whether the
   * caller may release it. Only maps in areas the caller may see are listed.
   */
  async releaseQueue(area = "", page: { limit?: number; cursor?: string } = {}): Promise<{ area: string; total: number; maps: ReleaseQueueEntry[]; nextCursor?: string }> {
    const { limit, cursor } = page;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > RELEASE_PAGE_MAX)) throw new KnowledgeInputError(`limit must be an integer from 1 to ${RELEASE_PAGE_MAX}.`);
    const wanted = normalizeAreaPath(area);
    const maps: ReleaseQueueEntry[] = [];
    const visible: KnowledgeMapEntry[] = [];
    for (const entry of await this.store.list()) {
      if (entry.available !== false && (wanted === "" || inArea(entry.area, wanted)) && (await this.visible(entry.area))) visible.push(entry);
    }
    for await (const { map: entry, document } of this.readListed(visible)) {
      if (!document || !isKnowledgeMap(document.markdown) || effectiveKnowledgeRelease(document.markdown) !== "zur-freigabe") continue;
      const decision = await this.releaseDecision(this.areaOf(document.path), document.markdown);
      maps.push({
        path: document.path,
        title: readKnowledgeFrontmatter(document.markdown).title ?? entry.title,
        area: entry.area,
        version: document.version,
        autor: readKnowledgeRelease(document.markdown).autor ?? null,
        darfFreigeben: decision.ok,
        ...(decision.ok ? {} : { grund: decision.code }),
      });
    }
    maps.sort((a, b) => comparePaths(a.path, b.path));
    // The cursor is the last path of the page before: a release or a new request between two calls shifts nothing.
    const rest = cursor === undefined ? maps : maps.filter((map) => comparePaths(map.path, cursor) > 0);
    const shown = limit === undefined ? rest : rest.slice(0, limit);
    return { area: wanted, total: maps.length, maps: shown, ...(shown.length < rest.length ? { nextCursor: shown[shown.length - 1]!.path } : {}) };
  }

  /** The release state of one map as the gate sees it, and who released it when. */
  async releaseStatus(path: string) {
    const document = await this.store.read(path);
    const release = readKnowledgeRelease(document.markdown);
    return {
      path: document.path,
      freigabe: effectiveKnowledgeRelease(document.markdown),
      ...(release.freigegeben_von ? { freigegeben_von: release.freigegeben_von } : {}),
      ...(release.freigegeben_am ? { freigegeben_am: release.freigegeben_am } : {}),
      ...(release.autor ? { autor: release.autor } : {}),
    };
  }

  /** "Freigabe beantragen": the map waits for its release (`zur-freigabe`). A map that already waits or is released for its text stays as it is. */
  async requestRelease(input: { path: string; version?: string } & ChangeMeta): Promise<ReleaseResult> {
    return this.withLock(input.path, async () => {
      const document = await this.store.read(input.path);
      if (input.version && input.version !== document.version) throw new Error(`${input.path} changed since version ${input.version} (now ${document.version}). Read it again with bloommd_get_map.`);
      if (!isKnowledgeMap(document.markdown)) return notKnowledgeMap(document.path);
      const state = effectiveKnowledgeRelease(document.markdown);
      if (state === "zur-freigabe" || state === "freigegeben") return { ok: true, path: document.path, freigabe: state, unchanged: true };
      return this.writeRelease("bloommd_release_request", document, { kind: "beantragen" }, input);
    });
  }

  /**
   * Releases (`freigeben`) or rejects (`ablehnen`) a map. Only a reviewer of the area may (`reviewers` in its `index.md`),
   * never the author of the map, and without a list no agent at all. A refusal comes back as `{ ok: false, code }`
   * (`selbstfreigabe`, `kein_pruefer`, `nur_menschen`, `kein_recht`) and leaves the map as it is.
   */
  async decideRelease(input: { path: string; action: "freigeben" | "ablehnen"; version?: string } & ChangeMeta): Promise<ReleaseResult> {
    return this.withLock(input.path, async () => {
      const document = await this.store.read(input.path);
      if (input.version && input.version !== document.version) throw new Error(`${input.path} changed since version ${input.version} (now ${document.version}). Read it again with bloommd_get_map.`);
      const area = this.areaOf(document.path);
      if (!(await this.visible(area))) throw new Error(`No access to "${area || "(top level)"}".`);
      if (!isKnowledgeMap(document.markdown)) return notKnowledgeMap(document.path);
      const decision = await this.releaseDecision(area, document.markdown);
      if (!decision.ok) {
        if (!this.cloud) await this.log({ event: "release_refused", path: document.path, action: input.action, code: decision.code });
        return { ok: false, path: document.path, code: decision.code, message: decision.message };
      }
      return this.writeRelease("bloommd_release", document, input.action === "freigeben" ? { kind: "freigeben", by: this.agent, at: today() } : { kind: "ablehnen" }, input);
    });
  }

  private async writeRelease(tool: string, document: KnowledgeDocument, change: KnowledgeReleaseChange, meta: ChangeMeta): Promise<ReleaseResult> {
    const next = applyKnowledgeRelease(document.markdown, change);
    const result = await this.commit(tool, document.path, document.markdown, document.version, next, { created: [], updated: [], ids: {}, frontmatter: ["freigabe"] }, { reason: meta.reason ?? `Freigabe: ${change.kind}`, source: meta.source });
    const release = readKnowledgeRelease(next);
    return {
      ok: true,
      path: result.path,
      freigabe: release.freigabe ?? "zur-freigabe",
      mode: result.mode,
      ...(result.changeId ? { changeId: result.changeId } : {}),
      ...(result.proposalId ? { proposalId: result.proposalId } : {}),
      ...(result.version ? { version: result.version } : {}),
      ...(release.freigegeben_von ? { freigegeben_von: release.freigegeben_von } : {}),
      ...(release.freigegeben_am ? { freigegeben_am: release.freigegeben_am } : {}),
    };
  }

  /** The gate finish puts the knowledge maps the agent wrote since its start on `zur-freigabe`; returns their paths. A proposal is left to the person who reviews it. */
  private async submitForRelease(maps: ReadonlyArray<{ path: string; via: "written" | "proposed"; wissen: boolean }>): Promise<string[]> {
    const submitted: string[] = [];
    for (const map of maps) {
      if (!map.wissen || map.via !== "written") continue;
      try {
        const done = await this.withLock(map.path, async () => {
          const document = await this.store.read(map.path).catch(() => null);
          if (!document || !needsKnowledgeSubmission(document.markdown)) return false;
          const result = await this.writeRelease("bloommd_gate_finish", document, { kind: "beantragen" }, { reason: "gate finish: neue oder geänderte Wissens-Map zur Freigabe" });
          return result.ok && result.mode === "written";
        });
        if (done) submitted.push(map.path);
      } catch (error) {
        process.stderr.write(`gate finish: ${map.path} konnte nicht zur Freigabe gestellt werden: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
    return submitted;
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
    input: { area: string; title: string; template?: string; nodes?: KnowledgeNodeInput[]; tags?: string[]; frontmatter?: KnowledgeFrontmatterInput; fixedFrontmatter?: Record<string, string | string[]> } & ChangeMeta,
    guard?: (area: string) => Promise<void>,
  ): Promise<CommitResult> {
    const template = input.template ? knowledgeTemplate(input.template) : null;
    if (input.template && !template) throw new Error(`Unknown template "${input.template}".`);
    const area = input.area.trim() || template?.area || "";
    // The name of the map: no second prefix when the title starts with its area ("Arbeit › Notizen – Plan"), at most 80 characters (#1297).
    const named = shortenTitle(stripAreaPrefix(input.title, area));
    const title = named.title || input.title;
    const warnings = named.shortened ? [`Titel auf ${MAX_TITLE_LENGTH} Zeichen gekürzt`] : [];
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
    const base = newKnowledgeMap({ title, area, tags: input.tags, source: input.source, date, frontmatter: { ...templateFields, ...input.fixedFrontmatter } });
    await this.assertRelationTargets(input.nodes);
    // Nodes first, then the trust fields: a `verified` entry is bound to the text it ends up with.
    const withNodes = applyKnowledgeNodes(base, [...(template?.skeleton ?? []), ...(input.nodes ?? [])]);
    const withFrontmatter = input.frontmatter ? applyKnowledgeFrontmatter(withNodes.markdown, input.frontmatter) : { markdown: withNodes.markdown, fields: [] };
    const change = { ...withNodes, markdown: withFrontmatter.markdown, ...(withFrontmatter.fields.length > 0 ? { frontmatter: withFrontmatter.fields } : {}) };
    // One lock per area: two maps with the same title must not both get the same free path.
    return this.withLock(`create:${area}`, async () => {
      await guard?.(area);
      for (let attempt = 1; ; attempt += 1) {
        const path = await this.store.freePath(area, title);
        try {
          const committed = await this.withLock(path, () => this.commit(tool, path, null, null, change.markdown, change, input));
          return warnings.length > 0 ? { ...committed, warnings } : committed;
        } catch (error) {
          // Another process took this name in between: nothing was written, take the next free one.
          if (!(error instanceof KnowledgeConflictError) || attempt >= 10) throw error;
        }
      }
    });
  }

  /**
   * `bloommd_propose_area` (#1297): asks the workspace owner for an area the agent has no right in. The request is stored
   * with the proposals of the token; it changes no right. Only for a BloomMD cloud workspace: a vault has no owner
   * to ask (its rights are in `agent.json`).
   */
  async proposeArea(input: { area?: unknown; reason?: unknown; access?: unknown }): Promise<CloudAreaRequest> {
    const cloud = this.cloud;
    if (!cloud) throw new KnowledgeInputError("bloommd_propose_area works with a BloomMD cloud workspace only: in a vault the rights are in agent.json, ask the person who set it up.");
    const area = typeof input.area === "string" ? input.area.trim() : "";
    if (!area || /[\r\n]/.test(area)) throw new KnowledgeInputError("area is required: one non-empty line, e.g. 'Arbeit/Notizen'.");
    if (isUnfinishedArea(area)) throw new KnowledgeInputError(`The area "${area}" is unfinished: a part is missing next to "›". Write the full name.`);
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (!reason || /[\r\n]/.test(reason)) throw new KnowledgeInputError("reason is required: one sentence why you need this area.");
    const access = input.access ?? "propose";
    if (access !== "read" && access !== "propose" && access !== "write") throw new KnowledgeInputError("access must be read, propose or write (default propose).");
    return cloud.agent.requestArea({ area: normalizeAreaPath(area), reason, access });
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
   * Also the `index.md` of the area with `reviewers: [...]` (the list that `freigeben` checks, #636): empty unless
   * `reviewers` names agents. An existing `index.md` counts as skipped and stays byte for byte as it is, whatever
   * `reviewers` says.
   * `team` is only `a-z`, `0-9` and `-`; `owner` defaults to the team name.
   */
  async teamInit(input: { team: string; owner?: string; reviewers?: string[] } & ChangeMeta): Promise<TeamInitResult> {
    const team = typeof input.team === "string" ? input.team : "";
    if (!isTeamName(team)) throw new KnowledgeInputError(`Team name "${team}" is not allowed: only a-z, 0-9 and "-" (no "/", no "..", no spaces), at most 64 characters. Nothing was written.`);
    const owner = input.owner === undefined ? team : parseKnowledgeFrontmatterInput({ owner: input.owner })?.owner;
    if (!owner) throw new KnowledgeInputError("owner must be one non-empty line.");
    const reviewers = normalizeTeamReviewers(input.reviewers);
    const area = `${TEAM_AREA_ROOT}/${team}`;
    const vorlagenArea = `${area}/${TEAM_VORLAGEN_FOLDER}`;
    const date = today();
    const meta: ChangeMeta = { reason: input.reason ?? `Team-Bereich ${area} anlegen`, source: input.source };
    const maps: TeamInitMap[] = [];
    const periods = (days: number) => ({ owner, review_by: addDays(date, days) });

    /** One map, unless the area already has one with this title (checked under the area lock, so two calls cannot both create it). */
    const create = async (mapArea: string, title: string, fixed: Record<string, string | string[]>, nodes: KnowledgeNodeInput[], isThere: (entry: { path: string; title: string }) => boolean = (entry) => entryHasTitle(entry, title)): Promise<TeamInitMap> => {
      try {
        const result = await this.createMapAs(
          "bloommd_team_init",
          { area: mapArea, title, nodes, fixedFrontmatter: fixed, ...meta },
          async (target) => {
            const existing = (await this.store.list()).find((entry) => entry.available !== false && areaKey(entry.area) === areaKey(target) && isThere(entry));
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
      vorlagen[id] = await create(vorlagenArea, TEAM_TEMPLATE_NAMES[id], { type: TEAM_VORLAGE_TYPE, template: id, ...periods(teamTemplateDays(id)) }, vorlageNodes(id));
    }
    // What [[…]] names: a vault resolves "Vorlagen/Name" relative to the Übersicht, the cloud knows maps by their file name.
    const link = (entry: TeamInitMap) => (this.store.kind === "cloud" ? entry.path.replace(/\.md$/i, "") : entry.path.split("/").slice(-2).join("/").replace(/\.md$/i, ""));
    const links = Object.fromEntries(TEAM_TEMPLATE_IDS.map((id) => [id, link(vorlagen[id])])) as Record<TeamTemplateId, string>;
    const overview = await create(area, TEAM_OVERVIEW_TITLE, { type: TEAM_BEREICH_TYPE, ...periods(TEAM_OVERVIEW_DAYS) }, overviewNodes(links));
    // The reviewer list: any `index.md` of the area counts as there (its title is not ours to judge); nothing in it is touched.
    const index = await create(area, TEAM_INDEX_TITLE, { reviewers, ...periods(TEAM_OVERVIEW_DAYS) }, indexNodes(), (entry) => isKnowledgeIndexPath(entry.path));
    maps.push(overview, ...TEAM_TEMPLATE_IDS.map((id) => vorlagen[id]), index);
    const names = (status: TeamInitMap["status"]) => maps.filter((entry) => entry.status === status).map((entry) => entry.path);
    return { team, area, owner, reviewers, maps, angelegt: names("angelegt"), vorgeschlagen: names("vorgeschlagen"), uebersprungen: names("übersprungen") };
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
    await this.assertRelationTargets(nodes);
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
        if (applied.proposalId) return inCurrentIds(commitResult({ path: document.path, mode: "proposed", proposalId: applied.proposalId, ids: nodeChange.ids, created: nodeChange.created, updated: nodeChange.updated }, nodeChange.markdown), document.markdown, nodeChange.markdown, nodes);
        const { after, version } = await this.reconcileRelease(document.path, document.markdown, applied.version);
        return commitResult({ path: document.path, mode: "written", changeId: applied.changeId, version, ids: applied.ids, created: applied.created, updated: applied.updated }, after);
      }
      const changeId = await this.remember({ origin: "agent", tool, path: document.path, before: document.markdown, afterVersion: applied.version, reason: input.reason, source: input.source });
      await this.log({ event: "written", version: applied.version, beforeVersion: document.version, tool, path: document.path, changeId, summary: `${applied.created.length} node(s) created, ${applied.updated.length} updated`, created: applied.created, updated: applied.updated, reason: input.reason, source: input.source });
      const after = (await this.store.read(document.path)).markdown;
      return commitResult({ path: document.path, mode: "written", changeId, version: applied.version, ids: applied.ids, created: applied.created, updated: applied.updated }, after);
    }
    return inCurrentIds(await this.commit(tool, document.path, document.markdown, document.version, change.markdown, change, input), document.markdown, change.markdown, nodes);
  }

  /**
   * Replaces the whole map with `markdown` (#1587), like `PUT /api/mindmaps/:filename`: the agent's right decides between
   * a direct write and a proposal, a read-only agent is refused, the change is logged for undo. `version` (from
   * `getMap`) is mandatory: a map that moved on is refused with a `KnowledgeVersionConflictError` and stays as it is.
   * Rights, proposal and log are those of every other write (`commit`).
   */
  async replaceMap(input: { path: string; version?: string; markdown?: string } & ChangeMeta): Promise<CommitResult> {
    if (typeof input.markdown !== "string" || !input.markdown.trim()) throw new KnowledgeInputError("markdown must be the whole map as a non-empty string.");
    if (!input.version) throw new KnowledgeInputError("markdown replaces the whole map and needs the version from bloommd_get_map. Nothing was written.");
    const { path, version, markdown } = input;
    return this.withLock(path, async () => {
      const document = await this.store.read(path);
      if (version !== document.version) throw new KnowledgeVersionConflictError(path, version, document.version);
      // Refused before anything is sent when the text is no map BloomMD can read.
      try {
        parseFile(path, markdown);
      } catch (error) {
        throw new KnowledgeInputError(`markdown is not a readable map: ${error instanceof Error ? error.message : "invalid"}. Nothing was written.`);
      }
      try {
        return await this.commit("bloommd_update_map", path, document.markdown, document.version, markdown, { created: [], updated: [], ids: {}, summary: "Map replaced" }, input);
      } catch (error) {
        // The map moved on between the check and the write (the server answers 409): same answer, now with the version it has.
        if (!(error instanceof KnowledgeConflictError)) throw error;
        throw new KnowledgeVersionConflictError(path, version, (await this.store.read(path).catch(() => document)).version);
      }
    });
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
      // Fails for an unknown node or relation target before anything is sent or written.
      await this.assertRelationTargets(nodes);
      const change = applyKnowledgeNodes(document.markdown, nodes);
      const tool = "bloommd_update_node";
      if (this.cloud && this.store.patchNode) {
        // The server merges the change into the live document and decides by the token's rights.
        const applied = await this.store.patchNode(document.path, input.nodeId, input.patch as Record<string, unknown>, { tool, reason: input.reason, source: input.source });
        if (applied.proposalId) return inCurrentIds(commitResult({ path: document.path, mode: "proposed", proposalId: applied.proposalId, ids: change.ids, created: change.created, updated: change.updated }, change.markdown), document.markdown, change.markdown, nodes);
        const { after, version } = await this.reconcileRelease(document.path, document.markdown, applied.version);
        return commitResult({ path: document.path, mode: "written", changeId: applied.changeId, version, ids: applied.ids, created: applied.created, updated: applied.updated }, after);
      }
      return inCurrentIds(await this.commit(tool, document.path, document.markdown, document.version, change.markdown, change, input), document.markdown, change.markdown, nodes);
    });
  }

  private async commit(
    tool: string,
    path: string,
    before: string | null,
    baseVersion: string | null,
    after: string,
    change: { created: string[]; updated: string[]; ids: Record<string, string>; frontmatter?: string[]; summary?: string },
    meta: ChangeMeta,
  ): Promise<CommitResult> {
    // An agent's write marks the author of a changed text and takes back a release of the old text (#636).
    after = stampKnowledgeWrite(before, after, this.agent);
    const area = this.areaOf(path);
    const fields = change.frontmatter ?? [];
    const summary = change.summary ?? `${change.created.length} node(s) created, ${change.updated.length} updated${fields.length > 0 ? `, frontmatter: ${fields.join(", ")}` : ""}`;
    if (this.cloud) {
      // The server checks the token's right for the area: refused, kept as a proposal, or written and logged.
      const result = await this.cloud.write(path, after, baseVersion, { tool, summary, reason: meta.reason, source: meta.source });
      if (result.proposalId) return commitResult({ path, mode: "proposed", proposalId: result.proposalId, ...change }, after);
      return commitResult({ path: result.path, mode: "written", changeId: result.changeId, version: result.version, ...change }, after);
    }
    const access = await this.access(area);
    if (access === "kein") {
      await this.options.audit?.(area, "write", "denied");
      throw new Error(`No access to "${area || "(top level)"}".`);
    }
    if (access === "read") {
      await this.options.audit?.(area, "write", "denied");
      throw new Error(`The agent may only read in "${area || "(top level)"}". Ask the owner to allow proposals or writing there.`);
    }
    if (access === "propose") {
      await this.options.audit?.(area, "propose", "allowed");
      const proposalId = await this.propose({ tool, path, area, baseVersion, markdown: after, summary, ...meta });
      return commitResult({ path, mode: "proposed", proposalId, ...change }, after);
    }
    const beforeChangedAt = before === null ? undefined : (await this.store.fileTimes?.(path))?.changedAt;
    const written = await this.store.write(path, after, baseVersion);
    const changeId = await this.remember({ origin: "agent", tool, path, before, afterVersion: written.version, ...meta });
    await this.log({ event: "written", version: written.version, fileChangedAt: written.fileChangedAt, beforeVersion: baseVersion, beforeChangedAt, tool, path, changeId, summary, created: change.created, updated: change.updated, ...(fields.length > 0 ? { frontmatter: fields } : {}), reason: meta.reason, source: meta.source });
    return commitResult({ path, mode: "written", changeId, version: written.version, ...change }, after);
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
   * Maps that changed since `since`, whoever changed them, with the origin the change log shows
   * (see `changed-maps.ts`). Only maps the caller may read; vault only.
   */
  async changedMaps(input: { since: string; area?: string; limit?: number; cursor?: string; now?: Date }) {
    const fileTimes = this.store.fileTimes?.bind(this.store);
    if (this.cloud || !fileTimes) throw new KnowledgeInputError("Changed maps are available for a vault only, not yet for a cloud workspace.");
    const since = parseKnowledgeSince(input.since);
    const boundary = await this.readBoundary(input.now);
    const maps = (await this.store.list()).filter((map) => boundary.canRead(map.path) && (input.area === undefined || inArea(map.area, input.area)));
    const store = { fileTimes, read: (path: string) => this.store.read(path) };
    return collectChangedMaps(store, this.ledger.files, maps, { since, limit: input.limit, cursor: input.cursor, now: boundary.now });
  }

  /**
   * The agent's own open proposals (#1298): what it proposed and the owner has not decided yet, newest first. Only the
   * calling token's own, never another agent's. Maps among them are also readable and found by search, marked `proposed`;
   * link to them as to any map. Cloud only: a vault has no review by an owner, there a change is written or refused.
   */
  async ownProposals(): Promise<{ proposals: CloudOwnProposal[]; hint?: string }> {
    const cloud = this.cloud;
    if (!cloud) return { proposals: [], hint: "Offene Vorschläge gibt es nur im Ziel cloud / open proposals exist only in the cloud target." };
    return { proposals: await cloud.agent.selfProposals() };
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
      : await this.ownEntries(await this.ledger.changes(from === undefined || this.options.identity ? Number.MAX_SAFE_INTEGER : limit), limit);
    if (from === undefined) return { changes: entries.slice(0, limit) };
    return { since: from.toISOString(), changes: entries.filter((entry) => Date.parse(String(entry.at)) >= from.getTime()).slice(0, limit) };
  }

  /**
   * With a key per agent the local change log holds every agent's entries: an agent sees only its own, and
   * none from an area it may no longer see (paths and summaries would give titles away).
   */
  private async ownEntries(entries: Array<Record<string, unknown>>, limit: number): Promise<Array<Record<string, unknown>>> {
    if (!this.options.identity) return entries;
    const own: Array<Record<string, unknown>> = [];
    for (const entry of entries) {
      if (own.length >= limit && limit !== Number.MAX_SAFE_INTEGER) break;
      if (entry.agent !== this.agent) continue;
      if (typeof entry.path === "string" && !(await this.visible(vaultAreaPath(entry.path)))) continue;
      // A start or finish note names its area and the maps it read or checked: gone from view once the area has `kein`.
      if ((entry.event === GATE_START_EVENT || entry.event === GATE_FINISH_EVENT) && typeof entry.area === "string" && !(await this.visible(entry.area))) continue;
      own.push(entry);
    }
    return own;
  }

  /** The owner's view of the access log of a vault (allowed and denied accesses, no map content), newest first; `agent` keeps one agent's. */
  async accessLog(limit = 20, agent?: string): Promise<AccessLogEntry[]> {
    return readAccessLog(nodeStateFiles(this.store.stateDir), limit, agent);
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
    // Another agent's change id says nothing about its map: not even the path appears in the answer.
    if (this.options.identity && !options.asOwner && record.agent !== this.agent) throw new Error("Unknown change id.");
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
    const all = await this.ledger.requests();
    const requests: AgentRequest[] = [];
    for (const request of all) if (await this.visible(vaultAreaPath(request.path))) requests.push(request);
    return { requests: includeDone ? requests : requests.filter((request) => request.status === "open") };
  }

  /**
   * Answers a request. Nodes for the request's map go through `updateMap`, so the agent's rights
   * decide whether they are written directly or become a proposal.
   */
  async answerRequest(input: { id: string; answer: string; failed?: boolean; nodes?: KnowledgeNodeInput[]; version?: string } & ChangeMeta) {
    const request = await this.ledger.request(input.id);
    if (!(await this.visible(this.areaOf(request.path)))) throw new Error(`Request ${input.id} not found.`);
    if (!this.cloud && isBoundToPerson()) throw new Error("A process bound to a person only reads; the request stays open.");
    const commit = input.nodes?.length ? await this.updateMap({ path: request.path, version: input.version, nodes: input.nodes, reason: input.reason ?? `Request ${request.id}: ${request.question.slice(0, 120)}`, source: input.source }) : null;
    const answered = await this.ledger.answerRequest(request.id, { answer: input.answer, status: input.failed ? "failed" : "answered", proposalId: commit?.proposalId, changeId: commit?.changeId });
    return { request: answered, ...(commit ? { change: commit } : {}) };
  }

  /** Version of a document for display (e.g. in CLI output). */
  static version(markdown: string): string {
    return knowledgeVersion(markdown);
  }
}

/**
 * The hits to return. All of them in file order while they fit. When they do not, file order would hide the best map
 * behind others that only mention the word: the best fitting maps come first, and every map gets one hit before any gets a second.
 * `always` (#1365, the keyword list of `hybrid`): the fit order holds also when everything fits, as the order is a rank there.
 * When `rankMaps` gives nothing, the file order stays.
 */
function pickHits<H>(query: string, maps: Array<SimilarMapInput & { hits: H[] }>, limit: number, always = false): H[] {
  if (!always && maps.reduce((sum, map) => sum + map.hits.length, 0) <= limit) return maps.flatMap((map) => map.hits);
  const ranked = rankMaps(query, maps);
  const order = ranked.length > 0 ? ranked.map(({ map }) => map) : maps;
  const taken = order.map(() => 0);
  // Fewer hits than `limit` (possible with `always`): stop after the longest list, or the loop would never end.
  const rounds = Math.max(0, ...order.map((map) => map.hits.length));
  for (let left = limit, round = 0; left > 0 && round < rounds; round++) {
    for (let index = 0; index < order.length && left > 0; index++) {
      if (order[index]!.hits.length > round) { taken[index]!++; left--; }
    }
  }
  return order.flatMap((map, index) => map.hits.slice(0, taken[index]));
}
