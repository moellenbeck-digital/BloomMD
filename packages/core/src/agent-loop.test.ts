/** Ticket #683: the loop guard — state across the steps of one agent loop (Z1, S13). */
import { describe, expect, test } from "bun:test";
import { AgentLoopGuard, AgentLoopRefusedError, AGENT_LOOP_DEFAULT_MAX_STEPS, AGENT_LOOP_MESSAGES, type AgentLoopRefusal, type AgentLoopSource } from "./agent-loop";
import { readBoundaryFromRights } from "./read-boundary";
import type { VaultAccess } from "./agent-ledger";

const area = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const PATHS = ["Offen/Eins.md", "Offen/Zwei.md", "Privat/Geheim.md"];
const SECRET = "Quarkstrudel";

/** A rights source the test changes from outside, like the owner does with `agent setup`. */
function world() {
  const state = { actor: "Alfa", valid: true, access: { access: "read" as VaultAccess, areas: {} as Record<string, VaultAccess> }, expiresAt: undefined as Date | undefined, failing: false, listed: 0, looks: 0 };
  const source: AgentLoopSource = {
    async look(now) {
      state.looks += 1;
      if (state.failing) throw new Error("server unreachable");
      // Z1: an expiry is judged as of the `now` of the step.
      const valid = state.valid && !(state.expiresAt && now >= state.expiresAt);
      return { actor: state.actor, valid, boundary: readBoundaryFromRights(state.actor, state.access, area, now) };
    },
    async readablePaths(boundary) {
      state.listed += 1;
      return PATHS.filter((path) => boundary.canRead(path));
    },
  };
  return { state, source };
}

/** What a step would find: only the readable paths, so a leak shows as a path or the secret in the result. */
const find = (boundary: { canRead(path: string): boolean }) => async () => PATHS.filter((path) => boundary.canRead(path)).map((path) => `${path}:${path.startsWith("Privat") ? SECRET : "offen"}`);

async function refusal(promise: Promise<unknown>): Promise<AgentLoopRefusedError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AgentLoopRefusedError);
    return error as AgentLoopRefusedError;
  }
  throw new Error("expected a refusal");
}

describe("AgentLoopGuard", () => {
  test("a loop works: each step gets a fresh boundary and returns its result", async () => {
    const { source } = world();
    const guard = new AgentLoopGuard(source);
    const first = await guard.step("A", (boundary) => find(boundary)());
    expect(first).toHaveLength(3);
    expect(await guard.step("A", (boundary) => find(boundary)())).toEqual(first);
    expect(guard.state("A")).toBe("open");
  });

  test("revocation in the middle: the next step is refused and returns nothing, not even from other areas", async () => {
    const { source, state } = world();
    const guard = new AgentLoopGuard(source);
    expect(JSON.stringify(await guard.step("A", (b) => find(b)()))).toContain(SECRET);
    state.access = { access: "read", areas: { Privat: "kein" } };
    let ran = false;
    const error = await refusal(guard.step("A", async (b) => ((ran = true), find(b)())));
    expect(error.reason).toBe("revoked");
    expect(error.message).toBe("Schleife abgebrochen: Rechte widerrufen");
    expect(ran).toBe(false);
    expect(error.message).not.toContain(SECRET);
    expect(guard.state("A")).toBe("aborted");
  });

  test("the abort stays: restored rights do not reopen the loop, a new loop works within the current rights", async () => {
    const { source, state } = world();
    const guard = new AgentLoopGuard(source);
    await guard.step("A", (b) => find(b)());
    state.access = { access: "read", areas: { Privat: "kein" } };
    await refusal(guard.step("A", (b) => find(b)()));
    state.access = { access: "read", areas: {} };
    const again = await refusal(guard.step("A", (b) => find(b)()));
    expect(again.message).toBe(AGENT_LOOP_MESSAGES.revoked);
    // Loop B starts now and reads within the rights of now.
    expect(JSON.stringify(await guard.step("B", (b) => find(b)()))).toContain(SECRET);
  });

  test("an aborted loop is refused without a new look at the rights", async () => {
    const { source, state } = world();
    const guard = new AgentLoopGuard(source);
    await guard.step("A", (b) => find(b)());
    state.valid = false;
    await refusal(guard.step("A", (b) => find(b)()));
    const looks = state.looks;
    await refusal(guard.step("A", (b) => find(b)()));
    expect(state.looks).toBe(looks);
  });

  test("expiry (Z1): judged as of the now of the step, also in an open loop", async () => {
    const { source, state } = world();
    let now = new Date("2026-12-07T10:00:00Z");
    state.expiresAt = new Date("2026-12-07T10:30:00Z");
    const guard = new AgentLoopGuard(source, { clock: () => now });
    await guard.step("A", (b) => find(b)());
    now = new Date("2026-12-07T10:29:59Z");
    await guard.step("A", (b) => find(b)());
    now = new Date("2026-12-07T10:30:00Z");
    const error = await refusal(guard.step("A", (b) => find(b)()));
    expect(error.reason).toBe("revoked");
    // A new loop after the expiry gets nothing either.
    expect((await refusal(guard.step("B", (b) => find(b)()))).reason).toBe("revoked");
  });

  test("the key is replaced or invalid: the step is refused", async () => {
    const { source, state } = world();
    const guard = new AgentLoopGuard(source);
    await guard.step("A", (b) => find(b)());
    state.valid = false;
    expect((await refusal(guard.step("A", (b) => find(b)()))).reason).toBe("revoked");
    // A loop that starts with an invalid key never starts.
    expect((await refusal(guard.step("B", (b) => find(b)()))).reason).toBe("revoked");
    expect(guard.state("B")).toBe("aborted");
  });

  test("limit: five steps deliver, the sixth is refused without a result", async () => {
    const { source } = world();
    const guard = new AgentLoopGuard(source);
    expect(AGENT_LOOP_DEFAULT_MAX_STEPS).toBe(5);
    for (let i = 1; i <= 5; i++) expect((await guard.step("C", (b) => find(b)())).length).toBeGreaterThan(0);
    let ran = false;
    const error = await refusal(guard.step("C", async () => ((ran = true), ["Treffer"])));
    expect(error.message).toBe("Schleife abgebrochen: Höchstzahl erreicht");
    expect(ran).toBe(false);
    // Stays refused, with the same reason.
    expect((await refusal(guard.step("C", (b) => find(b)()))).reason).toBe("limit");
    // Another loop has its own count.
    expect(await guard.step("D", (b) => find(b)())).toHaveLength(3);
  });

  test("the limit is configurable", async () => {
    const { source } = world();
    const guard = new AgentLoopGuard(source, { maxSteps: 2 });
    await guard.step("A", (b) => find(b)());
    await guard.step("A", (b) => find(b)());
    expect((await refusal(guard.step("A", (b) => find(b)()))).reason).toBe("limit");
    expect(() => new AgentLoopGuard(source, { maxSteps: 0 })).toThrow();
    expect(() => new AgentLoopGuard(source, { maxSteps: 1.5 })).toThrow();
  });

  test("change of identity: refused and the loop ends, also when the old actor comes back", async () => {
    const { source, state } = world();
    const guard = new AgentLoopGuard(source);
    await guard.step("A", (b) => find(b)());
    state.actor = "Beta";
    const error = await refusal(guard.step("A", (b) => find(b)()));
    expect(error.reason).toBe("identity");
    expect(error.message).toBe("Schleife abgebrochen: Identität gewechselt");
    state.actor = "Alfa";
    expect((await refusal(guard.step("A", (b) => find(b)()))).reason).toBe("identity");
    expect(guard.state("A")).toBe("aborted");
  });

  test("a path readable at the start that is not readable any more ends the loop; one that was never readable does not count", async () => {
    const { source, state } = world();
    state.access = { access: "read", areas: { Privat: "kein" } };
    const guard = new AgentLoopGuard(source);
    await guard.step("A", (b) => find(b)());
    // Privat was never readable in this loop: nothing to lose, the loop goes on.
    await guard.step("A", (b) => find(b)());
    state.access = { access: "read", areas: { Privat: "kein", Offen: "kein" } };
    expect((await refusal(guard.step("A", (b) => find(b)()))).reason).toBe("revoked");
  });

  test("the guard adds nothing: it asks for the readable paths once and the step runs with the boundary of now", async () => {
    const { source, state } = world();
    state.access = { access: "read", areas: { Privat: "kein" } };
    const guard = new AgentLoopGuard(source);
    expect(JSON.stringify(await guard.step("A", (b) => find(b)()))).not.toContain(SECRET);
    // The owner gives the right during the loop: the guard neither widens nor narrows what the boundary of now says.
    state.access = { access: "read", areas: {} };
    expect(JSON.stringify(await guard.step("A", (b) => find(b)()))).toContain(SECRET);
    expect(state.listed).toBe(1);
  });

  test("revocation while a step works: its result is not handed out", async () => {
    const { source, state } = world();
    const guard = new AgentLoopGuard(source);
    const error = await refusal(
      guard.step("A", async (b) => {
        const result = await find(b)();
        state.access = { access: "read", areas: { Privat: "kein" } };
        return result;
      }),
    );
    expect(error.reason).toBe("revoked");
    expect((await refusal(guard.step("A", (b) => find(b)()))).reason).toBe("revoked");
  });

  test("a source that cannot answer fails closed", async () => {
    const { source, state } = world();
    const guard = new AgentLoopGuard(source);
    await guard.step("A", (b) => find(b)());
    state.failing = true;
    expect((await refusal(guard.step("A", (b) => find(b)()))).reason).toBe("revoked");
    state.failing = false;
    expect((await refusal(guard.step("A", (b) => find(b)()))).reason).toBe("revoked");
  });

  test("concurrent steps of one loop are counted one by one", async () => {
    const { source } = world();
    const guard = new AgentLoopGuard(source, { maxSteps: 3 });
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => guard.step("A", async () => "ok")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(3);
  });

  test("a refused step is reported with its reason and the start paths, never with content", async () => {
    const { source, state } = world();
    const seen: AgentLoopRefusal[] = [];
    const guard = new AgentLoopGuard(source, { onRefused: (r) => void seen.push(r) });
    await guard.step("A", (b) => find(b)());
    state.access = { access: "read", areas: { Privat: "kein" } };
    await refusal(guard.step("A", (b) => find(b)()));
    expect(seen).toEqual([{ loop: "A", reason: "revoked", paths: PATHS }]);
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });

  test("an error of the log does not change the refusal", async () => {
    const { source, state } = world();
    const guard = new AgentLoopGuard(source, { onRefused: () => Promise.reject(new Error("disk full")) });
    await guard.step("A", (b) => find(b)());
    state.valid = false;
    expect((await refusal(guard.step("A", (b) => find(b)()))).reason).toBe("revoked");
  });

  test("abort() ends a loop for good, and an invalid loop id is refused", async () => {
    const { source } = world();
    const guard = new AgentLoopGuard(source);
    guard.abort("X", "identity");
    expect((await refusal(guard.step("X", (b) => find(b)()))).reason).toBe("identity");
    expect(() => guard.step("", async () => 1)).toThrow();
    expect(() => guard.step("a b", async () => 1)).toThrow();
  });
});
