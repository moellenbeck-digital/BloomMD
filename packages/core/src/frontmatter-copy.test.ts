import { describe, expect, test } from "bun:test";
import { parseFrontmatter, withNewDocumentId } from "./frontmatter";

describe("withNewDocumentId: a copy is a note of its own", () => {
  test("replaces only the id line, comments, order and CRLF stay", () => {
    const original = '---\r\ntitle: a # keep\r\nid: "original-1"\r\nfremd:\r\n  id: nested\r\n---\r\n# a\r\n\r\nid: in the text\r\n';
    const copy = withNewDocumentId(original);
    const id = parseFrontmatter(copy).data.id;
    expect(typeof id).toBe("string");
    expect(id).not.toBe("original-1");
    expect(copy.replace(/^id: .*$/m, 'id: "original-1"\r').replace(/\r\r/g, "\r")).toBe(original);
  });

  test("two copies get different ids", () => {
    const original = "---\nid: original-1\n---\n# a\n";
    expect(withNewDocumentId(original)).not.toBe(withNewDocumentId(original));
  });

  test("without a readable id the text stays as it is", () => {
    for (const text of ["# a\n", "---\ntitle: a\n---\n# a\n", "---\ntitle: [\n---\n# a\n", '---\n"id": original-1\n---\n# a\n']) {
      expect(withNewDocumentId(text)).toBe(text);
    }
  });
});
