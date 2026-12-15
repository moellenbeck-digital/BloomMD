export type CloseIntent = "close" | "quit";

export interface CloseRequestDeps {
  /** Saves pending edits (the autosave's own `flush`); throws when the write fails. */
  save: () => Promise<void>;
  /** Tells the desktop process whether closing/quitting may go on. */
  answer: (intent: CloseIntent, proceed: boolean) => Promise<unknown>;
  /** Saving failed: the person decides; the window stays open until then. */
  onFailure: (message: string) => void;
}

/**
 * The desktop process asked to close or quit. Nothing pending (or saved fine) → go ahead without a
 * dialog. A failed save never answers: the dialog answers once the person has chosen.
 */
export async function handleCloseRequest(intent: CloseIntent, deps: CloseRequestDeps): Promise<void> {
  try {
    await deps.save();
  } catch (cause) {
    deps.onFailure(cause instanceof Error ? cause.message : String(cause));
    return;
  }
  await deps.answer(intent, true);
}
