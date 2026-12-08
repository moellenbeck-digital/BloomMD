import { describe, expect, test } from "bun:test";
import { RRF_K, reciprocalRankFusion, type RankedNode } from "./hybrid-ranking";

/** Ticket #695 (W12-7), test marker @t695: the reciprocal rank fusion of the keyword and the semantic list. */

const node = (path: string, nodeId = ""): RankedNode => ({ path, nodeId });
const order = (hits: Array<{ path: string; nodeId: string }>) => hits.map((hit) => `${hit.path}#${hit.nodeId}`);

describe("reciprocalRankFusion @t695", () => {
  test("k is 60 and the score is the sum of 1 / (60 + rank) over both lists", () => {
    expect(RRF_K).toBe(60);
    const [first] = reciprocalRankFusion([node("a.md", "n1")], [node("a.md", "n1")]);
    expect(first!.score).toBeCloseTo(1 / 61 + 1 / 61, 12);
    const [second, third] = reciprocalRankFusion([node("x.md", "n"), node("a.md", "n1")], []);
    expect(second!.score).toBeCloseTo(1 / 61, 12);
    expect(third!.score).toBeCloseTo(1 / 62, 12);
  });

  test("ranks: a node in both lists comes before nodes that are only in one list at the same height", () => {
    const hits = reciprocalRankFusion([node("lex.md", "a"), node("both.md", "b")], [node("sem.md", "c"), node("both.md", "b")]);
    // lex.md: 1/61, sem.md: 1/61, both.md: 1/62 + 1/62 = 2/62 > 1/61.
    expect(order(hits)).toEqual(["both.md#b", "sem.md#c", "lex.md#a"]);
    expect(hits.map((hit) => hit.rank)).toEqual([1, 2, 3]);
  });

  test("foundBy names the list(s) of a node", () => {
    const hits = reciprocalRankFusion([node("l.md", "1"), node("b.md", "2")], [node("b.md", "2"), node("s.md", "3")]);
    const by = Object.fromEntries(hits.map((hit) => [hit.path, hit.foundBy]));
    expect(by).toEqual({ "l.md": "lexikalisch", "b.md": "beides", "s.md": "semantisch" });
  });

  test("the unit is the node: the same path with another node id is another hit; map level has nodeId ''", () => {
    const hits = reciprocalRankFusion([node("a.md", ""), node("a.md", "n1")], [node("a.md", "n1")]);
    expect(order(hits)).toEqual(["a.md#n1", "a.md#"]);
    expect(hits[0]!.foundBy).toBe("beides");
    expect(hits[1]!.foundBy).toBe("lexikalisch");
  });

  test("a tie goes to the higher semantic rank first", () => {
    // lex 2 + sem 1 and lex 1 + sem 2 have the same score (1/62 + 1/61 both ways).
    const hits = reciprocalRankFusion([node("b.md", "x"), node("a.md", "x")], [node("a.md", "x"), node("b.md", "x")]);
    expect(hits[0]!.score).toBe(hits[1]!.score);
    expect(order(hits)).toEqual(["a.md#x", "b.md#x"]);
    // Same scores in the other direction: the semantic rank still decides, not the path.
    const swapped = reciprocalRankFusion([node("a.md", "x"), node("b.md", "x")], [node("b.md", "x"), node("a.md", "x")]);
    expect(order(swapped)).toEqual(["b.md#x", "a.md#x"]);
  });

  test("a semantic hit comes before a keyword-only hit with the same score", () => {
    const hits = reciprocalRankFusion([node("a.md", "1")], [node("z.md", "9")]);
    expect(order(hits)).toEqual(["z.md#9", "a.md#1"]);
  });

  test("the semantic rank breaks a tie before path and node id", () => {
    const hits = reciprocalRankFusion(
      [node("m.md", "b"), node("m.md", "a"), node("c.md", "z"), node("c.md", "y")],
      [node("m.md", "a"), node("m.md", "b"), node("c.md", "y"), node("c.md", "z")],
    );
    // m.md#b and m.md#a tie (lex 1 + sem 2 against lex 2 + sem 1), as do c.md#z and c.md#y; the higher semantic rank wins.
    expect(order(hits)).toEqual(["m.md#a", "m.md#b", "c.md#y", "c.md#z"]);
  });

  test("path ascending, then node id ascending, when no semantic rank is there to decide", () => {
    // With w_lex 0 every score is 0 and no node has a semantic rank: only the path and the node id are left.
    const hits = reciprocalRankFusion([node("b.md", "n"), node("a.md", "n")], [], { wLex: 0 });
    expect(order(hits)).toEqual(["a.md#n", "b.md#n"]);
    expect(order(reciprocalRankFusion([node("a.md", "z"), node("a.md", "b")], [], { wLex: 0 }))).toEqual(["a.md#b", "a.md#z"]);
  });

  test("weights: w_sem 0 leaves the keyword order, w_lex 0 the semantic order; the default is 1 and 1", () => {
    const lexical = [node("l1.md", "a"), node("l2.md", "a")];
    const semantic = [node("s1.md", "a"), node("l2.md", "a")];
    expect(order(reciprocalRankFusion(lexical, semantic))).toEqual(["l2.md#a", "s1.md#a", "l1.md#a"]);
    expect(order(reciprocalRankFusion(lexical, semantic, { wSem: 0 }))).toEqual(["l1.md#a", "l2.md#a", "s1.md#a"]);
    expect(order(reciprocalRankFusion(lexical, semantic, { wLex: 0 }))).toEqual(["s1.md#a", "l2.md#a", "l1.md#a"]);
    // A much heavier semantic side lets its top hit pass the node that is in both lists (w_sem > 61 for these ranks).
    expect(order(reciprocalRankFusion(lexical, semantic, { wSem: 100 }))[0]).toBe("s1.md#a");
  });

  test("a node twice in one list counts once, with its first place", () => {
    const hits = reciprocalRankFusion([node("a.md", "1"), node("a.md", "1"), node("b.md", "1")], []);
    expect(order(hits)).toEqual(["a.md#1", "b.md#1"]);
    expect(hits[1]!.lexRank).toBe(2);
  });

  test("empty lists give an empty result; inputs are not changed", () => {
    expect(reciprocalRankFusion([], [])).toEqual([]);
    const lexical = Object.freeze([node("a.md", "1")]);
    const semantic = Object.freeze([node("b.md", "2")]);
    expect(reciprocalRankFusion(lexical, semantic)).toHaveLength(2);
  });

  test("the same input gives the same answer, whatever the order the lists were built in", () => {
    const lexical = [node("c.md", "1"), node("a.md", "2"), node("b.md", "3")];
    const semantic = [node("b.md", "3"), node("c.md", "1"), node("d.md", "4")];
    const once = order(reciprocalRankFusion(lexical, semantic));
    for (let i = 0; i < 5; i += 1) expect(order(reciprocalRankFusion(lexical, semantic))).toEqual(once);
  });

  test("invalid weights are refused", () => {
    expect(() => reciprocalRankFusion([], [], { wLex: -1 })).toThrow(RangeError);
    expect(() => reciprocalRankFusion([], [], { wSem: Number.NaN })).toThrow(RangeError);
    expect(() => reciprocalRankFusion([], [], { wSem: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });
});
