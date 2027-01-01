import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { applyKnowledgeNodesForTransport as applyKnowledgeNodes, knowledgeTasks, parseKnowledgeNodeInputs, parseKnowledgeNodePatch, KnowledgeInputError, type KnowledgeNodeInput } from "./knowledge";
import { applyKnowledgeNodesToYDoc } from "./knowledge-yjs";
import { flattenHeadings, parseHeadingTree, updateHeadingMetadata, withTaskStatus, type MarkdownNodeMetadata } from "./obsidian-markdown";
import { parseFile, serializeToMarkdown } from "./parser";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";

const meta = (json: string) => `<!-- bloommd:meta=${json} -->`;
const NOW = new Date(2026, 9, 10, 8, 0);
const DAY = "2026-10-10";

const map = (entries: Array<[id: string, json: string]>) => [
  "# Plan <!-- bloommd:id=root01 -->",
  ...entries.flatMap(([id, json]) => ["", `## ${id} <!-- bloommd:id=${id} --> ${meta(json)}`]),
  "",
].join("\n");

const webMeta = (markdown: string, id: string) => parseFile("plan.md", markdown).nodes.get(id)?.metadata;
const obsidianMeta = (markdown: string, id: string) => flattenHeadings(parseHeadingTree(markdown)).find((node) => node.id === id)?.metadata;

describe.each([["web/desktop parser", webMeta], ["Obsidian parser", obsidianMeta]])("blocked tasks in the %s", (_name, read) => {
  test("reads status blocked with its reason, trimmed and limited to 120 characters", () => {
    const markdown = map([
      ["a", '{"kind":"task","status":"blocked","blockedBy":"  Freigabe von Ida "}'],
      ["b", '{"kind":"task","status":"blocked"}'],
      ["c", `{"kind":"task","status":"blocked","blockedBy":"${"x".repeat(130)}"}`],
    ]);
    expect(read(markdown, "a")).toEqual({ kind: "task", status: "blocked", blockedBy: "Freigabe von Ida" });
    expect(read(markdown, "b")).toEqual({ kind: "task", status: "blocked" });
    expect(read(markdown, "c")?.blockedBy).toHaveLength(120);
  });

  test("keeps blockedBy only on a blocked task and ignores unknown or blank values", () => {
    const markdown = map([
      ["a", '{"kind":"task","status":"open","blockedBy":"Ida"}'],
      ["b", '{"kind":"task","blockedBy":"Ida"}'],
      ["c", '{"kind":"task","status":"blocked","blockedBy":"  "}'],
      ["d", '{"kind":"task","status":"blocked","blockedBy":7}'],
      ["e", '{"kind":"task","status":"waiting","blockedBy":"Ida"}'],
    ]);
    expect(read(markdown, "a")).toEqual({ kind: "task", status: "open" });
    expect(read(markdown, "b")).toEqual({ kind: "task" });
    expect(read(markdown, "c")).toEqual({ kind: "task", status: "blocked" });
    expect(read(markdown, "d")).toEqual({ kind: "task", status: "blocked" });
    expect(read(markdown, "e")).toEqual({ kind: "task" });
  });
});

describe("roundtrip", () => {
  const old = map([
    ["a", '{"kind":"task","status":"open","due":"2026-10-03","assignee":"Lea"}'],
    ["b", '{"kind":"task","status":"in_progress"}'],
    ["c", '{"kind":"task","status":"done"}'],
  ]);
  const blocked = map([
    ["a", '{"kind":"task","status":"blocked","blockedBy":"b","due":"2026-10-03","assignee":"Lea"}'],
    ["b", '{"kind":"task","status":"blocked","blockedBy":"Antwort --\\u003e Amt"}'],
  ]);

  test("maps with and without blocked tasks are saved byte for byte, also after a second save and through Yjs", () => {
    for (const body of [old, blocked]) {
      // A fixed `updated` keeps the frontmatter stable, so the whole file can be compared.
      const document = parseFile("plan.md", `---\ntitle: Plan\nid: plan01\ncreated: 2026-10-01\nupdated: 2026-10-01\n---\n${body}`);
      const save = (next: typeof document) => serializeToMarkdown({ ...next, frontmatter: document.frontmatter }).replace(/^updated: .*$/m, "updated: fixed");
      const saved = save(document);
      expect(saved).not.toContain("bloommd:id=");
      expect([...parseFile("plan.md", saved).nodes.values()].map((node) => [node.title, node.metadata?.status])).toEqual([...document.nodes.values()].map((node) => [node.title, node.metadata?.status]));
      expect(save(parseFile("plan.md", serializeToMarkdown(document)))).toBe(saved);
      const doc = new Y.Doc();
      documentToYDoc(document, doc);
      expect(save(yDocToDocument(doc))).toBe(saved);
    }
  });

  test("the Obsidian heading edit writes status and reason and reads them back", () => {
    const next = updateHeadingMetadata(old, "a", { kind: "task", status: "blocked", blockedBy: "Antwort --> Amt" });
    expect(obsidianMeta(next, "a")).toEqual({ kind: "task", status: "blocked", blockedBy: "Antwort --> Amt" });
    expect(webMeta(next, "a")).toEqual(obsidianMeta(next, "a"));
    expect(next.split("\n").filter((line) => !line.startsWith("## a "))).toEqual(old.split("\n").filter((line) => !line.startsWith("## a ")));
  });
});

describe("withTaskStatus", () => {
  test("drops the reason as soon as the task leaves blocked", () => {
    const current: MarkdownNodeMetadata = { kind: "task", status: "blocked", blockedBy: "Ida", due: "2026-10-03" };
    expect(withTaskStatus(current, "blocked")).toEqual(current);
    for (const status of ["open", "in_progress", "done"] as const) {
      expect(withTaskStatus(current, status)).toEqual({ kind: "task", status, due: "2026-10-03" });
    }
    expect(current.blockedBy).toBe("Ida");
  });
});

const base = map([
  ["wait", '{"kind":"task","status":"blocked","blockedBy":"Ida"}'],
  ["free", '{"kind":"task","status":"open"}'],
]);

/** The same operations against the Markdown file and against the live (Yjs) document. */
const engines = {
  markdown: (inputs: KnowledgeNodeInput[]) => {
    const change = applyKnowledgeNodes(base, inputs, DAY);
    return { ids: change.ids, read: (id: string) => obsidianMeta(change.markdown, id) };
  },
  yjs: (inputs: KnowledgeNodeInput[]) => {
    const doc = new Y.Doc();
    documentToYDoc(parseFile("plan.md", base), doc);
    const before = Y.encodeStateAsUpdate(doc);
    try {
      const change = applyKnowledgeNodesToYDoc(doc, inputs, DAY);
      return { ids: change.ids, read: (id: string) => yDocToDocument(doc).nodes.get(id)?.metadata };
    } catch (error) {
      // A refused call must not have touched the live document.
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
      throw error;
    }
  },
};

describe("metadata text", () => {
  const separators = "Warten\u2028auf\u2029Ida";
  const metadata: MarkdownNodeMetadata = { kind: "task", status: "blocked", blockedBy: separators, assignee: separators, citation: separators };
  const base = "# Plan <!-- bloommd:id=root01 -->\n\n## Antrag <!-- bloommd:id=a -->\n";

  test.each([
    ["web/desktop serializer", () => {
      const document = parseFile("plan.md", base);
      document.nodes.get("a")!.metadata = metadata;
      return serializeToMarkdown(document);
    }],
    ["Obsidian serializer", () => updateHeadingMetadata(base, "a", metadata)],
  ])("U+2028 and U+2029 stay readable through the %s, in both parsers", (_name, write) => {
    const written = write();
    expect(written).not.toMatch(/[\u2028\u2029]/);
    expect(written).toContain("Warten\\u2028auf\\u2029Ida");
    const id = [...parseFile("plan.md", written).nodes.values()].find((node) => node.title === "Antrag")!.id;
    expect(webMeta(written, id)).toEqual(metadata);
    expect(obsidianMeta(written, id)).toEqual(metadata);
    expect(parseFile("plan.md", written).nodes.get(id)!.title).toBe("Antrag");
  });

  // 119 units followed by an emoji (two units): a plain cut at 120 would keep half of it.
  const long = `${"x".repeat(119)}😀 Rest`;
  const cut = "x".repeat(119);
  const whole = `${"x".repeat(118)}😀`;

  test.each([["web/desktop parser", webMeta], ["Obsidian parser", obsidianMeta]])("the %s never keeps half of a surrogate pair when it cuts to 120", (_name, read) => {
    const markdown = map([
      ["a", JSON.stringify({ kind: "task", status: "blocked", blockedBy: long, assignee: long })],
      ["b", JSON.stringify({ kind: "task", status: "blocked", blockedBy: `${whole}y`, assignee: `${whole}y` })],
    ]);
    expect(read(markdown, "a")).toMatchObject({ blockedBy: cut, assignee: cut });
    expect(read(markdown, "b")).toMatchObject({ blockedBy: whole, assignee: whole });
  });

  test.each(Object.entries(engines))("writing (%s) cuts blockedBy and assignee the same way", (_name, apply) => {
    const result = apply([{ id: "wait", blockedBy: long, assignee: long }]);
    expect(result.read("wait")).toMatchObject({ blockedBy: cut, assignee: cut });
  });
});

describe.each(Object.entries(engines))("setting blocked (%s)", (_name, apply) => {
  test("status blocked with free text, a node id or a ref of the same call", () => {
    const change = apply([
      { id: "free", status: "blocked", blockedBy: "  Budget  " },
      { ref: "later", title: "Später", status: "blocked", blockedBy: "wait" },
      { ref: "first", title: "Zuerst", status: "open" },
      { ref: "second", title: "Danach", status: "blocked", blockedBy: "third" },
      { ref: "third", title: "Dazwischen", status: "blocked", blockedBy: "first" },
      { title: "Wort", status: "blocked", blockedBy: "constructor" },
    ]);
    expect(change.read("free")).toEqual({ kind: "task", status: "blocked", blockedBy: "Budget", updatedAt: DAY });
    expect(change.read(change.ids.later!)?.blockedBy).toBe("wait");
    expect(change.read(change.ids.second!)?.blockedBy).toBe(change.ids.third!);
    expect(change.read(change.ids.third!)?.blockedBy).toBe(change.ids.first!);
  });

  test("the reason can change while the stored status stays blocked", () => {
    expect(apply([{ id: "wait", blockedBy: "Tom" }]).read("wait")).toEqual({ kind: "task", status: "blocked", blockedBy: "Tom", updatedAt: DAY });
    expect(apply([{ id: "free", status: "blocked" }, { id: "free", blockedBy: "Tom" }]).read("free")?.blockedBy).toBe("Tom");
  });

  test("leaving blocked removes the reason; other changes and a blank reason keep it", () => {
    for (const status of ["open", "in_progress", "done"] as const) {
      expect(apply([{ id: "wait", status }]).read("wait")).toEqual({ kind: "task", status, updatedAt: DAY });
    }
    expect(apply([{ id: "wait", due: "2026-10-20" }]).read("wait")?.blockedBy).toBe("Ida");
    expect(apply([{ id: "wait", blockedBy: "  " }]).read("wait")?.blockedBy).toBe("Ida");
    expect(apply([{ id: "wait", status: "blocked" }]).read("wait")?.blockedBy).toBe("Ida");
  });

  test("blockedBy without status blocked is refused with a clear error and nothing changes", () => {
    const refused: KnowledgeNodeInput[][] = [
      [{ id: "free", blockedBy: "Ida" }],
      [{ id: "wait", status: "done", blockedBy: "Ida" }],
      [{ title: "Neu", blockedBy: "Ida" }],
      [{ title: "Neu", status: "open", blockedBy: "Ida" }],
      [{ id: "free", content: "x" }, { id: "wait", status: "open" }, { id: "wait", blockedBy: "Ida" }],
    ];
    for (const inputs of refused) {
      expect(() => apply(inputs)).toThrow(KnowledgeInputError);
      expect(() => apply(inputs)).toThrow(/blockedBy is only allowed together with status blocked/);
    }
    expect(() => apply([{ id: "nope", blockedBy: "Ida" }])).toThrow(/does not exist/);
  });
});

describe("strict node input", () => {
  test("accepts blocked and blockedBy, refuses unknown statuses and overlong text", () => {
    expect(parseKnowledgeNodeInputs([{ title: "A", status: "blocked", blockedBy: "Ida" }])).toEqual([{ title: "A", status: "blocked", blockedBy: "Ida" }]);
    expect(parseKnowledgeNodePatch({ blockedBy: "Ida" }, "wait")).toEqual([{ id: "wait", blockedBy: "Ida" }]);
    expect(() => parseKnowledgeNodeInputs([{ title: "A", status: "waiting" }])).toThrow(/must be one of open, in_progress, blocked, done/);
    expect(() => parseKnowledgeNodeInputs([{ title: "A", status: "blocked", blockedBy: 3 }])).toThrow(/blockedBy must be a string/);
    expect(() => parseKnowledgeNodeInputs([{ title: "A", status: "blocked", blockedBy: "x".repeat(501) }])).toThrow(/too long/);
    expect(() => parseKnowledgeNodeInputs([{ title: "A", status: "done", blockedBy: "Ida" }])).toThrow(/blockedBy is only allowed/);
    const long = applyKnowledgeNodes(base, [{ id: "wait", blockedBy: "x".repeat(200) }]);
    expect(obsidianMeta(long.markdown, "wait")?.blockedBy).toHaveLength(120);
  });
});

describe("knowledgeTasks", () => {
  test("a blocked task counts as open, can be overdue and names its reason", () => {
    const tasks = knowledgeTasks(map([["a", '{"kind":"task","status":"blocked","blockedBy":"Ida","due":"2026-10-01"}'], ["b", '{"kind":"task","status":"blocked"}']]), false, NOW);
    expect(tasks[0]).toEqual({ nodeId: "a", title: "a", status: "blocked", blockedBy: "Ida", due: "2026-10-01", overdue: true, context: ["Plan"] });
    expect(tasks[1]).not.toHaveProperty("blockedBy");
  });
});
