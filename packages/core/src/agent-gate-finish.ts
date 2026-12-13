/**
 * `agent gate finish` (W9-6, #600): the check after an agent worked on a task. Pure rules on the maps
 * the agent changed since its start note, shared by the vault (wiki-cli) and the cloud server (apps/app).
 *
 * Green needs: a start note for this task, at least one changed knowledge map (or a reason why there is
 * nothing new), the mandatory fields `owner`, `review_by` and `source` on every changed knowledge map, and
 * at least the right `propose` in the area of every changed map. Everything else is a finding.
 */
import type { VaultAccess } from "./agent-ledger";
import { checkKnowledgeOwnership, checkKnowledgeSource, isKnowledgeMap, type KnowledgeFieldState } from "./knowledge";

/** The log event of a finish note (vault ledger and server log alike). */
export const GATE_FINISH_EVENT = "gate_finish";
/** The longest reason for "nothing new" (one line). */
export const GATE_NOTHING_NEW_MAX = 500;

export type GateFinishCode = "kein_startvermerk" | "kein_wissen" | "kein_recht" | "pflichtfeld";
export type GateFinishField = "owner" | "review_by" | "source";

export interface GateFinishFinding {
  code: GateFinishCode;
  message: string;
  /** The map (`pflichtfeld`, `kein_recht` with `read`); never set for an area without any access. */
  path?: string;
  /** The mandatory field (`pflichtfeld`). */
  field?: GateFinishField;
  /** `fehlt` (not there) or `ungueltig` (there, but not valid): `pflichtfeld`. */
  problem?: "fehlt" | "ungueltig";
  /** How many changed maps the finding stands for when it names none (`kein_recht` without access). */
  count?: number;
}

/** A map the agent wrote or proposed since its start note, in the state that is to be checked. */
export interface GateFinishChange {
  path: string;
  via: "written" | "proposed";
  /** The agent's right in the area of the map, now. */
  access: VaultAccess;
  /** The map as it stands (written) or as proposed; null when it cannot be read any more. */
  markdown: string | null;
}

export interface GateFinishMap {
  path: string;
  via: "written" | "proposed";
  /** The map is a knowledge map (`isKnowledgeMap`). */
  wissen: boolean;
}

export interface GateFinishEvaluation {
  ok: boolean;
  /** The changed maps that were checked (not those in an area without access). */
  maps: GateFinishMap[];
  findings: GateFinishFinding[];
  /** The accepted reason for "nothing new", or null. */
  nothingNew: string | null;
}

/** The reason for "nothing new": one non-empty line of at most `GATE_NOTHING_NEW_MAX` characters. */
export function parseNothingNew(value: unknown): { reason: string | null; problem: string | null } {
  if (value === undefined || value === null) return { reason: null, problem: null };
  if (typeof value !== "string" || !value.trim()) return { reason: null, problem: "Der Grund für „nichts Neues“ ist leer." };
  const text = value.trim();
  if (/[\r\n]/.test(text)) return { reason: null, problem: "Der Grund für „nichts Neues“ muss einzeilig sein." };
  if (text.length > GATE_NOTHING_NEW_MAX) return { reason: null, problem: `Der Grund für „nichts Neues“ darf höchstens ${GATE_NOTHING_NEW_MAX} Zeichen lang sein (hat ${text.length}).` };
  return { reason: text, problem: null };
}

function fieldFinding(path: string, field: GateFinishField, state: KnowledgeFieldState): GateFinishFinding | null {
  if (state === "ok") return null;
  const problem = state === "missing" ? "fehlt" : "ungueltig";
  const what = field === "review_by" ? "review_by (oder stale_after) ist kein echtes Datum YYYY-MM-DD" : field === "owner" ? "owner ist kein nicht leerer, einzeiliger Text" : "source ist kein nicht leerer Text";
  return { code: "pflichtfeld", path, field, problem, message: state === "missing" ? `Wissens-Map ohne ${field}.` : `${what}.` };
}

/**
 * Judges the finish of a task. `started` says whether a start note of this agent for this task exists;
 * without it nothing else is looked at. `changes` come oldest first; for a path the newest entry counts.
 */
export function evaluateGateFinish(input: { started: boolean; changes: readonly GateFinishChange[]; nothingNew?: unknown }): GateFinishEvaluation {
  const nothing = parseNothingNew(input.nothingNew);
  if (!input.started) {
    return {
      ok: false,
      maps: [],
      findings: [{ code: "kein_startvermerk", message: "Kein Startvermerk dieses Agenten für diese Aufgabe: zuerst agent gate start mit derselben --task." }],
      nothingNew: nothing.reason,
    };
  }
  const latest = new Map<string, GateFinishChange>();
  for (const change of input.changes) {
    latest.delete(change.path);
    latest.set(change.path, change);
  }
  const findings: GateFinishFinding[] = [];
  const maps: GateFinishMap[] = [];
  let knowledge = 0;
  let hidden = 0;
  for (const change of latest.values()) {
    if (change.access !== "propose" && change.access !== "write") {
      // `kein`: not even the path is named; `read`: the agent sees the area, so the map is named.
      if (change.access === "kein") hidden += 1;
      else findings.push({ code: "kein_recht", path: change.path, message: "Kein Recht zum Schreiben oder Vorschlagen im Bereich dieser Map (nur read)." });
      continue;
    }
    if (change.markdown === null) continue;
    const wissen = isKnowledgeMap(change.markdown);
    maps.push({ path: change.path, via: change.via, wissen });
    if (!wissen) continue;
    knowledge += 1;
    const ownership = checkKnowledgeOwnership(change.markdown);
    for (const finding of [fieldFinding(change.path, "owner", ownership.owner), fieldFinding(change.path, "review_by", ownership.reviewBy), fieldFinding(change.path, "source", checkKnowledgeSource(change.markdown))]) {
      if (finding) findings.push(finding);
    }
  }
  if (hidden > 0) findings.push({ code: "kein_recht", count: hidden, message: "Kein Recht im Bereich von geänderten Maps (kein Zugriff)." });
  if (knowledge === 0 && nothing.reason === null) {
    findings.push({
      code: "kein_wissen",
      message: nothing.problem
        ? `Keine geänderte Wissens-Map und kein gültiges --nichts-neues: ${nothing.problem}`
        : "Keine geänderte Wissens-Map und kein --nichts-neues mit Grund: Wissen ergänzen oder begründen, dass es nichts Neues gibt.",
    });
  }
  return { ok: findings.length === 0, maps, findings, nothingNew: nothing.reason };
}

/** One line for the log: task, result, how many maps were checked, the codes of the findings or the reason for "nothing new". */
export function gateFinishSummary(task: string, evaluation: Pick<GateFinishEvaluation, "ok" | "maps" | "findings" | "nothingNew">): string {
  const checked = evaluation.maps.length;
  const head = evaluation.ok ? `${task}: grün, ${checked} Map(s) geprüft` : `${task}: rot (${[...new Set(evaluation.findings.map((finding) => finding.code))].join(", ")}), ${checked} Map(s) geprüft`;
  return evaluation.nothingNew === null ? head : `${head} — nichts Neues: ${evaluation.nothingNew}`;
}
