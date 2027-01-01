import { describe, expect, test } from "bun:test";
import { parseFile, serializeToMarkdown, serializeForTransport } from "./parser";
import { parseHeadingTree, flattenHeadings, materializeHeadingIds, removeHeadingIds, renameHeading } from "./obsidian-markdown";
import { reconcileDocumentIds } from "./reconcile-document";
import { decodeTextAnchor } from "./node-identity";
import { applyKnowledgeNodes, newKnowledgeMap, outlineMarkdown } from "./knowledge";
import { hashSharedDocumentMarkdown } from "./shared-document-binding";

const legacy = '# Plan <!-- bloommd:id=root -->\n\n## Quelle <!-- bloommd:id=source --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"target","label":"braucht"}]} -->\n\n## Ziel <!-- bloommd:id=target -->\n\nEin eindeutiger Inhalt.\n';
const title = (doc: ReturnType<typeof parseFile>, name: string) => [...doc.nodes.values()].find((node) => node.title === name)!;

describe("Markdown without persisted node identities", () => {
  test("agent writes return usable text handles and retain explicit relations on consecutive edits", () => {
    const empty = newKnowledgeMap({ title: "Project" });
    expect(empty).not.toContain("bloommd:id=");
    const first = applyKnowledgeNodes(empty, [
      { ref: "a", title: "Source", relations: [{ target: "b" }] },
      { ref: "b", title: "Target", content: "Unique content." },
    ]);
    expect(first.markdown).not.toContain("bloommd:id=");
    const nodes = outlineMarkdown(first.markdown).nodes;
    expect(nodes.find((node) => node.id === first.ids.a)?.metadata?.relations?.[0]?.target).toBe(first.ids.b);
    expect(first.created.every((id) => nodes.some((node) => node.id === id))).toBe(true);
    const second = applyKnowledgeNodes(first.markdown, [{ id: first.ids.b, title: "Renamed", content: "Extra content." }]);
    expect(second.markdown).not.toContain("bloommd:id=");
    const updated = outlineMarkdown(second.markdown).nodes;
    expect(updated.find((node) => node.id === second.updated[0])?.title).toBe("Renamed");
    expect(updated.find((node) => node.title === "Source")?.metadata?.relations?.[0]?.target).toBe(second.updated[0]);
  });

  test("a new heading cannot take the session identity of a renamed heading", () => {
    const before = parseFile("a.md", "# Root\n\n## A\n\nOriginal body.\n");
    const renamed = reconcileDocumentIds(parseFile("a.md", "# Root\n\n## B\n\nOriginal body.\n"), before);
    const inserted = reconcileDocumentIds(parseFile("a.md", "# Root\n\n## B\n\nOriginal body.\n\n## A\n\nNew body.\n"), renamed);
    expect(inserted.nodes.size).toBe(3);
    expect(title(inserted, "B").id).toBe(title(before, "A").id);
    expect(title(inserted, "A").id).not.toBe(title(inserted, "B").id);
  });

  test("derived ids cannot collide with an explicit legacy id", () => {
    const original = parseFile("a.md", "# Root\n\n## A\n");
    const markdown = `# Root\n\n## A\n\n## Legacy <!-- bloommd:id=${title(original, "A").id} -->\n`;
    const parsed = parseFile("a.md", markdown);
    expect(parsed.nodes.size).toBe(3);
    expect(title(parsed, "Legacy").id).toBe(title(original, "A").id);
    expect([...parsed.nodes.keys()]).toEqual(flattenHeadings(parseHeadingTree(markdown)).map((node) => node.id));
  });

  test("shared mirror fingerprints agree even with internal references", () => {
    expect(hashSharedDocumentMarkdown(legacy)).toBe(hashSharedDocumentMarkdown(removeHeadingIds(legacy)));
  });

  test("Obsidian keeps unknown metadata while replacing only reference addresses", () => {
    const markdown = legacy.replace('"kind":"topic"', '"future":{"keep":true},"kind":"topic"');
    const clean = removeHeadingIds(markdown);
    expect(clean).toContain('"future":{"keep":true}');
    expect(materializeHeadingIds(clean)).toContain('"future":{"keep":true}');
  });
  test("reads legacy identities, writes only text addresses for explicit connections", () => {
    const before = parseFile("Plan.md", legacy);
    expect(before.nodes.has("target")).toBe(true);
    const markdown = serializeToMarkdown(before);
    expect(markdown).not.toContain("bloommd:id=");
    expect(markdown).toContain("bloommd:meta=");
    const after = parseFile("Plan.md", markdown);
    expect(title(after, "Quelle").metadata?.relations?.[0]?.target).toBe(title(after, "Ziel").id);
    expect(serializeForTransport(after)).toContain(`bloommd:id=${after.rootId}`);
  });

  test("independent reads and the Obsidian parser agree on transient ids", () => {
    const markdown = removeHeadingIds(legacy);
    const first = parseFile("Plan.md", markdown);
    expect([...first.nodes.keys()]).toEqual([...parseFile("Plan.md", markdown).nodes.keys()]);
    expect([...first.nodes.keys()]).toEqual(flattenHeadings(parseHeadingTree(markdown)).map((node) => node.id));
  });

  test("a unique unchanged body identifies an externally renamed target", () => {
    const markdown = serializeToMarkdown(parseFile("Plan.md", legacy));
    const after = parseFile("Plan.md", markdown.replace("## Ziel\n", "## Umbenannt\n"));
    expect(title(after, "Quelle").metadata?.relations?.[0]?.target).toBe(title(after, "Umbenannt").id);
  });

  test("ambiguous targets stay unresolved, also after another save", () => {
    const markdown = serializeToMarkdown(parseFile("Plan.md", legacy)) + '\n## Ziel\n\nEin eindeutiger Inhalt.\n';
    const after = parseFile("Plan.md", markdown);
    const target = title(after, "Quelle").metadata!.relations![0]!.target;
    expect(after.nodes.has(target)).toBe(false);
    expect(decodeTextAnchor(target)?.title).toBe("Ziel");
    expect(title(parseFile("Plan.md", serializeToMarkdown(after)), "Quelle").metadata!.relations![0]!.target).toBe(target);
  });

  test("missing legacy references are not dropped or reassigned", () => {
    const after = parseFile("Plan.md", serializeToMarkdown(parseFile("Plan.md", legacy.replace('"target":"target"', '"target":"missing"'))));
    expect(title(after, "Quelle").metadata!.relations![0]!.target).toBe("missing");
  });

  test("collapse state uses text addresses and survives a reload", () => {
    const doc = parseFile("Plan.md", legacy);
    doc.frontmatter.layout = { direction: "TB", collapsed: ["target"] };
    const after = parseFile("Plan.md", serializeToMarkdown(doc));
    expect(title(after, "Ziel").collapsed).toBe(true);
    expect(after.frontmatter.layout?.direction).toBe("TB");
  });

  test("session matching preserves unique edits but never uses duplicate position", () => {
    const before = parseFile("a.md", "# A\n\n## B\n\nBody.\n\n## Same\n\n## Same\n");
    const after = reconcileDocumentIds(parseFile("a.md", "# A\n\n## Renamed\n\nBody.\n\n## Same\n"), before);
    expect(title(after, "Renamed").id).toBe(title(before, "B").id);
    const duplicateIds = [...before.nodes.values()].filter((node) => node.title === "Same").map((node) => node.id);
    expect(duplicateIds).not.toContain(title(after, "Same").id);
  });

  test("Obsidian writes no ids, preserves CRLF and ignores code examples", () => {
    const markdown = '# Root\r\n\r\n## Child\r\n\r\n```md\r\n# Example <!-- bloommd:id=example -->\r\n```\r\n';
    const view = materializeHeadingIds(markdown);
    expect(removeHeadingIds(view)).toBe(markdown);
    const child = flattenHeadings(parseHeadingTree(view))[1]!;
    const edited = renameHeading(view, child.id, "New title");
    const saved = removeHeadingIds(edited);
    expect(saved).toContain("## New title\r\n");
    expect(saved.match(/bloommd:id=/g)).toHaveLength(1); // only the literal example
    expect(flattenHeadings(parseHeadingTree(materializeHeadingIds(saved, edited)))[1]!.id).toBe(child.id);
  });

  test("Obsidian keeps connections after removal and an unambiguous rename", () => {
    const saved = removeHeadingIds(legacy);
    expect(saved).not.toContain("bloommd:id=");
    const headings = flattenHeadings(parseHeadingTree(saved.replace("## Ziel\n", "## Anders\n")));
    expect(headings.find((node) => node.title === "Quelle")?.metadata?.relations?.[0]?.target).toBe(headings.find((node) => node.title === "Anders")?.id);
  });
});
