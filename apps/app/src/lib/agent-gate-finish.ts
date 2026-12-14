import { GATE_TEXT_MAX } from "./agent-gate-start";

/** The longest text the route accepts for `nothingNew`; the gate itself judges the reason (at most 500 characters, one line). */
export const GATE_NOTHING_NEW_BODY_MAX = 5000;

export interface GateFinishBody {
  task: string;
  /** As sent: an empty, multi-line or too long reason is a finding of the gate (`kein_wissen`), not an error. */
  nothingNew?: string;
}

/** The body of POST /api/mindmaps/agent-access/gate-finish: `task` (one line, as at the start) and optionally `nothingNew`. An error comes back as text. */
export function parseGateFinishBody(value: unknown): GateFinishBody | { error: string } {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof body.task !== "string" || !body.task.trim()) return { error: "task is required: one non-empty line." };
  const task = body.task.trim();
  if (/[\r\n]/.test(task)) return { error: "task must be a single line." };
  if (task.length > GATE_TEXT_MAX) return { error: `task may have at most ${GATE_TEXT_MAX} characters.` };
  if (body.nothingNew === undefined || body.nothingNew === null) return { task };
  if (typeof body.nothingNew !== "string") return { error: "nothingNew must be a text." };
  if (body.nothingNew.length > GATE_NOTHING_NEW_BODY_MAX) return { error: `nothingNew may have at most ${GATE_NOTHING_NEW_BODY_MAX} characters.` };
  return { task, nothingNew: body.nothingNew };
}
