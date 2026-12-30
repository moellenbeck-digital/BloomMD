import { parseFile } from "@bloommd/core/parser";
import { normalizeMarkdownFilename } from "@bloommd/core/paths";
import type { MindMapDocument, MindMapListEntry } from "@bloommd/core/types";
import { agentReadScope, isAgentTokenIdentity } from "./agent-gate";
import type { ApiRequestIdentity } from "./auth";
import type { AgentTokenProposalRecord } from "./db";

/** The label the agent sees on a map that is still a proposal (#1298). */
export const PROPOSED_NOTICE = "nicht freigegeben / not released: waits for the review of the workspace owner";

/**
 * The open proposals of the calling agent token that create a map, newest per file name (#1298). Only the proposals of THIS
 * token (the query is bound to its id and workspace), only in areas it may still read. Another token, also one with
 * the read right in the same area, never gets them. Null for everyone who is no agent token.
 */
export async function ownMapProposals(identity: ApiRequestIdentity, workspaceId: string | undefined): Promise<AgentTokenProposalRecord[] | null> {
  if (!isAgentTokenIdentity(identity) || !workspaceId) return null;
  const { listOwnPendingAgentProposals } = await import("./db");
  const [proposals, mayRead] = await Promise.all([
    listOwnPendingAgentProposals({ tokenId: identity.tokenId, workspaceId }),
    agentReadScope(identity, workspaceId),
  ]);
  const seen = new Set<string>();
  const result: AgentTokenProposalRecord[] = [];
  for (const proposal of proposals) {
    const key = proposal.filename.toLowerCase();
    // A proposal for a map that exists changes it only after the review: it is no map of its own. Only the newest proposal for a name counts.
    if (seen.has(key) || proposal.baseVersion !== null || (mayRead && !mayRead(proposal.filename))) continue;
    seen.add(key);
    result.push(proposal);
  }
  return result;
}

/** A proposal as a read-only document: the proposed Markdown, marked as not released. */
export function proposedDocument(proposal: AgentTokenProposalRecord): MindMapDocument {
  const doc = parseFile(proposal.filename, proposal.proposedMarkdown);
  return { ...doc, storage: { mode: "database", documentId: proposal.id, workspaceId: proposal.workspaceId, version: 0, permission: "read", proposed: true, proposalId: proposal.id } };
}

interface ReadableStore {
  list(onIssue?: (path: string, error: unknown) => void): Promise<MindMapListEntry[]>;
  read(filename: string): Promise<MindMapDocument>;
  readMany?(filenames: readonly string[]): Promise<Array<MindMapDocument | null>>;
}

/**
 * The view of an agent token on its workspace for the read paths (list, read, search): the released maps plus its own
 * open proposals, each marked `proposed` (#1298). A released map always wins over a proposal of the same name. The
 * result is for reading only: routes that change something take the plain storage, so a proposal is never the base of a write.
 */
export async function withOwnProposals<T extends ReadableStore>(store: T, identity: ApiRequestIdentity, workspaceId: string | undefined): Promise<T> {
  if (!isAgentTokenIdentity(identity) || !workspaceId) return store;
  let loaded: Promise<AgentTokenProposalRecord[]> | null = null;
  const proposals = () => (loaded ??= ownMapProposals(identity, workspaceId).then((list) => list ?? []));
  return {
    ...store,
    async list(onIssue) {
      const released = await store.list(onIssue);
      const taken = new Set(released.map((entry) => entry.filename.toLowerCase()));
      const extra: MindMapListEntry[] = [];
      for (const proposal of await proposals()) {
        if (taken.has(proposal.filename.toLowerCase())) continue;
        try {
          extra.push({ filename: proposal.filename, frontmatter: parseFile(proposal.filename, proposal.proposedMarkdown).frontmatter, proposed: true, proposalId: proposal.id });
        } catch {
          // A proposal that does not parse is not listed; the owner sees it in the review.
        }
      }
      return [...released, ...extra];
    },
    // The bundled read of the search (#1364) sees the same proposals as the single read: only where the released map is `null`.
    ...(store.readMany ? { async readMany(filenames: readonly string[]) {
      const documents = await store.readMany!(filenames);
      if (!documents.some((doc) => doc === null)) return documents;
      // A failing proposal lookup must not take the released maps of the bundled read down with it.
      const own = await proposals().catch((): AgentTokenProposalRecord[] => []);
      const byName = new Map(own.map((proposal) => [proposal.filename.toLowerCase(), proposal]));
      return documents.map((doc, index) => {
        if (doc) return doc;
        let wanted: string;
        try {
          wanted = normalizeMarkdownFilename(filenames[index]!).toLowerCase();
        } catch {
          return null;
        }
        const match = byName.get(wanted);
        if (!match) return null;
        try {
          return proposedDocument(match);
        } catch {
          return null;
        }
      });
    } } : {}),
    async read(filename) {
      try {
        return await store.read(filename);
      } catch (error) {
        const wanted = normalizeMarkdownFilename(filename).toLowerCase();
        const match = (await proposals()).find((proposal) => proposal.filename.toLowerCase() === wanted);
        if (!match) throw error;
        try {
          return proposedDocument(match);
        } catch {
          throw error;
        }
      }
    },
  } as T;
}
