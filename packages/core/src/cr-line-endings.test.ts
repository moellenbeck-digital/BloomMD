import { describe, expect, test } from "bun:test";
import { hasReadableFrontmatter, parseFrontmatter, patchFrontmatterBlock } from "./frontmatter";
import { keepSource } from "./keep-source";
import { parseFile, serializeToMarkdown } from "./parser";

const save = (markdown: string) => serializeToMarkdown(parseFile("t.md", markdown));
const body = (markdown: string) => parseFrontmatter(markdown).content;
const count = (text: string, part: string) => text.split(part).length - 1;

const LINES = ["---", "title: W", "id: a1b2c3d4", "eigenes: bleibt", "---", "# W", "", "Eins", "", "## A", "", "Zwei", "Drei", "", "```", "vier", "", "fuenf", "```", ""];
const PARTS = ["# W", "Eins", "## A", "Zwei", "Drei", "vier", "fuenf", "title:", "eigenes: bleibt"];
const file = (eol: string, bom = "") => bom + LINES.join(eol);
const once = (text: string) => {
  for (const part of PARTS) expect([part, count(text, part)]).toEqual([part, 1]);
};

describe("lone CR line endings (#1369)", () => {
  test("the case from the ticket is written once and stays the same", () => {
    const first = save("# W\r\rText\r\r## A\r\rx\r");
    expect(body(first)).toBe("# W\n\nText\n\n## A\n\nx\n");
    expect(body(save(first))).toBe(body(first));
  });

  for (const [name, bom] of [["without BOM", ""], ["with BOM", "\uFEFF"]] as const) {
    test(`two saves keep every part once, ${name}`, () => {
      const first = save(file("\r", bom));
      expect(body(first)).toBe(body(save(file("\n"))));
      once(save(first));
    });

    test(`keepSource writes every part once and reads it back, ${name}`, () => {
      const previous = file("\r", bom);
      const document = parseFile("t.md", previous);
      [...document.nodes.values()][1]!.title = "B";
      const first = keepSource("t.md", previous, serializeToMarkdown(document));
      expect(first).not.toContain("\r");
      expect(first.startsWith(bom)).toBe(true);
      const second = keepSource("t.md", first, save(first));
      for (const part of PARTS) expect([part, count(second, part === "## A" ? "## B" : part)]).toEqual([part, 1]);
    });
  }

  test("a single CR inside an LF file does not shift the headings", () => {
    const first = save("# W\n\nEins\rZwei\n\n## A\n\nDrei\n");
    expect([...parseFile("t.md", first).nodes.values()].map((node) => node.title)).toEqual(["W", "A"]);
    for (const part of ["Eins", "Zwei", "## A", "Drei"]) expect(count(save(first), part)).toBe(1);
  });

  test("the YAML header is read and patched like with LF", () => {
    expect(parseFrontmatter(file("\r")).data).toEqual(parseFrontmatter(file("\n")).data);
    expect(hasReadableFrontmatter("---\ra: [\r---\rx\r")).toBe(false);
    expect(patchFrontmatterBlock(file("\r"), [["title", "Neu"]], "\n")).toBe("---\ntitle: Neu\nid: a1b2c3d4\neigenes: bleibt\n---\n");
  });

  test("LF and CRLF text is read unchanged", () => {
    for (const eol of ["\n", "\r\n"]) expect(file(eol).endsWith(parseFrontmatter(file(eol)).content)).toBe(true);
  });
});
