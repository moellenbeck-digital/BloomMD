import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { parseFile, type MindMapDocument } from "@bloommd/core/browser";
import dagre from "dagre";
import { forgetLayout, layoutMindMap } from "./useMindMapLayout";
import { configureLayoutWorker, useMindMapStore } from "./useMindMapStore";
import { computeVisibleLayout } from "./visible-layout";

const MARKDOWN = "# Root\n\n## A very long branch title that fills the column\n\n### Leaf one\n\nText.\n\n## Short\n\n### Leaf two\n";

let runs = 0;
const original = dagre.layout;
const spy = spyOn(dagre, "layout");
spy.mockImplementation(((graph: dagre.graphlib.Graph) => { runs += 1; original(graph); }) as typeof dagre.layout);
afterAll(() => spy.mockRestore());

afterEach(() => {
  useMindMapStore.getState().setDocument(null);
  configureLayoutWorker(null);
  forgetLayout();
  runs = 0;
});

function parse(direction?: "LR" | "TB"): MindMapDocument {
  const doc = parseFile("a.md", MARKDOWN);
  return direction ? { ...doc, frontmatter: { ...doc.frontmatter, layout: { direction } as never } } : doc;
}
const byTitle = (doc: MindMapDocument, title: string) => [...doc.nodes.values()].find((node) => node.title === title)!;
function changed(doc: MindMapDocument, title: string, patch: { title?: string; content?: string }): MindMapDocument {
  const node = byTitle(doc, title);
  return { ...doc, nodes: new Map(doc.nodes).set(node.id, { ...node, ...patch }) };
}
/** What a fresh dagre run gives for the same document. */
function fresh(doc: MindMapDocument) {
  forgetLayout();
  return layoutMindMap(doc);
}

describe("#1287 a layout is reused while dagre's answer cannot change", () => {
  const cases: [string, "LR" | "TB", string, { title?: string; content?: string }, number][] = [
    ["new text", "LR", "Leaf one", { content: "Other text." }, 0],
    ["a title of another width below the widest of its column", "LR", "Short", { title: "A bit longer title" }, 0],
    ["new text in a top-down map", "TB", "Leaf one", { content: "Other text." }, 0],
    ["a title that widens its column", "LR", "Leaf one", { title: "Leaf one, now a really long title" }, 1],
    ["the widest title of a column shrinking", "LR", "A very long branch title that fills the column", { title: "Tiny" }, 1],
    ["another width in a top-down map", "TB", "Short", { title: "A bit longer title" }, 1],
  ];
  for (const [name, direction, title, patch, expectedRuns] of cases) {
    test(name, () => {
      const doc = parse(direction);
      layoutMindMap(doc);
      runs = 0;
      const next = changed(doc, title, patch);
      const result = layoutMindMap(next);
      expect(runs).toBe(expectedRuns);
      expect(result).toEqual(fresh(next));
    });
  }

  test("random forests with changed titles give what a fresh run gives, sideways both ways", () => {
    let seed = 1287;
    const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
    let reused = 0;
    for (let round = 0; round < 40; round++) {
      const template = byTitle(parse(), "Leaf one");
      const ids = Array.from({ length: 4 + random(30) }, (_, index) => `n${index}`);
      const title = () => "x".repeat(1 + random(30));
      const nodes = new Map(ids.map((id, index) => [id, { ...template, id, title: title(), children: [], parentId: index === 0 || random(8) === 0 ? null : ids[random(index)]! }]));
      const base = parse();
      const doc = { ...base, rootId: "n0", nodes, frontmatter: { ...base.frontmatter, layout: { direction: round % 2 ? "RL" : "LR" } as never } };
      forgetLayout();
      layoutMindMap(doc);
      let current = doc;
      for (let step = 0; step < 6; step++) {
        const id = ids[random(ids.length)]!;
        current = { ...current, nodes: new Map(current.nodes).set(id, { ...current.nodes.get(id)!, title: title() }) };
        runs = 0;
        const result = layoutMindMap(current);
        if (runs === 0) reused += 1;
        expect(result).toEqual(fresh(current));
        layoutMindMap(current);
      }
    }
    expect(reused).toBeGreaterThan(40);
  });

  test("a new node, a moved node and another document compute again", () => {
    const doc = parse();
    layoutMindMap(doc);
    const leaf = byTitle(doc, "Leaf one");
    const short = byTitle(doc, "Short");
    const added = { ...doc, nodes: new Map(doc.nodes).set("new", { ...leaf, id: "new", title: "New" }) };
    const moved = { ...doc, nodes: new Map(doc.nodes).set(leaf.id, { ...leaf, parentId: short.id }) };
    for (const next of [added, moved, parseFile("b.md", "# Other\n\n## Branch\n")]) {
      runs = 0;
      const result = layoutMindMap(next);
      expect(runs).toBe(1);
      expect(result).toEqual(fresh(next));
      layoutMindMap(doc);
    }
  });

  test("taking over text does not run dagre again in the store", () => {
    useMindMapStore.getState().setDocument(parse());
    runs = 0;
    const leaf = byTitle(useMindMapStore.getState().document!, "Leaf one");
    useMindMapStore.getState().updateNodeContent(leaf.id, "Changed.");
    useMindMapStore.getState().renameNode(leaf.id, "Leaf 1");
    expect(runs).toBe(0);
    expect(useMindMapStore.getState().nodes.find((node) => node.id === leaf.id)!.data).toMatchObject({ label: "Leaf 1", content: "Changed." });
  });

  test("with a background worker the change shows at once, without starting another worker", () => {
    let workers = 0;
    let finish = () => {};
    configureLayoutWorker(() => {
      workers += 1;
      const worker = {
        onmessage: null as ((event: MessageEvent) => void) | null,
        onerror: null,
        onmessageerror: null,
        terminate() {},
        postMessage(input: { doc: MindMapDocument; collapsedIds: Set<string>; focusNodeId: string | null; edgeMode: "hierarchy" }) {
          finish = () => {
            // A real worker has its own module state: it must not fill the cache of this thread.
            const data = computeVisibleLayout(input.doc, input.collapsedIds, input.focusNodeId, input.edgeMode);
            forgetLayout();
            worker.onmessage?.({ data } as MessageEvent);
          };
        },
      };
      return worker as unknown as Worker;
    });
    useMindMapStore.getState().setDocument(parse());
    finish();
    expect(workers).toBe(1);
    runs = 0;
    const leaf = byTitle(useMindMapStore.getState().document!, "Leaf one");
    useMindMapStore.getState().renameNode(leaf.id, "Leaf 1");
    expect(workers).toBe(1);
    expect(runs).toBe(0);
    expect(useMindMapStore.getState().layoutPending).toBe(false);
    expect(useMindMapStore.getState().nodes.find((node) => node.id === leaf.id)!.data.label).toBe("Leaf 1");
  });
});
