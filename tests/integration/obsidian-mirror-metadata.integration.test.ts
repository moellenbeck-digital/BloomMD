import { describe, expect, test } from "bun:test";
import { parseFile as parseWithCore } from "../../packages/core/src/parser";
import type { MindMapDocument, MindMapNode } from "../../packages/core/src/types";
import { parseFile as parseWithMirror, serializeToMarkdown as serializeWithMirror } from "../../scripts/obsidian-mirror-shared-runtime";

/** U+2028/U+2029 inside a blocker; JSON leaves them as they are, but parsers read them as line breaks. */
const REASON = "Warten\u2028auf\u2029Ida";

function documentWithBlockedTask(): MindMapDocument {
  const root: MindMapNode = { id: "root01", parentId: null, level: 1, title: "Plan", content: "", children: ["task01"] };
  const task: MindMapNode = {
    id: "task01",
    parentId: "root01",
    level: 2,
    title: "Freigabe",
    content: "",
    children: [],
    metadata: { kind: "task", status: "blocked", blockedBy: REASON } as MindMapNode["metadata"],
  };
  return {
    filePath: "Plan.md",
    frontmatter: { title: "Plan", id: "plan01", created: "2026-12-01T00:00:00.000Z", updated: "2026-12-01T00:00:00.000Z" },
    nodes: new Map([[root.id, root], [task.id, task]]),
    rootId: root.id,
    rawMarkdown: "",
  };
}

describe("Obsidian mirror writes node metadata the parsers can read", () => {
  test("a node whose metadata holds U+2028/U+2029 is written escaped and read back by the core and the mirror parser", () => {
    const written = serializeWithMirror(documentWithBlockedTask());

    expect(written).not.toMatch(/[\u2028\u2029]/);
    expect(written).toContain("Warten\\u2028auf\\u2029Ida");
    expect(written).not.toContain("bloommd:id=");

    for (const [name, parse] of [["core", parseWithCore], ["mirror", parseWithMirror]] as const) {
      const task = [...parse("Plan.md", written).nodes.values()].find((node) => node.title === "Freigabe");
      expect(task, `${name} parser finds the node`).toBeDefined();
      expect(task?.metadata, `${name} parser reads the metadata`).toMatchObject({ kind: "task", status: "blocked" });
      expect(task?.metadata, name).toMatchObject({ blockedBy: REASON });
    }
  });

  test("a closing comment sequence in metadata stays escaped", () => {
    const document = documentWithBlockedTask();
    document.nodes.get("task01")!.metadata = { kind: "task", status: "blocked", blockedBy: "a --> b" } as MindMapNode["metadata"];
    const written = serializeWithMirror(document);
    expect(written).toContain("a --\\u003e b");
    const task = [...parseWithMirror("Plan.md", written).nodes.values()].find((node) => node.title === "Freigabe");
    expect(task?.metadata).toMatchObject({ status: "blocked", blockedBy: "a --> b" });
  });
});
