/** Form logic of the agent rights editor, kept apart from the component so it can be tested. */
/** `kein` = no access at all, not even to the existence of maps in the area (#598). */
export type AgentAccessLevel = "kein" | "read" | "propose" | "write";

export const AGENT_ACCESS_LEVELS: readonly AgentAccessLevel[] = ["kein", "read", "propose", "write"];

export interface AgentRights {
  access: AgentAccessLevel;
  areas: Record<string, AgentAccessLevel>;
}

export interface RightsRow {
  area: string;
  access: AgentAccessLevel;
}

export interface RightsDraft {
  access: AgentAccessLevel;
  rows: RightsRow[];
}

/** "Learnings / dev-team" and "Learnings › dev-team" → "Learnings/dev-team": parts trimmed, empty parts dropped. */
export function normalizeAreaName(area: string): string {
  return area.split(/[\/›]/).map((part) => part.trim()).filter(Boolean).join("/");
}

/** A "›" with nothing on one side; the same test as `isUnfinishedArea` in @bloommd/core/agent-ledger. */
export function isUnfinishedArea(area: string): boolean {
  return /(^|[\/›])\s*›|›\s*($|[\/›])/.test(area.trim());
}

export type AreaWarning = "unfinished" | "unknown";

/**
 * What the owner should see next to a row: a name that cannot be saved like this, or a rule that
 * matches no area with maps (a typo such as "A > B" would otherwise do nothing without a word).
 * Without `knownAreas` (not loaded) no rule is called unknown.
 */
export function areaWarning(row: RightsRow, knownAreas: readonly string[] | undefined): AreaWarning | null {
  if (!row.area.trim()) return null;
  const rule = areaKey(row.area);
  if (isUnfinishedArea(row.area) && (row.access !== "kein" || !rule)) return "unfinished";
  if (!knownAreas || !rule) return null;
  return knownAreas.map(areaKey).some((known) => known === rule || known.startsWith(`${rule}/`)) ? null : "unknown";
}

function areaKey(area: string): string {
  return normalizeAreaName(area).normalize("NFC").toLowerCase();
}

export function draftFromRights(rights: AgentRights): RightsDraft {
  return {
    access: rights.access,
    rows: Object.entries(rights.areas).map(([area, access]) => ({ area, access })).sort((a, b) => a.area.localeCompare(b.area)),
  };
}

/**
 * The rights a draft stands for. Empty rows are ignored; a name that appears twice is refused
 * instead of silently keeping one of the two rights.
 */
export function rightsFromDraft(draft: RightsDraft): AgentRights {
  const areas: Record<string, AgentAccessLevel> = {};
  const seen = new Set<string>();
  for (const row of draft.rows) {
    if (row.access !== "kein" && isUnfinishedArea(row.area)) throw new Error(`UNFINISHED_AREA:${row.area.trim()}`);
    const area = normalizeAreaName(row.area);
    // "›" alone has no name left; dropping the row would drop a lock without a word.
    if (!area && isUnfinishedArea(row.area)) throw new Error(`UNFINISHED_AREA:${row.area.trim()}`);
    if (!area) continue;
    if (area.length > 200) throw new Error("AREA_TOO_LONG");
    const key = areaKey(area);
    if (seen.has(key)) throw new Error(`DUPLICATE_AREA:${area}`);
    seen.add(key);
    areas[area] = row.access;
  }
  return { access: draft.access, areas };
}

export function sameRights(a: AgentRights, b: AgentRights): boolean {
  // An unfinished name counts as written, so that completing it can be saved.
  const entry = ([area, access]: [string, AgentAccessLevel]) => `${isUnfinishedArea(area) ? area.trim() : areaKey(area)}=${access}`;
  const left = Object.entries(a.areas).map(entry).sort();
  const right = Object.entries(b.areas).map(entry).sort();
  return a.access === b.access && left.length === right.length && left.every((entry, index) => entry === right[index]);
}

/** What the access level means for the owner, in one word per language. */
export function accessLabel(access: AgentAccessLevel, locale: "de" | "en"): string {
  const labels = {
    de: { kein: "Kein Zugriff", read: "Nur lesen", propose: "Vorschlagen", write: "Direkt schreiben" },
    en: { kein: "No access", read: "Read only", propose: "Propose", write: "Write directly" },
  } as const;
  return labels[locale][access];
}
