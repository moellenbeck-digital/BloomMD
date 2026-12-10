import { describe, expect, test } from "bun:test";
import { createCloseGuard, type CloseIntent } from "./close-guard";

function setup(viewReady = true) {
  const calls: string[] = [];
  const state = { viewReady };
  const guard = createCloseGuard({
    viewReady: () => state.viewReady,
    askView: (intent: CloseIntent) => calls.push(`ask:${intent}`),
    closeWindow: () => calls.push("closeWindow"),
    quit: () => calls.push("quit"),
  });
  return { guard, calls, state };
}

describe("close guard", () => {
  test("@t552 asks the view before closing the window and closes only after a go-ahead", () => {
    const { guard, calls } = setup();
    guard.requestClose();
    expect(calls).toEqual(["ask:close"]);
    guard.answer("close", true);
    expect(calls).toEqual(["ask:close", "closeWindow"]);
  });

  test("@t552 holds back a quit, asks the view and quits again after the go-ahead", () => {
    const { guard, calls } = setup();
    expect(guard.allowsQuit()).toBe(false);
    expect(calls).toEqual(["ask:quit"]);
    guard.answer("quit", true);
    expect(calls).toEqual(["ask:quit", "quit"]);
    // The re-entrant quit() asks `before-quit` again and must pass.
    expect(guard.allowsQuit()).toBe(true);
    expect(calls).toEqual(["ask:quit", "quit"]);
  });

  test("@t552 cancel keeps the window open and the next request asks again", () => {
    const { guard, calls } = setup();
    guard.requestClose();
    guard.answer("close", false);
    expect(guard.pending).toBeNull();
    expect(calls).toEqual(["ask:close"]);
    guard.requestClose();
    expect(calls).toEqual(["ask:close", "ask:close"]);
  });

  test("@t552 closing the last window lets the follow-up quit pass without asking again", () => {
    const { guard, calls } = setup();
    guard.requestClose();
    guard.answer("close", true);
    expect(guard.allowsQuit()).toBe(true);
    expect(calls).toEqual(["ask:close", "closeWindow"]);
  });

  test("@t552 ignores an answer for a replaced intent", () => {
    const { guard, calls } = setup();
    guard.requestClose();
    expect(guard.allowsQuit()).toBe(false);
    guard.answer("close", true);
    expect(calls).toEqual(["ask:close", "ask:quit"]);
    guard.answer("quit", true);
    expect(calls).toEqual(["ask:close", "ask:quit", "quit"]);
  });

  test("@t552 ignores an answer without a request", () => {
    const { guard, calls } = setup();
    guard.answer("quit", true);
    expect(calls).toEqual([]);
  });

  test("@t552 proceeds at once while the view cannot answer", () => {
    const { guard, calls } = setup(false);
    expect(guard.allowsQuit()).toBe(true);
    guard.requestClose();
    expect(calls).toEqual(["closeWindow"]);
  });
});
