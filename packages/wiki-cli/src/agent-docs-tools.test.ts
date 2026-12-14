/**
 * Ticket #893 — the help page "agent-wissen" (DE and EN) names the tools of the MCP server. The count in the sentence and the
 * `bloommd_*` names in the "Werkzeuge"/"Tools" section must match `KNOWLEDGE_TOOLS`, so a new or removed tool cannot leave the
 * page behind with a stale number (it said 19 once the server had 27).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KNOWLEDGE_TOOLS } from "./knowledge-mcp";

const DOCS_DIR = join(import.meta.dir, "..", "..", "..", "apps", "marketing", "content", "docs");

type Page = { file: string; heading: string; writingMarker: RegExp; count: RegExp };

const PAGES: Page[] = [
  { file: "agent-wissen.md", heading: "## Werkzeuge", writingMarker: /^Schreibend/m, count: /bietet (\d+) Werkzeuge[^\n]*?davon (\d+) lesend und (\d+) schreibend/ },
  { file: "agent-wissen-en.md", heading: "## Tools", writingMarker: /^Writing/m, count: /offers (\d+) tools[^\n]*?(\d+) of them reading and (\d+) writing/ },
];

/** The section from its `##` heading up to the next heading of any level. */
function toolSection(markdown: string, heading: string): string {
  const start = markdown.split("\n").findIndex((line) => line === heading);
  expect(start, `heading ${heading} not found`).toBeGreaterThanOrEqual(0);
  const lines = markdown.split("\n").slice(start + 1);
  const end = lines.findIndex((line) => /^#{1,6} /.test(line));
  return (end < 0 ? lines : lines.slice(0, end)).join("\n");
}

function names(text: string): string[] {
  return [...text.matchAll(/`(bloommd_[a-z_]+)`/g)].map((match) => match[1] ?? "");
}

const codeNames = KNOWLEDGE_TOOLS.map((tool) => tool.name);

describe("help page agent-wissen matches KNOWLEDGE_TOOLS", () => {
  test("the server has tools and unique names", () => {
    expect(codeNames.length).toBeGreaterThan(0);
    expect(new Set(codeNames).size).toBe(codeNames.length);
  });

  for (const page of PAGES) {
    describe(page.file, () => {
      const markdown = readFileSync(join(DOCS_DIR, page.file), "utf8");
      const section = toolSection(markdown, page.heading);

      test("stays a draft", () => {
        expect(markdown.split("\n").slice(0, 10)).toContain("draft: true");
      });

      test("names exactly the tools of the server, each once", () => {
        const listed = names(section);
        expect(new Set(listed).size, `duplicates in ${page.file}: ${listed.filter((name, index) => listed.indexOf(name) !== index).join(", ")}`).toBe(listed.length);
        expect([...listed].sort()).toEqual([...codeNames].sort());
      });

      test("states the total and the split between reading and writing tools", () => {
        const match = page.count.exec(section);
        expect(match, `no count sentence in ${page.file}`).not.toBeNull();
        const total = Number(match?.[1]);
        const reading = Number(match?.[2]);
        const writing = Number(match?.[3]);
        expect(total).toBe(codeNames.length);
        expect(reading + writing).toBe(total);
        const marker = page.writingMarker.exec(section);
        expect(marker, `no writing paragraph in ${page.file}`).not.toBeNull();
        const split = marker?.index ?? 0;
        expect(names(section.slice(0, split)).length).toBe(reading);
        expect(names(section.slice(split)).length).toBe(writing);
      });
    });
  }
});
