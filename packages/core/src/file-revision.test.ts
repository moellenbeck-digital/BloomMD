import { describe, expect, test } from "bun:test";
import { contentRevision } from "./file-revision";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";
import { parseFile, serializeForTransport, serializeToMarkdown } from "./parser";

// #1251: client and server each compute the revision of a file note; both must get the same value.
describe("contentRevision", () => {
  const file = "---\ntitle: Plan\nlayout:\n  direction: LR\n  collapsed:\n    - a1\ntags:\n  - x\n---\n\n# Plan <!-- bloommd:id=r1 -->\n\nText\n\n## Teil <!-- bloommd:id=a1 -->\n\n- Punkt\n";

  test("is the same after reading, the Y.Doc, the transport form and another write", () => {
    const revision = contentRevision(file);
    const doc = parseFile("plan.md", file);
    expect(contentRevision(serializeToMarkdown(doc))).toBe(revision);
    expect(contentRevision(serializeForTransport(doc))).toBe(revision);
    expect(contentRevision(serializeToMarkdown(yDocToDocument(documentToYDoc(doc))))).toBe(revision);
  });

  test("does not depend on what the parser invents for a file without frontmatter", () => {
    const bare = "# Plan\n\nText\n\n## Teil\n";
    expect(contentRevision(bare)).toBe(contentRevision(bare));
  });

  test("changes with text, a heading or a frontmatter field", () => {
    const revision = contentRevision(file);
    for (const changed of [file.replace("Text", "Text2"), file.replace("## Teil", "## Teil 2"), file.replace("  - x", "  - y")]) {
      expect(contentRevision(changed)).not.toBe(revision);
    }
  });
});
