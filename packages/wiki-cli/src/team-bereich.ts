/**
 * Team areas (`Team/<team>/`, Ticket #596): the nodes of the overview map and of the four template
 * maps. Pure planning; `KnowledgeService.teamInit` reads, checks rights and writes.
 */
import type { KnowledgeNodeInput } from "@bloommd/core/knowledge";
import { knowledgeTemplate, TEAM_TEMPLATE_HINTS, TEAM_TEMPLATE_IDS, teamTemplateDays, type TeamTemplateId } from "@bloommd/core/knowledge-templates";

/** Display name of a team template (`Vorlagen/<name>`). */
export const TEAM_TEMPLATE_NAMES: Record<TeamTemplateId, string> = { entscheidung: "Entscheidung", runbook: "Runbook", learning: "Learning", protokoll: "Protokoll" };

/** Review period of the overview map itself, in days. */
export const TEAM_OVERVIEW_DAYS = 365;

/** The skeleton of a template with a short prompt in every node: the scaffold of the map in `Vorlagen/`. */
export function vorlageNodes(id: TeamTemplateId): KnowledgeNodeInput[] {
  const hints = TEAM_TEMPLATE_HINTS[id];
  return (knowledgeTemplate(id)?.skeleton ?? []).map((node) => ({ ...node, ...(node.ref && hints[node.ref] ? { content: hints[node.ref] } : {}) }));
}

/** Nodes of the overview: the review periods as a table and one link per template map. `links` are what `[[…]]` names. */
export function overviewNodes(links: Record<TeamTemplateId, string>): KnowledgeNodeInput[] {
  const table = [
    "| Vorlage | review_by nach |",
    "| --- | --- |",
    ...TEAM_TEMPLATE_IDS.map((id) => `| ${TEAM_TEMPLATE_NAMES[id]} | ${teamTemplateDays(id)} Tage |`),
    "",
    "Je Bereich überschreibbar im Frontmatter dieser Übersicht, z. B. `review_by_tage: {runbook: 120}`.",
  ].join("\n");
  return [
    { ref: "fristen", title: "Fristen", content: table },
    { ref: "vorlagen", title: "Vorlagen", content: "Neue Maps entstehen aus diesen Vorlagen (`template` in `bloommd_create_map`); sie erben owner und review_by dieses Bereichs." },
    ...TEAM_TEMPLATE_IDS.map((id) => ({ parent: "vorlagen", title: TEAM_TEMPLATE_NAMES[id], content: `[[${links[id]}]]` })),
  ];
}
