/**
 * Rights per agent in a vault (ticket #597).
 *
 * Until now a vault had one `.bloommd/agent.json` for everybody and `--name` was only a label. Now
 * every agent gets its own local key (`agent setup <vault> --agent <name> …`); only the key's hash is
 * stored (`.bloommd/agents.json`), and `agent mcp --vault` finds the agent by the key it is started
 * with (`BLOOMMD_AGENT_KEY`), never by `--name`.
 *
 * Fallbacks (proposal for the owner to confirm, see docs/LEARNINGS-ABLAGE.md):
 *  - an area without its own rule gets the agent's default right `access`;
 *  - an unknown or invalid key gets `kein` (also when `agents.json` cannot be read: fail closed);
 *  - a call without a key gets the old rights of `agent.json` (so existing setups keep working);
 *    without that file it gets `kein`.
 *
 * A process can be bound to one person at its start (`BLOOMMD_IM_AUFTRAG=<name in agents.json>`): it then
 * only reads, and only what both the key (or keyless call) and that person may read. A key marked
 * `nurImAuftrag` gets `kein` without such a binding. Both are applied here, where the identity is resolved.
 *
 * `GuardedVaultStore` is the one place where `kein` is enforced: every read, listing and write of
 * the knowledge service (and of the learning commands, which use the store directly) passes it, so
 * no tool can forget the check. Allowed and denied accesses are logged without any map content.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readBoundaryFromRights, unrestrictedReadBoundary, type ReadBoundary } from "@bloommd/core/read-boundary";
import { accessFor, checkAccessConfig, foldName, isUnfinishedArea, normalizeAreaPath, stricter, strictVaultAccessConfig, vaultAreaPath, type AgentStateFiles, type VaultAccess, type VaultAccessConfig } from "@bloommd/core/agent-ledger";
import { VaultFileNotDownloadedError } from "./icloud-files";
import { nodeStateFiles, safeVaultPath, type KnowledgeDocument, type KnowledgeFileTimes, type KnowledgeMapEntry, type KnowledgeStore, type KnowledgeWriteResult, type VaultKnowledgeStore, type ListOptions } from "./knowledge-store";

export const AGENTS_FILE = "agents.json";
export const ACCESS_LOG_FILE = "access-log.jsonl";
/** The environment variable an agent's key is handed over in (never as a command line argument). */
export const AGENT_KEY_ENV = "BLOOMMD_AGENT_KEY";
/**
 * The person a process works for, by name in `agents.json`. Set by whoever starts the process, never by a tool
 * argument. Set (even empty) = bound.
 */
export const ON_BEHALF_ENV = "BLOOMMD_IM_AUFTRAG";
const KEY_RE = /^bmk_[A-Za-z0-9_-]{43}$/;
const NAME_MAX = 64;
const TOP_LEVEL = "(oberste Ebene)";

export interface VaultAgentRecord {
  name: string;
  /** SHA-256 of the key, hex. The key itself is shown once and never stored. */
  keyHash: string;
  access: VaultAccess;
  areas: Record<string, VaultAccess>;
  /** The key only works in a process bound to a person (`BLOOMMD_IM_AUFTRAG`). */
  nurImAuftrag?: true;
  createdAt: string;
  updatedAt: string;
  keyIssuedAt: string;
}

export interface VaultAgentsFile {
  version: 1;
  agents: VaultAgentRecord[];
  /** `kein`: calls without a key get no access at all, whatever `agent.json` says. */
  withoutKey?: "kein";
}

export class VaultAgentsError extends Error {}

export type VaultIdentityKind = "agent" | "ohne-schluessel" | "unbekannter-schluessel";

/** Who is calling and what that caller may do right now. */
export interface VaultIdentity {
  agent: string;
  kind: VaultIdentityKind;
  rights: VaultAccessConfig;
}

export type AccessAction = "list" | "read" | "write" | "propose";
export type AccessDecision = "allowed" | "denied";

export interface AccessLogEntry {
  at: string;
  agent: string;
  area: string;
  action: AccessAction;
  decision: AccessDecision;
  /** The MCP tool or CLI command that caused it, when known. */
  tool?: string;
  /** How often the same decision happened within that one call. */
  count?: number;
  /** The person a bound process works for. */
  imAuftrag?: string;
}

export function hashAgentKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function newAgentKey(): string {
  return `bmk_${randomBytes(32).toString("base64url")}`;
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** A name the owner can type and the log can show; `(…)` is reserved for the pseudo identities. */
export function validateAgentName(raw: string): string {
  const name = raw.normalize("NFC").trim();
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > NAME_MAX || /[\u0000-\u001f\\/]/.test(name) || name.startsWith("(")) {
    throw new VaultAgentsError(`Agent-Name ungültig: 1 bis ${NAME_MAX} Zeichen, ohne Schrägstrich und Steuerzeichen, nicht mit „(“ beginnend.`);
  }
  return name;
}

function normalizeRecord(raw: unknown): VaultAgentRecord {
  const value = raw as Partial<VaultAgentRecord> | null;
  if (!value || typeof value.name !== "string" || typeof value.keyHash !== "string" || !/^[0-9a-f]{64}$/.test(value.keyHash)) throw new Error("Eintrag ohne Namen oder Schlüssel-Hash.");
  const rights = strictVaultAccessConfig({ access: value.access, areas: value.areas });
  if (value.nurImAuftrag !== undefined && typeof value.nurImAuftrag !== "boolean") throw new Error("nurImAuftrag ist weder true noch false.");
  const at = typeof value.createdAt === "string" ? value.createdAt : "";
  return { name: validateAgentName(value.name), keyHash: value.keyHash, access: rights.access, areas: rights.areas ?? {}, ...(value.nurImAuftrag ? { nurImAuftrag: true as const } : {}), createdAt: at, updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : at, keyIssuedAt: typeof value.keyIssuedAt === "string" ? value.keyIssuedAt : at };
}

/** Reads `agents.json`; missing = nothing set up yet. A file that is broken throws: callers fail closed. */
export async function readAgentsFile(files: AgentStateFiles): Promise<VaultAgentsFile> {
  const text = await files.read(AGENTS_FILE);
  if (text === null) return { version: 1, agents: [] };
  try {
    const parsed = JSON.parse(text) as { version?: unknown; agents?: unknown; withoutKey?: unknown };
    if (parsed.version !== 1 || !Array.isArray(parsed.agents)) throw new Error("unbekannte Version oder kein Agentenfeld");
    const agents = parsed.agents.map(normalizeRecord);
    const names = new Set(agents.map((agent) => foldName(agent.name)));
    if (names.size !== agents.length) throw new Error("ein Name kommt doppelt vor");
    return { version: 1, agents, ...(parsed.withoutKey === "kein" ? { withoutKey: "kein" as const } : {}) };
  } catch (error) {
    throw new VaultAgentsError(`${join(".bloommd", AGENTS_FILE)} ist unlesbar (${error instanceof Error ? error.message : String(error)}). Bis zur Reparatur gilt für alle Agenten „kein“.`);
  }
}

/** Atomic write: a reader never sees a half-written registry. Readable only by the owner. */
async function writeAgentsFile(stateDir: string, file: VaultAgentsFile): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const target = join(stateDir, AGENTS_FILE);
  const temp = join(stateDir, `.${AGENTS_FILE}.${process.pid}.${Date.now().toString(36)}.tmp`);
  try {
    await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

const warned = new Set<string>();

/** One line on stderr per process and problem (E4 = V2, #705): the call is answered with `kein`, the owner learns why. */
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.error(message);
}

/** The old rights of `agent.json` (what a call without key gets), or null when there is no such file. */
export async function readLegacyRights(files: AgentStateFiles): Promise<VaultAccessConfig | null> {
  const text = await files.read("agent.json");
  if (text === null) return null;
  const { config, problem } = checkAccessConfig(text);
  if (problem) warnOnce(problem);
  return config;
}

/** Whether this process is bound to a person. */
export function isBoundToPerson(): boolean {
  return process.env[ON_BEHALF_ENV] !== undefined;
}

/** `{ imAuftrag }` for a log entry of a bound process, else nothing. */
export function onBehalfEntry(): { imAuftrag?: string } {
  const value = process.env[ON_BEHALF_ENV];
  return value === undefined ? {} : { imAuftrag: value.normalize("NFC").trim().slice(0, NAME_MAX) };
}

function noRights(): VaultAccessConfig {
  return { access: "kein", areas: {} };
}

function findByName(file: VaultAgentsFile, name: string): VaultAgentRecord | undefined {
  const wanted = foldName(name.normalize("NFC").trim());
  return file.agents.find((agent) => foldName(agent.name) === wanted);
}

/**
 * What both may read: per area the stricter of the two, never more than `read`. An unfinished area rule
 * (which only ever lowers) becomes `kein`.
 */
function intersectRights(a: VaultAccessConfig, b: VaultAccessConfig): VaultAccessConfig {
  const areas: Record<string, VaultAccess> = {};
  for (const raw of new Set([...Object.keys(a.areas ?? {}), ...Object.keys(b.areas ?? {})])) {
    if (isUnfinishedArea(raw)) areas[raw] = "kein";
    else {
      const area = normalizeAreaPath(raw);
      areas[area] = stricter(stricter(accessFor(a, area), accessFor(b, area)), "read");
    }
  }
  return { access: stricter(stricter(a.access, b.access), "read"), areas };
}

/** The rights of a caller after the binding of the process and the `nurImAuftrag` mark of its record. */
function bound(file: VaultAgentsFile, rights: VaultAccessConfig, record: VaultAgentRecord | undefined): VaultAccessConfig {
  const value = process.env[ON_BEHALF_ENV];
  if (value === undefined) return record?.nurImAuftrag ? noRights() : rights;
  const person = findByName(file, value);
  return person ? intersectRights(rights, person) : noRights();
}

/** What a call with `key` (or without) is, and may do, right now. Reads the files on every call. */
export async function resolveVaultIdentity(stateDir: string, key: string | undefined, label: string): Promise<VaultIdentity> {
  const files = nodeStateFiles(stateDir);
  const denied = (agent: string, kind: VaultIdentityKind): VaultIdentity => ({ agent, kind, rights: noRights() });
  let file: VaultAgentsFile;
  try {
    file = await readAgentsFile(files);
  } catch {
    return denied(key?.trim() ? "(unbekannter Schlüssel)" : label, key?.trim() ? "unbekannter-schluessel" : "ohne-schluessel");
  }
  const given = key?.trim();
  if (given) {
    const record = findByKey(file, given);
    if (!record) return denied("(unbekannter Schlüssel)", "unbekannter-schluessel");
    return { agent: record.name, kind: "agent", rights: bound(file, { access: record.access, areas: record.areas }, record) };
  }
  const legacy = file.withoutKey === "kein" ? null : await readLegacyRights(files);
  return { agent: label, kind: "ohne-schluessel", rights: bound(file, legacy ?? noRights(), undefined) };
}

function findByKey(file: VaultAgentsFile, key: string): VaultAgentRecord | undefined {
  return KEY_RE.test(key) ? file.agents.find((agent) => sameHash(agent.keyHash, hashAgentKey(key))) : undefined;
}

/** A read for a named agent without its key (`agent lesestand --fuer`), under the same binding and mark as with it. */
export async function resolveNamedIdentity(stateDir: string, name: string, agent: string): Promise<VaultIdentity> {
  const file = await readAgentsFile(nodeStateFiles(stateDir)).catch(() => null);
  const record = file ? findByName(file, name) : undefined;
  return { agent, kind: "agent", rights: file && record ? bound(file, { access: record.access, areas: record.areas }, record) : noRights() };
}

/**
 * Why a command that sees the whole vault (the owner's view) is not available to this process, or null. It is not
 * for a bound process, nor with a key marked `nurImAuftrag` (also when `agents.json` cannot be read).
 */
export async function ownerViewRefusal(root: string | undefined, key: string | undefined = process.env[AGENT_KEY_ENV]): Promise<string | null> {
  if (isBoundToPerson()) return `Mit ${ON_BEHALF_ENV} ist der Prozess auf das Lesen für eine Person beschränkt; dieser Befehl steht dann nicht zur Verfügung.`;
  const given = key?.trim();
  if (!given || root === undefined) return null;
  // A folder of a vault counts like the vault: every registry on the way up is asked.
  for (let dir = root; ; dir = dirname(dir)) {
    const file = await readAgentsFile(nodeStateFiles(join(dir, ".bloommd"))).catch(() => null);
    if (!file) return `${join(dir, ".bloommd", AGENTS_FILE)} ist unlesbar; mit ${AGENT_KEY_ENV} steht dieser Befehl bis zur Reparatur nicht zur Verfügung.`;
    if (findByKey(file, given)?.nurImAuftrag) return `Der Schlüssel in ${AGENT_KEY_ENV} gilt nur im Auftrag einer Person (nurImAuftrag); dieser Befehl steht damit nicht zur Verfügung.`;
    if (dirname(dir) === dir) return null;
  }
}

/**
 * The rights of the agent a read is made for (`forAgent`), found by name. A name is enough here because these rights
 * can only narrow the caller's own. A name that is not in `agents.json`, or an unreadable file, gives `kein`.
 */
export async function agentRightsByName(stateDir: string, name: string): Promise<VaultAccessConfig> {
  const file = await readAgentsFile(nodeStateFiles(stateDir)).catch(() => null);
  const record = file ? findByName(file, name) : undefined;
  return record ? { access: record.access, areas: record.areas } : { access: "kein", areas: {} };
}

/**
 * The read boundary of a file search in a vault (#668), the same one `agent mcp --vault` applies.
 *
 * With a key (`BLOOMMD_AGENT_KEY`) the rights of that agent are read from `agents.json` now, on every
 * call; an unknown key or an unreadable registry gets `kein` (fail closed). A key that is set but empty gets `kein` too,
 * as in the Wiki (#963). Only without the variable, in a process not bound to a person, is the caller the owner: the search is unrestricted. One list decision per area of `paths` goes to the access log (area, agent,
 * decision; never a title, file name or content), like the listing of `GuardedVaultStore`.
 */
export async function vaultReadBoundary(root: string, key: string | undefined, paths: string[], label = "Suche", now: Date = new Date()): Promise<ReadBoundary> {
  if (key === undefined && !isBoundToPerson()) return unrestrictedReadBoundary(label, now);
  const stateDir = join(root, ".bloommd");
  const identity: Pick<VaultIdentity, "agent" | "rights"> = key !== undefined && !key.trim()
    ? { agent: "(leerer Schlüssel)", rights: noRights() }
    : await resolveVaultIdentity(stateDir, key, label);
  const boundary = readBoundaryFromRights(identity.agent, identity.rights, vaultAreaPath, now);
  const audit = new AccessAudit(nodeStateFiles(stateDir));
  for (const area of new Set(paths.map(vaultAreaPath))) await audit.record(identity.agent, area, "list", boundary.canRead(`${area}/x`) ? "allowed" : "denied");
  return boundary;
}

export interface SetAgentResult {
  created: boolean;
  /** Only set when a key was issued (new agent, or `newKey`): shown once, never stored. */
  key?: string;
  record: VaultAgentRecord;
}

/**
 * Sets the rights of one agent. A new name gets a key; an existing agent only gets its rights
 * changed (the key stays) unless `newKey` asks for a new one. Other agents and the old `agent.json`
 * are never touched.
 */
export async function setAgentRights(stateDir: string, rawName: string, config: VaultAccessConfig, options: { newKey?: boolean; now?: Date } = {}): Promise<SetAgentResult> {
  const name = validateAgentName(rawName);
  const rights = strictVaultAccessConfig(config);
  const files = nodeStateFiles(stateDir);
  const file = await readAgentsFile(files).catch((error: unknown) => {
    throw new VaultAgentsError(`${error instanceof Error ? error.message : String(error)} Nichts wurde geändert.`);
  });
  const at = (options.now ?? new Date()).toISOString();
  const index = file.agents.findIndex((agent) => foldName(agent.name) === foldName(name));
  const existing = index >= 0 ? file.agents[index] : undefined;
  const issue = !existing || options.newKey === true;
  const key = issue ? newAgentKey() : undefined;
  const record: VaultAgentRecord = {
    name: existing?.name ?? name,
    keyHash: key ? hashAgentKey(key) : existing!.keyHash,
    access: rights.access,
    areas: rights.areas ?? {},
    ...(existing?.nurImAuftrag ? { nurImAuftrag: true as const } : {}),
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    keyIssuedAt: key ? at : existing!.keyIssuedAt,
  };
  const agents = existing ? file.agents.map((agent, position) => (position === index ? record : agent)) : [...file.agents, record];
  await writeAgentsFile(stateDir, { ...file, agents });
  return { created: !existing, ...(key ? { key } : {}), record };
}

/** Sets or removes the `nurImAuftrag` mark of one existing agent; rights and key stay. */
export async function setOnlyOnBehalf(stateDir: string, name: string, value: boolean, now: Date = new Date()): Promise<VaultAgentRecord> {
  const file = await readAgentsFile(nodeStateFiles(stateDir)).catch((error: unknown) => {
    throw new VaultAgentsError(`${error instanceof Error ? error.message : String(error)} Nichts wurde geändert.`);
  });
  const existing = findByName(file, name);
  if (!existing) throw new VaultAgentsError(`Kein Agent „${name}“ in diesem Vault. Nichts wurde geändert.`);
  const { nurImAuftrag: _before, ...rest } = existing;
  const record: VaultAgentRecord = { ...rest, ...(value ? { nurImAuftrag: true as const } : {}), updatedAt: now.toISOString() };
  await writeAgentsFile(stateDir, { ...file, agents: file.agents.map((agent) => (agent === existing ? record : agent)) });
  return record;
}

/** Sets whether calls without a key may use the old `agent.json` (`kein` = no access at all). */
export async function setWithoutKey(stateDir: string, value: "kein" | "agent.json"): Promise<void> {
  const file = await readAgentsFile(nodeStateFiles(stateDir)).catch((error: unknown) => {
    throw new VaultAgentsError(`${error instanceof Error ? error.message : String(error)} Nichts wurde geändert.`);
  });
  const { withoutKey: _before, ...rest } = file;
  if (value === "kein") await writeAgentsFile(stateDir, { ...rest, withoutKey: "kein" });
  else if (file.withoutKey) await writeAgentsFile(stateDir, rest);
}

// --- access log ------------------------------------------------------------------------------

interface AccessScope {
  tool: string;
  pending: Map<string, { audit: AccessAudit; entry: AccessLogEntry }>;
}

const scopes = new AsyncLocalStorage<AccessScope>();

/**
 * Collects the accesses of one tool call or command and writes each distinct decision once (with a
 * count) when the call ends, so a search over many maps is a few log lines, not hundreds.
 */
export async function accessScope<T>(tool: string, run: () => Promise<T>): Promise<T> {
  const scope: AccessScope = { tool, pending: new Map() };
  try {
    return await scopes.run(scope, run);
  } finally {
    const byAudit = new Map<AccessAudit, AccessLogEntry[]>();
    for (const { audit, entry } of scope.pending.values()) byAudit.set(audit, [...(byAudit.get(audit) ?? []), entry]);
    for (const [audit, entries] of byAudit) await audit.write(entries);
  }
}

/** The access log of a vault (`.bloommd/access-log.jsonl`): who, when, which area, what, decision. Never content, titles or file names. */
export class AccessAudit {
  constructor(private readonly files: AgentStateFiles, private readonly now: () => Date = () => new Date()) {}

  async record(agent: string, area: string, action: AccessAction, decision: AccessDecision): Promise<void> {
    const entry: AccessLogEntry = { at: this.now().toISOString(), agent, area: area || TOP_LEVEL, action, decision, ...onBehalfEntry() };
    const scope = scopes.getStore();
    if (!scope) return this.write([entry]);
    const key = [agent, entry.area, action, decision].join("\u0000");
    const pending = scope.pending.get(key);
    if (pending) pending.entry.count = (pending.entry.count ?? 1) + 1;
    else scope.pending.set(key, { audit: this, entry: { ...entry, tool: scope.tool } });
  }

  async write(entries: AccessLogEntry[]): Promise<void> {
    if (entries.length > 0) await this.files.append(ACCESS_LOG_FILE, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  }
}

/** The newest `limit` entries, newest first; `agent` (case-insensitive name) keeps only that agent's. */
export async function readAccessLog(files: AgentStateFiles, limit = 20, agent?: string): Promise<AccessLogEntry[]> {
  const text = (await files.read(ACCESS_LOG_FILE)) ?? "";
  const wanted = agent === undefined ? undefined : foldName(agent);
  return text
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as AccessLogEntry];
      } catch {
        return [];
      }
    })
    .filter((entry) => wanted === undefined || foldName(entry.agent) === wanted)
    .slice(-Math.max(0, limit))
    .reverse();
}

// --- the guard -------------------------------------------------------------------------------

/** What a caller sees for a map it may not read: exactly what it sees for a map that does not exist. */
function notFound(path: string): Error {
  return new Error(`Map "${path}" not found.`);
}

/** A folder that did not load is named only to a caller who may know its area (#1291). */
function visibleFolders(options: ListOptions, rights: VaultAccessConfig): ListOptions {
  const report = options.onUnavailableFolder;
  if (!report) return options;
  return { ...options, onUnavailableFolder: (folder) => { if (accessFor(rights, folder) !== "kein") report(folder); } };
}

/**
 * A vault store seen for another agent: what `limit` hides looks missing, everything else is left to `inner` and its
 * own rights, so the result is the intersection of both. Read only.
 */
export class NarrowedVaultStore implements KnowledgeStore {
  readonly kind = "vault" as const;
  readonly stateDir: string;

  constructor(
    private readonly inner: KnowledgeStore,
    private readonly limit: () => Promise<VaultAccessConfig>,
    private readonly audit?: (area: string, action: "read", decision: AccessDecision) => Promise<void>,
  ) {
    this.stateDir = inner.stateDir;
  }

  private async hidden(path: string): Promise<boolean> {
    return accessFor(await this.limit(), vaultAreaPath(path)) === "kein";
  }

  async list(options: ListOptions = {}): Promise<KnowledgeMapEntry[]> {
    const rights = await this.limit();
    return (await this.inner.list(visibleFolders(options, rights))).filter((entry) => accessFor(rights, entry.area) !== "kein");
  }

  async read(path: string): Promise<KnowledgeDocument> {
    // Judged by the folder the file really lies in (case, links), before anything is opened.
    const safe = await this.canonicalPath(path).catch(async (error: unknown) => {
      if (error instanceof VaultFileNotDownloadedError && (await this.hidden(safeVaultPath(path)))) throw notFound(path);
      throw error;
    });
    if (await this.hidden(safe)) {
      await this.audit?.(vaultAreaPath(safe), "read", "denied");
      throw notFound(path);
    }
    // The path as asked: the inner store words its refusal with it.
    return this.inner.read(path);
  }

  async canonicalPath(path: string): Promise<string> {
    return (await this.inner.canonicalPath?.(path)) ?? safeVaultPath(path);
  }

  async write(): Promise<never> {
    throw new Error("A read for another agent writes nothing.");
  }

  async freePath(): Promise<never> {
    throw new Error("A read for another agent writes nothing.");
  }
}

/**
 * The vault store of an agent with rights per area. `kein` removes an area completely: its maps are
 * not listed, cannot be read (same answer as for a missing map) and cannot be written. Writing also
 * needs `write`; proposals never reach the store (the service keeps them), approvals and undo by the
 * owner use an unguarded store.
 */
export class GuardedVaultStore implements KnowledgeStore {
  readonly kind = "vault" as const;
  readonly stateDir: string;

  constructor(private readonly inner: VaultKnowledgeStore, private readonly identity: () => Promise<VaultIdentity>, private readonly audit: AccessAudit) {
    this.stateDir = inner.stateDir;
  }

  /** Logs one decision for the current caller. */
  async record(area: string, action: AccessAction, decision: AccessDecision): Promise<void> {
    await this.audit.record((await this.identity()).agent, area, action, decision);
  }

  private async accessOf(path: string): Promise<{ access: VaultAccess; area: string; safe: string }> {
    const { rights } = await this.identity();
    const { safe } = await this.inner.resolve(path).catch((error: unknown) => {
      // A folder that could not be loaded: for an area without access the answer stays the uniform one.
      if (error instanceof VaultFileNotDownloadedError && accessFor(rights, vaultAreaPath(safeVaultPath(path))) === "kein") return { safe: safeVaultPath(path) };
      throw error;
    });
    const area = vaultAreaPath(safe);
    return { access: accessFor(rights, area), area, safe };
  }

  async list(options: ListOptions = {}): Promise<KnowledgeMapEntry[]> {
    const { agent, rights } = await this.identity();
    const decided = new Map<string, boolean>();
    const visible = (await this.inner.list(visibleFolders(options, rights))).filter((entry) => {
      const allowed = accessFor(rights, entry.area) !== "kein";
      decided.set(entry.area, allowed);
      return allowed;
    });
    for (const [area, allowed] of decided) await this.audit.record(agent, area, "list", allowed ? "allowed" : "denied");
    return visible;
  }

  async read(path: string): Promise<KnowledgeDocument> {
    const { access, area, safe } = await this.accessOf(path);
    if (access === "kein") {
      await this.record(area, "read", "denied");
      throw notFound(path);
    }
    const document = await this.inner.read(safe);
    await this.record(area, "read", "allowed");
    return document;
  }

  /** Like `list`, nothing of a `kein` area: the map looks missing. */
  async fileTimes(path: string): Promise<KnowledgeFileTimes | null> {
    const { access, safe } = await this.accessOf(path);
    return access === "kein" ? null : this.inner.fileTimes(safe);
  }

  async write(path: string, markdown: string, expectedVersion: string | null): Promise<KnowledgeWriteResult> {
    const { access, area, safe } = await this.accessOf(path);
    if (access !== "write") {
      await this.record(area, "write", "denied");
      throw new Error(access === "kein" ? `No access to "${area || "(top level)"}".` : `The agent may not write directly in "${area || "(top level)"}".`);
    }
    const written = await this.inner.write(safe, markdown, expectedVersion);
    await this.record(area, "write", "allowed");
    return written;
  }

  async canonicalPath(path: string): Promise<string> {
    return (await this.accessOf(path)).safe;
  }

  async freePath(area: string, title: string): Promise<string> {
    const { rights } = await this.identity();
    const refuse = async () => {
      await this.record(area, "write", "denied");
      return new Error(`No access to "${area || "(top level)"}".`);
    };
    if (accessFor(rights, area) === "kein") throw await refuse();
    const path = await this.inner.freePath(area, title);
    if (accessFor(rights, vaultAreaPath(path)) === "kein") throw await refuse();
    return path;
  }

  async remove(path: string, expectedVersion?: string): Promise<void> {
    const { access, area, safe } = await this.accessOf(path);
    if (access !== "write") {
      await this.record(area, "write", "denied");
      throw new Error(`No access to "${area || "(top level)"}".`);
    }
    await this.inner.remove(safe, expectedVersion);
    await this.record(area, "write", "allowed");
  }
}
