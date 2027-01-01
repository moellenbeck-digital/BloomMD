import { expect, test } from "bun:test";
import { createExternalOpenGate } from "./external-open";

function setup(hold: () => Promise<{ saved: boolean }> = async () => ({ saved: true }), ready = true) {
  const log: string[] = [];
  const gate = createExternalOpenGate({
    viewReady: () => ready,
    holdView: () => { log.push("hold"); return hold(); },
    releaseView: (reason) => { log.push(reason ? `release ${reason}` : "release"); },
    onBlocked: () => { log.push("blocked"); },
  });
  const open = (name: string, work: () => Promise<void> = async () => {}) => gate(async () => { log.push(`switch ${name}`); await work(); log.push(`done ${name}`); });
  return { log, open };
}

test("#1376 the view saves before the workspace is switched", async () => {
  const { log, open } = setup();
  expect(await open("a")).toBe(true);
  expect(log).toEqual(["hold", "switch a", "done a"]);
});

test("#1376 a failed save switches nothing, releases the view and shows it", async () => {
  const { log, open } = setup(async () => ({ saved: false }));
  expect(await open("a")).toBe(false);
  expect(log).toEqual(["hold", "release", "blocked"]);
});

test("#1376 a view that does not answer switches nothing", async () => {
  const { log, open } = setup(async () => { throw new Error("RPC request timed out."); });
  expect(await open("a")).toBe(false);
  expect(log).toEqual(["hold", "release no-answer", "blocked"]);
});

test("#1376 quick successive opens run one after the other", async () => {
  const { log, open } = setup();
  let finish!: () => void;
  const first = open("a", () => new Promise<void>((resolve) => { finish = resolve; }));
  const second = open("b");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(log).toEqual(["hold", "switch a"]);
  finish();
  await Promise.all([first, second]);
  expect(log).toEqual(["hold", "switch a", "done a", "hold", "switch b", "done b"]);
});

test("#1376 a switch that fails releases the view and does not block the next open", async () => {
  const { log, open } = setup();
  await expect(open("a", async () => { throw new Error("disk"); })).rejects.toThrow("disk");
  expect(await open("b")).toBe(true);
  expect(log).toEqual(["hold", "switch a", "release", "hold", "switch b", "done b"]);
});

test("#1376 cold start: nothing to ask before the view listens", async () => {
  const { log, open } = setup(undefined, false);
  expect(await open("a")).toBe(true);
  expect(log).toEqual(["switch a", "done a"]);
});
