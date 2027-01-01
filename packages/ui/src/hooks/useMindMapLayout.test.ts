import { describe, expect, test } from "bun:test";
import { buildWorkspaceMindMap, headingNodeId, parseFile } from "@bloommd/core/browser";
import { getNodesBounds } from "@xyflow/react";
import { layoutMindMap } from "./useMindMapLayout";

test("offscreen nodes contribute their full bounds before DOM measurement", () => {
  const doc = parseFile("large.md", "# Root\n\n## First\n\n## Last\n");
  const { nodes } = layoutMindMap(doc);
  expect(nodes.every((node) => node.measured === undefined)).toBe(true);
  for (const node of nodes) {
    const bounds = getNodesBounds([node]);
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.height).toBeGreaterThan(0);
    // Intrinsic estimates must not fix the rendered size: visible nodes can still resize.
    expect(node.width).toBeUndefined();
    expect(node.height).toBeUndefined();
  }
  const bounds = getNodesBounds(nodes);
  expect(bounds.height).toBeGreaterThan(getNodesBounds([nodes[0]!]).height);
});

test("plain Markdown heading links draw edges and backlinks without guessing ambiguous titles", () => {
  const doc = parseFile("map.md", "# Root\n\n[[#Target]] [[Target]] [[#Duplicate]] [[Other.md#Target]] [[#missing]]\n\n## Target\n\n## Duplicate\n\n## Duplicate\n");
  const target = [...doc.nodes.values()].find((node) => node.title === "Target")!;
  const links = layoutMindMap(doc, "links").edges;
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({ source: doc.rootId, target: target.id, data: { relation: "link" } });
  expect(layoutMindMap(doc, "backlinks").edges).toEqual([
    expect.objectContaining({ source: target.id, target: doc.rootId, data: { relation: "backlink" } }),
  ]);
});

describe("layoutMindMap workspace references", () => {
  test("renders derived workspace references as relation edges", () => {
    const doc = buildWorkspaceMindMap([
      { path: "index.md", markdown: "# Index\n\n[[Chapter#Scene]]\n" },
      { path: "Chapter.md", markdown: "# Chapter\n\n## Scene\n" },
    ]);

    const hierarchy = layoutMindMap(doc, "hierarchy");
    const all = layoutMindMap(doc, "all");

    expect(hierarchy.edges.every((edge) => edge.data?.relation === "hierarchy")).toBe(true);
    expect(all.edges).toContainEqual(expect.objectContaining({
      data: { relation: "link" },
      source: headingNodeId("index.md", 0, "Index"),
      target: headingNodeId("Chapter.md", 1, "Scene"),
    }));
    expect(all.nodes.find((node) => node.id === headingNodeId("index.md", 0, "Index"))?.data.linkCount).toBe(1);
  });
});

describe("layoutMindMap PDF source links", () => {
  test("count as a resource of the node and draw no edge to a PDF \"map\"", () => {
    const doc = parseFile("review.md", "# Review\n\n## Quelle\n\n[[papers/smith.pdf#page=3]]\n\n> Zitat\n");
    const source = [...doc.nodes.values()].find((node) => node.title === "Quelle")!;
    const all = layoutMindMap(doc, "all");
    expect(all.nodes.find((node) => node.id === source.id)?.data.linkCount).toBe(1);
    expect(all.edges.every((edge) => edge.data?.relation === "hierarchy")).toBe(true);
  });
});
