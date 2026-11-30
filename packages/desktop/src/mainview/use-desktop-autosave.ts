import { useCallback, useEffect, useRef, useState } from "react";
import { isWorkspaceMindMap, type MindMapDocument } from "@bloommd/core/browser";
import { useMindMapStore } from "@bloommd/ui";

/** One writer for autosave, explicit save and navigation. A failed write never permits navigation. */
export function useDesktopAutosave(persist: (doc: MindMapDocument) => Promise<void>) {
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const pending = useRef<Promise<void> | null>(null);
  const moving = useRef(false);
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

  const transition = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (moving.current) return;
    // Commit inline/editor blur handlers before taking the save snapshot.
    if (window.document.activeElement instanceof HTMLElement) window.document.activeElement.blur();
    // An inline root rename may itself start a guarded transition during blur.
    if (moving.current) return;
    moving.current = true;
    setTransitioning(true);
    try {
      await flush();
      return await action();
    } finally {
      moving.current = false;
      setTransitioning(false);
    }
  }, [flush]);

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
    if (revision <= savedRevision || moving.current) return;
    const timer = setTimeout(() => {
      void flush().catch((cause: unknown) => console.error("[BloomMD] Autosave failed:", cause));
    }, 1000);
    return () => clearTimeout(timer);
  }, [revision, savedRevision, yDoc, transitioning, flush]);

  useEffect(() => {
    setError(null);
  }, [yDoc]);

  return { flush, transition, transitioning, saving, error, dirty: revision > savedRevision };
}
