import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { applyKnowledgeNodesForTransport as applyKnowledgeNodes, KnowledgeInputError, knowledgeNodeDetail, localIsoDay, newKnowledgeMap, outlineMarkdown, parseKnowledgeNodeInputs, parseKnowledgeNodePatch, restampApprovedProposal, type KnowledgeNodeInput } from "./knowledge";
import { applyKnowledgeNodesToYDoc } from "./knowledge-yjs";
import { flattenHeadings, parseHeadingTree, renameHeading, updateHeadingMetadata } from "./obsidian-markdown";
import { parseFile, serializeToMarkdown, serializeForTransport } from "./parser";
import { isUpdatedAtOnlyMetadata } from "./types";
import { buildWorkspaceMindMap } from "./workspace-document";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";
import { yUpdateNodeMetadata } from "./yjs-operations";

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
    return { ids: change.ids, stamps: webStamps(serializeForTransport(yDocToDocument(doc))), unchanged: Buffer.from(before).equals(Buffer.from(after)) };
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
    const saved = serializeToMarkdown(parseFile("plan.md", written));
    expect(saved).not.toContain("bloommd:id=");
    expect(Object.values(webStamps(saved)).sort()).toEqual(Object.values(webStamps(written)).sort());
    expect(obsidianStamps(saved)).toEqual(webStamps(saved));
    expect(updateHeadingMetadata(written, "aufg01", { kind: "topic", updatedAt: OLD, assignee: "weg" })).toContain(meta(`{"kind":"topic","updatedAt":"${OLD}"}`));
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

/** Metadata a stamp must not lose or change: unread fields, unread values and fields a plain topic may not keep. */
const KEPT = [
  ["a topic with citation, url, due, assignee and status", `{"kind":"topic","citation":"Protokoll","url":"https://example.org","due":"2026-12-01","assignee":"Tom","status":"open"}`],
  ["a task with an unreadable due date and unknown fields", `{"kind":"task","status":"open","due":"01.12.2026","priority":"hoch"}`],
  ["an unknown status with its blockedBy", `{"kind":"task","status":"waiting","blockedBy":"Freigabe"}`],
  ["unknown fields in relations", `{"kind":"topic","relations":[{"target":"ziel01","weight":3,"updatedAt":"alt"},{"ziel":"x"}]}`],
  ["an unknown kind", `{"kind":"milestone","at":"Q1"}`],
  ["unusual spacing and escapes", `{ "kind": "task", "citation": "a --\\u003e b", "extra": {"updatedAt": 1, "list": [1.50, null]} }`],
  ["an old stamp between other fields", `{"kind":"task","updatedAt":"2026-01-15","priority":1}`],
] as const;
const BROKEN = [`{"kind":"task",}`, `{"kind":"task","citation":"offen}`] as const;

const note = (json: string) => `# Plan <!-- bloommd:id=root01 -->\r\n\r\n## Punkt <!-- bloommd:id=punkt1 --> ${meta(json)}\r\n\r\nAlt.\r\n`;
/** The JSON with only `updatedAt` set: replaced where it is, else added at the end. */
const stamped = (json: string) => json.includes('"updatedAt":"2026-01-15"')
  ? json.replace('"updatedAt":"2026-01-15"', `"updatedAt":"${DAY}"`)
  : `${json.slice(0, -1).trimEnd()},"updatedAt":"${DAY}"${json.slice(0, -1).slice(json.slice(0, -1).trimEnd().length)}}`;
const APPEND_OR_RENAME: Array<[string, KnowledgeNodeInput[]]> = [
  ["appending content", [{ id: "punkt1", content: "Nachtrag." }]],
  ["renaming", [{ id: "punkt1", title: "Neuer Punkt" }]],
  ["update_node", parseKnowledgeNodePatch({ title: "Neuer Punkt", content: "Nachtrag." }, "punkt1")],
];

describe.each(APPEND_OR_RENAME)("%s loses no metadata", (_what, inputs) => {
  test.each(KEPT)("Markdown: %s", (_name, json) => {
    const written = applyKnowledgeNodes(note(json), inputs, DAY).markdown;
    expect(written.split("\r\n").find((line) => line.startsWith("## "))!.endsWith(` <!-- bloommd:id=punkt1 --> ${meta(stamped(json))}`)).toBe(true);
  });

  test.each(BROKEN)("Markdown: broken JSON %s stays untouched, without a stamp", (json) => {
    const written = applyKnowledgeNodes(note(json), inputs, DAY).markdown;
    expect(written).toContain(` <!-- bloommd:id=punkt1 --> ${meta(json)}\r\n`);
    expect(written).not.toContain("updatedAt");
    expect(written).not.toBe(note(json));
  });

  test.each(KEPT)("Yjs: %s", (_name, json) => {
    const doc = new Y.Doc();
    documentToYDoc(parseFile("plan.md", note(json)), doc);
    // A live document may hold more than this version's parser reads; it must keep all of it.
    const stored = JSON.parse(json) as Parameters<typeof yUpdateNodeMetadata>[2];
    yUpdateNodeMetadata(doc, "punkt1", stored);
    applyKnowledgeNodesToYDoc(doc, inputs, DAY);
    expect(yDocToDocument(doc).nodes.get("punkt1")!.metadata).toEqual({ ...stored!, updatedAt: DAY });
  });
});

describe("a call that changes metadata fields", () => {
  test("leaves an unread comment alone when it asks for what is already there", () => {
    const markdown = note(BROKEN[0]);
    expect(applyKnowledgeNodes(markdown, [{ id: "punkt1", kind: "topic" }], DAY).markdown).toBe(markdown);
  });

  test("keeps every field the parser reads on a task", () => {
    const written = applyKnowledgeNodes(note(`{"kind":"task","status":"open","citation":"Protokoll","url":"https://example.org"}`), [{ id: "punkt1", status: "done" }], DAY).markdown;
    expect(parseFile("plan.md", written).nodes.get("punkt1")!.metadata).toEqual({ kind: "task", status: "done", citation: "Protokoll", url: "https://example.org", updatedAt: DAY });
  });
});

describe("titles with a Unicode line separator", () => {
  test.each([" ", " "])("are refused like a line break (%#)", (separator) => {
    const title = `Zwei${separator}Zeilen`;
    for (const call of [
      () => applyKnowledgeNodes(base, [{ id: "aufg01", title }], DAY),
      () => applyKnowledgeNodes(base, [{ title }], DAY),
      () => applyKnowledgeNodesToYDoc(documentToYDoc(parseFile("plan.md", base)), [{ id: "aufg01", title }], DAY),
      () => parseKnowledgeNodePatch({ title }, "aufg01"),
      () => newKnowledgeMap({ title }),
    ]) {
      expect(call).toThrow(KnowledgeInputError);
      expect(call).toThrow("A title must be a single line.");
    }
  });
});

describe("follow-up findings of #518 (#528)", () => {
  const TITLE = "Notiz über bloommd:meta= im Text";
  const plain = ["# Plan <!-- bloommd:id=root01 -->", "", `## ${TITLE} <!-- bloommd:id=titel01 -->`, ""].join("\n");

  test("a title that contains bloommd:meta= is stamped, and the title stays", () => {
    const written = applyKnowledgeNodes(plain, [{ id: "titel01", content: "Neu." }], DAY).markdown;
    expect(webStamps(written)).toEqual({ titel01: DAY });
    expect(obsidianStamps(written)).toEqual({ titel01: DAY });
    expect(parseFile("plan.md", written).nodes.get("titel01")!.title).toBe(TITLE);
    expect(flattenHeadings(parseHeadingTree(written)).find((node) => node.id === "titel01")!.title).toBe(TITLE);
    expect(written).toContain(`## ${TITLE} <!-- bloommd:id=titel01 --> ${meta(`{"kind":"topic","updatedAt":"${DAY}"}`)}`);
  });

  const raw = `{"kind":"topic","note":"Notiz","citation":"a --> b","updatedAt":"${OLD}"}`;
  const withArrow = ["# Plan <!-- bloommd:id=root01 -->", "", `## Alt <!-- bloommd:id=pfeil01 --> ${meta(raw)}`, ""].join("\n");

  test("renaming keeps a metadata value that contains a raw -->", () => {
    expect(renameHeading(withArrow, "pfeil01", "Neu")).toContain(`## Neu <!-- bloommd:id=pfeil01 --> ${meta(raw)}`);
    const viaTool = applyKnowledgeNodes(withArrow, [{ id: "pfeil01", title: "Neu" }], DAY).markdown;
    expect(obsidianStamps(viaTool)).toEqual({ pfeil01: DAY });
    expect(flattenHeadings(parseHeadingTree(viaTool)).find((node) => node.id === "pfeil01")!.metadata).toMatchObject({ note: "Notiz", citation: "a --> b", updatedAt: DAY });
  });

  test("a changed citation on a simple topic is stored and still there after reloading", () => {
    const written = applyKnowledgeNodes(plain, [{ id: "titel01", citation: "Protokoll 4.12." }], DAY).markdown;
    expect(flattenHeadings(parseHeadingTree(written)).find((node) => node.id === "titel01")!.metadata).toEqual({ kind: "topic", citation: "Protokoll 4.12.", updatedAt: DAY });
    expect(parseFile("plan.md", written).nodes.get("titel01")!.metadata).toMatchObject({ citation: "Protokoll 4.12." });
    expect(applyKnowledgeNodes(written, [{ id: "titel01", citation: "Neu." }], DAY).markdown).toContain('"citation":"Neu."');
  });

  describe("an approved proposal", () => {
    const APPROVED = "2026-12-04";
    const PROPOSED = "2026-12-01";
    const stamped = (markdown: string) => webStamps(markdown);

    test("a plain Markdown rename keeps unchanged descendant stamps and stamps the renamed node", () => {
      const before = `# Plan\n\n## Alt ${meta(`{"kind":"topic","updatedAt":"${OLD}"}`)}\n\nEindeutiger Inhalt.\n\n### Kind ${meta(`{"kind":"topic","updatedAt":"${OLD}"}`)}\n\nUnverändert.\n`;
      const proposed = before.replace("## Alt", "## Neu");
      const approved = restampApprovedProposal(before, proposed, APPROVED);
      const nodes = flattenHeadings(parseHeadingTree(approved));
      expect(nodes.find((node) => node.title === "Neu")!.metadata?.updatedAt).toBe(APPROVED);
      expect(nodes.find((node) => node.title === "Kind")!.metadata?.updatedAt).toBe(OLD);
      expect(approved).not.toContain("bloommd:id=");
      expect(approved).toBe(proposed.replace(`"updatedAt":"${OLD}"`, `"updatedAt":"${APPROVED}"`));
    });

    test("from the app (no stamp) shows the day of the approval on the changed nodes only", () => {
      // What a person's change in the app looks like: new text, no stamp brought along.
      const proposed = updateHeadingMetadata(base.replace("Erste Zeile.", "Geändert in der App."), "aufg01", undefined);
      const approved = restampApprovedProposal(base, proposed, APPROVED);
      expect(stamped(approved)).toEqual({ task01: OLD, ziel01: OLD, aufg01: APPROVED });
      expect(approved).toContain("Geändert in der App.");
      expect(restampApprovedProposal(base, base, APPROVED)).toBe(base);
    });

    test("a new node from the app gets the day of the approval, its parent does not", () => {
      const proposed = base.replace("## Ziel", "### Neu <!-- bloommd:id=neu001 -->\n\n## Ziel");
      expect(stamped(restampApprovedProposal(base, proposed, APPROVED))).toEqual({ task01: OLD, ziel01: OLD, neu001: APPROVED });
    });

    test("from an agent (already stamped) keeps the day of the proposal", () => {
      const proposed = applyKnowledgeNodes(base, [{ id: "aufg01", content: "Vorschlag." }, { id: "ziel01", status: "open" }], PROPOSED).markdown;
      expect(stamped(proposed)).toEqual({ task01: OLD, ziel01: PROPOSED, aufg01: PROPOSED });
      const approved = restampApprovedProposal(base, proposed, APPROVED);
      expect(approved).toBe(proposed);
      expect(stamped(approved)).toEqual({ task01: OLD, ziel01: PROPOSED, aufg01: PROPOSED });
    });

    test("a new map from an app proposal is stamped throughout; an unreadable comment stays", () => {
      const approved = restampApprovedProposal(null, plain, APPROVED);
      expect(stamped(approved)).toEqual({ titel01: APPROVED, root01: APPROVED });
      const broken = `## Kaputt <!-- bloommd:id=k1 --> ${meta('{"kind":"task",}')}`;
      expect(restampApprovedProposal(null, broken, APPROVED)).toBe(broken);
    });
  });
});
