import { describe, expect, test } from "bun:test";
import type { InternalNode, Node } from "@xyflow/react";
import { keepMeasuredSizes, nodeIdsWithoutHandleBounds } from "./canvas-measured";

const node = (id: string, extra: Partial<Node> = {}): Node => ({ id, position: { x: 0, y: 0 }, data: {}, ...extra });

describe("keepMeasuredSizes (#1131)", () => {
  test("a node that is still there keeps its measured size", () => {
    const current = [node("a", { measured: { width: 180, height: 54 } })];
    const result = keepMeasuredSizes(current, [node("a", { position: { x: 5, y: 7 } })]);
    expect(result[0]!.measured).toEqual({ width: 180, height: 54 });
    expect(result[0]!.position).toEqual({ x: 5, y: 7 });
  });

  test("a new node gets no measured size", () => {
    const current = [node("a", { measured: { width: 180, height: 54 } })];
    const result = keepMeasuredSizes(current, [node("a"), node("b")]);
    expect(result[1]!.measured).toBeUndefined();
  });

  test("a node of the store with its own measured size keeps it", () => {
    const current = [node("a", { measured: { width: 180, height: 54 } })];
    const result = keepMeasuredSizes(current, [node("a", { measured: { width: 200, height: 60 } })]);
    expect(result[0]!.measured).toEqual({ width: 200, height: 60 });
  });

  test("a half measured node is not carried over", () => {
    const current = [node("a", { measured: { width: 180 } })];
    const result = keepMeasuredSizes(current, [node("a")]);
    expect(result[0]!.measured).toBeUndefined();
  });

  test("a removed node leaves nothing behind and the input is not changed", () => {
    const current = [node("a", { measured: { width: 180, height: 54 } }), node("b", { measured: { width: 90, height: 30 } })];
    const next = [node("b")];
    const result = keepMeasuredSizes(current, next);
    expect(result.map((n) => n.id)).toEqual(["b"]);
    expect(result[0]!.measured).toEqual({ width: 90, height: 30 });
    expect(next[0]!.measured).toBeUndefined();
  });

  test("without any measured node the store nodes come back as they are", () => {
    const next = [node("a")];
    expect(keepMeasuredSizes([node("a")], next)).toBe(next);
  });
});

describe("nodeIdsWithoutHandleBounds (#1135)", () => {
  const internal = (id: string, measured: { width?: number; height?: number }, handleBounds: unknown, extra: Record<string, unknown> = {}): [string, InternalNode] => [
    id,
    { id, position: { x: 0, y: 0 }, data: {}, measured, internals: { handleBounds, positionAbsolute: { x: 0, y: 0 }, z: 0, userNode: node(id) }, ...extra } as InternalNode,
  ];
  const handles = { source: [], target: [] };

  test("a node with a size but without handle bounds is listed", () => {
    const lookup = new Map([internal("a", { width: 140, height: 44 }, undefined)]);
    expect(nodeIdsWithoutHandleBounds(lookup)).toEqual(["a"]);
  });

  test("a node with size and handle bounds is not listed", () => {
    const lookup = new Map([internal("a", { width: 140, height: 44 }, handles)]);
    expect(nodeIdsWithoutHandleBounds(lookup)).toEqual([]);
  });

  test("a node without a size is left to React Flow", () => {
    const lookup = new Map([internal("a", {}, undefined), internal("b", { width: 140 }, undefined)]);
    expect(nodeIdsWithoutHandleBounds(lookup)).toEqual([]);
  });

  test("a hidden node is not listed", () => {
    const lookup = new Map([internal("a", { width: 140, height: 44 }, undefined, { hidden: true })]);
    expect(nodeIdsWithoutHandleBounds(lookup)).toEqual([]);
  });

  test("only the nodes that miss handle bounds are listed", () => {
    const lookup = new Map([internal("a", { width: 140, height: 44 }, handles), internal("b", { width: 90, height: 40 }, undefined), internal("c", { width: 90, height: 40 }, undefined)]);
    expect(nodeIdsWithoutHandleBounds(lookup)).toEqual(["b", "c"]);
  });
});
