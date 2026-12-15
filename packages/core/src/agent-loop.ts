/**
 * The loop guard: state ACROSS the calls of one agent loop (ticket #683, docs/SUCHE-UND-RAG-PILOT.md 1.1, Z1, S13).
 *
 * An agent may search and read several times in one loop. Until now every call built its own read boundary
 * (`ReadBoundary`, #668) and knew nothing of the calls before it. The guard adds what only the loop can know:
 *
 *  - the actor of the FIRST step, which must stay the same;
 *  - the paths the actor could read at the start, which must all still be readable;
 *  - the number of steps (at most `AGENT_LOOP_DEFAULT_MAX_STEPS` unless configured);
 *  - open or aborted. An abort is final: later steps are refused even when the rights come back.
 *
 * Before each step (and once more after it, before the result is handed out) the guard looks at the rights AGAIN, with
 * a freshly formed boundary as of the `now` of that step (Z1). It never widens rights, never holds content (only
 * paths, a counter and a state) and keeps nothing outside the process.
 *
 * A refused step carries a fixed message that says nothing about what would have been found.
 */
import type { ReadBoundary } from "./read-boundary";

export const AGENT_LOOP_DEFAULT_MAX_STEPS = 5;
/** Loops one process remembers. An aborted loop must stay known (it stays aborted), so the table is capped, not trimmed. */
export const AGENT_LOOP_MAX_LOOPS = 10_000;
export const AGENT_LOOP_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export type AgentLoopRefusalReason = "revoked" | "limit" | "identity";

export const AGENT_LOOP_MESSAGES: Record<AgentLoopRefusalReason, string> = {
  revoked: "Schleife abgebrochen: Rechte widerrufen",
  limit: "Schleife abgebrochen: Höchstzahl erreicht",
  identity: "Schleife abgebrochen: Identität gewechselt",
};

/** A refused step: the message is one of `AGENT_LOOP_MESSAGES`, never more. */
export class AgentLoopRefusedError extends Error {
  constructor(readonly reason: AgentLoopRefusalReason) {
    super(AGENT_LOOP_MESSAGES[reason]);
    this.name = "AgentLoopRefusedError";
  }
}

/** One fresh look at who asks and what they may read at `boundary.now`. */
export interface AgentLoopLook {
  /** Who asks, as the rights say it (agent name). Compared with the actor of the first step. */
  actor: string;
  /** False when the key or token is unknown, replaced, revoked or expired as of `boundary.now`. */
  valid: boolean;
  boundary: ReadBoundary;
}

/** Where the guard gets its facts. The source forms everything new on every call; the guard keeps nothing of it but paths. */
export interface AgentLoopSource {
  /** Rights, key and expiry as of `now`. A source that cannot tell (error) makes the step fail closed. */
  look(now: Date): Promise<AgentLoopLook>;
  /** The paths the actor can read under `boundary`. Asked once per loop, at its first step. */
  readablePaths(boundary: ReadBoundary): Promise<string[]>;
}

export interface AgentLoopRefusal {
  loop: string;
  reason: AgentLoopRefusalReason;
  /** The paths that were readable at the start (for the access log: the guard knows no more). Never content. */
  paths: string[];
}

export interface AgentLoopOptions {
  /** At most this many steps per loop (default 5). */
  maxSteps?: number;
  /** The clock; the `now` of a step is read from it once for the check before the step and again for the check after it. */
  clock?: () => Date;
  /** Told once per refused step (also for a loop that is already aborted), e.g. to write the access log. Its errors are ignored. */
  onRefused?: (refusal: AgentLoopRefusal) => void | Promise<void>;
}

interface LoopState {
  actor: string;
  paths: string[];
  steps: number;
  aborted?: AgentLoopRefusalReason;
}

export function parseAgentLoopMaxSteps(value: unknown): number {
  if (value === undefined) return AGENT_LOOP_DEFAULT_MAX_STEPS;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 1000) throw new Error("Die Höchstzahl der Schritte einer Schleife ist eine ganze Zahl von 1 bis 1000.");
  return value;
}

export function parseAgentLoopId(value: unknown): string {
  if (typeof value !== "string" || !AGENT_LOOP_ID_PATTERN.test(value)) throw new Error('"loop" must be 1 to 128 characters: letters, digits, ".", "_", ":" or "-".');
  return value;
}

export class AgentLoopGuard {
  private readonly loops = new Map<string, LoopState>();
  /** Tail of the queue per loop: the steps of one loop run one after the other, so the count and the abort cannot interleave. */
  private readonly queues = new Map<string, Promise<unknown>>();
  readonly maxSteps: number;
  private readonly clock: () => Date;

  constructor(private readonly source: AgentLoopSource, private readonly options: AgentLoopOptions = {}) {
    this.maxSteps = parseAgentLoopMaxSteps(options.maxSteps);
    this.clock = options.clock ?? (() => new Date());
  }

  /** Whether the loop is known and aborted (for diagnostics and tests; says nothing about content). */
  state(loop: string): "unknown" | "open" | "aborted" {
    const state = this.loops.get(loop);
    return !state ? "unknown" : state.aborted ? "aborted" : "open";
  }

  /** Ends a loop for good, e.g. when a call names another target than the loop started with. */
  abort(loop: string, reason: AgentLoopRefusalReason): void {
    const state = this.loops.get(loop);
    if (state) state.aborted ??= reason;
    else this.loops.set(loop, { actor: "", paths: [], steps: 0, aborted: reason });
  }

  /**
   * Runs one step of `loop`: checks before, runs `run`, checks again, and only then hands the result on. A step that is
   * refused (before or after) returns nothing of what `run` found; it throws an `AgentLoopRefusedError`.
   */
  step<T>(loop: string, run: (boundary: ReadBoundary) => Promise<T>): Promise<T> {
    parseAgentLoopId(loop);
    const previous = this.queues.get(loop) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(() => this.runStep(loop, run));
    const tail = result.catch(() => undefined);
    this.queues.set(loop, tail);
    void tail.then(() => {
      if (this.queues.get(loop) === tail) this.queues.delete(loop);
    });
    return result;
  }

  private async refuse(loop: string, state: LoopState, reason: AgentLoopRefusalReason): Promise<never> {
    state.aborted ??= reason;
    try {
      await this.options.onRefused?.({ loop, reason: state.aborted, paths: state.paths });
    } catch {
      // The log must not turn a refusal into something else.
    }
    throw new AgentLoopRefusedError(state.aborted);
  }

  /** What is wrong, in the order the ticket names it: key/rights first, then identity. Null = the step may go on. */
  private verdict(state: LoopState, look: AgentLoopLook): AgentLoopRefusalReason | null {
    if (!look.valid) return "revoked";
    if (look.actor !== state.actor) return "identity";
    if (state.paths.some((path) => !look.boundary.canRead(path))) return "revoked";
    return null;
  }

  private async runStep<T>(loop: string, run: (boundary: ReadBoundary) => Promise<T>): Promise<T> {
    let state = this.loops.get(loop);
    // An aborted loop is refused without looking at anything: the rights coming back change nothing.
    if (state?.aborted) return this.refuse(loop, state, state.aborted);
    if (!state && this.loops.size >= AGENT_LOOP_MAX_LOOPS) throw new Error("Too many loops in this process.");

    let look: AgentLoopLook;
    try {
      look = await this.source.look(this.clock());
    } catch {
      // Cannot tell who asks or what they may read: fail closed.
      return this.refuse(loop, state ?? this.start(loop, "", []), "revoked");
    }
    if (!state) {
      if (!look.valid) return this.refuse(loop, this.start(loop, look.actor, []), "revoked");
      let paths: string[];
      try {
        paths = await this.source.readablePaths(look.boundary);
      } catch {
        return this.refuse(loop, this.start(loop, look.actor, []), "revoked");
      }
      state = this.start(loop, look.actor, paths);
    } else {
      const reason = this.verdict(state, look);
      if (reason) return this.refuse(loop, state, reason);
    }
    if (state.steps >= this.maxSteps) return this.refuse(loop, state, "limit");
    state.steps += 1;

    const result = await run(look.boundary);

    // Z1 once more, as of the end of the step: a revocation that came while `run` worked must not let its result out.
    let after: AgentLoopLook;
    try {
      after = await this.source.look(this.clock());
    } catch {
      return this.refuse(loop, state, "revoked");
    }
    const reason = this.verdict(state, after);
    if (reason) return this.refuse(loop, state, reason);
    return result;
  }

  private start(loop: string, actor: string, paths: string[]): LoopState {
    const state: LoopState = { actor, paths, steps: 0 };
    this.loops.set(loop, state);
    return state;
  }
}
