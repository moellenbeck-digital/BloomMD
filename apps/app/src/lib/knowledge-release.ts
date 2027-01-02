import { cloudAreaOf, vaultAreaPath } from "@bloommd/core/agent-ledger";
import { isKnowledgeMap, KnowledgeInputError, readKnowledgeFrontmatter } from "@bloommd/core/knowledge";
import {
  applyKnowledgeRelease,
  decideKnowledgeRelease,
  effectiveKnowledgeRelease,
  readKnowledgeRelease,
  type KnowledgeReleaseRefusal,
  type KnowledgeReleaseState,
} from "@bloommd/core/knowledge-release";
import { KnowledgeReviewersError, resolveKnowledgeReviewers } from "@bloommd/core/knowledge-reviewers";
import { parseWikiPage } from "@bloommd/core/wiki";
import type { ApiRequestIdentity } from "./auth";

/**
 * The release of knowledge maps by a person in the app (#636). The rules are the ones of the agents (`decideKnowledgeRelease`):
 * only reviewers of the area (`reviewers` in its `index.md`), never the author of the map, and without a list every person may.
 * Agents never release through this route; they use the CLI or the MCP tool with their own token and rights.
 */

export type ReleaseAction = "freigeben" | "ablehnen" | "beantragen";

export interface ReleaseHuman {
  /** What the person is called in a reviewer list: display name and e-mail. */
  names: string[];
  /** Written to `freigegeben_von`. */
  display: string;
}

/** Only people release: a session, or the single user of a deployment without sign-in. Tokens and the instance key are machines. */
export function releaseHuman(identity: ApiRequestIdentity): ReleaseHuman | null {
  if (identity.authKind === "session") {
    const display = (identity.name?.trim() || identity.email?.trim() || "").replace(/\s+/g, " ").slice(0, 120);
    if (!display) return null;
    return { names: [...new Set([identity.name?.trim(), identity.email?.trim()].filter((name): name is string => Boolean(name)))], display };
  }
  if (identity.authKind === "anonymous") return { names: ["Lokal"], display: "Lokal" };
  return null;
}

/** The area of a stored map: cloud file names carry it in the name, a folder path (filesystem mode) in the path. */
export function releaseAreaOf(filename: string): string {
  return filename.includes("/") ? vaultAreaPath(filename) : cloudAreaOf(filename);
}

function inside(area: string, wanted: string): boolean {
  if (!wanted) return true;
  const a = area.split("/").map((segment) => segment.trim().toLowerCase()).filter(Boolean);
  const w = wanted.split("/").map((segment) => segment.trim().toLowerCase()).filter(Boolean);
  return w.length <= a.length && w.every((segment, index) => segment === a[index]);
}

export interface ReleaseFiles {
  list(): Promise<Array<{ filename: string }>>;
  /** The map as Markdown in the form the agents see (with heading ids), or null when it cannot be read. */
  read(filename: string): Promise<string | null>;
}

export interface ReleaseQueueEntry {
  filename: string;
  title: string;
  area: string;
  autor: string | null;
  darfFreigeben: boolean;
  grund?: KnowledgeReleaseRefusal;
}

async function reviewersOf(files: ReleaseFiles, list: Array<{ filename: string }>, area: string): Promise<string[] | null> {
  const maps = list.map((entry) => ({ path: entry.filename, area: releaseAreaOf(entry.filename) }));
  return (await resolveKnowledgeReviewers(area, maps, (path) => files.read(path))).reviewers;
}

/** Maps in `area` and below that wait for their release, by file name, each with whether this person may release it. */
export async function releaseQueue(files: ReleaseFiles, area: string, human: ReleaseHuman): Promise<{ area: string; reviewer: string; total: number; maps: ReleaseQueueEntry[] }> {
  const wanted = area.split("/").map((segment) => segment.trim()).filter(Boolean).join("/");
  const list = await files.list();
  const maps: ReleaseQueueEntry[] = [];
  const reviewerCache = new Map<string, string[] | null>();
  for (const entry of list) {
    const mapArea = releaseAreaOf(entry.filename);
    if (!inside(mapArea, wanted)) continue;
    const markdown = await files.read(entry.filename);
    if (markdown === null || !isKnowledgeMap(markdown) || effectiveKnowledgeRelease(markdown) !== "zur-freigabe") continue;
    if (!reviewerCache.has(mapArea)) {
      try {
        reviewerCache.set(mapArea, await reviewersOf(files, list, mapArea));
      } catch (error) {
        if (!(error instanceof KnowledgeReviewersError)) throw error;
        // An invalid list switches nobody on: nobody may release until it is fixed.
        reviewerCache.set(mapArea, []);
      }
    }
    const autor = readKnowledgeRelease(markdown).autor ?? null;
    const decision = decideKnowledgeRelease({ actor: { kind: "human", names: human.names }, reviewers: reviewerCache.get(mapArea) ?? null, author: autor });
    maps.push({
      filename: entry.filename,
      title: readKnowledgeFrontmatter(markdown).title ?? entry.filename.replace(/\.md$/i, ""),
      area: mapArea,
      autor,
      darfFreigeben: decision.ok,
      ...(decision.ok ? {} : { grund: decision.code }),
    });
  }
  maps.sort((a, b) => a.filename.localeCompare(b.filename));
  return { area: wanted, reviewer: human.display, total: maps.length, maps };
}

export interface ReleaseStatus {
  filename: string;
  /** The map has knowledge fields (`isKnowledgeMap`). */
  wissens: boolean;
  /**
   * A card that agents can load: a knowledge map, or a plain map in a Team area (agent context reads `Team/<name>`). Only for a card the
   * map offers the release; the plain notes of a workspace do not.
   */
  karte: boolean;
  freigabe: KnowledgeReleaseState;
  /** The newest `verified` entry matches the text as it stands (what agent context asks for). */
  verifiziert: boolean;
  /** This person may release the map now (`decideKnowledgeRelease`), the same answer as in the list. */
  darfFreigeben: boolean;
  grund?: KnowledgeReleaseRefusal;
}

/** The release state of one map for the person who has it open; null when the map cannot be read. `/freigabe` asks the same rule per map. */
export async function releaseStatus(files: ReleaseFiles, filename: string, human: ReleaseHuman): Promise<ReleaseStatus | null> {
  const markdown = await files.read(filename);
  if (markdown === null) return null;
  const wissens = isKnowledgeMap(markdown);
  const freigabe = effectiveKnowledgeRelease(markdown);
  let verifiziert = false;
  try {
    verifiziert = parseWikiPage(filename, markdown).trustTier === "verified";
  } catch {
    verifiziert = false;
  }
  const area = releaseAreaOf(filename);
  const karte = wissens || area.split("/")[0]?.trim().toLowerCase() === "team";
  const base = { filename, wissens, karte, freigabe, verifiziert };
  if (!karte) return { ...base, darfFreigeben: false };
  let reviewers: string[] | null;
  try {
    reviewers = await reviewersOf(files, await files.list(), area);
  } catch (error) {
    // An invalid list switches nobody on.
    if (!(error instanceof KnowledgeReviewersError)) throw error;
    return { ...base, darfFreigeben: false, grund: "kein_pruefer" };
  }
  const decision = decideKnowledgeRelease({ actor: { kind: "human", names: human.names }, reviewers, author: readKnowledgeRelease(markdown).autor ?? null });
  return { ...base, darfFreigeben: decision.ok, ...(decision.ok ? {} : { grund: decision.code }) };
}

export type ReleaseDecision =
  | { ok: true; markdown: string; freigabe: KnowledgeReleaseState; unchanged?: true }
  | { ok: false; status: number; code: KnowledgeReleaseRefusal | "nicht_gefunden" | "ungueltige_liste" | "frontmatter_ungueltig"; message: string };

/**
 * The new Markdown of a map after a person released, rejected or requested it, or the refusal. `current` is the map as the agents
 * see it. Nothing is written here.
 */
export async function decideHumanRelease(files: ReleaseFiles, filename: string, action: ReleaseAction, human: ReleaseHuman, today: string): Promise<ReleaseDecision> {
  const current = await files.read(filename);
  if (current === null) return { ok: false, status: 404, code: "nicht_gefunden", message: "Map not found." };
  // A release by a person also makes a map without knowledge frontmatter a knowledge map (`status`, `verified`), so only the other actions need one.
  if (action !== "freigeben" && !isKnowledgeMap(current)) return { ok: false, status: 400, code: "keine_wissens_map", message: "Die Map ist keine Wissens-Map." };
  if (action === "beantragen") {
    const state = effectiveKnowledgeRelease(current);
    if (state === "zur-freigabe" || state === "freigegeben") return { ok: true, markdown: current, freigabe: state, unchanged: true };
    return { ok: true, markdown: applyKnowledgeRelease(current, { kind: "beantragen" }), freigabe: "zur-freigabe" };
  }
  let reviewers: string[] | null;
  try {
    reviewers = await reviewersOf(files, await files.list(), releaseAreaOf(filename));
  } catch (error) {
    if (error instanceof KnowledgeReviewersError) return { ok: false, status: 409, code: "ungueltige_liste", message: error.message };
    throw error;
  }
  const decision = decideKnowledgeRelease({ actor: { kind: "human", names: human.names }, reviewers, author: readKnowledgeRelease(current).autor ?? null });
  if (!decision.ok) return { ok: false, status: 403, code: decision.code, message: decision.message };
  if (action === "ablehnen") return { ok: true, markdown: applyKnowledgeRelease(current, { kind: "ablehnen" }), freigabe: "abgelehnt" };
  // Besides `freigabe` a person's release signs the card off (`verified` with the hash of the text), which is what agent context asks for.
  try {
    return { ok: true, markdown: applyKnowledgeRelease(current, { kind: "freigeben", by: human.display, at: today, verify: true }), freigabe: "freigegeben" };
  } catch (error) {
    if (error instanceof KnowledgeInputError) return { ok: false, status: 409, code: "frontmatter_ungueltig", message: error.message };
    throw error;
  }
}
