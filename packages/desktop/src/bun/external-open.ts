export interface ExternalOpenDeps {
  /** False until the webview listens; before that it has nothing unsaved (cold start). */
  viewReady: () => boolean;
  /** The webview saves and then takes no input until the new workspace arrives. */
  holdView: () => Promise<{ saved: boolean }>;
  /** Nothing is going to arrive: the webview takes input again. */
  releaseView: (reason?: "no-answer") => void;
  onBlocked: () => void;
}

/**
 * Switching the workspace for a file opened from outside (#1376): the open note is saved while the
 * desktop process still points at its folder. A failed save switches nothing. Opens that arrive in
 * quick succession run one after the other.
 */
export function createExternalOpenGate(deps: ExternalOpenDeps) {
  let tail: Promise<unknown> = Promise.resolve();
  const open = async (switchWorkspace: () => Promise<void>): Promise<boolean> => {
    if (!deps.viewReady()) {
      await switchWorkspace();
      return true;
    }
    let saved = false;
    // Without an answer the view cannot tell by itself that nothing was opened (#1379).
    let reason: "no-answer" | undefined;
    try {
      saved = (await deps.holdView()).saved;
    } catch (error) {
      reason = "no-answer";
      console.error("[BloomMD] The open note could not be saved before opening another file:", error instanceof Error ? error.message : "unknown error");
    }
    if (!saved) {
      deps.releaseView(reason);
      deps.onBlocked();
      return false;
    }
    try {
      await switchWorkspace();
    } catch (error) {
      deps.releaseView();
      throw error;
    }
    return true;
  };
  return (switchWorkspace: () => Promise<void>): Promise<boolean> => {
    const next = tail.then(() => open(switchWorkspace));
    tail = next.catch(() => undefined);
    return next;
  };
}
