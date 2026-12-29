import { isUnfinishedArea, normalizeAreaPath, type AgentAccess } from "@bloommd/core/agent-ledger";

/** Limits of an area request (#1297): the area is one line of at most 200 characters, the reason at most 500. */
export const AREA_REQUEST_AREA_MAX = 200;
export const AREA_REQUEST_REASON_MAX = 500;

export interface AreaRequestInput {
  area: string;
  reason: string;
  /** The right the agent asks for; `propose` unless it says otherwise. */
  access: AgentAccess;
}

function line(value: unknown, name: string, max: number): string | { error: string } {
  if (typeof value !== "string" || !value.trim()) return { error: `${name} is required: one non-empty line.` };
  const text = value.trim();
  if (/[\r\n]/.test(text)) return { error: `${name} must be a single line.` };
  if (text.length > max) return { error: `${name} may have at most ${max} characters.` };
  return text;
}

/**
 * The body of POST /api/mindmaps/agent-access/area-request: `area`, `reason` and optionally `access` (read, propose or write;
 * default propose). An error comes back as text. The area is stored in its normal spelling ("A › B" and "A/B" are the same).
 */
export function parseAreaRequestBody(value: unknown): AreaRequestInput | { error: string } {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const written = line(body.area, "area", AREA_REQUEST_AREA_MAX);
  if (typeof written !== "string") return written;
  if (isUnfinishedArea(written)) return { error: `The area "${written}" is unfinished: a part is missing next to "›". Write the full name.` };
  const area = normalizeAreaPath(written);
  if (!area) return { error: "area is required: one non-empty line." };
  if (area.split("/").some((segment) => segment === "." || segment === "..")) return { error: "area must not contain . or .. parts." };
  const reason = line(body.reason, "reason", AREA_REQUEST_REASON_MAX);
  if (typeof reason !== "string") return reason;
  const access = body.access ?? "propose";
  if (access !== "read" && access !== "propose" && access !== "write") return { error: "access must be read, propose or write." };
  return { area, reason, access };
}
