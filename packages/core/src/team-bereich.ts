/**
 * The small, dependency-light part of the team areas (Ticket #596): ids, folder names and the
 * overview check. The lint uses it without pulling in the template texts (the Obsidian mirror
 * bundles the lint, and its size is budgeted).
 */
import { parseFrontmatter } from "./frontmatter";

/** Title of the overview map of a team area (`Team/<team>/Übersicht`). */
export const TEAM_OVERVIEW_TITLE = "Übersicht";
/** Sub-area of a team area that holds the four templates (`Team/<team>/Vorlagen/…`). */
export const TEAM_VORLAGEN_FOLDER = "Vorlagen";
/** Frontmatter `type` of the overview map; a folder with such an Übersicht is a team area for the lint. */
export const TEAM_BEREICH_TYPE = "team-bereich";
/** Frontmatter `type` of the four template maps in `Vorlagen/` (not `learning`: they are no real learnings). */
export const TEAM_VORLAGE_TYPE = "team-vorlage";
/** The area templates, in the order of the overview; their maps carry `template: <id>`. */
export const TEAM_TEMPLATE_IDS = ["entscheidung", "runbook", "learning", "protokoll"] as const;
export type TeamTemplateId = (typeof TEAM_TEMPLATE_IDS)[number];

export function isTeamTemplateId(value: unknown): value is TeamTemplateId {
  return typeof value === "string" && (TEAM_TEMPLATE_IDS as readonly string[]).includes(value);
}

/** The overview's frontmatter says `type: team-bereich`. */
export function isTeamBereichMarkdown(markdown: string): boolean {
  try {
    const type = parseFrontmatter(markdown).data.type;
    return typeof type === "string" && type.trim().toLowerCase() === TEAM_BEREICH_TYPE;
  } catch {
    return false;
  }
}
