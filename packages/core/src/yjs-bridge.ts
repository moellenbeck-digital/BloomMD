import * as Y from "yjs";
import type { MindMapDocument, MindMapFrontmatter, MindMapNode } from "./types";
import { secondListings } from "./yjs-tree-repair";

/**
 * Client id under which a document is seeded: a hash of everything the seed writes (FNV-1a).
 *
 * Every client and the server room build their own Y.Doc from the same file. With random ids those
 * seeds compete for each node entry; the entry with the highest id wins on every peer once all
 * seeds have arrived, and an edit that was made inside a losing entry disappears. A seed that is
 * delivered late (an old connection, a slow network) is enough for that (#261). Seeding the same
 * content under the same id produces identical structures, so there is nothing to compete about.
 * Different content gets a different id, so two different seeds never share an id.
 */
function seedClientId(doc: MindMapDocument): number {
  const text = JSON.stringify([
    doc.filePath,
    doc.rootId,
    doc.preamble ?? "",
    doc.storage ?? null,
    doc.derived ?? null,
    doc.references ?? [],
    doc.frontmatter,
    [...doc.nodes].map(([id, node]) => [id, node.parentId, node.level, node.title, node.content, node.children, node.metadata ?? null]),
  ]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash === 0 ? 1 : hash;
}

/**
 * Convert a MindMapDocument into a Y.Doc.
 *
 * Schema:
 *   meta: Y.Map          – filePath, rootId, preamble, frontmatter (JSON-serialisable object)
 *   nodes: Y.Map<Y.Map>  – per-node scalar props + children Y.Array<string>
 *   nodeContents: Y.Map<Y.Text> – markdown body per node (separate for perf)
 */
export function documentToYDoc(
  doc: MindMapDocument,
  existingDoc?: Y.Doc,
  origin?: unknown,
): Y.Doc {
  const yDoc = existingDoc ?? new Y.Doc();
  // A new document is seeded under a content-derived id; edits afterwards use the random one.
  const editorClientId = yDoc.clientID;
  if (!existingDoc) yDoc.clientID = seedClientId(doc);

  const yMeta = yDoc.getMap("meta");
  const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
  const yNodeContents = yDoc.getMap<Y.Text>("nodeContents");

  yDoc.transact(() => {
    yMeta.clear();
    yNodes.clear();
    yNodeContents.clear();

    // ── Meta ──
    yMeta.set("filePath", doc.filePath);
    yMeta.set("rootId", doc.rootId);
    yMeta.set("preamble", doc.preamble ?? "");
    yMeta.set("storage", doc.storage ? structuredClone(doc.storage) : null);
    yMeta.set("derived", doc.derived ? structuredClone(doc.derived) : null);
    yMeta.set("references", doc.references ? structuredClone(doc.references) : []);
    yMeta.set("frontmatter", structuredClone(doc.frontmatter));

    // ── Nodes ──
    for (const [id, node] of doc.nodes) {
      const yNode = new Y.Map<unknown>();
      yNode.set("id", node.id);
      yNode.set("parentId", node.parentId);
      yNode.set("level", node.level);
      yNode.set("title", node.title);
      yNode.set("metadata", node.metadata ? structuredClone(node.metadata) : null);

      const yChildren = new Y.Array<string>();
      yChildren.push(node.children);
      yNode.set("children", yChildren);

      yNodes.set(id, yNode);

      // ── Content (separate map) ──
      const yContent = new Y.Text();
      if (node.content) {
        yContent.insert(0, node.content);
      }
      yNodeContents.set(id, yContent);
    }
  }, origin);

  if (!existingDoc) yDoc.clientID = editorClientId;
  return yDoc;
}

/**
 * Writes one node (and its content) as a fresh entry. The entry replaces whatever the Y.Doc holds
 * under this id, including entries it has not seen win, because it is created after them. Used to
 * put a node back to a known state (#261). Pass `null` as the node to remove the entry.
 */
export function yReplaceNodeEntry(yDoc: Y.Doc, id: string, node: MindMapNode | null, origin?: unknown): void {
  yDoc.transact(() => {
    const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
    const yNodeContents = yDoc.getMap<Y.Text>("nodeContents");
    if (!node) {
      yNodes.delete(id);
      yNodeContents.delete(id);
      return;
    }
    const yNode = new Y.Map<unknown>();
    yNode.set("id", node.id);
    yNode.set("parentId", node.parentId);
    yNode.set("level", node.level);
    yNode.set("title", node.title);
    yNode.set("metadata", node.metadata ? structuredClone(node.metadata) : null);
    const yChildren = new Y.Array<string>();
    yChildren.push(node.children);
    yNode.set("children", yChildren);
    yNodes.set(id, yNode);
    const yContent = new Y.Text();
    if (node.content) yContent.insert(0, node.content);
    yNodeContents.set(id, yContent);
  }, origin);
}

/**
 * Reconstruct a MindMapDocument from a Y.Doc.
 */
export function yDocToDocument(yDoc: Y.Doc, { rawChildren = false }: { rawChildren?: boolean } = {}): MindMapDocument {
  const yMeta = yDoc.getMap("meta");
  const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
  const yNodeContents = yDoc.getMap<Y.Text>("nodeContents");

  const filePath = (yMeta.get("filePath") as string) ?? "";
  const rootId = (yMeta.get("rootId") as string) ?? "";
  const preamble = (yMeta.get("preamble") as string) ?? "";
  const storage = yMeta.get("storage") as MindMapDocument["storage"] | null | undefined;
  const derived = yMeta.get("derived") as MindMapDocument["derived"] | null | undefined;
  const references = yMeta.get("references") as MindMapDocument["references"] | undefined;
  const frontmatter = (yMeta.get("frontmatter") as MindMapFrontmatter) ?? {
    title: "",
    id: "",
    created: "",
    updated: "",
  };

  const nodes = new Map<string, MindMapNode>();

  yNodes.forEach((yNode, id) => {
    const yChildren = yNode.get("children") as Y.Array<string> | undefined;
    const yContent = yNodeContents.get(id);

    nodes.set(id, {
      id: (yNode.get("id") as string) ?? id,
      parentId: (yNode.get("parentId") as string | null) ?? null,
      level: (yNode.get("level") as number) ?? 1,
      title: (yNode.get("title") as string) ?? "",
      content: yContent?.toString() ?? "",
      children: yChildren?.toArray() ?? [],
      ...((yNode.get("metadata") as MindMapNode["metadata"] | null | undefined)
        ? { metadata: structuredClone(yNode.get("metadata") as NonNullable<MindMapNode["metadata"]>) }
        : {}),
    });
  });

  // A node two sides moved at once is listed twice until a repair; a reader gets it once (#1470).
  if (!rawChildren) {
    const { drop, parents } = secondListings(rootId, nodes.keys(), (id) => nodes.get(id)?.children);
    for (const [id, indexes] of drop) nodes.get(id)!.children = nodes.get(id)!.children.filter((_child, index) => !indexes.has(index));
    for (const [id, parent] of parents) nodes.get(id)!.parentId = parent;
  }

  return {
    filePath,
    frontmatter: structuredClone(frontmatter),
    nodes,
    rootId,
    ...(preamble ? { preamble } : {}),
    ...(storage ? { storage: structuredClone(storage) } : {}),
    ...(references && references.length > 0 ? { references: structuredClone(references) } : {}),
    ...(derived ? { derived: structuredClone(derived) } : {}),
    rawMarkdown: "",
  };
}
