/**
 * Map templates for filing raw material (transcripts, chats, class notes) as clear, explainable
 * maps. A template is a skeleton of nodes plus guidance for the agent that fills it; the agent
 * extracts only what the source says and adds nodes below the skeleton.
 */
import { parseFrontmatter } from "./frontmatter";
import type { KnowledgeNodeInput } from "./knowledge";

export interface KnowledgeTemplate {
  id: string;
  name: string;
  /** Suggested area (top-level folder) for maps made from this template. */
  area: string;
  description: string;
  /** How to fill the skeleton; written for the agent. */
  guidance: string[];
  skeleton: KnowledgeNodeInput[];
  /**
   * Extra frontmatter for maps made from this template (absent: none). `staleAfterDays` becomes a
   * concrete `stale_after` date (creation day + n days). `scope` comes from the call.
   */
  frontmatter?: { type: string; status?: string; staleAfterDays?: number };
}

/** Default review period of a learning, in days (see docs/LEARNINGS.md). */
export const LEARNING_STALE_AFTER_DAYS = 90;

/** Top-level area of the team areas (`Team/<team>/`, Ticket #596). */
export const TEAM_AREA_ROOT = "Team";

const COMMON_GUIDANCE = [
  "Use only facts from the source. Mark open points as questions instead of guessing.",
  "One idea per node; titles are short (max. 8 words), details go into the node content.",
  "Tasks get status, and due/assignee only when the source names them (due as YYYY-MM-DD).",
  "Link related notes with `note` and connect related nodes with `relations` and a short label.",
  "Add the source (file, recording, date) as a node of kind `source` or as `citation`.",
];

export const KNOWLEDGE_TEMPLATES: KnowledgeTemplate[] = [
  {
    id: "meeting",
    name: "Besprechung",
    area: "Arbeit",
    description: "Meeting or call with colleagues: who, topics, decisions, tasks, open questions.",
    guidance: [
      "Put each agenda topic under Themen with its key points as children.",
      "Every agreed action becomes a task under Aufgaben with assignee and due date if mentioned.",
      "Decisions go under Entscheidungen (decision: accepted/proposed/rejected) and are connected to the topic they belong to.",
      ...COMMON_GUIDANCE,
    ],
    skeleton: [
      { ref: "teilnehmende", title: "Teilnehmende" },
      { ref: "themen", title: "Themen" },
      { ref: "entscheidungen", title: "Entscheidungen" },
      { ref: "aufgaben", title: "Aufgaben" },
      { ref: "fragen", title: "Offene Fragen" },
      { ref: "quellen", title: "Quellen", kind: "source" },
    ],
  },
  {
    id: "conversation",
    name: "Gespräch",
    area: "Gespräche",
    description: "Personal or one-on-one conversation: what was said, what matters, what follows.",
    guidance: [
      "Summarise each subject of the conversation as a node under Inhalte, with quotes only when they matter.",
      "Agreements and promises become tasks under Nächste Schritte.",
      ...COMMON_GUIDANCE,
    ],
    skeleton: [
      { ref: "anlass", title: "Anlass" },
      { ref: "inhalte", title: "Inhalte" },
      { ref: "erkenntnisse", title: "Erkenntnisse" },
      { ref: "schritte", title: "Nächste Schritte" },
      { ref: "quellen", title: "Quellen", kind: "source" },
    ],
  },
  {
    id: "discussion",
    name: "Diskussion",
    area: "Arbeit",
    description: "Debate of a question: positions, arguments for and against, result.",
    guidance: [
      "Each position is a node under Positionen; its arguments are children, connected with relations labelled 'spricht für' or 'spricht gegen'.",
      "The result is a decision node (accepted/proposed) under Ergebnis.",
      ...COMMON_GUIDANCE,
    ],
    skeleton: [
      { ref: "frage", title: "Fragestellung" },
      { ref: "positionen", title: "Positionen" },
      { ref: "ergebnis", title: "Ergebnis" },
      { ref: "fragen", title: "Offene Fragen" },
      { ref: "quellen", title: "Quellen", kind: "source" },
    ],
  },
  {
    id: "lesson",
    name: "Lerneinheit",
    area: "Schule",
    description: "School or study topic: concepts with definitions, formulas, examples and review questions.",
    guidance: [
      "Each concept is a node under Begriffe: definition first, then a simple explanation in the content.",
      "Formulas go under Formeln with every symbol explained; connect a formula to the concepts it uses ('verwendet').",
      "Under Lernfragen write questions as node titles and the answer as content; study mode shows the title and hides the answer.",
      "Explain for a student: short sentences, one example per concept.",
      ...COMMON_GUIDANCE,
    ],
    skeleton: [
      { ref: "ueberblick", title: "Überblick" },
      { ref: "begriffe", title: "Begriffe" },
      { ref: "formeln", title: "Formeln" },
      { ref: "beispiele", title: "Beispiele" },
      { ref: "lernfragen", title: "Lernfragen" },
      { ref: "quellen", title: "Quellen", kind: "source" },
    ],
  },
  {
    id: "project",
    name: "Projekt",
    area: "Projekte",
    description: "Project: goal, work packages, risks, decisions, people.",
    guidance: [
      "Work packages are children of Arbeitspakete; their tasks are children with status, assignee and due date.",
      "Risks name a countermeasure in their content; connect a risk to the package it threatens ('gefährdet').",
      ...COMMON_GUIDANCE,
    ],
    skeleton: [
      { ref: "ziel", title: "Ziel" },
      { ref: "pakete", title: "Arbeitspakete" },
      { ref: "risiken", title: "Risiken" },
      { ref: "entscheidungen", title: "Entscheidungen" },
      { ref: "beteiligte", title: "Beteiligte" },
      { ref: "quellen", title: "Quellen", kind: "source" },
    ],
  },
  {
    id: "weekly",
    name: "Wochenrückblick",
    area: "Gespräche",
    description: "Weekly review across areas: done, open, next week.",
    guidance: [
      "Pull open tasks from other maps with their `note` link instead of copying them.",
      ...COMMON_GUIDANCE,
    ],
    skeleton: [
      { ref: "erledigt", title: "Erledigt" },
      { ref: "offen", title: "Offen" },
      { ref: "naechste", title: "Nächste Woche" },
    ],
  },
  {
    id: "learning",
    name: "Learning",
    area: "Learnings",
    description: "A lesson learned by an agent or a person: symptom, cause, rule, evidence and where it applies. Knowledge, not a rule.",
    guidance: [
      "Suchen vor anlegen: bloommd_search im Bereich Learnings (Filter tag für die Rolle, scope für die Komponente, status; ohne includeStale kommen abgelaufene, veraltete und verworfene nicht); gibt es das Learning schon, ergänze Beleg oder Gilt für per bloommd_update_map, statt ein Duplikat anzulegen.",
      "Ein Learning pro Map; der Titel nennt das Symptom oder die Regel in einem kurzen Satz.",
      "Symptom: was beobachtet wurde (Fehlermeldung als Auszug, nicht als Rohlog). Ursache: warum es passierte. Regel: was künftig zu tun ist, als konkrete Handlung.",
      "Beleg: Ticket, PR oder CI-Lauf als Link; nur Auszug und Link, keine Rohlogs. Ein zweiter Beleg oder eine Bestätigung durch einen Menschen hebt den Status auf bestätigt.",
      "Gilt für: Brand, Rolle und Komponente, für die das Learning gilt. Rolle zusätzlich als Tag (architect, coder, tester, chief).",
      "Aufgaben ist optional: nur füllen, wenn aus dem Learning Folgearbeit entsteht; sonst leer lassen.",
      "Übergib scope (z. B. 'BloomMD, coder') und source (Ticket oder Lauf) beim Anlegen; Status, Typ und stale_after setzt die Vorlage, status und stale_after lassen sich beim Anlegen überschreiben.",
      "Später per bloommd_update_map nur die Felder ändern, die sich ändern: status (bestätigt, veraltet, ersetzt, verworfen; unbestätigt für eine abgeleitete Aussage ohne Beleg), stale_after verlängern, verified (by, at) anhängen, replaced_by nur mit status ersetzt. Abgelaufene Learnings listet bloommd_stale.",
      "Keine Secrets, keine Personendaten, keine Rohlogs.",
      "Learnings sind Wissen, keine Regeln: Änderungen am Verhalten der Agenten (Regeln, Rollen, Hooks) laufen als Pull Request mit Review, nie nur als Learning.",
    ],
    skeleton: [
      { ref: "symptom", title: "Symptom" },
      { ref: "ursache", title: "Ursache" },
      { ref: "regel", title: "Regel" },
      { ref: "beleg", title: "Beleg" },
      { ref: "gilt-fuer", title: "Gilt für" },
      { ref: "aufgaben", title: "Aufgaben" },
    ],
    frontmatter: { type: "learning", status: "neu", staleAfterDays: LEARNING_STALE_AFTER_DAYS },
  },
  {
    id: "entscheidung",
    name: "Entscheidung",
    area: TEAM_AREA_ROOT,
    description: "Team decision: context, options, the decision with its reasons and consequences. Team template (Team/<team>), review after 365 days.",
    guidance: [
      "Eine Entscheidung pro Map; der Titel nennt sie als kurzen Satz.",
      "Kontext: Anlass und Randbedingungen. Optionen: jede Alternative als Unterknoten mit Vor- und Nachteilen. Entscheidung: gewählte Option; Zustand proposed, accepted oder rejected.",
      "Begründung und Folgen knapp; Beleg als Link (Ticket, Pull Request, Protokoll).",
      ...COMMON_GUIDANCE,
    ],
    skeleton: [
      { ref: "kontext", title: "Kontext" },
      { ref: "optionen", title: "Optionen" },
      { ref: "entscheidung", title: "Entscheidung", kind: "decision", decision: "proposed" },
      { ref: "begruendung", title: "Begründung" },
      { ref: "folgen", title: "Folgen" },
      { ref: "beleg", title: "Beleg" },
    ],
    frontmatter: { type: "entscheidung", staleAfterDays: 365 },
  },
  {
    id: "runbook",
    name: "Runbook",
    area: TEAM_AREA_ROOT,
    description: "Team runbook: purpose, prerequisites, steps, check and fallback. Team template (Team/<team>), review after 180 days.",
    guidance: [
      "Ein Ablauf pro Map; der Titel nennt, was erreicht wird.",
      "Schritte als nummerierte, einzeln ausführbare Handlungen; jeder Schritt sagt, woran man den Erfolg erkennt.",
      "Prüfung: wie festgestellt wird, dass es geklappt hat. Rückfall: was bei Misserfolg zu tun ist.",
      "Keine Secrets und keine Zugangsdaten; nur sagen, wo sie liegen.",
      ...COMMON_GUIDANCE,
    ],
    skeleton: [
      { ref: "zweck", title: "Zweck" },
      { ref: "voraussetzungen", title: "Voraussetzungen" },
      { ref: "schritte", title: "Schritte" },
      { ref: "pruefung", title: "Prüfung" },
      { ref: "rueckfall", title: "Rückfall" },
      { ref: "zustaendig", title: "Zuständig" },
    ],
    frontmatter: { type: "runbook", staleAfterDays: 180 },
  },
  {
    id: "protokoll",
    name: "Protokoll",
    area: TEAM_AREA_ROOT,
    description: "Team minutes: occasion, participants, topics, decisions, tasks, open questions. Team template (Team/<team>), review after 365 days.",
    guidance: [
      "Anlass mit Datum; Teilnehmende als Liste.",
      "Jedes Thema ein Knoten unter Themen; Entscheidungen mit Zustand unter Entscheidungen; jede Vereinbarung als Aufgabe mit Zuständigem und Frist, wenn genannt.",
      ...COMMON_GUIDANCE,
    ],
    skeleton: [
      { ref: "anlass", title: "Anlass" },
      { ref: "teilnehmende", title: "Teilnehmende" },
      { ref: "themen", title: "Themen" },
      { ref: "entscheidungen", title: "Entscheidungen" },
      { ref: "aufgaben", title: "Aufgaben" },
      { ref: "fragen", title: "Offene Fragen" },
    ],
    frontmatter: { type: "protokoll", staleAfterDays: 365 },
  },
];

export function knowledgeTemplate(id: string): KnowledgeTemplate | null {
  return KNOWLEDGE_TEMPLATES.find((template) => template.id === id) ?? null;
}

/** Day `days` after `date` (both `YYYY-MM-DD`, UTC). */
export function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

/** The frontmatter fields a template adds to a new map; empty for templates without `frontmatter`. */
export function templateFrontmatter(template: KnowledgeTemplate | null, options: { date: string; scope?: string }): Record<string, string> {
  const spec = template?.frontmatter;
  if (!spec) return {};
  const scope = options.scope?.replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  return {
    type: spec.type,
    ...(spec.status ? { status: spec.status } : {}),
    ...(scope ? { scope } : {}),
    ...(spec.staleAfterDays !== undefined ? { stale_after: addDays(options.date, spec.staleAfterDays) } : {}),
  };
}

// --- Team-Bereiche (Ticket #596) -------------------------------------------------------------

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
const TEAM_NAME_MAX = 64;

/** A team name: only `a-z`, `0-9` and `-` (no `/`, no `..`, no spaces), at most 64 characters. */
export function isTeamName(value: string): boolean {
  return value.length > 0 && value.length <= TEAM_NAME_MAX && /^[a-z0-9-]+$/.test(value);
}

export function isTeamTemplateId(value: unknown): value is TeamTemplateId {
  return typeof value === "string" && (TEAM_TEMPLATE_IDS as readonly string[]).includes(value);
}

/** Default `review_by` period of a team template in days: entscheidung 365, runbook 180, learning 90, protokoll 365. */
export function teamTemplateDays(id: TeamTemplateId): number {
  return knowledgeTemplate(id)?.frontmatter?.staleAfterDays ?? LEARNING_STALE_AFTER_DAYS;
}

/**
 * The overrides of an overview (`review_by_tage: {runbook: 120}` in its frontmatter): only known
 * template ids with a whole number of days from 1 to 3650; everything else is ignored.
 */
export function readTeamReviewDays(markdown: string): Partial<Record<TeamTemplateId, number>> {
  let value: unknown;
  try {
    value = parseFrontmatter(markdown).data.review_by_tage;
  } catch {
    return {};
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Partial<Record<TeamTemplateId, number>> = {};
  for (const [key, days] of Object.entries(value as Record<string, unknown>)) {
    if (isTeamTemplateId(key) && typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= 3650) result[key] = days;
  }
  return result;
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

/** Short prompts per skeleton node, written into the template maps of a team area (not into maps made from a template). */
export const TEAM_TEMPLATE_HINTS: Record<TeamTemplateId, Record<string, string>> = {
  entscheidung: {
    kontext: "Anlass und Randbedingungen in wenigen Sätzen.",
    optionen: "Jede Alternative als Unterknoten, mit Vor- und Nachteilen.",
    entscheidung: "Die gewählte Option als ein Satz; Zustand setzen (proposed, accepted, rejected).",
    begruendung: "Warum diese Option und nicht die anderen.",
    folgen: "Was sich ändert; Folgearbeit als Aufgabe.",
    beleg: "Link auf Ticket, Pull Request oder Protokoll.",
  },
  runbook: {
    zweck: "Was dieser Ablauf erreicht und wann man ihn braucht.",
    voraussetzungen: "Zugänge (nur wo sie liegen, nie die Werte), Werkzeuge, Rechte.",
    schritte: "Nummerierte Einzelschritte; je Schritt: woran man den Erfolg erkennt.",
    pruefung: "Wie festgestellt wird, dass es geklappt hat.",
    rueckfall: "Was bei Misserfolg zu tun ist.",
    zustaendig: "Wer bei Problemen hilft (Rolle oder Name).",
  },
  learning: {
    symptom: "Was beobachtet wurde (Fehlermeldung als Auszug, kein Rohlog).",
    ursache: "Warum es passierte.",
    regel: "Was künftig zu tun ist, als konkrete Handlung.",
    beleg: "Ticket, Pull Request oder CI-Lauf als Link.",
    "gilt-fuer": "Brand, Rolle und Komponente, für die das Learning gilt.",
    aufgaben: "Nur füllen, wenn Folgearbeit entsteht.",
  },
  protokoll: {
    anlass: "Datum, Anlass, Ort oder Kanal.",
    teilnehmende: "Wer war dabei.",
    themen: "Jedes Thema ein Unterknoten mit den Kernpunkten.",
    entscheidungen: "Was beschlossen wurde, mit Zustand (accepted, proposed, rejected).",
    aufgaben: "Jede Vereinbarung als Aufgabe mit Zuständigem und Frist, wenn genannt.",
    fragen: "Was offen blieb.",
  },
};
