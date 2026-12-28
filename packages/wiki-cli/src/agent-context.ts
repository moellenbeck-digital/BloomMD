/**
 * `bloommd agent context`, MCP `bloommd_agent_context` (#1300): the knowledge an agent starts with, in one call.
 * The start page (`Team/<bereich>/Übersicht.md`) and the cards it links to directly; only what is released counts
 * as an instruction, everything else is a hint without content.
 *
 * This file is the pure part: input, the verdict on one card and the outline text. `KnowledgeService.agentContext`
 * reads the maps, checks the read boundary and puts the answer together. The verdict does not re-implement the
 * trust rules: it asks `parseWikiPage` (status, trust tier), `effectiveKnowledgeRelease` and `readKnowledgeRelease`
 * (#636) and the lifecycle of `@bloommd/core/knowledge`.
 */
import { contentRevision, extractLinks } from "@bloommd/core";
import { isKnowledgeRetired, knowledgeLifecycle, outlineMarkdown, readKnowledgeFrontmatter } from "@bloommd/core/knowledge";
import { effectiveKnowledgeRelease, readKnowledgeRelease, sameKnowledgeName } from "@bloommd/core/knowledge-release";
import { latestWikiVerification, parseWikiPage } from "@bloommd/core/wiki";

/** Default and limits of `--max-zeichen`: the size of all cards in the answer (see `cardSize`). */
export const CONTEXT_MAX_CHARS_DEFAULT = 20_000;
export const CONTEXT_MAX_CHARS_MIN = 500;
export const CONTEXT_MAX_CHARS_MAX = 200_000;

/** Title of the start page: `Team/<bereich>/Übersicht.md` (cloud: `Team › <bereich> – Übersicht.md`). */
export const CONTEXT_START_TITLE = "Übersicht";

/** A refusal with a machine-readable code; the CLI prints `{ ok: false, code, fehler }` and exits 1, MCP returns the same object. */
export class AgentContextError extends Error {
  constructor(readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/** Why a card is only a hint. */
export const CONTEXT_REASONS = [
  "unlesbar",
  "entwurf",
  "veraltet",
  "abgelaufen",
  "generated",
  "outdated",
  "nicht_verifiziert",
  "selbst_verifiziert",
  "vorgeschlagen",
  "abgelehnt",
  "nicht_freigegeben",
  "selbstfreigabe",
] as const;
export type ContextReason = (typeof CONTEXT_REASONS)[number];

export interface ContextInput {
  bereich?: string;
  maxZeichen: number;
}

/** The input of the call, checked the same way for the CLI, the MCP tool and the service. */
export function parseContextInput(input: { bereich?: unknown; maxZeichen?: unknown }): ContextInput {
  let bereich: string | undefined;
  if (input.bereich !== undefined) {
    if (typeof input.bereich !== "string" || !input.bereich.trim() || /[\r\n]/.test(input.bereich)) throw new AgentContextError("ungueltige_eingabe", "--bereich erwartet einen Bereich in einer Zeile, z. B. Team/ops.");
    bereich = input.bereich.trim();
  }
  let maxZeichen = CONTEXT_MAX_CHARS_DEFAULT;
  if (input.maxZeichen !== undefined) {
    const value = typeof input.maxZeichen === "string" && /^\d+$/.test(input.maxZeichen.trim()) ? Number(input.maxZeichen) : input.maxZeichen;
    if (typeof value !== "number" || !Number.isInteger(value) || value < CONTEXT_MAX_CHARS_MIN || value > CONTEXT_MAX_CHARS_MAX) {
      throw new AgentContextError("ungueltige_eingabe", `--max-zeichen erwartet eine ganze Zahl von ${CONTEXT_MAX_CHARS_MIN} bis ${CONTEXT_MAX_CHARS_MAX} (Vorgabe ${CONTEXT_MAX_CHARS_DEFAULT}).`);
    }
    maxZeichen = value;
  }
  return { ...(bereich ? { bereich } : {}), maxZeichen };
}

export interface ContextCard {
  pfad: string;
  titel: string;
  /** The `type` of the front matter (`skill` for a skill card); `karte` when there is none. */
  typ: string;
  version: string;
  /** `contentRevision` of the map text, as the stands use it. */
  hash: string;
  /** The content as outline: one `#` line per heading with its text below. */
  gliederung: string;
}

export type ContextVerdict = { frei: true; typ: string } | { frei: false; grund: ContextReason };

/**
 * Is the map an instruction for `actorNames` (the agent that asks)? Released means all of:
 * `status: stable`, trust tier `verified` (the newest `verified` entry matches the text now), not set by the asking agent itself,
 * `effectiveKnowledgeRelease` is `freigegeben` (#636), not released by its own author or written by the asking agent without
 * a release, and not expired. The first reason that fails is returned.
 */
export function judgeContextCard(markdown: string, options: { actorNames: readonly string[]; day: string; path: string }): ContextVerdict {
  let page;
  try {
    page = parseWikiPage(options.path, markdown);
  } catch {
    return { frei: false, grund: "unlesbar" };
  }
  if (page.status === "draft") return { frei: false, grund: "entwurf" };
  if (page.status === "deprecated") return { frei: false, grund: "veraltet" };
  if (page.trustTier === "generated") return { frei: false, grund: "generated" };
  if (page.trustTier === "outdated") return { frei: false, grund: "outdated" };
  if (page.trustTier !== "verified") return { frei: false, grund: "nicht_verifiziert" };
  // A sign-off the asking agent set itself proves nothing: nobody else looked at the card.
  const signedBy = latestWikiVerification(page.verified)?.by;
  if (signedBy && options.actorNames.some((name) => sameKnowledgeName(name, signedBy))) return { frei: false, grund: "selbst_verifiziert" };
  const release = effectiveKnowledgeRelease(markdown);
  if (release === "zur-freigabe") return { frei: false, grund: "vorgeschlagen" };
  if (release === "abgelehnt") return { frei: false, grund: "abgelehnt" };
  if (release !== "freigegeben") return { frei: false, grund: "nicht_freigegeben" };
  const { freigabe, freigegeben_von: releasedBy, autor } = readKnowledgeRelease(markdown);
  // The author never releases their own map (`selbstfreigabe`, as `decideKnowledgeRelease` refuses it), and a map the asking agent wrote
  // that carries no release at all only counts as released by the old rule (status + sign-off), which the agent could write itself.
  if (autor && releasedBy && sameKnowledgeName(autor, releasedBy)) return { frei: false, grund: "selbstfreigabe" };
  if (autor && freigabe === undefined && options.actorNames.some((name) => sameKnowledgeName(name, autor))) return { frei: false, grund: "selbstfreigabe" };
  const lifecycle = knowledgeLifecycle(readKnowledgeFrontmatter(markdown), options.day);
  if (lifecycle.expired) return { frei: false, grund: "abgelaufen" };
  if (isKnowledgeRetired(lifecycle)) return { frei: false, grund: "veraltet" };
  return { frei: true, typ: page.type?.trim() || "karte" };
}

/** The outline of a map as text: the front matter is not part of it. */
export function outlineText(markdown: string): string {
  const lines: string[] = [];
  for (const node of outlineMarkdown(markdown).nodes) {
    lines.push(`${"#".repeat(Math.min(Math.max(node.level, 1), 6))} ${node.title}`);
    if (node.content) lines.push(node.content);
  }
  return lines.join("\n");
}

/** `markdown` is the stored text (version and hash are its); `shown` is what the outline is made from (links into hidden areas masked). */
export function contextCard(input: { path: string; titel: string; typ: string; version: string; markdown: string; shown?: string }): ContextCard {
  return { pfad: input.path, titel: input.titel, typ: input.typ, version: input.version, hash: contentRevision(input.markdown), gliederung: outlineText(input.shown ?? input.markdown) };
}

/** What stands in the outline instead of a link into an area the caller may not read. */
export const HIDDEN_LINK_TEXT = "[ausgeblendet]";

/**
 * The text with every link into an area the caller may not read replaced by `[ausgeblendet]`: such a link would name the path
 * of a map the caller must not know. A link counts as hidden when one of the paths it could lead to is not readable and none
 * of them is a map the caller can see (`visible`).
 */
export function maskHiddenLinks(markdown: string, fromPath: string, access: { canRead: (path: string) => boolean; visible: ReadonlySet<string> }): string {
  let masked = markdown;
  for (const link of extractLinks(markdown)) {
    const candidates = link.pdf ? [] : linkCandidatePaths(link.target, fromPath);
    if (candidates.some((path) => !access.canRead(path)) && !candidates.some((path) => access.visible.has(path))) masked = masked.split(link.raw).join(HIDDEN_LINK_TEXT);
  }
  return masked;
}

/** What a card counts against `--max-zeichen`: its length as it stands in the JSON answer. */
export function cardSize(card: ContextCard): number {
  return JSON.stringify(card).length;
}

/**
 * The cards in order, as many as fit completely: the first card that does not fit and every one after it
 * are `abgeschnitten` (path and size), so the order of the links decides and no card is ever shown in part.
 */
export function fitCards(cards: readonly ContextCard[], maxZeichen: number): { karten: ContextCard[]; abgeschnitten: Array<{ pfad: string; zeichen: number }>; zeichen: number } {
  const karten: ContextCard[] = [];
  const abgeschnitten: Array<{ pfad: string; zeichen: number }> = [];
  let zeichen = 0;
  for (const card of cards) {
    const size = cardSize(card);
    if (abgeschnitten.length === 0 && zeichen + size <= maxZeichen) {
      karten.push(card);
      zeichen += size;
    } else {
      abgeschnitten.push({ pfad: card.pfad, zeichen: size });
    }
  }
  return { karten, abgeschnitten, zeichen };
}

function normalizeSegments(path: string): string | null {
  const out: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(segment);
  }
  return out.length === 0 ? null : out.join("/");
}

/**
 * Where a link written in the map `fromPath` could lead, as map paths: relative to the map and from the root of the vault
 * (the two ways a link is read). Used only for a link that did not resolve among the maps the caller can see: if one of these
 * paths lies in an area the caller may not read, the link counts as hidden (`ausgeblendet`), never with its path.
 */
export function linkCandidatePaths(target: string, fromPath: string): string[] {
  let text = target.trim();
  try {
    text = decodeURIComponent(text);
  } catch {
    // Not percent-encoded: take it as written.
  }
  if (!text) return [];
  const named = /\.md$/i.test(text) ? text : `${text}.md`;
  const folder = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
  const found = [normalizeSegments(named), folder ? normalizeSegments(`${folder}/${named}`) : null].filter((path): path is string => path !== null);
  return [...new Set(found)];
}
