import { describe, expect, it } from "bun:test";
import { parseFile, serializeToMarkdown } from "./parser";

const table = "| a | b |\n| - | - |\n| x \\| y | [[Ziel\\|Alias]] |\n| `c \\| d` | **e \\| f** |";
const body = (markdown: string) => markdown.replace(/^---\n[\s\S]*?\n---\n+/, "");
const save = (markdown: string) => body(serializeToMarkdown(parseFile("t.md", markdown)));

describe("masked pipes in tables survive a save (#1265)", () => {
  it("keeps them in node content after an edit elsewhere", () => {
    const doc = parseFile("t.md", `# W\n\n## A\n\n${table}\n\n## B\n\nalt\n`);
    [...doc.nodes.values()].find((node) => node.title === "B")!.content = "neu";
    const saved = body(serializeToMarkdown(doc));
    expect(saved).toContain(table);
    expect(save(saved)).toBe(saved);
  });

  it("keeps them in the preamble and in a note without headings", () => {
    expect(save(`${table}\n\n# W\n`)).toContain(table);
    expect(save(`${table}\n`)).toContain(table);
  });

  it("keeps them in headings and leaves an escaped backslash before a pipe alone", () => {
    expect(save("# [[Ziel\\|Alias]]\n")).toContain("# [[Ziel\\|Alias]]");
    const doc = parseFile("t.md", "# W\n\n`a \\\\| b` und `c \\| d`\n");
    expect(doc.nodes.get(doc.rootId)!.content).toBe("`a \\\\| b` und `c \\| d`");
  });
});

/** Inline forms next to a masked pipe; the first five broke the earlier placeholder approach. */
const reviewForms = [
  "*kursiv*\\|x", "*a*\\|b", "[[Ziel\\|*Alias*]]", "`a`\\|*b*", "x\\|*kursiv*",
  "a*\\|b*", "2*\\|x\\|*3", "3*\\|x\\| | y*",
];
const atoms = ["x", "2*", "*a*", "_a_", "**a**", "`a`", "`a \\| b`", "[a](u)", "[a\\|b](u)", "[[Z]]", "[[Z\\|*A*]]", "![[b.png\\|200]]", "a.", "(a)", "ä", "😀", "&amp;", "~a~", "\\*", "\\\\", ""];
const combined = atoms.flatMap((left) => atoms.flatMap((right) => [`${left}\\|${right}`, `${left} \\| ${right}`]));
const nested = atoms.flatMap((atom) => [`*${atom}\\|y*`, `**y\\|${atom}**`, `[${atom}\\|y](u)`, `\`${atom}\\|y\``]);
const blocks: [string, (cell: string) => string][] = [
  ["table", (cell) => `| a | b |\n| - | - |\n| ${cell} | z |`],
  ["paragraph", (cell) => `vor ${cell} nach`],
  ["list", (cell) => `* eins\n* ${cell}`],
  ["quote", (cell) => `> [!NOTE]\n> ${cell}`],
];
// No placeholder, private-use character or generated entity may ever reach a file.
const LEAK_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFD}]|bloommd-pipe|&#/u;

describe("content with masked pipes is written back as it was (#1265)", () => {
  for (const [name, block] of blocks) {
    it(`in a ${name}`, () => {
      for (const form of [...reviewForms, ...combined, ...nested]) {
        const text = block(form).trimEnd(); // space at the end of a block is not content
        const note = `${text}\n\n# W\n\n${text}\n\n## B\n\n${text}\n`;
        const saved = save(note);
        expect(saved).not.toMatch(LEAK_RE);
        expect(saved).toBe(note);
      }
    });
  }

  it("keeps the other cells byte for byte when one cell is edited", () => {
    const rows = reviewForms.map((form) => `| ${form} |  alt  |`).join("\n");
    const doc = parseFile("t.md", `# W\n\n| a | b |\n|:--|--:|\n${rows}\n`);
    const root = doc.nodes.get(doc.rootId)!;
    const edited = root.content.replace("alt", "neu");
    root.content = edited;
    expect(body(serializeToMarkdown(doc))).toBe(`# W\n\n${edited}\n`);
  });

  it("keeps indentation, line endings and a byte order mark from shifting the slice", () => {
    for (const text of ["  * a\\|b\n    * c", "    code \\| x", "a\\|b  \r\n*c*", "- a\n\n\t\\| b"]) {
      expect(parseFile("t.md", `# W\n\n${text}\n`).nodes.values().next().value!.content).toBe(text);
    }
    expect(save("\uFEFFa\\|*b*\n")).toContain("a\\|*b*");
  });
});
