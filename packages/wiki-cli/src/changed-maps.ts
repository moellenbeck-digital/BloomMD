/**
 * "Which maps changed since X?" for a vault. File times find every change, also one a person made; the
 * change log (`.bloommd/agent-log.jsonl`) tells apart what agents wrote through BloomMD. Whatever the two
 * cannot tell apart is `unknown`, never guessed.
 */
import type { AgentStateFiles } from "@bloommd/core/agent-ledger";
import { knowledgeVersion, KnowledgeInputError } from "@bloommd/core/knowledge";
import type { KnowledgeFileTimes, KnowledgeMapEntry, KnowledgeStore } from "./knowledge-store";

export const CHANGED_MAPS_LIMIT = 200;
/** `nextSince` reaches back this far: file times are coarser than the clock. Repeats keep their `version`. */
export const CHANGED_MAPS_OVERLAP_MS = 2_000;

/**
 * Who made the changes of a map since `since`:
 * `agent` only agent writes through BloomMD, `external` none of them (a person, a sync or a tool that writes
 * files directly), `mixed` both, `unknown` the change log does not say. Equal text is no proof: a person may
 * have copied, moved or restored what an agent once wrote.
 */
export type MapChangeOrigin = "agent" | "external" | "mixed" | "unknown";

export interface ChangedMap {
  path: string;
  title: string;
  area: string;
  changedAt: string;
  modifiedAt: string;
  /** Content version as in `bloommd_get_map`; null when the file cannot be read right now. */
  version: string | null;
  origin: MapChangeOrigin;
}

/** One agent write of a map. `undefined` means the log does not say. */
export interface LoggedWrite {
  at: number;
  /** Version after the write; null: the write removed the map. */
  version?: string | null;
  /** The file time the write left behind. */
  fileChangedAt?: number;
  /** Version before the write; null: the map did not exist. */
  beforeVersion?: string | null;
  /** When the file had last changed before the write. */
  beforeChangedAt?: number;
}

export interface AgentWriteLog {
  writes: Map<string, LoggedWrite[]>;
  /** Every version an agent ever wrote: such text elsewhere is `unknown`, not `external`. */
  versions: Set<string>;
  /** False when a line of the log could not be read. */
  complete: boolean;
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const versionField = (value: unknown) => (value === null ? null : text(value));

/** The agent writes of the change log, oldest first per map; null without a log. */
export async function readAgentWriteLog(files: AgentStateFiles): Promise<AgentWriteLog | null> {
  const raw = await files.read("agent-log.jsonl");
  if (raw === null) return null;
  const log: AgentWriteLog = { writes: new Map(), versions: new Set(), complete: true };
  const history = new Set(await files.list("history"));
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      log.complete = false;
      continue;
    }
    const { event } = entry;
    // The owner taking a change back is a person's change, not an agent write.
    if (event !== "written" && event !== "approved" && !(event === "undone" && entry.by !== "owner")) continue;
    const path = text(entry.path);
    if (!path) continue;
    const write: LoggedWrite = { at: Date.parse(String(entry.at)), version: versionField(entry.version), beforeVersion: versionField(entry.beforeVersion) };
    if (typeof entry.beforeChangedAt === "number") write.beforeChangedAt = entry.beforeChangedAt;
    if (typeof entry.fileChangedAt === "number") write.fileChangedAt = entry.fileChangedAt;
    // Entries from before the log carried versions: the undo record still knows them.
    const record = `${String(entry.changeId)}.json`;
    if (write.version === undefined && event !== "undone" && history.has(record)) {
      try {
        const kept = JSON.parse((await files.read(`history/${record}`)) ?? "") as { afterVersion?: string; before?: string | null };
        write.version = kept.afterVersion;
        write.beforeVersion = kept.before === null ? null : typeof kept.before === "string" ? knowledgeVersion(kept.before) : undefined;
      } catch {
        // Without the record the version stays unknown.
      }
    }
    if (event !== "undone" && write.version) log.versions.add(write.version);
    const writes = log.writes.get(path);
    if (writes) writes.push(write);
    else log.writes.set(path, [write]);
  }
  return log;
}

export function mapChangeOrigin(log: AgentWriteLog | null, path: string, version: string, since: number, changedAt: number): MapChangeOrigin {
  if (!log) return "unknown";
  const outside = log.complete && !log.versions.has(version) ? "external" : "unknown";
  const writes = log.writes.get(path) ?? [];
  const last = writes.at(-1);
  if (!last) return outside;
  if (last.version === undefined) return "unknown";
  const first = writes.findIndex((write) => write.at >= since);
  if (version !== last.version) return first < 0 ? outside : "mixed";
  // The text of the last agent write is the agent's only in the very file state that write left behind: any
  // later write, also of the same text, moves the file time. Without a logged file time nothing is proven.
  if (last.fileChangedAt !== changedAt) return "unknown";
  if (first < 0) return "agent";
  let previous = writes[first - 1]?.version;
  for (let index = first; index < writes.length; index += 1) {
    const write = writes[index]!;
    if (write.beforeVersion === undefined || (index > first && previous === undefined)) return "unknown";
    if (write.beforeVersion !== null && write.beforeVersion !== previous) {
      // Something other than an agent wrote in between; before the first write it counts only if it is new.
      if (index > first) return "mixed";
      if (write.beforeChangedAt === undefined) return "unknown";
      if (write.beforeChangedAt >= since) return "mixed";
    }
    previous = write.version;
  }
  return "agent";
}

/** The cursor of a page: change time and path of its last map. */
function parseCursor(cursor: string): { at: number; path: string } {
  const match = /^(\d+):(.+)$/s.exec(cursor);
  if (!match) throw new KnowledgeInputError("cursor must be the value a previous call returned.");
  return { at: Number(match[1]), path: match[2]! };
}

/**
 * The changed maps among `maps` (already filtered by the caller's read rights), oldest change first. With more
 * than `limit`, `cursor` asks for the rest with the same `since`; the last page gives `nextSince` for the next run.
 */
export async function collectChangedMaps(
  store: Required<Pick<KnowledgeStore, "fileTimes" | "read">>,
  files: AgentStateFiles,
  maps: KnowledgeMapEntry[],
  options: { since: Date; limit?: number; cursor?: string; now: Date },
): Promise<{ since: string; maps: ChangedMap[]; cursor?: string; nextSince?: string }> {
  const since = options.since.getTime();
  const limit = Math.max(1, Math.min(options.limit ?? CHANGED_MAPS_LIMIT, CHANGED_MAPS_LIMIT));
  const after = options.cursor === undefined ? null : parseCursor(options.cursor);
  const changed: Array<{ map: KnowledgeMapEntry; times: KnowledgeFileTimes }> = [];
  for (const map of maps) {
    const times = await store.fileTimes(map.path);
    if (!times || times.changedAt < since) continue;
    if (after && (times.changedAt < after.at || (times.changedAt === after.at && map.path <= after.path))) continue;
    changed.push({ map, times });
  }
  changed.sort((a, b) => a.times.changedAt - b.times.changedAt || (a.map.path < b.map.path ? -1 : a.map.path > b.map.path ? 1 : 0));
  const page = changed.slice(0, limit);
  const log = await readAgentWriteLog(files);
  const result: ChangedMap[] = [];
  for (const { map, times } of page) {
    const version = map.available === false ? null : ((await store.read(map.path).catch(() => null))?.version ?? null);
    result.push({
      path: map.path,
      title: map.title,
      area: map.area,
      changedAt: new Date(times.changedAt).toISOString(),
      modifiedAt: new Date(times.modifiedAt).toISOString(),
      version,
      origin: version === null ? "unknown" : mapChangeOrigin(log, map.path, version, since, times.changedAt),
    });
  }
  const last = page.at(-1);
  return {
    since: options.since.toISOString(),
    maps: result,
    ...(last && changed.length > page.length ? { cursor: `${last.times.changedAt}:${last.map.path}` } : { nextSince: new Date(options.now.getTime() - CHANGED_MAPS_OVERLAP_MS).toISOString() }),
  };
}
