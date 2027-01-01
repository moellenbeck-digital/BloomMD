import { describe, expect, spyOn, test } from "bun:test";
import { keepSource } from "./keep-source";
import * as parser from "./parser";
import { parseFile, serializeToMarkdown } from "./parser";
import { deleteNode, renameNode } from "./operations";
import type { MindMapDocument } from "./types";

const HEADER = [
  "---",
  "# a comment that must survive",
  "title: Map",
  "id: map-1",
  "created: 2026-01-01T00:00:00.000Z",
  "updated: 2026-01-01T00:00:00.000Z",
  "tags: [a, b]",
  "custom:   'spaced'",
  "---",
];

const FIXTURE = [
  ...HEADER,
  "",
  "Intro with snake_case.",
  "",
  "",
  "Root Setext",
  "===========",
  "",
  "1) first",
  "2) second",
  "",
  "## Alpha",
  "* star a_b and [n]",
  "* hard  ",
  "  break",
  "",
  "## Beta",
  "",
  "| a  | b |",
  "|----|---|",
  "| 1  | 2 |",
  "",
  "```",
  "## not a heading",
  "```",
  "",
  "<!--",
  "## hidden",
  "-->",
  "",
  "## Gamma",
  "",
  "last_line [x]",
  "",
].join("\n");

const node = (doc: MindMapDocument, title: string, nth = 0) => [...doc.nodes.values()].filter((entry) => entry.title === title)[nth]!;

/** Parses, applies the edit and returns what a save writes. */
function save(previous: string, edit: (doc: MindMapDocument) => MindMapDocument | void = () => {}): { written: string; model: string } {
  const parsed = parseFile("map.md", previous);
  const model = serializeToMarkdown(edit(parsed) ?? parsed);
  return { written: keepSource("map.md", previous, model), model };
}

const withoutUpdated = (text: string) => text.replace(/^updated:.*$/m, "updated: -");

/** Lines that differ, for files with the same number of lines. */
function changedLines(before: string, after: string): string[] {
  const old = before.split("\n");
  const now = after.split("\n");
  expect(now.length).toBe(old.length);
  return now.filter((line, index) => line !== old[index]);
}

/** Titles, levels and content of a file, in order. */
const outline = (text: string) => [...parseFile("map.md", text).nodes.values()].map((entry) => [entry.level, entry.title, entry.content.replace(/\r\n/g, "\n")]);

describe("keepSource (#1263)", () => {
  test("an unchanged map only gets a new updated line", () => {
    const { written } = save(FIXTURE);
    expect(withoutUpdated(written)).toBe(withoutUpdated(FIXTURE));
    expect(changedLines(FIXTURE, written)).toHaveLength(1);
  });

  test("renaming one heading changes that line and updated", () => {
    const { written } = save(FIXTURE, (doc) => renameNode(doc, node(doc, "Alpha").id, "Alpha neu"));
    const changed = changedLines(FIXTURE, written);
    expect(changed).toHaveLength(2);
    expect(changed[0]).toStartWith("updated: ");
    expect(changed[1]).toBe("## Alpha neu");
  });

  test("editing one content leaves the other blocks alone", () => {
    const { written } = save(FIXTURE, (doc) => { node(doc, "Gamma").content = "new text"; });
    expect(changedLines(FIXTURE, written).slice(1)).toEqual(["new text"]);
  });

  test("CRLF stays CRLF", () => {
    const crlf = FIXTURE.replaceAll("\n", "\r\n");
    const { written } = save(crlf, (doc) => renameNode(doc, node(doc, "Beta").id, "Beta 2"));
    expect(withoutUpdated(written.replaceAll("\r", ""))).toBe(withoutUpdated(FIXTURE.replace("## Beta", "## Beta 2")));
    expect(written.split("\r\n").length).toBe(crlf.split("\r\n").length);
    expect(written.replaceAll("\r\n", "")).not.toContain("\n");
  });

  const DOUBLES = `${HEADER.join("\n")}\n\n# R\n\n## Same\n\n* one_a\n\n## Same\n\n* two_b\n\n## Same\n\n1) equal\n\n## Same\n\n1) equal\n`;

  test("duplicate headings keep their own bytes", () => {
    const edited = save(DOUBLES, (doc) => { node(doc, "Same", 1).content = "changed"; });
    expect(changedLines(DOUBLES, edited.written).slice(1)).toEqual(["changed"]);
    const deleted = save(DOUBLES, (doc) => deleteNode(doc, node(doc, "Same", 0).id));
    expect(withoutUpdated(deleted.written)).toBe(withoutUpdated(DOUBLES.replace("## Same\n\n* one_a\n\n", "")));
    const equal = save(DOUBLES, (doc) => deleteNode(doc, node(doc, "Same", 2).id));
    expect(withoutUpdated(equal.written)).toBe(withoutUpdated(DOUBLES.replace("## Same\n\n1) equal\n\n", "")));
  });

  test("a moved node takes its bytes with it", () => {
    const { written, model } = save(FIXTURE, (doc) => { const root = node(doc, "Root Setext"); root.children = [root.children[2]!, root.children[0]!, root.children[1]!]; });
    expect(written.indexOf("## Gamma")).toBeLessThan(written.indexOf("## Alpha"));
    for (const kept of ["last_line [x]", "* star a_b and [n]", "1) first", "|----|---|", "Root Setext\n===========", "tags: [a, b]"]) expect(written).toContain(kept);
    expect(outline(written)).toEqual(outline(model));
  });

  test("a deleted node disappears and nothing else changes", () => {
    const { written } = save(FIXTURE, (doc) => deleteNode(doc, node(doc, "Alpha").id));
    expect(withoutUpdated(written)).toBe(withoutUpdated(FIXTURE.replace("## Alpha\n* star a_b and [n]\n* hard  \n  break\n\n", "")));
  });

  test("changed tags replace only that line", () => {
    const { written } = save(FIXTURE, (doc) => { doc.frontmatter.tags = ["c"]; });
    expect(written).toContain("# a comment that must survive\ntitle: Map\nid: map-1\n");
    expect(written).toContain("custom:   'spaced'\n---\n");
    expect(parseFile("map.md", written).frontmatter.tags).toEqual(["c"]);
  });

  test("a file without id gets id and created, the body stays", () => {
    const plain = "# R\n\n* a_b\n";
    const { written } = save(plain);
    expect(written).toMatch(/^---\nid: \S+\ncreated: \S+\n---\n# R\n\n\* a_b\n$/);
  });

  test("a file without heading keeps its text", () => {
    const plain = "---\nid: map-1\ncreated: 2026-01-01T00:00:00.000Z\n---\n* a_b\n";
    const parsed = parseFile("map.md", plain);
    const { written } = save(plain);
    expect(outline(written)).toEqual([...parsed.nodes.values()].map((entry) => [entry.level, entry.title, entry.content]));
  });

  // Safety net: X has no blank line before the next heading. Moving the Setext block behind it would
  // read "foo S" as one heading, so the old bytes must not be used.
  test("falls back to the plain save when the kept bytes would change the map", () => {
    const tight = "---\nid: map-1\n---\n# R\n## X\nfoo\n## Y\n\nbar\n\nS\n-\nbaz\n";
    const { written, model } = save(tight, (doc) => { const root = node(doc, "R"); root.children = [root.children[0]!, root.children[2]!, root.children[1]!]; });
    expect(written).toBe(model);
  });

  /** The texts keepSource parses for one save. */
  function parsed(previous: string, edit: (doc: MindMapDocument) => MindMapDocument | void): { texts: string[]; written: string; model: string } {
    const doc = parseFile("map.md", previous);
    const model = serializeToMarkdown(edit(doc) ?? doc);
    const spy = spyOn(parser, "parseMarkdown");
    try {
      const written = keepSource("map.md", previous, model);
      return { texts: spy.mock.calls.map(([text]) => text), written, model };
    } finally {
      spy.mockRestore();
    }
  }

  test("every text is parsed once", () => {
    const { texts, written } = parsed(FIXTURE, (doc) => renameNode(doc, node(doc, "Alpha").id, "Alpha neu"));
    // The file, its normal form, the new map and the text to write; the check of the last two adds none.
    expect(texts).toHaveLength(4);
    expect(new Set(texts).size).toBe(4);
    expect(written).toContain("## Alpha neu\n* star a_b");
  });

  test("a file in the serializer's own form is checked without reading the result again", () => {
    const own = serializeToMarkdown(parseFile("map.md", "---\ntitle: Map\nid: map-1\n---\n# R\n\n## A\n\n- one\n\n## B\n\ntwo\n"));
    const { texts, written, model } = parsed(own, (doc) => renameNode(doc, node(doc, "A").id, "A2"));
    expect(texts).toHaveLength(2);
    expect(withoutUpdated(written)).toBe(withoutUpdated(model));
    expect(withoutUpdated(written)).toBe(withoutUpdated(own.replace("## A", "## A2")));
  });

  // Same Markdown below the header is not enough: here the header differs (no `title` line), so both are read.
  test("a different header is still compared by reading both", () => {
    const own = "---\nid: map-1\ncreated: 2026-01-01T00:00:00.000Z\n---\n# R\n\nfoo\n";
    const { texts, written } = parsed(own, (doc) => { node(doc, "R").content = "bar"; });
    expect(texts).toEqual(["# R\n\nfoo\n", "# R\n\nbar\n"]);
    expect(written).toBe(own.replace("foo", "bar"));
  });

  test("an unreadable previous file gives the plain save", () => {
    expect(keepSource("map.md", "---\n: [\n---\n# R\n", "# R\n")).toBe("# R\n");
  });
});
