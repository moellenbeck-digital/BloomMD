import { useCallback, useEffect, useRef, useState } from "react";
import { isWorkspaceMindMap, type MindMapDocument } from "@bloommd/core/browser";
import { useMindMapStore } from "@bloommd/ui";
import { installEarlySave } from "./early-save";

export const DESKTOP_AUTOSAVE_KEY = "bloommd.desktop.autosave";

/** One writer for autosave, explicit save and navigation. A failed write never permits navigation. */
export function useDesktopAutosave(persist: (doc: MindMapDocument) => Promise<void>, options: { switchable?: boolean } = {}) {
  // Only local files have a timer-driven autosave to switch off. Cloud live sync is not a local autosave.
  const switchable = options.switchable ?? true;
  const [enabled, setEnabledState] = useState(() => {
    try { return localStorage.getItem(DESKTOP_AUTOSAVE_KEY) !== "false"; }
    catch (cause) {
      console.error("[BloomMD] Autosave preference could not be read:", cause);
      return true;
    }
  });
  const setEnabled = useCallback((value: boolean) => {
    // Persist first: a storage failure must not pretend the preference will survive a restart.
    localStorage.setItem(DESKTOP_AUTOSAVE_KEY, String(value));
    setEnabledState(value);
  }, []);
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const pending = useRef<Promise<void> | null>(null);
  const moving = useRef(false);
  const idle = useRef<Promise<void>>(Promise.resolve());
  const [transitioning, setTransitioning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revision = useMindMapStore((s) => s.editRevision);
  const savedRevision = useMindMapStore((s) => s.savedRevision);
  const yDoc = useMindMapStore((s) => s.yDoc);

  const flush = useCallback(async () => {
    if (pending.current) return pending.current;
    const run = async () => {
      setSaving(true);
      try {
        for (;;) {
          const state = useMindMapStore.getState();
          if (!state.document || isWorkspaceMindMap(state.document) || state.editRevision <= state.savedRevision) break;
          const identity = state.yDoc;
          const revision = state.editRevision;
          // A snapshot cannot pick up edits made while serialization or disk/network I/O is pending.
          await persistRef.current(structuredClone(state.document));
          if (useMindMapStore.getState().yDoc !== identity) break;
          useMindMapStore.getState().markSaved(revision);
        }
        setError(null);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(message);
        throw cause;
      } finally {
        setSaving(false);
      }
    };
    const operation = run();
    pending.current = operation;
    try { await operation; }
    finally { if (pending.current === operation) pending.current = null; }
  }, []);

  /** No input, no timer save and no other switch while `action` runs. Only when nothing else moves. */
  const guard = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    moving.current = true;
    let done!: () => void;
    idle.current = new Promise<void>((resolve) => { done = resolve; });
    setTransitioning(true);
    try {
      return await action();
    } finally {
      moving.current = false;
      setTransitioning(false);
      done();
    }
  }, []);

  const transition = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (moving.current) return;
    // Commit inline/editor blur handlers before taking the save snapshot.
    if (window.document.activeElement instanceof HTMLElement) window.document.activeElement.blur();
    // An inline root rename may itself start a guarded transition during blur.
    if (moving.current) return;
    return guard(async () => {
      await flush();
      return action();
    });
  }, [flush, guard]);

  /** Like `transition`, but without saving first: for leaving a note whose save was refused (#1322). */
  const lock = useCallback(async (action: () => Promise<void>) => {
    // Commit inline/editor blur handlers, so that `action` sees what was typed.
    if (window.document.activeElement instanceof HTMLElement) window.document.activeElement.blur();
    while (moving.current) await idle.current;
    await guard(async () => {
      // A failed save has already reported itself; it must only be over before `action` starts.
      await pending.current?.catch(() => {});
      await action();
    });
  }, [guard]);

  /**
   * Saves, then takes no input until `released` settles (#1376). Resolves once saved; rejects when
   * the save fails. A switch already under way is waited for instead of being skipped.
   */
  const hold = useCallback((released: Promise<void>) => new Promise<void>((saved, failed) => {
    void (async () => {
      let held = false;
      while (!held) {
        while (moving.current) await idle.current;
        await transition(async () => { held = true; saved(); await released; });
      }
    })().catch(failed);
  }), [transition]);

  // Save now, not after the 1 s debounce, when the window is about to close or quit (#552).
  const saveBeforeClose = useCallback(async () => {
    // Commit inline/editor blur handlers before taking the save snapshot, as `transition` does.
    if (window.document.activeElement instanceof HTMLElement) window.document.activeElement.blur();
    await flush();
  }, [flush]);

  // The title-bar close button cannot wait for a save: save early when the pointer leaves the view or
  // the window loses focus. Skips clean documents (no "Saving …" flicker) and failed saves (the
  // error banner already offers a retry, so no retry loop).
  const errorRef = useRef<string | null>(null);
  errorRef.current = error;
  useEffect(() => installEarlySave({ document: window.document, window }, () => {
    const state = useMindMapStore.getState();
    if (moving.current || errorRef.current || !state.document || isWorkspaceMindMap(state.document) || state.editRevision <= state.savedRevision) return;
    void flush().catch((cause: unknown) => console.error("[BloomMD] Early save failed:", cause));
  }), [flush]);

  // Register before the App's keyboard shortcuts, not only after a transition has begun.
  useEffect(() => {
    const blockKeys = (event: KeyboardEvent) => {
      if (!moving.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", blockKeys, true);
    return () => window.removeEventListener("keydown", blockKeys, true);
  }, []);

  useEffect(() => {
    if ((switchable && !enabled) || revision <= savedRevision || moving.current) return;
    const timer = setTimeout(() => {
      void flush().catch((cause: unknown) => console.error("[BloomMD] Autosave failed:", cause));
    }, 1000);
    return () => clearTimeout(timer);
  }, [switchable, enabled, revision, savedRevision, yDoc, transitioning, flush]);

  useEffect(() => {
    setError(null);
  }, [yDoc]);

  return { enabled, switchable, setEnabled, flush, saveBeforeClose, hold, lock, transition, transitioning, saving, error, dirty: revision > savedRevision };
}
