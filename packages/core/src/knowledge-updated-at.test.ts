import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { applyKnowledgeNodes, knowledgeNodeDetail, localIsoDay, newKnowledgeMap, outlineMarkdown, parseKnowledgeNodeInputs, parseKnowledgeNodePatch, type KnowledgeNodeInput } from "./knowledge";
import { applyKnowledgeNodesToYDoc } from "./knowledge-yjs";
import { flattenHeadings, parseHeadingTree, updateHeadingMetadata } from "./obsidian-markdown";
import { parseFile, serializeToMarkdown } from "./parser";
import { isUpdatedAtOnlyMetadata } from "./types";
import { buildWorkspaceMindMap } from "./workspace-document";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";

const OLD = "2026-01-15";
const DAY = "2026-10-10";
const meta = (json: string) => `<!-- bloommd:meta=${json} -->`;

const base = [
  "# Plan <!-- bloommd:id=root01 -->",
  "",
  "## Aufgaben <!-- bloommd:id=aufg01 -->",
  "",
  "Erste Zeile.",
  "",
  `### Folien <!-- bloommd:id=task01 --> ${meta(`{"kind":"task","status":"open","relations":[{"target":"aufg01"},{"target":"ziel01","label":"für"}],"updatedAt":"${OLD}"}`)}`,
  "",
  `## Ziel <!-- bloommd:id=ziel01 --> ${meta(`{"kind":"topic","updatedAt":"${OLD}"}`)}`,
  "",
  "Launch.",
  "",
].join("\n");

const webStamps = (markdown: string) => Object.fromEntries([...parseFile("plan.md", markdown).nodes.values()].flatMap((node) => (node.metadata?.updatedAt ? [[node.id, node.metadata.updatedAt]] : [])));
const obsidianStamps = (markdown: string) => Object.fromEntries(flattenHeadings(parseHeadingTree(markdown)).flatMap((node) => (node.metadata?.updatedAt ? [[node.id, node.metadata.updatedAt]] : [])));

/** The same operations against the Markdown file and against the live (Yjs) document. */
const engines = {
  markdown: (inputs: KnowledgeNodeInput[]) => {
    const change = applyKnowledgeNodes(base, inputs, DAY);
    return { ids: change.ids, stamps: webStamps(change.markdown), unchanged: change.markdown === base };
  },
  yjs: (inputs: KnowledgeNodeInput[]) => {
    const doc = new Y.Doc();
    documentToYDoc(parseFile("plan.md", base), doc);
    const before = Y.encodeStateAsUpdate(doc);
    const change = applyKnowledgeNodesToYDoc(doc, inputs, DAY);
    const after = Y.encodeStateAsUpdate(doc);
    return { ids: change.ids, stamps: webStamps(serializeToMarkdown(yDocToDocument(doc))), unchanged: Buffer.from(before).equals(Buffer.from(after)) };
  },
};

const untouched = { task01: OLD, ziel01: OLD };

describe.each(Object.entries(engines))("updatedAt written by the agent path (%s)", (_name, apply) => {
  test.each<[string, KnowledgeNodeInput]>([
    ["title", { id: "aufg01", title: "Arbeitspakete" }],
    ["appended content", { id: "aufg01", content: "Nachtrag." }],
    ["replaced content", { id: "aufg01", content: "Neu.", contentMode: "replace" }],
    ["metadata", { id: "aufg01", status: "open" }],
    ["a relation", { id: "aufg01", relations: [{ target: "ziel01" }] }],
  ])("a change of %s stamps exactly that node", (_what, input) => {
    expect(apply([input]).stamps).toEqual({ ...untouched, aufg01: DAY });
  });

  test("a new node is stamped, the parent that only gains a child is not", () => {
    const result = apply([{ ref: "neu", parent: "ziel01", title: "Neu" }]);
    expect(result.stamps).toEqual({ ...untouched, [result.ids.neu!]: DAY });
  });

  test.each<[string, KnowledgeNodeInput[]]>([
    ["only the id", [{ id: "ziel01" }]],
    ["the same title", [{ id: "aufg01", title: " Aufgaben " }]],
    ["the same content", [{ id: "aufg01", content: "Erste Zeile.\n", contentMode: "replace" }]],
    ["empty appended content", [{ id: "aufg01", content: "" }]],
    ["the same status", [{ id: "task01", status: "open" }]],
    ["a stored relation again", [{ id: "task01", relations: [{ target: "aufg01" }] }]],
    ["kind topic on a plain node", [{ id: "aufg01", kind: "topic" }]],
    ["kind topic on a stamped topic", [{ id: "ziel01", kind: "topic" }]],
  ])("a call with %s changes nothing at all", (_what, inputs) => {
    const result = apply(inputs);
    expect(result.unchanged).toBe(true);
    expect(result.stamps).toEqual(untouched);
  });

  test("in a mixed call only the node that really changes is stamped", () => {
    expect(apply([{ id: "task01", status: "open" }, { id: "ziel01", content: "Im Mai." }]).stamps).toEqual({ task01: OLD, ziel01: DAY });
  });

  test("a task turned back into a topic keeps a stamp and nothing else", () => {
    expect(apply([{ id: "aufg01", status: "done" }, { id: "task01", kind: "topic" }]).stamps).toEqual({ ...untouched, aufg01: DAY, task01: DAY });
  });
});

describe("updatedAt in the Markdown file", () => {
  test("a note without ids stays byte for byte as it is when nothing changes, and the ids stay usable", () => {
    const plain = "# Notiz\r\n\r\n## Abschnitt\r\nText   \r\n";
    const id = outlineMarkdown(plain).nodes[1]!.id;
    const change = applyKnowledgeNodes(plain, [{ id, content: "Text", contentMode: "replace" }]);
    expect(change.markdown).toBe(plain);
    expect(change.ids).toEqual({ [id]: id });
    expect(change.updated).toEqual([id]);
  });

  test("a second change on the same day does not touch the metadata again", () => {
    const first = applyKnowledgeNodes(base, [{ id: "task01", status: "done" }], DAY).markdown;
    const second = applyKnowledgeNodes(first, [{ id: "task01", content: "Fertig." }], DAY).markdown;
    const line = (markdown: string) => markdown.split("\n").find((entry) => entry.startsWith("### Folien"));
    expect(line(second)).toBe(line(first)!);
  });

  test("a topic keeps only the stamp: both parsers and both serializers agree", () => {
    const written = applyKnowledgeNodes(base, [{ id: "aufg01", content: "Mehr." }], DAY).markdown;
    expect(written).toContain(`## Aufgaben <!-- bloommd:id=aufg01 --> ${meta(`{"kind":"topic","updatedAt":"${DAY}"}`)}`);
    expect(obsidianStamps(written)).toEqual(webStamps(written));
    expect(webStamps(serializeToMarkdown(parseFile("plan.md", written)))).toEqual(webStamps(written));
    expect(updateHeadingMetadata(written, "aufg01", { kind: "topic", updatedAt: OLD, citation: "weg" })).toContain(meta(`{"kind":"topic","updatedAt":"${OLD}"}`));
  });

  test("a new map has a stamped root", () => {
    const markdown = newKnowledgeMap({ title: "Neu" });
    expect(outlineMarkdown(markdown).nodes[0]!.updatedAt).toBe(localIsoDay());
  });

  test("it cannot be given as input", () => {
    expect(() => parseKnowledgeNodeInputs([{ id: "ziel01", updatedAt: DAY }])).toThrow(/unknown field "updatedAt"/);
    expect(() => parseKnowledgeNodePatch({ updatedAt: DAY }, "ziel01")).toThrow(/unknown field "updatedAt"/);
    expect(() => parseKnowledgeNodePatch({ children: [{ title: "A", updatedAt: DAY }] }, "ziel01")).toThrow(/unknown field "updatedAt"/);
  });
});

describe("reading updatedAt", () => {
  const read = (value: string) => outlineMarkdown(`# Plan <!-- bloommd:id=root01 --> ${meta(`{"kind":"task","updatedAt":${value}}`)}\n`, DAY).nodes[0]!;

  test("a known day is a field of the node, not of its metadata", () => {
    for (const day of [OLD, DAY]) {
      expect(read(`"${day}"`).updatedAt).toBe(day);
      expect(read(`"${day}"`).metadata).toEqual({ kind: "task" });
    }
  });

  test.each(['"2026-10-11"', '"2026-02-30"', '"gestern"', '"2026-1-5"', "20260101", "null"])("%s counts as unknown: no field anywhere", (value) => {
    const node = read(value);
    expect("updatedAt" in node).toBe(false);
    expect(node.metadata).toEqual({ kind: "task" });
  });

  test("a stamped topic reads like a node without metadata, also as a single node", () => {
    const detail = knowledgeNodeDetail(base, "ziel01");
    expect(detail.updatedAt).toBe(OLD);
    expect("metadata" in detail).toBe(false);
  });

  test("old maps read as before", () => {
    const node = outlineMarkdown("# Alt <!-- bloommd:id=root01 -->\n").nodes[0]!;
    expect(Object.keys(node).sort()).toEqual(["content", "id", "level", "parentId", "title"]);
  });
});

describe("a stamped topic is shown like a plain one", () => {
  test("only metadata that is nothing but the stamp counts", () => {
    expect(isUpdatedAtOnlyMetadata({ kind: "topic", updatedAt: DAY })).toBe(true);
    for (const metadata of [undefined, { kind: "topic" as const }, { kind: "task" as const, updatedAt: DAY }, { kind: "topic" as const, updatedAt: DAY, note: "N" }]) {
      expect(isUpdatedAtOnlyMetadata(metadata)).toBe(false);
    }
  });

  test("the workspace map still folds a file and its identical sole H1", () => {
    const build = (markdown: string) => [...buildWorkspaceMindMap([{ path: "Plan.md", markdown }]).nodes.values()].map((node) => node.title);
    expect(build(`# Plan ${meta(`{"kind":"topic","updatedAt":"${DAY}"}`)}\n\n## A\n`)).toEqual(build("# Plan\n\n## A\n"));
  });
});
