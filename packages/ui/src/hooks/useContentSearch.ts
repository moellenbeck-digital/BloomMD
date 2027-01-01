import { useEffect, useMemo, useState } from "react";
import { serializeToMarkdown, stripBloomMdComments, type MindMapDocument } from "@bloommd/core/browser";
import { knowledgeMatchesQuery, knowledgeSearchTerms, searchKnowledge } from "@bloommd/core/knowledge";
import type { PlatformAdapter } from "../platform/platform-adapter";

/**
 * Content search of the command palette (#835). The rule is the one of the agent search (`@bloommd/core/knowledge`): every word
 * occurs somewhere in the same map. The maps come through the host's own `list` and `read`, so the server decides what is seen.
 */
export interface ContentHit {
  /** `null`: the map that is already open. */
  filename: string | null;
  mapTitle: string;
  /** Empty when only the frontmatter matched. */
  nodeTitle: string;
  /** Which of the matching nodes with this title, in the order of the text (0 = the first). */
  occurrence: number;
  snippet: string;
}

interface SearchableMap {
  filename: string;
  title: string;
  markdown: string;
}

const PARALLEL_READS = 6;
const HITS_PER_MAP = 3;

/** Node ids and node metadata are stored as comments; they are neither text to find nor to show. */
const searchableText = (document: MindMapDocument) => stripBloomMdComments(serializeToMarkdown(document));

async function loadMaps(files: PlatformAdapter["files"], active: () => boolean): Promise<{ maps: SearchableMap[]; incomplete: boolean }> {
  const entries = await files.list();
  const maps: Array<SearchableMap | undefined> = [];
  let incomplete = false;
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL_READS }, async () => {
    while (active() && next < entries.length) {
      const index = next++;
      const { filename, frontmatter } = entries[index]!;
      try {
        maps[index] = { filename, title: frontmatter.title, markdown: searchableText(await files.read(filename)) };
      } catch (error) {
        console.error("[BloomMD] A map could not be searched:", error);
        incomplete = true;
      }
    }
  }));
  return { maps: maps.filter((map) => map !== undefined), incomplete };
}

/** The node of the opened map a hit stands for. Ids are not stable across reads; title, word and position are. */
export function findHitNode(document: MindMapDocument, nodeTitle: string, occurrence: number, query: string): string | undefined {
  const terms = knowledgeSearchTerms(query);
  const matches: string[] = [];
  // The order of `serializeToMarkdown`, the text the hit comes from.
  const visit = (id: string) => {
    const node = document.nodes.get(id);
    if (!node) return;
    if (node.title === nodeTitle && terms.some((term) => `${node.title}\n${node.content}`.toLowerCase().includes(term))) matches.push(id);
    node.children.forEach(visit);
  };
  for (const node of document.nodes.values()) if (node.parentId === null) visit(node.id);
  return matches[occurrence] ?? matches[0];
}

export function useContentSearch({ enabled, query, files, openDocument }: { enabled: boolean; query: string; files: PlatformAdapter["files"]; openDocument: MindMapDocument | null }): { hits: ContentHit[]; pending: boolean; incomplete: boolean } {
  const wanted = enabled && query.trim().length >= 2;
  const [requested, setRequested] = useState(false);
  const [loaded, setLoaded] = useState<{ maps: SearchableMap[]; incomplete: boolean } | null>(null);

  // One load per opening of the palette, started by the first search word.
  useEffect(() => {
    if (!enabled) setRequested(false);
    else if (wanted) setRequested(true);
  }, [enabled, wanted]);

  useEffect(() => {
    setLoaded(null);
    if (!requested) return;
    let active = true;
    loadMaps(files, () => active)
      .catch((error: unknown) => {
        console.error("[BloomMD] Map contents could not be searched:", error);
        return { maps: [], incomplete: true };
      })
      .then((result) => {
        if (active) setLoaded(result);
      });
    return () => {
      active = false;
    };
  }, [files, requested]);

  // The open map is searched as it is on screen, including changes that are not saved yet.
  const open = useMemo(
    () => (requested && openDocument && !openDocument.derived ? { path: openDocument.filePath, title: openDocument.frontmatter.title, markdown: searchableText(openDocument) } : null),
    [openDocument, requested],
  );

  const hits = useMemo<ContentHit[]>(() => {
    if (!wanted) return [];
    const others = (loaded?.maps ?? []).filter((map) => !open || (open.path !== map.filename && !open.path.endsWith(`/${map.filename}`)));
    const sources = [...(open ? [{ filename: null, title: open.title, markdown: open.markdown }] : []), ...others];
    return sources.flatMap(({ filename, title, markdown }) => {
      const nodes = searchKnowledge(markdown, query, HITS_PER_MAP);
      if (nodes.length === 0) return knowledgeMatchesQuery(markdown, query) ? [{ filename, mapTitle: title, nodeTitle: "", occurrence: 0, snippet: "" }] : [];
      return nodes.map((node, index) => ({ filename, mapTitle: title, nodeTitle: node.title, occurrence: nodes.slice(0, index).filter((other) => other.title === node.title).length, snippet: node.snippet }));
    });
  }, [loaded, open, query, wanted]);

  return { hits, pending: wanted && loaded === null, incomplete: wanted && loaded?.incomplete === true };
}
