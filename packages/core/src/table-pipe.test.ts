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
