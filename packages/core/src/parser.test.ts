import { describe, expect, test } from "bun:test";
import { closeOpenFence, parseFile, serializeToMarkdown, stripBloomMdComments } from "./parser";
import { addNode, deleteNode, moveNode, renameNode } from "./operations";

const SAMPLE_MD = `---
title: Mein Projekt
id: "8f3a2b1c"
created: "2026-04-06T10:00:00Z"
updated: "2026-04-06T14:30:00Z"
tags:
  - projekt
  - architektur
layout:
  direction: LR
---

# Mein Projekt

Übersicht zum Projekt.

## Architektur

Details zur Architektur mit **fetter Schrift**.

### Frontend

React-basiert.

### Backend

Node.js mit Bun.

## Zeitplan

- Q1: Prototyp
- Q2: Beta
`;

describe("parseFile", () => {
  test("parses YAML frontmatter without executable tags and accepts a BOM", () => {
    const doc = parseFile("safe.md", `\uFEFF---\ntitle: Safe\ntags: [one, two]\n---\n# Safe\n`);
    expect(doc.frontmatter.title).toBe("Safe");
    expect(doc.frontmatter.tags).toEqual(["one", "two"]);
    expect(() => parseFile("unsafe.md", `---\ntitle: !!js/function 'function () {}'\n---\n# Unsafe\n`)).toThrow();
  });

  test("supports CommonMark setext headings", () => {
    const doc = parseFile("commonmark.md", "Project\n=======\n\nIntro.\n\nDetails\n-------\n\nBody.\n");
    const root = doc.nodes.get(doc.rootId)!;
    expect(root.title).toBe("Project");
    expect(root.level).toBe(1);
    expect(root.children).toHaveLength(1);
    expect(doc.nodes.get(root.children[0]!)?.title).toBe("Details");
  });

  test("does not turn headings in code, HTML, blockquotes, or escaped text into map nodes", () => {
    const markdown = `# Root

> ## Quoted heading

    ## Indented code

\`\`\`md
## Fenced code
\`\`\`

<section>
## Raw HTML text
</section>

\\## Escaped heading
`;
    const doc = parseFile("commonmark.md", markdown);
    expect(doc.nodes.size).toBe(1);
    const content = doc.nodes.get(doc.rootId)!.content;
    expect(content).toContain("Quoted heading");
    expect(content).toContain("Fenced code");
  });

  test("preserves CommonMark reference links and nested list content through a roundtrip", () => {
    const markdown = `# Sources

- Parent
  - Child with [CommonMark][spec]

[spec]: https://spec.commonmark.org/0.31.2/ "Specification"
`;
    const parsed = parseFile("commonmark.md", markdown);
    const reparsed = parseFile("commonmark.md", serializeToMarkdown(parsed));
    expect(reparsed.nodes.get(reparsed.rootId)!.content).toContain("[CommonMark][spec]");
    expect(reparsed.nodes.get(reparsed.rootId)!.content).toContain("https://spec.commonmark.org/0.31.2/");
  });
  test("parses frontmatter correctly", () => {
    const doc = parseFile("test.md", SAMPLE_MD);

    expect(doc.frontmatter.title).toBe("Mein Projekt");
    expect(doc.frontmatter.id).toBe("8f3a2b1c");
    expect(doc.frontmatter.tags).toEqual(["projekt", "architektur"]);
    expect(doc.frontmatter.layout?.direction).toBe("LR");
  });

  test("creates correct tree structure", () => {
    const doc = parseFile("test.md", SAMPLE_MD);

    expect(doc.nodes.size).toBe(5);

    const root = doc.nodes.get(doc.rootId)!;
    expect(root.title).toBe("Mein Projekt");
    expect(root.level).toBe(1);
    expect(root.parentId).toBeNull();
    expect(root.children).toHaveLength(2);

    // Architektur node
    const archId = root.children[0]!;
    const arch = doc.nodes.get(archId)!;
    expect(arch.title).toBe("Architektur");
    expect(arch.level).toBe(2);
    expect(arch.parentId).toBe(doc.rootId);
    expect(arch.children).toHaveLength(2);

    // Frontend node
    const frontendId = arch.children[0]!;
    const frontend = doc.nodes.get(frontendId)!;
    expect(frontend.title).toBe("Frontend");
    expect(frontend.level).toBe(3);
    expect(frontend.parentId).toBe(archId);
    expect(frontend.children).toHaveLength(0);

    // Backend node
    const backendId = arch.children[1]!;
    const backend = doc.nodes.get(backendId)!;
    expect(backend.title).toBe("Backend");
    expect(backend.level).toBe(3);

    // Zeitplan node
    const zeitplanId = root.children[1]!;
    const zeitplan = doc.nodes.get(zeitplanId)!;
    expect(zeitplan.title).toBe("Zeitplan");
    expect(zeitplan.level).toBe(2);
    expect(zeitplan.parentId).toBe(doc.rootId);
  });

  test("extracts node content", () => {
    const doc = parseFile("test.md", SAMPLE_MD);

    const root = doc.nodes.get(doc.rootId)!;
    expect(root.content).toContain("Übersicht zum Projekt");

    const archId = root.children[0]!;
    const arch = doc.nodes.get(archId)!;
    expect(arch.content).toContain("fetter Schrift");

    const zeitplanId = root.children[1]!;
    const zeitplan = doc.nodes.get(zeitplanId)!;
    expect(zeitplan.content).toContain("Q1: Prototyp");
    expect(zeitplan.content).toContain("Q2: Beta");
  });

  test("handles markdown with no headings", () => {
    const md = `---
title: Notiz
id: abc123
created: "2026-04-06T10:00:00Z"
updated: "2026-04-06T10:00:00Z"
---

Just some plain text without headings.
`;
    const doc = parseFile("notiz.md", md);

    expect(doc.nodes.size).toBe(1);
    const root = doc.nodes.get(doc.rootId)!;
    expect(root.title).toBe("Notiz");
    expect(root.content).toContain("plain text without headings");
  });

  test("normalizes missing frontmatter and preserves custom YAML fields", () => {
    const bare = parseFile("notes/weekly.md", "# Weekly\n");
    expect(bare.frontmatter.title).toBe("weekly");
    expect(bare.frontmatter.id.length).toBeGreaterThan(0);
    expect(bare.frontmatter.created.length).toBeGreaterThan(0);

    const custom = parseFile("custom.md", "---\ntitle: Custom\nowner: Ada\n---\n# Custom\n");
    const roundtrip = serializeToMarkdown(custom);
    expect(roundtrip).toContain("owner: Ada");
  });

  test("keeps PDF source nodes and the citekey byte-stable through a roundtrip", () => {
    const md = `---
title: Smith 2020
id: smith20
created: "2026-04-06T10:00:00Z"
updated: "2026-04-06T10:00:00Z"
citekey: smith2020
author: Smith, A.
year: 2020
---

# Smith 2020

## Introduction page

[[papers/smith.pdf#page=3]]

> First sentence of the quote.
>
> Second paragraph with *emphasis* and a [link](https://example.org).
`;
    const doc = parseFile("smith.md", md);
    expect((doc.frontmatter as unknown as Record<string, unknown>).citekey).toBe("smith2020");
    const node = [...doc.nodes.values()].find((entry) => entry.title === "Introduction page");
    expect(node?.content).toContain("[[papers/smith.pdf#page=3]]");
    expect(node?.content).toContain("> First sentence of the quote.");
    const again = parseFile("smith.md", serializeToMarkdown(doc));
    expect([...again.nodes.values()].find((entry) => entry.title === "Introduction page")?.content).toBe(node?.content);
    expect(again.frontmatter).toMatchObject({ citekey: "smith2020", author: "Smith, A.", year: 2020 });
  });

  test("handles level jumps (## directly under #, then ####)", () => {
    const md = `---
title: Jump Test
id: jump1
created: "2026-04-06T10:00:00Z"
updated: "2026-04-06T10:00:00Z"
---

# Root

## Level 2

#### Level 4 directly
`;
    const doc = parseFile("jump.md", md);

    expect(doc.nodes.size).toBe(3);
    const root = doc.nodes.get(doc.rootId)!;
    const l2 = doc.nodes.get(root.children[0]!)!;
    expect(l2.title).toBe("Level 2");

    // Level 4 becomes child of Level 2 (closest ancestor with lower level)
    const l4 = doc.nodes.get(l2.children[0]!)!;
    expect(l4.title).toBe("Level 4 directly");
    expect(l4.level).toBe(4);
    expect(l4.parentId).toBe(l2.id);
  });

  test("uses persisted BloomMD node ids from heading comments", () => {
    const md = `---
title: Stable
id: stable
created: "2026-04-06T10:00:00Z"
updated: "2026-04-06T10:00:00Z"
---

# Stable <!-- bloommd:id=root-node -->

## Branch <!-- bloommd:id=branch-node -->
`;
    const doc = parseFile("stable.md", md);
    const root = doc.nodes.get(doc.rootId)!;
    const branch = doc.nodes.get(root.children[0]!)!;

    expect(root.id).toBe("root-node");
    expect(root.title).toBe("Stable");
    expect(branch.id).toBe("branch-node");
    expect(branch.title).toBe("Branch");
  });
});

describe("serializeToMarkdown", () => {
  test("roundtrips typed node metadata without exposing a proprietary file format", () => {
    const doc = parseFile("typed.md", "# Portal <!-- bloommd:id=portal --> <!-- bloommd:meta={\"kind\":\"web\",\"url\":\"https://example.com\",\"previewTitle\":\"Example\",\"previewDescription\":\"A preview\",\"previewImage\":\"https://example.com/preview.png\"} -->\n\nOpen the roadmap.\n");
    const node = doc.nodes.get("portal")!;

    expect(node.metadata).toEqual({ kind: "web", url: "https://example.com", previewTitle: "Example", previewDescription: "A preview", previewImage: "https://example.com/preview.png" });

    const reparsed = parseFile("typed.md", serializeToMarkdown(doc));
    expect(reparsed.nodes.get(reparsed.rootId)!.metadata).toEqual(node.metadata);
  });

  test("ignores malformed or unsupported node metadata", () => {
    const doc = parseFile("typed.md", "# Safe <!-- bloommd:meta={\"kind\":\"script\",\"url\":\"javascript:alert(1)\"} -->\n");
    expect(doc.nodes.get(doc.rootId)!.metadata).toBeUndefined();
  });
  test("roundtrip preserves structure", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    const serialized = serializeToMarkdown(doc);
    const reparsed = parseFile("test.md", serialized);

    expect(reparsed.nodes.size).toBe(doc.nodes.size);
    expect(reparsed.frontmatter.title).toBe(doc.frontmatter.title);
    expect(reparsed.frontmatter.id).toBe(doc.frontmatter.id);
    expect(reparsed.frontmatter.tags).toEqual(doc.frontmatter.tags);

    // Verify tree structure matches
    const origRoot = doc.nodes.get(doc.rootId)!;
    const newRoot = reparsed.nodes.get(reparsed.rootId)!;
    expect(newRoot.title).toBe(origRoot.title);
    expect(newRoot.children.length).toBe(origRoot.children.length);
  });

  test("roundtrip preserves content", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    const serialized = serializeToMarkdown(doc);
    const reparsed = parseFile("test.md", serialized);

    const origRoot = doc.nodes.get(doc.rootId)!;
    const newRoot = reparsed.nodes.get(reparsed.rootId)!;
    expect(newRoot.content).toBe(origRoot.content);

    // Check Zeitplan list content survives roundtrip
    const newZeitplan = reparsed.nodes.get(newRoot.children[1]!)!;
    expect(newZeitplan.content).toContain("Q1: Prototyp");
    expect(newZeitplan.content).toContain("Q2: Beta");
  });

  test("roundtrip preserves tables, code blocks, images, and links", () => {
    const md = `---
title: Rich Markdown
id: rich-md
created: "2026-04-06T10:00:00Z"
updated: "2026-04-06T10:00:00Z"
---

# Rich Markdown

Intro with [a link](https://bloommd.app) and an image:

![Diagram](./assets/diagram.png)

| Name | Status |
| ---- | ------ |
| Core | Ready  |

\`\`\`ts
const answer: number = 42;
\`\`\`
`;
    const doc = parseFile("rich.md", md);
    const serialized = serializeToMarkdown(doc);
    const reparsed = parseFile("rich.md", serialized);
    const root = reparsed.nodes.get(reparsed.rootId)!;

    expect(root.content).toContain("[a link](https://bloommd.app)");
    expect(root.content).toContain("![Diagram](./assets/diagram.png)");
    expect(root.content).toContain("| Name | Status |");
    expect(root.content).toContain("const answer: number = 42;");
  });

  test("updates the 'updated' timestamp", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    const serialized = serializeToMarkdown(doc);

    const reparsed = parseFile("test.md", serialized);
    expect(reparsed.frontmatter.updated).not.toBe("2026-04-06T14:30:00Z");
  });

  test("writes Markdown without node ID comments", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    const serialized = serializeToMarkdown(doc);
    const root = doc.nodes.get(doc.rootId)!;

    expect(serialized).toContain("# Mein Projekt\n");
    expect(serialized).not.toContain("bloommd:id=");
    const reparsed = parseFile("test.md", serialized);
    expect(reparsed.rootId).toBe(root.id);
  });

  test("preserves Markdown before the first heading", () => {
    const markdown = `Intro paragraph with [context](https://example.com).\n\n> Important preface\n\n# Main\n\nBody.`;
    const serialized = serializeToMarkdown(parseFile("preamble.md", markdown));

    expect(serialized).toContain("Intro paragraph with [context](https://example.com).");
    expect(serialized).toContain("> Important preface");
    expect(serialized.indexOf("Intro paragraph")).toBeLessThan(serialized.indexOf("# Main"));
  });

  test("preserves every top-level heading tree", () => {
    const markdown = `# First\n\nFirst body.\n\n## First child\n\n# Second\n\nSecond body.\n\n## Second child`;
    const serialized = serializeToMarkdown(parseFile("forest.md", markdown));
    const reparsed = parseFile("forest.md", serialized);
    const topLevelTitles = Array.from(reparsed.nodes.values())
      .filter((node) => node.parentId === null)
      .map((node) => node.title);

    expect(topLevelTitles).toEqual(["First", "Second"]);
    expect(serialized).toContain("First body.");
    expect(serialized).toContain("Second body.");
  });
});

describe("operations", () => {
  test("addNode creates a child", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    const root = doc.nodes.get(doc.rootId)!;
    const before = root.children.length;

    const newNode = addNode(doc, doc.rootId, "Neuer Bereich", "Inhalt");

    expect(root.children.length).toBe(before + 1);
    expect(newNode.parentId).toBe(doc.rootId);
    expect(newNode.level).toBe(2);
    expect(newNode.title).toBe("Neuer Bereich");
    expect(newNode.content).toBe("Inhalt");
    expect(doc.nodes.get(newNode.id)).toBe(newNode);
  });

  test("deleteNode removes node and descendants", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    const root = doc.nodes.get(doc.rootId)!;
    const archId = root.children[0]!;
    const arch = doc.nodes.get(archId)!;
    const descendantCount = arch.children.length; // Frontend + Backend

    deleteNode(doc, archId);

    expect(doc.nodes.has(archId)).toBe(false);
    expect(root.children).not.toContain(archId);
    // All descendants gone too
    for (const childId of arch.children) {
      expect(doc.nodes.has(childId)).toBe(false);
    }
    expect(doc.nodes.size).toBe(5 - 1 - descendantCount);
  });

  test("deleteNode throws on root", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    expect(() => deleteNode(doc, doc.rootId)).toThrow("Cannot delete root");
  });

  test("moveNode reparents and updates levels", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    const root = doc.nodes.get(doc.rootId)!;
    const archId = root.children[0]!;
    const arch = doc.nodes.get(archId)!;
    const frontendId = arch.children[0]!;
    const zeitplanId = root.children[1]!;

    // Move Frontend under Zeitplan
    moveNode(doc, frontendId, zeitplanId);

    const frontend = doc.nodes.get(frontendId)!;
    expect(frontend.parentId).toBe(zeitplanId);
    expect(frontend.level).toBe(3); // Zeitplan is level 2, so Frontend becomes 3
    expect(arch.children).not.toContain(frontendId);

    const zeitplan = doc.nodes.get(zeitplanId)!;
    expect(zeitplan.children).toContain(frontendId);
  });

  test("moveNode prevents circular move", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    const root = doc.nodes.get(doc.rootId)!;
    const archId = root.children[0]!;
    const arch = doc.nodes.get(archId)!;
    const frontendId = arch.children[0]!;

    // Moving Architektur under its own child Frontend should fail
    expect(() => moveNode(doc, archId, frontendId)).toThrow("own subtree");
  });

  test("renameNode changes title", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    const root = doc.nodes.get(doc.rootId)!;

    renameNode(doc, doc.rootId, "Neuer Name");
    expect(root.title).toBe("Neuer Name");
  });

  test("added node survives roundtrip", () => {
    const doc = parseFile("test.md", SAMPLE_MD);
    addNode(doc, doc.rootId, "Neuer Bereich", "Neuer Inhalt");

    const serialized = serializeToMarkdown(doc);
    const reparsed = parseFile("test.md", serialized);

    expect(reparsed.nodes.size).toBe(6);

    // Find the new node by title
    const newNode = [...reparsed.nodes.values()].find(
      (n) => n.title === "Neuer Bereich",
    );
    expect(newNode).toBeDefined();
    expect(newNode!.content).toBe("Neuer Inhalt");
  });
});

describe("heading fidelity", () => {
  const roundtripTitle = (raw: string) => {
    const doc = parseFile("fidelity.md", raw);
    return serializeToMarkdown(doc)
      .split("\n")
      .find((line) => line.startsWith("#"))
      ?.replace(/\s*<!--\s*bloommd:id=[^>]*-->\s*/, "");
  };

  test("preserves links in headings across a save", () => {
    expect(roundtripTitle("# [Spec](https://example.com/a)\n")).toBe("# [Spec](https://example.com/a)");
  });

  test("preserves inline code, emphasis and strong in headings", () => {
    expect(roundtripTitle("# Uses `remark` here\n")).toBe("# Uses `remark` here");
    expect(roundtripTitle("# **Bold** and *soft*\n")).toBe("# **Bold** and *soft*");
  });

  test("reads Setext headings and keeps their inline markup", () => {
    const doc = parseFile("setext.md", "Project [Docs](https://example.com)\n===\n\n## Child\n");
    const titles = [...doc.nodes.values()].map((node) => node.title);
    expect(titles).toContain("Project [Docs](https://example.com)");
    expect(titles).toContain("Child");
  });

  test("drops an ATX closing sequence but keeps a trailing hash without space", () => {
    expect(parseFile("a.md", "# Title ###\n").nodes.values().next().value?.title).toBe("Title");
    expect(parseFile("b.md", "# Title#\n").nodes.values().next().value?.title).toBe("Title#");
  });

  test("never leaks the bloommd id comment into the title", () => {
    const doc = parseFile("c.md", "# Title <!-- bloommd:id=keepme -->\n");
    expect(doc.nodes.get("keepme")?.title).toBe("Title");
  });
});

describe("concept map metadata", () => {
  const markdown = [
    "# Wirtschaft <!-- bloommd:id=w --> <!-- bloommd:meta={\"kind\":\"topic\",\"note\":\"Wirtschaft\",\"relations\":[{\"target\":\"a\",\"label\":\"braucht\"},{\"target\":\"u\"},{\"target\":\"\"},{\"label\":\"no target\"}]} -->",
    "",
    "## Arbeit <!-- bloommd:id=a -->",
    "",
    "## Unternehmen <!-- bloommd:id=u -->",
    "",
  ].join("\n");

  test("keeps the linked note and well-formed relations", () => {
    const node = parseFile("map.md", markdown).nodes.get("w");
    expect(node?.metadata).toEqual({
      kind: "topic",
      note: "Wirtschaft",
      relations: [{ target: "a", label: "braucht" }, { target: "u" }],
    });
  });

  test("round-trips them through the desktop and web serializer", () => {
    const again = parseFile("map.md", serializeToMarkdown(parseFile("map.md", markdown)));
    expect(again.nodes.get(again.rootId)?.metadata?.note).toBe("Wirtschaft");
    expect(again.nodes.get(again.rootId)?.metadata?.relations?.map((relation) => ({ ...relation, target: again.nodes.get(relation.target)?.title }))).toEqual([{ target: "Arbeit", label: "braucht" }, { target: "Unternehmen" }]);
  });
});

describe("stripBloomMdComments", () => {
  test("removes a bloommd:id comment together with the space before it", () => {
    expect(stripBloomMdComments("## Entscheidung <!-- bloommd:id=abc123 -->\n\n- Entscheid: bestätigt")).toBe(
      "## Entscheidung\n\n- Entscheid: bestätigt",
    );
  });

  test("removes a bloommd:meta comment", () => {
    expect(stripBloomMdComments('## Aufgabe <!-- bloommd:meta={"kind":"task","status":"open"} -->\ntext')).toBe("## Aufgabe\ntext");
  });

  test("removes several comments in one line and leaves no trailing space", () => {
    expect(stripBloomMdComments('## Titel <!-- bloommd:id=a1 --> <!-- bloommd:meta={"kind":"topic"} -->\nrest')).toBe("## Titel\nrest");
  });

  test("keeps the text after a comment that sits mid-line", () => {
    expect(stripBloomMdComments("vorher <!-- bloommd:id=a1 --> nachher")).toBe("vorher nachher");
  });

  test("keeps ordinary HTML comments", () => {
    const text = "## Titel <!-- TODO: prüfen -->\n<!-- bloommd ohne Schlüssel -->";
    expect(stripBloomMdComments(text)).toBe(text);
  });

  test("keeps blank lines and CRLF line breaks", () => {
    expect(stripBloomMdComments("# A <!-- bloommd:id=a -->\r\n\r\nText\r\n")).toBe("# A\r\n\r\nText\r\n");
  });

  test("returns text without BloomMD comments unchanged", () => {
    const text = "# Titel  \n\n- Punkt mit zwei Leerzeichen  \n";
    expect(stripBloomMdComments(text)).toBe(text);
  });
});

describe("closeOpenFence (#863)", () => {
  test("closes an open backtick fence with the same marker", () => {
    expect(closeOpenFence("Text\n\n```js\ncode")).toBe("Text\n\n```js\ncode\n```");
    expect(closeOpenFence("````\ncode\n```")).toBe("````\ncode\n```\n````");
    expect(closeOpenFence("~~~\ncode\n\n\n")).toBe("~~~\ncode\n~~~");
  });
  test("leaves closed fences and plain text unchanged", () => {
    for (const text of ["", "Text", "```\ncode\n```", "~~~\ncode\n~~~~", "```\na\n```\n\n```\nb\n```", "``` a`b", "    ```\n    code"]) {
      expect(closeOpenFence(text)).toBe(text);
    }
  });
  test("a shorter or different marker does not close the fence", () => {
    expect(closeOpenFence("````\ncode\n```")).toContain("\n````");
    expect(closeOpenFence("```\ncode\n~~~")).toBe("```\ncode\n~~~\n```");
  });
  test("a node with an open fence keeps the following headings after a round trip", () => {
    const document = parseFile("a.md", "# A\n\n## B\n\n## C\n");
    const b = [...document.nodes.values()].find((node) => node.title === "B")!;
    b.content = "```js\nconst x = 1;";
    const reloaded = parseFile("a.md", serializeToMarkdown(document));
    expect([...reloaded.nodes.values()].map((node) => node.title)).toEqual(["A", "B", "C"]);
  });
});

describe("closeOpenFence keeps list and HTML context intact (#863)", () => {
  const titlesAfterSave = (content: string) => {
    const document = parseFile("a.md", "# W\n\n## A\n\n## B\n\n## C\n");
    [...document.nodes.values()].find((node) => node.title === "A")!.content = content;
    const saved = serializeToMarkdown(document);
    return { saved, titles: [...parseFile("a.md", saved).nodes.values()].map((node) => node.title) };
  };

  // An open fence inside a list item ends with the list item; a closing line at column 0 would
  // open a new block and swallow the following headings.
  const listCases: Array<[string, string]> = [
    ["dash item, 2 spaces", "- item\n  ```js\n  code"],
    ["dash item, 3 spaces", "- item\n   ```\n   code"],
    ["task item", "- [ ] task\n  ```\n  code"],
    ["done task item", "- [x] task\n  ```\n  code"],
    ["numbered item, 3 spaces", "1. step\n   ```\n   code"],
    ["numbered item, tilde fence", "1. step\n   ~~~\n   code"],
    ["nested list", "- a\n  - b\n    ```\n    code"],
  ];
  for (const [name, content] of listCases) {
    test(`${name}: following headings survive and the text is unchanged`, () => {
      const { saved, titles } = titlesAfterSave(content);
      expect(titles).toEqual(["W", "A", "B", "C"]);
      expect(saved).toContain(content);
      expect(closeOpenFence(content)).toBe(content);
    });
  }

  test("an open HTML comment is left unchanged", () => {
    for (const content of ["<!--\n```\ncode", "<!-- c\n```"]) {
      expect(closeOpenFence(content)).toBe(content);
    }
  });

  test("top level still closes, including 1-3 spaces of indentation", () => {
    for (const content of ["```js\ncode", "~~~\ncode", "  ```\ncode", "   ```\ncode"]) {
      const { titles } = titlesAfterSave(content);
      expect(titles).toEqual(["W", "A", "B", "C"]);
      expect(closeOpenFence(content)).not.toBe(content);
    }
  });

  test("closing is idempotent", () => {
    for (const content of ["```js\ncode", "  ```\ncode", "- item\n  ```\n  code", "<!--\n```"]) {
      const once = closeOpenFence(content);
      expect(closeOpenFence(once)).toBe(once);
    }
  });

  test("repeated save and reload keeps every node and settles after one pass", () => {
    // The Markdown parser itself normalises an open fence in a list item on the first reload, so the
    // text may change once; from then on it is stable and no heading is lost.
    const stripUpdated = (text: string) => text.replace(/^updated:.*$/m, "");
    for (const [, content] of [...listCases, ["top", "```js\ncode"] as [string, string]]) {
      const first = titlesAfterSave(content).saved;
      const second = serializeToMarkdown(parseFile("a.md", first));
      const third = serializeToMarkdown(parseFile("a.md", second));
      expect([...parseFile("a.md", third).nodes.values()].map((node) => node.title)).toEqual(["W", "A", "B", "C"]);
      expect(stripUpdated(third)).toBe(stripUpdated(second));
    }
  });
});
