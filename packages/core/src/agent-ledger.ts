/**
 * The agent's state next to a knowledge target (`.bloommd/` in a vault): rights (`agent.json`),
 * proposals only a person may apply, the history used for undo, the change log and the requests a
 * person leaves on a map node for the agent.
 *
 * Storage-free on purpose: the wiki CLI (Node fs) and the Obsidian plugin (vault adapter, also on
 * iPad) use this same code, so approving, rejecting and undoing follow one set of rules.
 */
import { approvedProposalMarkdown } from "./knowledge-stamp";
import { flattenHeadings, parseHeadingTree } from "./obsidian-markdown";

/** What an agent may do in an area: read only, write proposals for review, or write directly. */
export type AgentAccess = "read" | "propose" | "write";
export type AgentTarget = "vault" | "cloud";

/**
 * Vault and cloud know one more state than the local `agent.json`: `kein` = no access at all, not even
 * to the existence, the titles or the metadata of an area (tickets #597 for the vault, #598 for the cloud).
 */
export type VaultAccess = AgentAccess | "kein";
/** The right of a cloud agent token in an area: the same states as in a vault. */
export type CloudAccess = VaultAccess;

export interface VaultAccessConfig {
  /** Access in areas without their own rule. */
  access: VaultAccess;
  areas?: Record<string, VaultAccess>;
}

export type CloudAccessConfig = VaultAccessConfig;

/**
 * The rights of `agent.json` (and of a cloud token): the same states as everywhere, `kein` included (E4 = V2,
 * #705). Per area a folder path such as "Arbeit" or "Learnings/dev-team", e.g. { "Arbeit": "propose" }.
 */
export type AgentAccessConfig = VaultAccessConfig;

export interface AgentHistoryEntry {
  changeId: string;
  at: string;
  agent: string;
  /** "agent" = written by the agent directly; "approved" = a proposal a person applied. */
  origin?: "agent" | "approved";
  tool: string;
  target: AgentTarget;
  path: string;
  before: string | null;
  afterVersion: string;
  /** Old → new node ids of this write (#1278); missing = unknown, older ids are not followed across it. */
  nodeIds?: Record<string, string>;
  reason?: string;
  source?: string;
}

export interface AgentProposal {
  id: string;
  at: string;
  agent: string;
  tool: string;
  target: AgentTarget;
  path: string;
  area: string;
  baseVersion: string | null;
  markdown: string;
  summary: string;
  reason?: string;
  source?: string;
}

/** A question or instruction a person left for the agent, usually on one map node. */
export interface AgentRequest {
  id: string;
  at: string;
  by: string;
  path: string;
  nodeId?: string;
  nodeTitle?: string;
  question: string;
  status: "open" | "answered" | "failed";
  answer?: string;
  answeredAt?: string;
  agent?: string;
  proposalId?: string;
  changeId?: string;
}

/** Files below the state folder; names use "/" (e.g. "proposals/p1.json"). */
export interface AgentStateFiles {
  /** null when the file does not exist. */
  read(name: string): Promise<string | null>;
  /** Creates missing parent folders. */
  write(name: string, text: string): Promise<void>;
  append(name: string, text: string): Promise<void>;
  /** Ignores missing files. */
  remove(name: string): Promise<void>;
  /** File names in a folder; empty when it does not exist. */
  list(dir: string): Promise<string[]>;
}

export interface AgentDocument {
  path: string;
  markdown: string;
  version: string;
}

/** The notes or maps the agent works on. */
export interface AgentDocuments {
  /** null when the document does not exist. */
  read(path: string): Promise<AgentDocument | null>;
  /** Writes when `expectedVersion` still matches (null = must not exist yet). */
  write(path: string, markdown: string, expectedVersion: string | null): Promise<{ version: string; /** The file time this write left behind, for stores with files. */ fileChangedAt?: number }>;
  /** Deletes a document; without it, undoing a created document is refused. */
  remove?(path: string, expectedVersion?: string): Promise<void>;
}

export const AGENT_HISTORY_LIMIT = 300;
export const AGENT_ACCESS: readonly AgentAccess[] = ["read", "propose", "write"];
export const VAULT_ACCESS: readonly VaultAccess[] = ["kein", "read", "propose", "write"];
export const CLOUD_ACCESS: readonly CloudAccess[] = VAULT_ACCESS;

/** Content hash used as document version for optimistic writes (FNV-1a, two 32-bit halves). */
export function knowledgeVersion(markdown: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let index = 0; index < markdown.length; index += 1) {
    const code = markdown.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x811c9dc5) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

/**
 * Older node ids of the map at `version` → the ids they may stand for now. `history` is newest first. Only the
 * unbroken chain of recorded writes counts: after an edit outside these tools nothing is followed (#1278).
 */
export function nodeIdAliases(history: readonly AgentHistoryEntry[], path: string, version: string): Map<string, Set<string>> {
  const aliases = new Map<string, Set<string>>();
  let cursor = version;
  for (const entry of history) {
    if (entry.path !== path || entry.afterVersion !== cursor) continue;
    if (!entry.nodeIds || entry.before === null) break;
    // All pairs of one write apply at once, so read the later aliases before adding any.
    const step = Object.entries(entry.nodeIds).map(([old, next]) => [old, [...(aliases.get(next) ?? [next])]] as const);
    for (const [old, targets] of step) aliases.set(old, new Set([...(aliases.get(old) ?? []), ...targets]));
    cursor = knowledgeVersion(entry.before);
  }
  return aliases;
}

/**
 * Names compared the way macOS (APFS, case-insensitive) and iCloud see them: "arbeit", "ARBEIT"
 * and "Arbeit" are the same folder, and so are composed and decomposed umlauts.
 */
export function foldName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/** Top-level folder of a vault path ("" at the top level). */
export function vaultArea(path: string): string {
  return path.includes("/") ? path.split("/")[0]! : "";
}

/** The whole folder of a vault path ("Learnings/dev-team" for "Learnings/dev-team/Idee.md"; "" at the top level). */
export function vaultAreaPath(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

/** Between the sub-areas of an area in a cloud file name ("Learnings › dev-team – Idee.md"); "/" cannot appear in a file name. */
export const CLOUD_AREA_SEPARATOR = " › ";
const CLOUD_TITLE_SEPARATOR = " – ";

/** The area of a cloud map from its file name: "Learnings › dev-team – Idee.md" is "Learnings/dev-team". */
export function cloudAreaOf(filename: string): string {
  const prefix = filename.indexOf(CLOUD_TITLE_SEPARATOR) > 0 ? filename.slice(0, filename.indexOf(CLOUD_TITLE_SEPARATOR)) : "";
  return prefix.split(CLOUD_AREA_SEPARATOR).map((segment) => segment.trim()).filter(Boolean).join("/");
}

/**
 * The title part of a cloud file name `Area › Sub – Title.md`: everything behind the first separator,
 * matching how `cloudAreaOf` reads the area. `null` for a name without an area.
 */
export function cloudTitleOf(filename: string): string | null {
  if (!cloudAreaOf(filename)) return null;
  const title = filename.slice(filename.indexOf(CLOUD_TITLE_SEPARATOR) + CLOUD_TITLE_SEPARATOR.length);
  return title.replace(/\.md$/i, "").trim() || null;
}

/**
 * A path-style name for the cloud ("Team/ops/Übersicht.md") in the stored spelling ("Team › ops – Übersicht.md"):
 * the segments before the last "/" are the area, the last one is the title. Empty segments and edge whitespace drop out;
 * a name without "/" stays as it is. Run it before sanitizeMarkdownFilename, which would turn "/" into "-" and lose the area.
 */
export function cloudFilenameFromPath(filename: string): string {
  if (!filename.includes("/")) return filename;
  const parts = filename.split("/").map((part) => part.trim());
  const title = parts.pop() ?? "";
  if (!title) return filename;
  const area = parts.filter(Boolean);
  // A title that already starts with its area ("Arbeit › Notizen – Plan.md" in "Arbeit/Notizen") gets no second prefix (#1297).
  return area.length ? `${area.join(CLOUD_AREA_SEPARATOR)}${CLOUD_TITLE_SEPARATOR}${stripAreaPrefix(title, area.join("/"))}` : title;
}

/** The MCP tool with which an agent asks the workspace owner for an area; its requests live in the proposals of the token (#1297). */
export const AREA_REQUEST_TOOL = "bloommd_propose_area";

/** The longest title that goes into a file name; longer ones are cut at a word boundary (#1297). */
export const MAX_TITLE_LENGTH = 80;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A title without a prefix that repeats its area: "Arbeit › Notizen – Plan" and "Arbeit/Notizen/Plan" become "Plan" in the area
 * "Arbeit/Notizen" (names compared like `foldName`). Only the whole area counts, and a title that would be empty stays as it is.
 */
export function stripAreaPrefix(title: string, area: string): string {
  const segments = areaSegments(area);
  if (segments.length === 0) return title;
  const names = segments.map((segment) => escapeRegExp(segment.normalize("NFC")));
  const prefix = new RegExp(`^\\s*${names.join("\\s*[›/]\\s*")}\\s*(?:–\\s+|/\\s*)`, "iu");
  const normalized = title.normalize("NFC");
  const rest = normalized.replace(prefix, "");
  return rest !== normalized && rest.trim() ? rest.trim() : title;
}

/**
 * A title of at most `max` characters, cut at the last word boundary (a hard cut only for a title without any);
 * `shortened` tells the caller to warn. Dangling separators at the cut are dropped.
 */
export function shortenTitle(title: string, max = MAX_TITLE_LENGTH): { title: string; shortened: boolean } {
  const chars = Array.from(title.trim());
  if (chars.length <= max) return { title: title.trim(), shortened: false };
  const head = chars.slice(0, max).join("");
  const atBoundary = /\s/u.test(chars[max]!);
  const cut = atBoundary ? head : head.replace(/\s+\S*$/u, "");
  const result = (cut.trim() ? cut : head).replace(/[\s\-–,;:]+$/u, "");
  return { title: result, shortened: true };
}

/** The own rule of an area, if any: true when a rule of the token covers `area`, false when the default applies (#1297). */
export function hasAreaRule<A extends string>(config: { access: A; areas?: Record<string, A> }, area: string): boolean {
  return Object.entries(config.areas ?? {}).some(([key, value]) => {
    const one = { [key]: value } as Record<string, A>;
    return ruleFor(one, area, ruleSegments) !== null || (area.includes("›") && ruleFor(one, area, areaSegments) !== null);
  });
}

/** The areas with an own rule other than `kein`, with their right, sorted by name: what an agent may be told about itself. */
export function allowedAreasOf<A extends string>(config: { access: A; areas?: Record<string, A> }): Array<{ area: string; access: A }> {
  return Object.entries(config.areas ?? {})
    .filter(([key, access]) => access !== ("kein" as string) && !isUnfinishedArea(key))
    .map(([area, access]) => ({ area, access }))
    .sort((a, b) => a.area.localeCompare(b.area));
}

/** The parts of an area path ("Learnings/dev-team"), without empty parts. */
export function areaSegments(area: string): string[] {
  return area.split("/").map((segment) => segment.trim()).filter(Boolean);
}

/**
 * The parts of a name a person typed for a rule: "A/B" and "A › B" (the spelling of cloud file names)
 * are the same sub-area. Not for the area of a stored map: a vault folder may really contain "›".
 */
function ruleSegments(area: string): string[] {
  return area.split(/[\/›]/).map((segment) => segment.trim()).filter(Boolean);
}

/** A "›" with nothing on one side ("Finanzen ›", "› Spesen"): the name of the rule is not finished. */
export function isUnfinishedArea(area: string): boolean {
  return /(^|[\/›])\s*›|›\s*($|[\/›])/.test(area.trim());
}

/**
 * The name a rule is stored under. An unfinished name is only completed for `kein`: completing a grant
 * would open the parent area, so it keeps its spelling, which `accessFor` never lets open anything.
 */
export function storedAreaName(area: string, access: string): string {
  return access !== "kein" && isUnfinishedArea(area) ? area.trim() : normalizeAreaPath(area);
}

/** An area path in its stored spelling: trimmed parts joined by "/". A name of separators only stays as it is. */
export function normalizeAreaPath(area: string): string {
  return ruleSegments(area).join("/") || areaSegments(area).join("/");
}

/** The key two spellings of an area share ("Arbeit/Plan" and "arbeit/ plan" are the same area). */
export function areaKey(area: string): string {
  return areaSegments(area).map(foldName).join("/");
}

/** True when `area` is `parent` or lies below it. The top level ("") covers only itself. */
export function areaCovers(parent: string, area: string): boolean {
  const rule = areaSegments(parent).map(foldName);
  const target = areaSegments(area).map(foldName);
  if (rule.length === 0) return target.length === 0;
  return rule.length <= target.length && rule.every((segment, index) => segment === target[index]);
}

/** A Markdown path inside the vault, never in a hidden folder or outside of it. */
export function isVaultNotePath(path: string): boolean {
  const parts = path.split("/");
  return /\.md$/i.test(path) && !/^[A-Za-z]:/.test(path) && parts.every((part) => part !== "" && !part.startsWith(".") && part !== "node_modules");
}

/** What `agent.json` is read as when it is missing, broken or carries no valid value (E4 = V2, #705): no access. */
export const ACCESS_CONFIG_INVALID_MESSAGE = "agent.json ungültig – kein Zugriff, neu einrichten mit `agent setup`";

export interface CheckedAccessConfig {
  config: AgentAccessConfig;
  /** Set when the file exists but cannot be trusted; a missing file is no problem, just no right. */
  problem?: string;
}

/**
 * Reads `agent.json`. Without a right of its own an agent has none (E4 = V2, #705): a missing file, a broken
 * file, an unknown default value and an unknown value for an area all end in `kein`. The `problem` tells why.
 */
export function checkAccessConfig(json: string | null): CheckedAccessConfig {
  if (json === null) return { config: { access: "kein", areas: {} } };
  const valid = (value: unknown): value is VaultAccess => VAULT_ACCESS.includes(value as VaultAccess);
  try {
    const parsed = JSON.parse(json) as Partial<Record<keyof AgentAccessConfig, unknown>> | null;
    const areasRaw = parsed?.areas;
    const areasObject = typeof areasRaw === "object" && areasRaw !== null && !Array.isArray(areasRaw);
    let problem: string | undefined;
    if (!valid(parsed?.access) || (areasRaw !== undefined && !areasObject)) problem = ACCESS_CONFIG_INVALID_MESSAGE;
    const areas: Record<string, VaultAccess> = {};
    for (const [area, value] of areasObject ? Object.entries(areasRaw as Record<string, unknown>) : []) {
      if (!valid(value)) problem = ACCESS_CONFIG_INVALID_MESSAGE;
      areas[area] = valid(value) ? value : "kein";
    }
    // An unusable default or a non-object `areas` closes everything; one bad area only closes itself.
    if (!valid(parsed?.access) || (areasRaw !== undefined && !areasObject)) return { config: { access: "kein", areas: {} }, problem };
    return { config: { access: parsed.access, areas }, ...(problem ? { problem } : {}) };
  } catch {
    return { config: { access: "kein", areas: {} }, problem: ACCESS_CONFIG_INVALID_MESSAGE };
  }
}

/** Reads `agent.json`; without it, when it is broken or has no valid value the agent has no access (`kein`). */
export function parseAccessConfig(json: string | null): AgentAccessConfig {
  return checkAccessConfig(json).config;
}

const STRICTNESS: Record<string, number> = { kein: -1, read: 0, propose: 1, write: 2 };

/** The narrower of two rights: what both allow. */
export function stricter<A extends string>(a: A, b: A): A {
  return STRICTNESS[b]! < STRICTNESS[a]! ? b : a;
}

/**
 * The right of the longest rule covering `area`, both read with `split` (with `strictest`: the strictest
 * of all covering rules instead); null without such a rule.
 */
function ruleFor<A extends string>(areas: Record<string, A>, area: string, split: (name: string) => string[], strictest = false): A | null {
  const target = split(area).map(foldName);
  let depth = -1;
  let access: A | null = null;
  for (const [key, value] of Object.entries(areas)) {
    const rule = split(key).map(foldName);
    // A rule without a name covers the top level only; one made of "›" alone must not open it.
    const covers = rule.length === 0 ? target.length === 0 && !key.includes("›") : rule.every((segment, index) => target[index] === segment);
    if (!covers) continue;
    const length = strictest ? 0 : rule.length;
    if (length > depth) {
      depth = length;
      access = value;
    } else if (length === depth && access !== null && STRICTNESS[value]! < STRICTNESS[access]!) {
      access = value;
    }
  }
  return access;
}

function rightUnder<A extends string>(areas: Record<string, A>, fallback: A, area: string): A {
  if (!area.includes("›")) return ruleFor(areas, area, ruleSegments) ?? fallback;
  // The area itself contains "›" (a folder or file name really spelled so), so it is unclear which rule
  // means it: a saved "A › B" reads "A/B". Take the strictest of every rule that could cover it and of
  // the literal reading, so such a name never gets more than its own rule gave.
  const possible = ruleFor(areas, area, ruleSegments, true) ?? fallback;
  const literal = ruleFor(areas, area, areaSegments) ?? fallback;
  return stricter(possible, literal);
}

/**
 * What the agent may do in `area` ("Learnings/dev-team" is a sub-area of "Learnings"). The longest
 * matching rule wins: a sub-area before its parent area before the default. Names are compared
 * the way `foldName` does ("Arbeit" also covers "arbeit"); a rule may be written "A/B" or "A › B",
 * and two spellings of the same area keep the strictest right. Stored rules count as they are.
 * A rule with an unfinished name only ever limits, it never opens anything.
 */
export function accessFor<A extends string = AgentAccess>(config: { access: A; areas?: Record<string, A> }, area: string): A {
  const entries = Object.entries(config.areas ?? {});
  const finished = Object.fromEntries(entries.filter(([key]) => !isUnfinishedArea(key))) as Record<string, A>;
  let access = rightUnder(finished, config.access, area);
  // Each unfinished rule on its own, next to the finished ones: it may lower the right, never raise it.
  for (const [key, value] of entries.filter(([key]) => isUnfinishedArea(key))) {
    access = stricter(access, rightUnder({ ...finished, [key]: value }, config.access, area));
  }
  return access;
}

/**
 * Rights from an API or CLI request: strict, unlike `parseAccessConfig` (which reads a file and
 * falls back to `kein`). Area names are stored trimmed and joined by "/"; two spellings of one
 * area keep the strictest right. `kein` is allowed as the default and per area (cloud and vault).
 */
export function strictAccessConfig(input: unknown, maxAreas = 100): CloudAccessConfig {
  return strictConfig(input, maxAreas, CLOUD_ACCESS, "kein, read, propose or write") as CloudAccessConfig;
}

/** The same rule for a vault. */
export function strictVaultAccessConfig(input: unknown, maxAreas = 100): VaultAccessConfig {
  return strictAccessConfig(input, maxAreas);
}

function strictConfig(input: unknown, maxAreas: number, allowed: readonly string[], words: string): { access: string; areas: Record<string, string> } {
  const value = (input ?? {}) as { access?: unknown; areas?: unknown };
  if (!allowed.includes(value.access as string)) throw new Error(`Access must be ${words}.`);
  const raw = value.areas ?? {};
  if (typeof raw !== "object" || Array.isArray(raw) || raw === null) throw new Error("Areas must be an object of area names and rights.");
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > maxAreas) throw new Error(`At most ${maxAreas} areas can have their own right.`);
  const areas: Record<string, string> = {};
  const byKey = new Map<string, string>();
  for (const [name, access] of entries) {
    const area = storedAreaName(name, access as string);
    if (!area || area.length > 200) throw new Error("An area needs a name of 1 to 200 characters.");
    if (!allowed.includes(access as string)) throw new Error(`The right for "${area}" must be ${words}.`);
    const key = areaKey(area);
    const existing = byKey.get(key);
    if (existing !== undefined && STRICTNESS[areas[existing]!]! <= STRICTNESS[access as string]!) continue;
    if (existing !== undefined) delete areas[existing];
    byKey.set(key, area);
    areas[area] = access as string;
  }
  return { access: value.access as string, areas };
}

export function newAgentId(prefix: "p" | "c" | "r" | "g" | "f"): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** The note changed since the proposal was made; `current` lets a person compare before deciding. */
export class AgentProposalConflictError extends Error {
  constructor(readonly proposal: AgentProposal, readonly current: AgentDocument | null) {
    super(`${proposal.path} changed since the proposal was made; reject it and let the agent propose again.`);
    this.name = "AgentProposalConflictError";
  }
}

/** One line of a compact outline diff: + added, - removed, ~ title or text changed. */
export interface OutlineChange {
  mark: "+" | "-" | "~";
  id: string;
  title: string;
  level: number;
}

/** What a change does to the headings of a map, by node id. */
export function outlineDiff(before: string | null, after: string): OutlineChange[] {
  const nodes = (markdown: string) => flattenHeadings(parseHeadingTree(markdown));
  const old = new Map(nodes(before ?? "").map((node) => [node.id, node]));
  const result: OutlineChange[] = [];
  for (const node of nodes(after)) {
    const previous = old.get(node.id);
    old.delete(node.id);
    const line = (mark: OutlineChange["mark"]) => result.push({ mark, id: node.id, title: node.title, level: node.level });
    if (!previous) line("+");
    else if (previous.title !== node.title || previous.content !== node.content || JSON.stringify(previous.metadata) !== JSON.stringify(node.metadata)) line("~");
  }
  for (const node of old.values()) result.push({ mark: "-", id: node.id, title: node.title, level: node.level });
  return result;
}

const json = <T>(text: string | null): T | null => (text === null ? null : (JSON.parse(text) as T));

export class AgentLedger {
  /**
   * @param agent who acts through this ledger: the agent's name (MCP) or the owner (CLI, Obsidian).
   */
  /**
   * @param rightsSource where the rights come from when they are not the single `agent.json`: a vault
   *   with one key per agent hands in the rights of the calling agent (re-read on every call, so a
   *   change by the owner takes effect at once). Without it `agent.json` decides, as before.
   */
  constructor(
    readonly files: AgentStateFiles,
    readonly agent: string,
    readonly target: AgentTarget,
    private readonly now: () => Date = () => new Date(),
    private readonly rightsSource?: () => Promise<VaultAccessConfig>,
  ) {}

  async rights(): Promise<AgentAccessConfig> {
    return (await this.rightsChecked()).config;
  }

  /** The rights of `agent.json` and, when the file cannot be trusted, why they are `kein`. */
  async rightsChecked(): Promise<CheckedAccessConfig> {
    return checkAccessConfig(await this.files.read("agent.json"));
  }

  async setRights(config: AgentAccessConfig): Promise<void> {
    await this.files.write("agent.json", `${JSON.stringify(config, null, 2)}\n`);
  }

  async access(area: string): Promise<VaultAccess> {
    return this.rightsSource ? accessFor(await this.rightsSource(), area) : accessFor(await this.rights(), area);
  }

  async log(event: Record<string, unknown>): Promise<void> {
    await this.files.append("agent-log.jsonl", `${JSON.stringify({ at: this.now().toISOString(), agent: this.agent, target: this.target, ...event })}\n`);
  }

  /** The newest `limit` log entries, newest first. */
  async changes(limit = 20): Promise<Array<Record<string, unknown>>> {
    const log = (await this.files.read("agent-log.jsonl")) ?? "";
    return log.trim().split("\n").filter(Boolean).slice(-limit).map((line) => JSON.parse(line) as Record<string, unknown>).reverse();
  }

  /** Stores the state before a change for undo; keeps the newest `AGENT_HISTORY_LIMIT` entries. */
  async remember(entry: Omit<AgentHistoryEntry, "changeId" | "at" | "agent" | "target">): Promise<string> {
    const changeId = newAgentId("c");
    const record: AgentHistoryEntry = { changeId, at: this.now().toISOString(), agent: this.agent, target: this.target, ...entry };
    await this.files.write(`history/${changeId}.json`, JSON.stringify(record));
    const names = (await this.files.list("history")).filter((name) => name.endsWith(".json")).sort();
    for (const stale of names.slice(0, Math.max(0, names.length - AGENT_HISTORY_LIMIT))) await this.files.remove(`history/${stale}`);
    return changeId;
  }

  async change(changeId: string): Promise<AgentHistoryEntry> {
    if (!/^c[a-z0-9]+$/.test(changeId)) throw new Error("Unknown change id.");
    const record = json<AgentHistoryEntry>(await this.files.read(`history/${changeId}.json`));
    if (!record) throw new Error(`Change ${changeId} is not in the history (only the last ${AGENT_HISTORY_LIMIT} are kept).`);
    return record;
  }

  /** Undoable changes, newest first. */
  async history(): Promise<AgentHistoryEntry[]> {
    return (await this.readAll<AgentHistoryEntry>("history")).reverse();
  }

  async propose(input: Pick<AgentProposal, "tool" | "path" | "area" | "baseVersion" | "markdown" | "summary"> & { reason?: string; source?: string }): Promise<string> {
    const proposal: AgentProposal = {
      id: newAgentId("p"),
      at: this.now().toISOString(),
      agent: this.agent,
      tool: input.tool,
      target: this.target,
      path: input.path,
      area: input.area,
      baseVersion: input.baseVersion,
      markdown: input.markdown,
      summary: input.summary,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.source ? { source: input.source } : {}),
    };
    await this.files.write(`proposals/${proposal.id}.json`, `${JSON.stringify(proposal, null, 2)}\n`);
    await this.log({ event: "proposed", tool: input.tool, path: input.path, proposalId: proposal.id, summary: input.summary, reason: input.reason, source: input.source });
    return proposal.id;
  }

  /** Oldest first. */
  async proposals(): Promise<AgentProposal[]> {
    return this.readAll<AgentProposal>("proposals");
  }

  async proposal(id: string): Promise<AgentProposal> {
    const proposal = /^p[a-z0-9]+$/.test(id) ? json<AgentProposal>(await this.files.read(`proposals/${id}.json`)) : null;
    if (!proposal) throw new Error(`Proposal ${id} not found.`);
    return proposal;
  }

  /**
   * Applies a proposal. For people only: neither the MCP server nor the agent may call this.
   * Refused when the document changed since the proposal, unless the person saw the current state
   * and decided to apply it anyway (`overwrite`); the history keeps what it replaced.
   */
  /**
   * The text that is written is the proposal's, except that nodes it changes without bringing an
   * `updatedAt` get the day of the approval (`approvedProposalMarkdown`).
   */
  async applyProposal(proposal: AgentProposal, reviewer: string, store: AgentDocuments, options: { overwrite?: boolean } = {}) {
    const current = await store.read(proposal.path);
    const changed = (proposal.baseVersion === null) !== (current === null) || (current !== null && current.version !== proposal.baseVersion);
    if (changed && !options.overwrite) throw new AgentProposalConflictError(proposal, current);
    const written = await store.write(proposal.path, approvedProposalMarkdown(proposal, current?.markdown ?? null), changed ? current?.version ?? null : proposal.baseVersion);
    const changeId = await this.remember({ origin: "approved", tool: `${proposal.tool} (approved by ${reviewer})`, path: proposal.path, before: current?.markdown ?? null, afterVersion: written.version, reason: proposal.reason, source: proposal.source });
    await this.files.remove(`proposals/${proposal.id}.json`);
    await this.log({ event: "approved", version: written.version, fileChangedAt: written.fileChangedAt, beforeVersion: current?.version ?? null, path: proposal.path, proposalId: proposal.id, changeId, reviewer, ...(changed ? { overwrote: current?.version ?? null } : {}) });
    return { applied: proposal.id, changeId, path: proposal.path };
  }

  async rejectProposal(id: string, reviewer: string, reason?: string) {
    if (!/^p[a-z0-9]+$/.test(id) || (await this.files.read(`proposals/${id}.json`)) === null) throw new Error(`Proposal ${id} not found.`);
    await this.files.remove(`proposals/${id}.json`);
    await this.log({ event: "rejected", proposalId: id, reviewer, ...(reason ? { reason } : {}) });
    return { rejected: id };
  }

  /**
   * Restores the state before a change, unless the document was edited since.
   *
   * By default (the agent) only the agent's own direct writes can be undone, and only within its
   * rights: in a `propose` area the undo becomes a proposal, in a `read` area it is refused. A
   * change a person approved is never undone by the agent. `asOwner` (CLI, Obsidian) may undo any
   * change.
   */
  async undo(changeId: string, store: AgentDocuments, options: { asOwner?: boolean; areaOf: (path: string) => string }) {
    const record = await this.change(changeId);
    const current = await store.read(record.path);
    if (!current || current.version !== record.afterVersion) throw new Error(`${record.path} was edited after change ${changeId}; undo it by hand.`);
    if (!options.asOwner) {
      // Entries from before `origin` existed: approved ones carry the reviewer in the tool name.
      const origin = record.origin ?? (/\(approved by /.test(record.tool) ? "approved" : "agent");
      if (origin !== "agent" || record.agent !== this.agent) {
        throw new Error(`Change ${changeId} was approved or made by someone else; only the owner can undo it (bloommd-wiki agent undo).`);
      }
      const area = options.areaOf(current.path);
      const access = await this.access(area);
      if (access === "kein") throw new Error(`Change ${changeId} cannot be undone by you.`);
      if (access === "read") throw new Error(`The agent may only read in "${area || "(top level)"}"; ask the owner to undo change ${changeId}.`);
      if (access === "propose") {
        if (record.before === null) throw new Error(`Removing a map needs the owner in "${area || "(top level)"}"; ask them to undo change ${changeId}.`);
        const proposalId = await this.propose({ tool: "bloommd_undo", path: current.path, area, baseVersion: current.version, markdown: record.before, summary: `Undo change ${changeId}` });
        return { proposed: proposalId, changeId, path: current.path };
      }
    }
    let restored: string | null = null;
    let fileChangedAt: number | undefined;
    if (record.before === null) {
      if (!store.remove) throw new Error("Removing a created cloud map is not supported; delete it in BloomMD.");
      await store.remove(record.path, current.version);
    } else {
      ({ version: restored, fileChangedAt } = await store.write(record.path, record.before, current.version));
    }
    await this.files.remove(`history/${changeId}.json`);
    await this.log({ event: "undone", version: restored, fileChangedAt, beforeVersion: current.version, path: record.path, changeId, ...(options.asOwner ? { by: "owner" } : {}) });
    return { undone: changeId, path: record.path };
  }

  /** Newest first. */
  async requests(): Promise<AgentRequest[]> {
    return (await this.readAll<AgentRequest>("requests")).reverse();
  }

  async request(id: string): Promise<AgentRequest> {
    const request = /^r[a-z0-9]+$/.test(id) ? json<AgentRequest>(await this.files.read(`requests/${id}.json`)) : null;
    if (!request) throw new Error(`Request ${id} not found.`);
    return request;
  }

  async createRequest(input: Pick<AgentRequest, "path" | "question"> & Partial<Pick<AgentRequest, "nodeId" | "nodeTitle">>): Promise<AgentRequest> {
    const question = input.question.trim();
    if (!question) throw new Error("The request needs a question or instruction.");
    const request: AgentRequest = { id: newAgentId("r"), at: this.now().toISOString(), by: this.agent, path: input.path, ...(input.nodeId ? { nodeId: input.nodeId, nodeTitle: input.nodeTitle } : {}), question, status: "open" };
    await this.files.write(`requests/${request.id}.json`, `${JSON.stringify(request, null, 2)}\n`);
    await this.log({ event: "requested", path: request.path, requestId: request.id, nodeId: request.nodeId });
    return request;
  }

  /** The agent's answer; a resulting change is linked as proposal or change id. */
  async answerRequest(id: string, answer: Pick<AgentRequest, "answer"> & Partial<Pick<AgentRequest, "status" | "proposalId" | "changeId">>): Promise<AgentRequest> {
    const request = await this.request(id);
    const next: AgentRequest = { ...request, status: answer.status ?? "answered", answer: answer.answer, answeredAt: this.now().toISOString(), agent: this.agent, ...(answer.proposalId ? { proposalId: answer.proposalId } : {}), ...(answer.changeId ? { changeId: answer.changeId } : {}) };
    await this.files.write(`requests/${id}.json`, `${JSON.stringify(next, null, 2)}\n`);
    await this.log({ event: "answered", path: request.path, requestId: id, status: next.status, proposalId: answer.proposalId, changeId: answer.changeId });
    return next;
  }

  async removeRequest(id: string): Promise<void> {
    await this.request(id);
    await this.files.remove(`requests/${id}.json`);
  }

  private async readAll<T>(dir: string): Promise<T[]> {
    const names = (await this.files.list(dir)).filter((name) => name.endsWith(".json")).sort();
    const entries: Array<T | null> = await Promise.all(names.map(async (name) => json<T>(await this.files.read(`${dir}/${name}`))));
    return entries.filter((entry): entry is T => entry !== null);
  }
}
