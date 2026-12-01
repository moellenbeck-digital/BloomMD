/** What the person asked for: close the window (Cmd+W / menu) or quit the app (Cmd+Q / menu). */
export type CloseIntent = "close" | "quit";

export interface CloseGuardDeps {
  /** False until the webview can answer; without it nothing can be saved, so closing is immediate. */
  viewReady: () => boolean;
  /** Asks the webview to save first. It answers through `answer`. */
  askView: (intent: CloseIntent) => void;
  closeWindow: () => void;
  quit: () => void;
}

/**
 * Holds back closing and quitting until the webview has saved (or the person chose to discard).
 * Pure state machine: the Electrobun wiring lives in index.ts.
 */
export function createCloseGuard(deps: CloseGuardDeps) {
  let pending: CloseIntent | null = null;
  // Closing the last window makes Electrobun call quit(); that second check must pass.
  let released = false;

  const proceed = (intent: CloseIntent) => {
    pending = null;
    released = true;
    if (intent === "close") deps.closeWindow();
    else deps.quit();
  };

  const request = (intent: CloseIntent) => {
    if (released || !deps.viewReady()) {
      proceed(intent);
      return;
    }
    // A repeated request asks again, so a view that lost its state can never lock the person in.
    pending = intent;
    deps.askView(intent);
  };

  return {
    /** Cmd+W / "Close window". */
    requestClose: () => request("close"),
    /** Cmd+Q / "Quit" arrives as Electrobun's `before-quit`; false = hold it back, the guard asks the view. */
    allowsQuit: (): boolean => {
      if (released || !deps.viewReady()) return true;
      request("quit");
      return false;
    },
    /** The webview's decision. A stale answer (for an intent that was replaced) is ignored. */
    answer: (intent: CloseIntent, proceedNow: boolean): void => {
      if (pending !== intent) return;
      if (proceedNow) proceed(intent);
      else pending = null;
    },
    get pending(): CloseIntent | null {
      return pending;
    },
  };
}
