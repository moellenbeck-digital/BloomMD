import { describe, expect, test } from "bun:test";
import { extractMapLinksFromMarkdown } from "./links";
import { mapLinkSelection } from "./mapLinkNavigation";

const doc = {
  rootId: "n-root",
  nodes: new Map([
    ["n-root", { id: "n-root", title: "Nachbar" }],
    ["n-ziel", { id: "n-ziel", title: "Ziel" }],
  ]),
};

describe("mapLinkSelection", () => {
  test("selects the node the anchor id names", () => {
    const [link] = extractMapLinksFromMarkdown("[[nachbar.md#n-ziel|Ziel]]");
    expect(mapLinkSelection(link!, "nachbar.md", doc)).toBe("n-ziel");
  });

  test("selects the node a heading anchor names when the map has no such id", () => {
    const [link] = extractMapLinksFromMarkdown("[[nachbar.md#Ziel]]");
    expect(mapLinkSelection(link!, "nachbar.md", doc)).toBe("n-ziel");
  });

  test("falls back to the root without an anchor or when the anchor is unknown", () => {
    const [bare, unknown] = extractMapLinksFromMarkdown("[[nachbar.md]] [[nachbar.md#gibt-es-nicht]]");
    expect(mapLinkSelection(bare!, "nachbar.md", doc)).toBe("n-root");
    expect(mapLinkSelection(unknown!, "nachbar.md", doc)).toBe("n-root");
  });
});
