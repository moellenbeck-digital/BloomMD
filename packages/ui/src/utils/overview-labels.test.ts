import { describe, expect, test } from "bun:test";
import { OVERVIEW_LABEL_MAX_WIDTH, OVERVIEW_ZOOM, overviewLabelAt, overviewLabels, type OverviewNode } from "./overview-labels";

const node = (id: string, level: number, x: number, y: number, title = id): OverviewNode => ({ id, level, title, x, y, width: 180, height: 44 });

/** Root, `branches` children and `leaves` grandchildren per child, laid out left to right like dagre does. */
function tree(branches: number, leaves: number): OverviewNode[] {
  const nodes = [node("root", 1, 0, (branches * leaves * 84) / 2, "Root")];
  for (let b = 0; b < branches; b++) {
    nodes.push(node(`b${b}`, 2, 280, b * leaves * 84, `Branch ${b}`));
    for (let l = 0; l < leaves; l++) nodes.push(node(`b${b}l${l}`, 3, 560, (b * leaves + l) * 84, `Leaf ${b} ${l}`));
  }
  return nodes;
}

/** Screen rectangle of a label; pan shifts all of them alike, so it does not matter here. */
const rect = (label: ReturnType<typeof overviewLabels>[number], zoom: number) => ({
  left: label.x * zoom,
  top: label.y * zoom,
  right: label.x * zoom + label.width,
  bottom: label.y * zoom + label.height,
});

function expectNoOverlap(labels: ReturnType<typeof overviewLabels>, zoom: number) {
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      const a = rect(labels[i]!, zoom);
      const b = rect(labels[j]!, zoom);
      expect(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).toBe(false);
    }
  }
}

describe("overview labels (#1268)", () => {
  test("nothing from the readable zoom on", () => {
    expect(overviewLabels(tree(3, 2), OVERVIEW_ZOOM)).toEqual([]);
    expect(overviewLabels(tree(3, 2), 1)).toEqual([]);
    expect(overviewLabels(tree(3, 2), OVERVIEW_ZOOM - 0.01).length).toBeGreaterThan(0);
  });

  test("labels root, level 1 and level 2 only, never deeper", () => {
    const nodes = [node("root", 1, 0, 0), node("a", 2, 600, 0), node("b", 3, 1200, 0), node("c", 4, 1800, 0)];
    expect(overviewLabels(nodes, 0.4).map((label) => label.id)).toEqual(["root", "a", "b"]);
  });

  test("depth counts from the highest visible node (focused branch)", () => {
    const nodes = [node("top", 3, 0, 0), node("a", 4, 600, 0), node("b", 5, 1200, 0), node("c", 6, 1800, 0)];
    expect(overviewLabels(nodes, 0.4).map((label) => label.id)).toEqual(["top", "a", "b"]);
  });

  test("on overlap the higher level wins and the other label is left out", () => {
    const nodes = [node("leaf", 3, 0, 0), node("child", 2, 10, 10), node("root", 1, 20, 20)];
    expect(overviewLabels(nodes, 0.2).map((label) => label.id)).toEqual(["root"]);
  });

  test("a label never covers the node of a higher level, that node stays visible and clickable", () => {
    // The right-aligned label of the child reaches left over its parent, whose own label sits above the parent.
    const nodes = [node("root", 1, 0, 0, "Root"), node("parent", 2, 600, 400, "Parent"), node("child", 3, 880, 520, "A long leaf title here")];
    const ids = overviewLabels(nodes, 0.2).map((label) => label.id);
    expect(ids).toContain("parent");
    expect(ids).not.toContain("child");
  });

  test("long titles are capped, short titles get a narrow box", () => {
    const [long] = overviewLabels([node("root", 1, 0, 0, "A very long title ".repeat(10))], 0.3);
    const [short] = overviewLabels([node("root", 1, 0, 0, "Ab")], 0.3);
    expect(long!.width).toBe(OVERVIEW_LABEL_MAX_WIDTH);
    expect(short!.width).toBeLessThan(50);
  });

  test("a label at the right edge of the map ends with its node", () => {
    const nodes = [node("root", 1, 0, 0, "Root"), node("edge", 2, 1000, 400, "A long branch title here")];
    const edge = overviewLabels(nodes, 0.2).find((label) => label.id === "edge")!;
    expect(edge.x * 0.2 + edge.width).toBeCloseTo((1000 + 180) * 0.2, 5);
  });

  test("460 nodes: root and level 1 are readable and nothing overlaps", () => {
    const nodes = tree(17, 26);
    expect(nodes.length).toBe(460);
    const zoom = 0.11;
    const labels = overviewLabels(nodes, zoom);
    expect(labels[0]!.id).toBe("root");
    expect(labels.filter((label) => /^b\d+$/.test(label.id))).toHaveLength(17);
    expectNoOverlap(labels, zoom);
  });

  test("a point on a label finds its node, a point beside it does not", () => {
    const zoom = 0.2;
    const labels = overviewLabels([node("root", 1, 100, 100, "Root")], zoom);
    const label = labels[0]!;
    expect(overviewLabelAt(labels, { x: label.x + 1, y: label.y + 1 }, zoom)).toBe("root");
    expect(overviewLabelAt(labels, { x: label.x - 1, y: label.y }, zoom)).toBeNull();
    expect(overviewLabelAt(labels, { x: label.x, y: label.y + (label.height + 1) / zoom }, zoom)).toBeNull();
  });
});
