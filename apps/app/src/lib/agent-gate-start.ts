import { normalizeAreaPath } from "@bloommd/core/agent-ledger";

/** Limits of a gate start (#599): task and area are one line of at most 200 characters, at most 50 maps are noted. */
export const GATE_TEXT_MAX = 200;
export const GATE_MAPS_MAX = 50;
const MAP_PATH_MAX = 400;
const MAP_VERSION_MAX = 64;

export interface GateStartInput {
  task: string;
  area: string;
  maps: Array<{ path: string; version: string }>;
}

function line(value: unknown, name: string): string | { error: string } {
  if (typeof value !== "string" || !value.trim()) return { error: `${name} is required: one non-empty line.` };
  const text = value.trim();
  if (/[\r\n]/.test(text)) return { error: `${name} must be a single line.` };
  if (text.length > GATE_TEXT_MAX) return { error: `${name} may have at most ${GATE_TEXT_MAX} characters.` };
  return text;
}

/**
 * The body of POST /api/mindmaps/agent-access/gate-start: `task`, `area` and the `maps` the agent read
 * (path and version, informational: the server never lets them decide about rights). An error comes back as text.
 */
export function parseGateStartBody(value: unknown): GateStartInput | { error: string } {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const task = line(body.task, "task");
  if (typeof task !== "string") return task;
  const written = line(body.area, "area");
  if (typeof written !== "string") return written;
  const area = normalizeAreaPath(written);
  if (!area) return { error: "area is required: one non-empty line." };
  if (area.length > GATE_TEXT_MAX) return { error: `area may have at most ${GATE_TEXT_MAX} characters.` };
  const rawMaps = body.maps ?? [];
  if (!Array.isArray(rawMaps) || rawMaps.length > GATE_MAPS_MAX) return { error: `maps must be a list of at most ${GATE_MAPS_MAX} entries.` };
  const maps: GateStartInput["maps"] = [];
  for (const entry of rawMaps) {
    const map = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof map.path !== "string" || !map.path || map.path.length > MAP_PATH_MAX || typeof map.version !== "string" || map.version.length > MAP_VERSION_MAX) {
      return { error: "Every entry of maps needs a path (at most 400 characters) and a version (at most 64 characters)." };
    }
    maps.push({ path: map.path, version: map.version });
  }
  return { task, area, maps };
}
