/**
 * Release state of a knowledge map (W9-8, #636): `freigabe` in the frontmatter says whether a map counts as
 * reliable. Pure rules on Markdown strings, shared by the vault/cloud service (wiki-cli) and the app (apps/app).
 *
 *   entwurf → zur-freigabe → freigegeben (or abgelehnt)
 *
 * - `effectiveKnowledgeRelease` is the one place that decides the state a gate works with, including the rule
 *   for existing maps without `freigabe` (`status: bestätigt` and a valid `verified` entry count as `freigegeben`).
 * - A release is bound to the text: `freigegeben_hash` holds the `hashWikiBody` of the text it was given for, so a
 *   change of the text (not of the frontmatter) cancels it, also when the map was edited outside of the service.
 * - `decideKnowledgeRelease` says who may release or reject: only reviewers (`reviewers` in the `index.md` of the area),
 *   never the author of the map; without a list only people (app session), never agents.
 */
import { applyFrontmatterEdits, isKnowledgeMap } from "./knowledge";
import { parseFrontmatter } from "./frontmatter";
import { hashWikiBody } from "./wiki-verification";

export const KNOWLEDGE_RELEASE_STATES = ["entwurf", "zur-freigabe", "freigegeben", "abgelehnt"] as const;
export type KnowledgeReleaseState = (typeof KNOWLEDGE_RELEASE_STATES)[number];

/** Why a release or rejection was refused (machine readable). */
export const KNOWLEDGE_RELEASE_REFUSALS = ["selbstfreigabe", "kein_pruefer", "nur_menschen", "kein_recht", "keine_wissens_map"] as const;
export type KnowledgeReleaseRefusal = (typeof KNOWLEDGE_RELEASE_REFUSALS)[number];

const RELEASE_STATE_SET = new Set<string>(KNOWLEDGE_RELEASE_STATES);

export interface KnowledgeRelease {
  /** The value as written when it is one of the four states. */
  freigabe?: KnowledgeReleaseState;
  freigegeben_von?: string;
  freigegeben_am?: string;
  /** `hashWikiBody` of the text the release was given for. */
  freigegeben_hash?: string;
  /** The agent that created the map or last changed its text. */
  autor?: string;
}

function text(value: unknown): string | undefined {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function frontmatterData(markdown: string): Record<string, unknown> {
  try {
    return parseFrontmatter(markdown).data;
  } catch {
    return {};
  }
}

/** The release fields as written; broken frontmatter or an unknown `freigabe` value gives no state. */
export function readKnowledgeRelease(markdown: string): KnowledgeRelease {
  const data = frontmatterData(markdown);
  const state = text(data.freigabe)?.toLowerCase();
  const von = text(data.freigegeben_von);
  const am = text(data.freigegeben_am);
  const hash = text(data.freigegeben_hash);
  const autor = text(data.autor);
  return {
    ...(state && RELEASE_STATE_SET.has(state) ? { freigabe: state as KnowledgeReleaseState } : {}),
    ...(von ? { freigegeben_von: von } : {}),
    ...(am ? { freigegeben_am: am } : {}),
    ...(hash ? { freigegeben_hash: hash } : {}),
    ...(autor ? { autor } : {}),
  };
}

function verifiedInstant(at: string): number {
  const time = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T23:59:59.999Z` : at);
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

/**
 * The rule for existing maps: `status: bestätigt` and a valid sign-off. Valid is the newest `verified` entry (latest `at`,
 * among equals the one written last) whose `content_hash` is the hash of the text as it stands now (#532). An entry
 * without a hash cannot show that the text is the reviewed one and does not count.
 */
export function hasValidKnowledgeSignOff(markdown: string): boolean {
  const data = frontmatterData(markdown);
  if (text(data.status)?.toLowerCase() !== "bestätigt") return false;
  const entries = (Array.isArray(data.verified) ? data.verified : data.verified ? [data.verified] : []).flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const at = text(record.at);
    return text(record.by) && at ? [{ at, hash: text(record.content_hash) }] : [];
  });
  let latest: { at: string; hash?: string } | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const entry of entries) {
    const time = verifiedInstant(entry.at);
    if (latest === null || time >= latestTime) {
      latest = entry;
      latestTime = time;
    }
  }
  return latest !== null && latest.hash !== undefined && latest.hash === hashWikiBody(markdown);
}

/**
 * The state a gate works with:
 * - `freigabe` written: that state; a `freigegeben` whose text changed since (hash differs) counts as `zur-freigabe`.
 * - no (or an unknown) `freigabe`: `freigegeben` for `status: bestätigt` with a valid sign-off, else `entwurf`.
 */
export function effectiveKnowledgeRelease(markdown: string): KnowledgeReleaseState {
  const release = readKnowledgeRelease(markdown);
  if (release.freigabe === undefined) return hasValidKnowledgeSignOff(markdown) ? "freigegeben" : "entwurf";
  if (release.freigabe === "freigegeben" && release.freigegeben_hash && release.freigegeben_hash !== hashWikiBody(markdown)) return "zur-freigabe";
  return release.freigabe;
}

const RELEASE_KEYS = ["freigabe", "freigegeben_von", "freigegeben_am", "freigegeben_hash"] as const;

const LINE_BREAKS = new RegExp("[\\r\\n\\u0085\\u2028\\u2029]+", "g");

/** Line breaks become spaces, so a value stays on its one frontmatter line. */
function oneLine(value: string): string {
  return value.replace(LINE_BREAKS, " ").trim();
}

function quote(value: string): string {
  return JSON.stringify(value);
}

function clear(): Array<{ key: string; lines: string[]; removeOnly: true }> {
  return RELEASE_KEYS.slice(1).map((key) => ({ key, lines: [], removeOnly: true as const }));
}

export type KnowledgeReleaseChange =
  | { kind: "beantragen" }
  | { kind: "freigeben"; by: string; at: string }
  | { kind: "ablehnen" };

/** Writes the release fields of `change` into the frontmatter; everything else stays as it is. A release is bound to the text of `markdown`. */
export function applyKnowledgeRelease(markdown: string, change: KnowledgeReleaseChange): string {
  const state = change.kind === "freigeben" ? "freigegeben" : change.kind === "ablehnen" ? "abgelehnt" : "zur-freigabe";
  const edits = [{ key: "freigabe", lines: [`freigabe: ${quote(state)}`] }];
  if (change.kind === "freigeben") {
    edits.push(
      { key: "freigegeben_von", lines: [`freigegeben_von: ${quote(oneLine(change.by))}`] },
      { key: "freigegeben_am", lines: [`freigegeben_am: ${quote(change.at)}`] },
      { key: "freigegeben_hash", lines: [`freigegeben_hash: ${quote(hashWikiBody(markdown))}`] },
    );
    return applyFrontmatterEdits(markdown, edits).markdown;
  }
  return applyFrontmatterEdits(markdown, [...edits, ...clear()]).markdown;
}

/** Sets `autor` (who created the map or last changed its text). */
export function stampKnowledgeAuthor(markdown: string, agent: string): string {
  const name = oneLine(agent);
  if (!name || readKnowledgeRelease(markdown).autor === name) return markdown;
  return applyFrontmatterEdits(markdown, [{ key: "autor", lines: [`autor: ${quote(name)}`] }]).markdown;
}

/**
 * What a write does to the release (#636): a change of the TEXT (`hashWikiBody`) of a map that counted as `freigegeben`
 * sets it back to `zur-freigabe` and removes `freigegeben_von`/`freigegeben_am`; a change of the frontmatter alone does not.
 * Returns `after` unchanged when nothing has to be reset.
 */
export function resetKnowledgeReleaseOnChange(before: string, after: string): string {
  if (hashWikiBody(before) === hashWikiBody(after)) return after;
  if (effectiveKnowledgeRelease(before) !== "freigegeben") return after;
  return applyKnowledgeRelease(after, { kind: "beantragen" });
}

/**
 * The map as an agent's write leaves it: the release reset on a text change, and `autor` set to the writer
 * when the text of a knowledge map is new or changed. `before` is null for a new map.
 */
export function stampKnowledgeWrite(before: string | null, after: string, agent: string): string {
  if (before !== null && hashWikiBody(before) === hashWikiBody(after)) return after;
  const reset = before === null ? after : resetKnowledgeReleaseOnChange(before, after);
  return isKnowledgeMap(reset) ? stampKnowledgeAuthor(reset, agent) : reset;
}

/** A map is submitted by the gate finish unless it is already waiting, released for this text, or rejected for it. */
export function needsKnowledgeSubmission(markdown: string): boolean {
  if (!isKnowledgeMap(markdown)) return false;
  const release = readKnowledgeRelease(markdown);
  if (release.freigabe === "zur-freigabe") return false;
  if (release.freigabe === "freigegeben") return effectiveKnowledgeRelease(markdown) !== "freigegeben";
  return true;
}

export interface KnowledgeReleaseActor {
  kind: "agent" | "human";
  /** Names that identify the actor in the reviewer list (an agent: its name; a person: name, e-mail …). */
  names: string[];
}

function nameKey(value: string): string {
  return value.normalize("NFC").trim().toLowerCase();
}

export function sameKnowledgeName(a: string, b: string): boolean {
  return nameKey(a) === nameKey(b);
}

export type KnowledgeReleaseDecision = { ok: true } | { ok: false; code: KnowledgeReleaseRefusal; message: string };

/**
 * Who may release or reject. `reviewers` is the list that counts for the area of the map (`null`: there is none).
 * 1. The author never releases or rejects their own map (`selbstfreigabe`), even when they are on the list.
 * 2. With a list only the people on it may (`kein_pruefer`).
 * 3. Without a list only people (an app session) may, never an agent (`nur_menschen`).
 */
export function decideKnowledgeRelease(input: { actor: KnowledgeReleaseActor; reviewers: readonly string[] | null; author?: string | null }): KnowledgeReleaseDecision {
  const { actor, reviewers, author } = input;
  if (author && actor.names.some((name) => sameKnowledgeName(name, author))) {
    return { ok: false, code: "selbstfreigabe", message: `„${author}“ hat diese Map geschrieben und darf sie nicht selbst freigeben oder ablehnen.` };
  }
  if (reviewers !== null) {
    if (!actor.names.some((name) => reviewers.some((reviewer) => sameKnowledgeName(reviewer, name)))) {
      return { ok: false, code: "kein_pruefer", message: `„${actor.names[0] ?? "?"}“ steht nicht unter \`reviewers\` im index.md des Bereichs (erlaubt: ${reviewers.join(", ")}).` };
    }
    return { ok: true };
  }
  if (actor.kind === "agent") return { ok: false, code: "nur_menschen", message: "Im Bereich gibt es keine Prüferliste (`reviewers` im index.md): nur Menschen geben frei, kein Agent." };
  return { ok: true };
}
