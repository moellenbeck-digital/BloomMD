import { accessFor, type VaultAccess } from "./agent-ledger";
import { readBoundaryFromRights, type ReadBoundary } from "./read-boundary";
import { normalizeWikiPath, restrictWikiBundle, wikiPageArea, type WikiRights } from "./wiki-boundary";
import { readLiveWikiSources, wikiSourceCheckOf, type WikiSourceCache } from "./wiki-sources";
import {
  applyWikiProposal,
  assertSafeMarkdownPath,
  approveWikiProposal,
  checkWikiReviewer,
  createWikiProposal,
  getWikiStatus,
  isWikiPageExpired,
  readWikiBundleFor,
  readWikiBundleLenient,
  wikiApplyLogFields,
  type WikiChange,
  type WikiProposal,
  type WikiSourceHashes,
  WikiApplyError,
  WikiProposalError,
  WikiReviewerError,
} from "./wiki";

/** Said whenever an approval was not checked against a `reviewers` list. */
export const REVIEWER_UNCHECKED_NOTE = "The reviewer name was not checked: index.md has no `reviewers` list.";

export const WIKI_AGENT_TOOLS = [
  {
    name: "knowledge_wiki_status",
    description: "Return deterministic page, source, drift, and lint status for the configured Wiki bundle. When the server was started with a source folder, source hashes are computed live from it.",
    inputSchema: { type: "object", properties: { sourceHashes: { type: "object", additionalProperties: { type: "string" } } } },
  },
  {
    name: "knowledge_wiki_get_page",
    description: "Read one Wiki page as Markdown with frontmatter and source provenance.",
    inputSchema: { type: "object", required: ["path"], properties: { path: { type: "string" } } },
  },
  {
    name: "knowledge_wiki_propose",
    description: "Create a reviewable Wiki proposal. This does not modify the bundle. Every changed or new page must cite at least one source in its own content: `sources:` in the frontmatter or, for learnings, `source:`. Without one the proposal is refused with the page path. `sourceIds` per change are optional; if given, each id must match an `id` or `resource` of a source on that page, otherwise it is an error.",
    inputSchema: { type: "object", required: ["changes"], properties: { changes: { type: "array" } } },
  },
  {
    name: "knowledge_wiki_approve",
    description: "Approve a previously created proposal for a named reviewer. If index.md lists `reviewers`, the name must be on that list; otherwise it is not checked (reviewerChecked: false). This does not modify pages.",
    inputSchema: { type: "object", required: ["proposal", "reviewer"], properties: { proposal: { type: "object" }, reviewer: { type: "string" } } },
  },
  {
    name: "knowledge_wiki_apply",
    description: "Apply an already approved proposal after deterministic hash validation. The same source rule as for propose applies again: every page needs a source (`sources:` or, for learnings, `source:`) and every `sourceIds` entry must match one; otherwise nothing is written.",
    inputSchema: { type: "object", required: ["proposal"], properties: { proposal: { type: "object" } } },
  },
] as const;

export interface WikiAgentCallResult {
  value: unknown;
  isError?: boolean;
}

function objectArgument(args: Record<string, unknown> | undefined, key: string): Record<string, unknown> {
  const value = args?.[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Argument ${key} must be an object.`);
  return value as Record<string, unknown>;
}

/**
 * Set by the person starting the server, never by a tool argument: the folder an agent may cause
 * to be read must not be something the agent can choose.
 */
export interface WikiAgentOptions {
  /** Source folder for live hashes in `knowledge_wiki_status`. */
  sourcesDir?: string;
  /** Previous scan of that folder, kept between calls so unchanged files are not hashed again. */
  sourceCache?: WikiSourceCache;
  /** Rights of the asking agent. Without it the caller is a person and sees the whole bundle. */
  rights?: WikiAgentRights;
}

export type WikiAgentRights = WikiRights;

const ACCESS_RANK: Record<VaultAccess, number> = { kein: 0, read: 1, propose: 2, write: 3 };

/** Every path needs at least the given right in its area. The message names no page content, only what was asked for. */
function assertWikiRight(rights: WikiAgentRights, paths: unknown[], needed: "propose" | "write"): void {
  for (const path of paths) {
    if (typeof path !== "string") throw new Error("Wiki change needs a path.");
    const area = wikiPageArea(assertSafeMarkdownPath(path));
    if (ACCESS_RANK[accessFor(rights, area)] < ACCESS_RANK[needed]) throw new Error(`No right to ${needed} at ${path}.`);
  }
}

/**
 * Page paths of a proposal. With rights, a proposal needs at least one page: an empty list would satisfy the right
 * check trivially, and the caller could then probe the reviewer list of `index.md` without any right.
 */
function proposalPagePaths(proposal: WikiProposal): string[] {
  const changes = proposal.changes;
  if (!Array.isArray(changes) || changes.length === 0) throw new Error("A Wiki proposal needs at least one page.");
  return changes.map((change) => change?.path);
}

/**
 * Reviewer check for an actor with rights. `index.md` may be hidden from the actor, so every failure
 * (name not listed, damaged frontmatter, read error) becomes the same general message: no list, no excerpt, no path.
 */
async function checkWikiReviewerForActor(rootDir: string, reviewer: string): Promise<boolean> {
  try {
    return await checkWikiReviewer(rootDir, reviewer);
  } catch {
    throw new WikiReviewerError(`Reviewer "${reviewer}" is not permitted to approve.`);
  }
}

/**
 * Maps an error from `applyWikiProposal` to a fixed message for an actor with rights. Only reviewer errors become the
 * general reviewer message; every other class gets its own neutral message (no path, no system text, no list, no excerpt).
 * The operator log gets the class, `partial` and `cause.code`, never the message of the error.
 */
function wikiApplyErrorForActor(error: unknown, reviewer: string): Error {
  console.error(`[BloomMD] Wiki apply failed for an actor with rights: ${error instanceof Error ? error.name : "unknown error"} ${wikiApplyLogFields(error)}`);
  if (error instanceof WikiReviewerError) return new WikiReviewerError(`Reviewer "${reviewer}" is not permitted to approve.`);
  if (error instanceof WikiProposalError) return new Error(error.kind === "stale" ? "Source changed since proposal creation." : "Proposal is not valid for apply.");
  if (error instanceof WikiApplyError) {
    return new Error(error.partial
      ? "Apply failed; the wiki may be partially updated. Check the wiki state before retrying."
      : "Apply failed before any page was written; the wiki was not changed.");
  }
  return new Error("Apply failed. The proposal could not be applied.");
}

export async function callWikiAgentTool(rootDir: string, name: string, args: Record<string, unknown> = {}, options: WikiAgentOptions = {}): Promise<WikiAgentCallResult> {
  const rights = options.rights;
  const boundary: ReadBoundary | undefined = rights ? readBoundaryFromRights(rights.actor, rights, wikiPageArea) : undefined;
  const boundaryOptions = boundary ? { readBoundary: boundary } : {};

  if (name === "knowledge_wiki_status") {
    if (options.sourcesDir) {
      // Live mode: hashes an agent passes in would only be able to hide drift, so they are ignored.
      // Only sources cited by readable pages are scanned, so a hidden page cannot show up through its source.
      const live = await readLiveWikiSources(options.sourcesDir, (await readWikiBundleFor(rootDir, boundary)).pages, options.sourceCache ?? null);
      return { value: { ...(await getWikiStatus(rootDir, live.sourceHashes, wikiSourceCheckOf(live), boundaryOptions)), sourceVerification: "live" } };
    }
    return { value: await getWikiStatus(rootDir, (args.sourceHashes ?? {}) as WikiSourceHashes, {}, boundaryOptions) };
  }

  if (name === "knowledge_wiki_get_page") {
    const path = typeof args.path === "string" ? args.path : "";
    // A page outside the rights answers exactly like a page that does not exist.
    const wanted = normalizeWikiPath(path);
    // Lenient (only here): a broken neighbour must not take this page away. The rights filter the list of broken files
    // too, so nothing outside them is named.
    const read = await readWikiBundleLenient(rootDir);
    const bundle = boundary ? restrictWikiBundle(read, boundary).bundle : read;
    const page = bundle.pages.find((entry) => entry.path === wanted);
    if (!page) {
      // The page itself, or a folder above it that cannot be listed.
      const broken = (boundary?.canRead(wanted) ?? true)
        ? bundle.unreadable.find((entry) => entry.path === wanted || (entry.path.endsWith("/(folder)") && wanted.startsWith(entry.path.slice(0, -"(folder)".length))))
        : undefined;
      if (broken) throw new Error(`Wiki page not readable: ${wanted}. ${broken.message}`);
      throw new Error(`Wiki page not found: ${path}`);
    }
    return {
      value: {
        path: page.path,
        title: page.title,
        frontmatter: page.frontmatter,
        content: page.content,
        sources: page.sources,
        // OKF trust signals, so an agent can decide how far to rely on this page.
        type: page.type,
        description: page.description,
        status: page.status,
        ...(page.supersededBy ? { supersededBy: page.supersededBy } : {}),
        generated: page.generated,
        verified: page.verified,
        staleAfter: page.staleAfter,
        expired: isWikiPageExpired(page),
        trustTier: page.trustTier,
      },
    };
  }

  if (name === "knowledge_wiki_propose") {
    const changes = args.changes;
    if (!Array.isArray(changes)) throw new Error("Argument changes must be an array.");
    if (rights) assertWikiRight(rights, (changes as WikiChange[]).map((change) => change?.path), "propose");
    return { value: await createWikiProposal(rootDir, changes as WikiChange[]) };
  }

  if (name === "knowledge_wiki_approve") {
    const reviewer = typeof args.reviewer === "string" ? args.reviewer : "";
    const proposal = objectArgument(args, "proposal") as unknown as WikiProposal;
    // Check order for an actor with rights (#981): 1. write right on every page, 2. reviewer name not empty,
    // 3. reviewer list of index.md. Whoever may not write the pages is not asked about reviewers at all, and the
    // answer never depends on whether the actor's own name is on the list.
    if (rights) assertWikiRight(rights, proposalPagePaths(proposal), "write");
    const approved = approveWikiProposal(proposal, reviewer);
    // Against `reviewers` in index.md of the bundle; rejects before anything is returned. apply checks again.
    const reviewerChecked = rights ? await checkWikiReviewerForActor(rootDir, approved.approvedBy!) : await checkWikiReviewer(rootDir, approved.approvedBy!);
    return { value: reviewerChecked ? { ...approved, reviewerChecked } : { ...approved, reviewerChecked, note: REVIEWER_UNCHECKED_NOTE } };
  }

  if (name === "knowledge_wiki_apply") {
    const proposal = objectArgument(args, "proposal") as unknown as WikiProposal;
    if (rights) {
      assertWikiRight(rights, proposalPagePaths(proposal), "write");
      // applyWikiProposal checks the reviewer too, but its message carries the list: ask first, with the general message.
      // Anything but a non-empty string is not a reviewer name and gets the same message (no list, no excerpt, no path).
      const approvedBy = proposal.approvedBy as unknown;
      if (typeof approvedBy !== "string" || !approvedBy) throw new WikiReviewerError(`Reviewer "" is not permitted to approve.`);
      await checkWikiReviewerForActor(rootDir, approvedBy);
      try {
        return { value: { diffs: await applyWikiProposal(rootDir, proposal) } };
      } catch (error) {
        // Whatever applying reports may quote the bundle: an actor gets a fixed message per class of failure, never the text of the error.
        throw wikiApplyErrorForActor(error, approvedBy);
      }
    }
    const diffs = await applyWikiProposal(rootDir, proposal);
    return { value: { diffs } };
  }

  throw new Error(`Unknown Wiki agent tool: ${name}`);
}
