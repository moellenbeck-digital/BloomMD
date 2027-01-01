import { describe, expect, test } from "bun:test";
import { keepJoining, SyncTicketError, type SessionProblem } from "./sync-join";

/** A join that fails with `status` until `succeed` is set, and counts its attempts. */
function setup(status: number) {
  const state = { attempts: 0, joined: 0, session: false, left: false, succeed: false, problems: [] as Array<SessionProblem | null> };
  const loop = keepJoining({
    join: async (isCurrent) => {
      state.attempts += 1;
      if (!state.succeed) throw new SyncTicketError(status, "refused");
      if (isCurrent()) state.joined += 1;
    },
    hasSession: () => state.session,
    wasLeft: () => state.left,
    onProblem: (problem) => state.problems.push(problem),
    firstDelay: 5,
  });
  return { state, loop };
}

describe("keepJoining (#1248)", () => {
  for (const [status, problem] of [[401, "sign-in"], [403, "forbidden"], [404, "not-found"]] as const) {
    test(`ends at ${status} and names the problem`, async () => {
      const { state, loop } = setup(status);
      await Bun.sleep(60);
      loop.reconnect();
      await Bun.sleep(20);
      expect(state.attempts).toBe(1);
      expect(state.problems).toEqual([problem]);
      loop.stop();
    });
  }

  test("asks again after any other failure until it joins", async () => {
    const { state, loop } = setup(503);
    await Bun.sleep(30);
    state.succeed = true;
    await Bun.sleep(80);
    expect(state.joined).toBe(1);
    expect(state.problems.at(-1)).toBeNull();
    loop.stop();
  });

  test("a waiting attempt does not replace a session that exists by now", async () => {
    const { state, loop } = setup(503);
    await Bun.sleep(1);
    state.succeed = true;
    state.session = true;
    await Bun.sleep(40);
    expect(state.attempts).toBe(1);
    expect(state.problems.at(-1)).toBeNull();
    loop.stop();
  });

  test("a waiting attempt does not join a room that was left", async () => {
    const { state, loop } = setup(503);
    await Bun.sleep(1);
    state.succeed = true;
    state.left = true;
    await Bun.sleep(40);
    loop.reconnect();
    expect(state.attempts).toBe(1);
    loop.stop();
  });

  test("a session set up while the ticket is on its way stays", async () => {
    let release!: () => void;
    let attempts = 0;
    let session = false;
    let joined = 0;
    const loop = keepJoining({
      join: async (isCurrent) => {
        attempts += 1;
        if (attempts === 1) throw new Error("offline");
        await new Promise<void>((resolve) => { release = resolve; });
        if (isCurrent()) joined += 1;
      },
      hasSession: () => session,
      wasLeft: () => false,
      onProblem: () => undefined,
      firstDelay: 1,
    });
    await Bun.sleep(30);
    session = true;
    release();
    await Bun.sleep(5);
    expect(attempts).toBe(2);
    expect(joined).toBe(0);
    loop.stop();
  });
});
