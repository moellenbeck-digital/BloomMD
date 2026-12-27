/** The sync ticket was refused; the status says whether asking again can help. */
export class SyncTicketError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "SyncTicketError";
  }
}

export type SessionProblem = "retry" | "sign-in" | "forbidden" | "not-found";

const FINAL_PROBLEMS: Record<number, SessionProblem> = { 401: "sign-in", 403: "forbidden", 404: "not-found" };

export function sessionProblemOf(error: unknown): SessionProblem {
  return (error instanceof SyncTicketError && FINAL_PROBLEMS[error.status]) || "retry";
}

/**
 * Joins the session of a note and asks again while that can help (#1248): without a session nothing
 * sends what the user types. A later attempt joins only if nobody else did meanwhile and the room was
 * not left on purpose (restore, rename, delete); whoever left it joins again itself.
 */
export function keepJoining(options: {
  join: (isCurrent: () => boolean) => Promise<void>;
  hasSession: () => boolean;
  wasLeft: () => boolean;
  onProblem: (problem: SessionProblem | null, error?: unknown) => void;
  firstDelay?: number;
}): { reconnect: () => void; stop: () => void } {
  const { join, hasSession, wasLeft, onProblem } = options;
  let delay = options.firstDelay ?? 1_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const attempt = (again: boolean) => {
    clearTimeout(timer);
    timer = undefined;
    if (again && wasLeft()) return;
    if (again && hasSession()) {
      onProblem(null);
      return;
    }
    void join(() => !stopped && !(again && hasSession())).then(
      () => {
        if (!stopped) onProblem(null);
      },
      (error: unknown) => {
        if (stopped || wasLeft()) return;
        const problem = sessionProblemOf(error);
        onProblem(problem, error);
        if (problem !== "retry") return;
        timer = setTimeout(() => attempt(true), delay);
        delay = Math.min(delay * 2, 15_000);
      },
    );
  };
  attempt(false);

  return {
    /** Tries at once if an attempt is waiting; a loop that has ended stays ended. */
    reconnect: () => {
      if (timer && !stopped) attempt(true);
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
