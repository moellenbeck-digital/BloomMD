/**
 * The title-bar close button cannot be intercepted (Electrobun emits `close` after the window is gone),
 * so edits are saved early: when the pointer leaves the view on its way to the button, and when the
 * window loses focus. Only a cheap check runs here; `save` skips clean documents and failed saves.
 */
export interface EarlySaveTargets {
  document: Pick<Document, "addEventListener" | "removeEventListener"> & { documentElement: Pick<HTMLElement, "addEventListener" | "removeEventListener"> };
  window: Pick<Window, "addEventListener" | "removeEventListener">;
}

export function installEarlySave(targets: EarlySaveTargets, save: () => void): () => void {
  const onLeave = () => save();
  // `mouseout` without a related target = the pointer left the page itself.
  const onOut = (event: MouseEvent) => { if (event.relatedTarget === null) save(); };
  targets.document.documentElement.addEventListener("mouseleave", onLeave);
  targets.document.addEventListener("mouseout", onOut as EventListener);
  targets.window.addEventListener("blur", onLeave);
  return () => {
    targets.document.documentElement.removeEventListener("mouseleave", onLeave);
    targets.document.removeEventListener("mouseout", onOut as EventListener);
    targets.window.removeEventListener("blur", onLeave);
  };
}
