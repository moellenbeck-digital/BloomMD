/**
 * `agent gate start` (W9-5, #599): the preflight before an agent works on a task. Input rules,
 * the shape of the result and the start note that `gate finish` (W9-6) looks up later.
 * The logic itself lives in `KnowledgeService.gateStart`, so CLI and MCP tool are the same.
 */
import { KnowledgeInputError } from "@bloommd/core/knowledge";
import { normalizeAreaPath, type VaultAccess } from "@bloommd/core/agent-ledger";
import type { GateFinishEvaluation } from "@bloommd/core/agent-gate-finish";

export const GATE_TEXT_MAX = 200;
export const GATE_LIMIT_DEFAULT = 5;
export const GATE_LIMIT_MAX = 50;

/** The log event of a start note (vault ledger and server log alike). */
export const GATE_START_EVENT = "gate_start";
/** The log event of a refused start (server log; the vault writes its access log instead). */
export const GATE_DENIED_EVENT = "gate_denied";

/** A map the gate handed to the agent: where it is and which version the agent got. */
export interface GateMapRef {
  path: string;
  version: string;
}

export interface GateMap extends GateMapRef {
  title: string;
  /** Effective review date (`review_by`, else `stale_after`); null when the map has none. */
  review_by: string | null;
  /** Day of the latest confirmation (`verified.at`); null when there is none. */
  verified_at: string | null;
  /** Only released maps are handed out (#636): the effective release state. */
  freigabe: "freigegeben";
}

export interface GateStartResult {
  gate: "start";
  startId: string;
  agent: string;
  task: string;
  area: string;
  /** The agent's right in the area (`read`, `propose` or `write`). */
  access: Exclude<VaultAccess, "kein">;
  at: string;
  /** How many maps qualified before `limit` was applied. */
  total: number;
  maps: GateMap[];
}

/** The agent has no access to the area. The message is the same whether the area exists or not. */
export class GateAccessDeniedError extends Error {
  constructor() {
    super("kein Zugriff");
    this.name = "GateAccessDeniedError";
  }
}

/** A required text: one line, not empty, at most `GATE_TEXT_MAX` characters. */
function line(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new KnowledgeInputError(`${name} fehlt (nicht leeren, einzeiligen Text angeben).`);
  const text = value.trim();
  if (/[\r\n]/.test(text)) throw new KnowledgeInputError(`${name} muss einzeilig sein.`);
  if (text.length > GATE_TEXT_MAX) throw new KnowledgeInputError(`${name} darf höchstens ${GATE_TEXT_MAX} Zeichen lang sein (hat ${text.length}).`);
  return text;
}

/** The input of a gate start, checked the same way for the CLI and the MCP tool. */
export function parseGateStartInput(input: { task?: unknown; area?: unknown; limit?: unknown }): { task: string; area: string; limit: number } {
  const task = line(input.task, "task");
  const written = line(input.area, "area");
  const area = normalizeAreaPath(written);
  if (!area) throw new KnowledgeInputError("area fehlt (nicht leeren Bereich angeben).");
  if (area.length > GATE_TEXT_MAX) throw new KnowledgeInputError(`area darf höchstens ${GATE_TEXT_MAX} Zeichen lang sein (hat ${area.length}).`);
  const raw = input.limit;
  if (raw === undefined) return { task, area, limit: GATE_LIMIT_DEFAULT };
  const limit = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > GATE_LIMIT_MAX) {
    throw new KnowledgeInputError(`limit muss eine ganze Zahl von 1 bis ${GATE_LIMIT_MAX} sein.`);
  }
  return { task, area, limit };
}

/** A start note as it stands in the log (vault: `agent-log.jsonl`; cloud: the server log in the shape of the local one). */
export interface GateStartNote {
  event: typeof GATE_START_EVENT;
  at: string;
  agent: string;
  startId: string;
  task: string;
  area: string;
  access: string;
  maps: GateMapRef[];
}

function isStartNote(entry: Record<string, unknown>): entry is Record<string, unknown> & GateStartNote {
  return entry.event === GATE_START_EVENT && typeof entry.agent === "string" && typeof entry.task === "string" && typeof entry.startId === "string" && typeof entry.at === "string";
}

/**
 * The newest start note of `agent` for `task` in a log (any order), or null. This is the lookup
 * `gate finish` (W9-6) uses: it refuses without a start note for the same agent and task.
 * Names compare without regard to case; the task must match exactly (after trimming). Without `agent`
 * every entry counts (the server log of a token holds only that token's notes).
 */
export function findGateStart(entries: ReadonlyArray<Record<string, unknown>>, query: { agent?: string; task: string }): GateStartNote | null {
  const agent = query.agent?.normalize("NFC").trim().toLowerCase();
  const task = query.task.trim();
  let found: GateStartNote | null = null;
  for (const entry of entries) {
    if (!isStartNote(entry) || (agent !== undefined && entry.agent.normalize("NFC").trim().toLowerCase() !== agent) || entry.task !== task) continue;
    if (!found || Date.parse(entry.at) >= Date.parse(found.at)) found = entry;
  }
  return found;
}

/** The input of a gate finish: the task (as at the start) and the optional reason for "nothing new" (judged by the gate itself, an invalid reason is a finding). */
export function parseGateFinishInput(input: { task?: unknown; nothingNew?: unknown }): { task: string; nothingNew: string | undefined } {
  const task = line(input.task, "task");
  if (input.nothingNew !== undefined && typeof input.nothingNew !== "string") throw new KnowledgeInputError("nothingNew muss ein Text sein.");
  return { task, nothingNew: input.nothingNew };
}

export interface GateFinishResult extends GateFinishEvaluation {
  gate: "finish";
  finishId: string;
  agent: string;
  task: string;
  /** The start note this finish belongs to; null without one (finding `kein_startvermerk`). */
  startId: string | null;
  at: string;
  /** Knowledge maps the finish put on `zur-freigabe` (#636), by path. */
  zur_freigabe?: string[];
}

/** The comparable form of an agent name (as `findGateStart` compares). */
export function agentKey(name: string): string {
  return name.normalize("NFC").trim().toLowerCase();
}
