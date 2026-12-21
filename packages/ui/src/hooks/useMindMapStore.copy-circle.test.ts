import { afterEach, expect, test } from "bun:test";
import { parseFile } from "@bloommd/core/browser";
import { useMindMapStore } from "./useMindMapStore";

afterEach(() => useMindMapStore.getState().setDocument(null));

test("copying a branch ends when crossed moves left a circle of parents (#860)", () => {
  const doc = parseFile("circle.md", "# Root\n\n## Alpha\n\n## Beta\n");
  useMindMapStore.getState().setDocument(doc);
  const [alpha, beta] = [...doc.nodes.values()].filter((node) => node.id !== doc.rootId);
  // Alpha under Beta on one device, Beta under Alpha on the other, merged before any repair.
  alpha.parentId = beta.id;
  alpha.children = [beta.id];
  beta.parentId = alpha.id;
  beta.children = [alpha.id];

  const copied = useMindMapStore.getState().copyBranches([alpha.id]);

  expect(copied.map((branch) => [branch.title, branch.children.map((child) => [child.title, child.children])])).toEqual([["Alpha", [["Beta", []]]]]);
});
