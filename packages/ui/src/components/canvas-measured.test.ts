import { describe, expect, test } from "bun:test";
import type { Node } from "@xyflow/react";
import { keepMeasuredSizes } from "./canvas-measured";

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
