import { describe, expect, test } from "bun:test";
import { createRunInOrder } from "./run-in-order";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("createRunInOrder", () => {
  test("a task starts only after the one before it has finished, whatever their speed", async () => {
    const run = createRunInOrder();
    const events: string[] = [];
    const first = run(async () => {
      events.push("first start");
      await sleep(40);
      events.push("first end");
      return 1;
    });
    const second = run(async () => {
      events.push("second start");
      await sleep(1);
      events.push("second end");
      return 2;
    });
    expect(await Promise.all([first, second])).toEqual([1, 2]);
    expect(events).toEqual(["first start", "first end", "second start", "second end"]);
  });

  test("a failed task reaches its caller and does not stop the next one", async () => {
    const run = createRunInOrder();
    const failing = run(async () => {
      throw new Error("boom");
    });
    const next = run(async () => "done");
    await expect(failing).rejects.toThrow("boom");
    expect(await next).toBe("done");
  });

  test("a task sees the state left by the earlier one when it starts", async () => {
    const run = createRunInOrder();
    let name = "alt";
    const seen: string[] = [];
    void run(async () => {
      await sleep(20);
      name = "erster";
    });
    await run(async () => {
      seen.push(name);
      name = "zweiter";
    });
    expect(seen).toEqual(["erster"]);
    expect(name).toBe("zweiter");
  });

  test("an idle queue starts the task within the call", () => {
    const run = createRunInOrder();
    let started = false;
    void run(async () => {
      started = true;
    });
    expect(started).toBe(true);
  });

  test("a task started after the queue ran empty starts within the call again", async () => {
    const run = createRunInOrder();
    await run(async () => sleep(5));
    await sleep(0);
    let started = false;
    void run(async () => {
      started = true;
    });
    expect(started).toBe(true);
  });
});
