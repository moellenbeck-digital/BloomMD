/** Text identity is deliberately conservative: position alone is never evidence after an edit. */
export interface TextNode {
  id: string;
  title: string;
  content: string;
  parentId: string | null;
}

/** Current id → previous id. Only keys unique in BOTH complete documents may match. */
export function matchTextNodes(previous: readonly TextNode[], current: readonly TextNode[]): Map<string, string> {
  const matches = new Map<string, string>();
  const used = new Set<string>();
  const paths = (nodes: readonly TextNode[]) => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const result = new Map<string, string>();
    for (const node of nodes) {
      const titles: string[] = [];
      const seen = new Set([node.id]);
      let parent = node.parentId;
      while (parent && !seen.has(parent)) {
        seen.add(parent);
        const ancestor = byId.get(parent);
        if (!ancestor) break;
        titles.unshift(ancestor.title);
        parent = ancestor.parentId;
      }
      result.set(node.id, JSON.stringify(titles));
    }
    return result;
  };
  const oldPaths = paths(previous);
  const newPaths = paths(current);
  const keys: Array<(node: TextNode, path: string) => string | null> = [
    (node, path) => JSON.stringify([path, node.title, node.content]),
    (node) => JSON.stringify([node.title, node.content]),
    (node, path) => JSON.stringify([path, node.title]),
    // A rename can be recognised by an unchanged nonempty body. Empty nodes are ambiguous.
    (node) => node.content.trim() ? JSON.stringify([node.content]) : null,
  ];
  for (const key of keys) {
    const index = (nodes: readonly TextNode[], paths: Map<string, string>) => {
      const result = new Map<string, TextNode[]>();
      for (const node of nodes) {
        const value = key(node, paths.get(node.id) ?? "");
        if (value !== null) result.set(value, [...(result.get(value) ?? []), node]);
      }
      return result;
    };
    const oldIndex = index(previous, oldPaths);
    const newIndex = index(current, newPaths);
    for (const [value, candidates] of newIndex) {
      const old = oldIndex.get(value);
      if (candidates.length !== 1 || old?.length !== 1) continue;
      const next = candidates[0]!;
      const before = old[0]!;
      if (!matches.has(next.id) && !used.has(before.id)) {
        matches.set(next.id, before.id);
        used.add(before.id);
      }
    }
  }
  return matches;
}

/** A textual address, not a persistent node identity. Stored only for explicit references. */
export interface TextAnchor {
  title: string;
  parents: string[];
  body?: string;
}

/** Stable 64-bit-ish fingerprint, without crypto/platform dependencies. Never used as a secret. */
export function textFingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b ^ text.charCodeAt(i), 2246822507);
  }
  return `${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

const normalizedBody = (text: string) => text.replace(/\s+/g, " ").trim();

export function textAnchors(nodes: readonly TextNode[]): Map<string, TextAnchor> {
  const byId = new Map(nodes.map((entry) => [entry.id, entry]));
  return new Map(nodes.map((node) => {
    const parents: string[] = [];
    const seen = new Set([node.id]);
    let parent = node.parentId;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const ancestor = byId.get(parent);
      if (!ancestor) break;
      parents.unshift(ancestor.title);
      parent = ancestor.parentId;
    }
    const body = normalizedBody(node.content);
    return [node.id, { title: node.title, parents, ...(body ? { body: textFingerprint(body) } : {}) }];
  }));
}

export function textAnchor(node: TextNode, nodes: readonly TextNode[]): TextAnchor {
  return textAnchors(nodes).get(node.id)!;
}

export function encodeTextAnchor(anchor: TextAnchor): string {
  return `heading:${JSON.stringify(anchor)}`;
}

export function decodeTextAnchor(value: string): TextAnchor | null {
  if (!value.startsWith("heading:")) return null;
  try {
    const parsed: unknown = JSON.parse(value.slice(8));
    if (!parsed || typeof parsed !== "object") return null;
    const a = parsed as Record<string, unknown>;
    if (typeof a.title !== "string" || !Array.isArray(a.parents) || !a.parents.every((p) => typeof p === "string") || (a.body !== undefined && typeof a.body !== "string")) return null;
    return { title: a.title, parents: a.parents, ...(typeof a.body === "string" ? { body: a.body } : {}) };
  } catch { return null; } // A malformed external reference remains unresolved, never guessed.
}

export function resolveTextAnchor(anchor: TextAnchor, nodes: readonly TextNode[]): string | null {
  const anchors = textAnchors(nodes);
  const entries = nodes.map((node) => ({ node, anchor: anchors.get(node.id)! }));
  const samePath = (a: TextAnchor) => JSON.stringify(a.parents) === JSON.stringify(anchor.parents);
  const rules = [
    (a: TextAnchor) => samePath(a) && a.title === anchor.title && a.body === anchor.body,
    (a: TextAnchor) => a.title === anchor.title && a.body === anchor.body,
    (a: TextAnchor) => samePath(a) && a.title === anchor.title,
    (a: TextAnchor) => !!anchor.body && a.body === anchor.body,
  ];
  for (const rule of rules) {
    const matches = entries.filter((entry) => rule(entry.anchor));
    if (matches.length === 1) return matches[0]!.node.id;
    // Stronger evidence that is ambiguous must not be overridden by a weaker guess.
    if (matches.length > 1) return null;
  }
  return null;
}

/** Deterministic session ids. Identical duplicate headings use the whole text as a generation. */
export function derivedNodeIds(nodes: readonly TextNode[], persistedIds: ReadonlySet<string> = new Set()): Map<string, string> {
  const indexed = textAnchors(nodes);
  const anchors = nodes.map((node) => indexed.get(node.id)!);
  const count = (values: string[]) => {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return counts;
  };
  const paths = anchors.map((a) => JSON.stringify([a.parents, a.title]));
  const pathCounts = count(paths);
  const full = anchors.map((a) => JSON.stringify(a));
  const fullCounts = count(full);
  const generation = textFingerprint(JSON.stringify(nodes.map(({ title, content }) => [title, content])));
  const reserved = new Set(persistedIds);
  const result = new Map<string, string>();
  nodes.forEach((node, i) => {
    let id = persistedIds.has(node.id) ? node.id : `text-${textFingerprint(pathCounts.get(paths[i]!) === 1 ? paths[i]! : fullCounts.get(full[i]!) === 1 ? full[i]! : `${full[i]}:${generation}:${i}`)}`;
    if (!persistedIds.has(node.id)) while (reserved.has(id)) id = `new-${id}`;
    reserved.add(id);
    result.set(node.id, id);
  });
  return result;
}

/** Complete a partial match without letting an unmatched new node steal a retained session id. */
export function completeNodeIdMapping(nodes: readonly TextNode[], matched: ReadonlyMap<string, string>): Map<string, string> {
  const reserved = new Set(matched.values());
  const used = new Set<string>();
  const result = new Map<string, string>();
  for (const node of nodes) {
    let id = matched.get(node.id) ?? node.id;
    if (!matched.has(node.id) && reserved.has(id)) id = `new-${id}`;
    while (used.has(id) || (!matched.has(node.id) && reserved.has(id))) id = `new-${id}`;
    used.add(id);
    result.set(node.id, id);
  }
  return result;
}
