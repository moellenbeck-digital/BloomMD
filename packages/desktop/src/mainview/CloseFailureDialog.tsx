import { useEffect, useRef } from "react";
import type { CloseIntent } from "./close-request";

const COPY = {
  de: {
    title: "Speichern fehlgeschlagen",
    body: "Deine Änderungen konnten nicht gespeichert werden.",
    cancel: "Abbrechen",
    close: "Ohne Speichern schließen",
    quit: "Ohne Speichern beenden",
  },
  en: {
    title: "Saving failed",
    body: "Your changes could not be saved.",
    cancel: "Cancel",
    close: "Close without saving",
    quit: "Quit without saving",
  },
} as const;

/** Shown when the save before closing/quitting fails; the window stays open until the person chooses. */
export function CloseFailureDialog({ locale, intent, message, onCancel, onDiscard }: {
  locale: "de" | "en";
  intent: CloseIntent;
  /** Already translated (`autosaveErrorText`). */
  message: string;
  onCancel: () => void;
  onDiscard: () => void;
}) {
  const copy = COPY[locale];
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancelRef.current?.focus(); }, []);
  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/65 p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="close-failure-title"
      aria-describedby="close-failure-body"
      data-testid="close-failure-dialog"
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}
    >
      <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-[var(--color-surface-raised)] p-6 shadow-2xl">
        <h2 id="close-failure-title" className="text-lg font-semibold text-[var(--color-ink)]">{copy.title}</h2>
        <p id="close-failure-body" className="mt-2 text-sm leading-6 text-[var(--color-ink-muted)]">
          {copy.body} <span data-testid="close-failure-message">{message}</span>
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-3">
          <button ref={cancelRef} type="button" data-testid="close-failure-cancel" onClick={onCancel} className="rounded-lg bg-[var(--color-primary)] px-3 py-2 text-sm font-semibold text-white hover:brightness-110">{copy.cancel}</button>
          <button type="button" data-testid="close-failure-discard" onClick={onDiscard} className="rounded-lg border border-[var(--color-border)] px-3 py-2 text-sm font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface-sunken)]">{intent === "quit" ? copy.quit : copy.close}</button>
        </div>
      </div>
    </div>
  );
}
