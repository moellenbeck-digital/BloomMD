import { readLiveWikiSources, wikiSourceCheckOf, type WikiSourceCache } from "./wiki-sources";
import {
  applyWikiProposal,
  approveWikiProposal,
  checkWikiReviewer,
  createWikiProposal,
  getWikiStatus,
  isWikiPageExpired,
  readWikiBundle,
  type WikiChange,
  type WikiProposal,
  type WikiSourceHashes,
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
}

export async function callWikiAgentTool(rootDir: string, name: string, args: Record<string, unknown> = {}, options: WikiAgentOptions = {}): Promise<WikiAgentCallResult> {
  if (name === "knowledge_wiki_status") {
    if (options.sourcesDir) {
      // Live mode: hashes an agent passes in would only be able to hide drift, so they are ignored.
      const live = await readLiveWikiSources(options.sourcesDir, (await readWikiBundle(rootDir)).pages, options.sourceCache ?? null);
      return { value: { ...(await getWikiStatus(rootDir, live.sourceHashes, wikiSourceCheckOf(live))), sourceVerification: "live" } };
    }
    return { value: await getWikiStatus(rootDir, (args.sourceHashes ?? {}) as WikiSourceHashes) };
  }

  if (name === "knowledge_wiki_get_page") {
    const path = typeof args.path === "string" ? args.path : "";
    const page = (await readWikiBundle(rootDir)).pages.find((entry) => entry.path === path);
    if (!page) throw new Error(`Wiki page not found: ${path}`);
    return {
      value: {
        path: page.path,
        title: page.title,
        frontmatter: page.frontmatter,
        content: page.content,
        sources: page.sources,
        // OKF v0.2 trust signals, so an agent can decide how far to rely on this page.
        type: page.type,
        description: page.description,
        status: page.status,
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
    return { value: await createWikiProposal(rootDir, changes as WikiChange[]) };
  }

  if (name === "knowledge_wiki_approve") {
    const reviewer = typeof args.reviewer === "string" ? args.reviewer : "";
    const approved = approveWikiProposal(objectArgument(args, "proposal") as unknown as WikiProposal, reviewer);
    // Against `reviewers` in index.md of the bundle; rejects before anything is returned. apply checks again.
    const reviewerChecked = await checkWikiReviewer(rootDir, approved.approvedBy!);
    return { value: reviewerChecked ? { ...approved, reviewerChecked } : { ...approved, reviewerChecked, note: REVIEWER_UNCHECKED_NOTE } };
  }

  if (name === "knowledge_wiki_apply") {
    const diffs = await applyWikiProposal(rootDir, objectArgument(args, "proposal") as unknown as WikiProposal);
    return { value: { diffs } };
  }

  throw new Error(`Unknown Wiki agent tool: ${name}`);
}
