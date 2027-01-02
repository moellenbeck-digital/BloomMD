"use client";

import { useEffect, useState } from "react";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { hasUnstoredInput, useKeepCopyStore, type KeepCopyFailure } from "../sync/keep-as-copy";
import { useLocale } from "../i18n/LocaleContext";

/**
 * A session that ends in `document-conflict` sends the same queue again on every retry (#1378). This
 * is the way out: one button, at every window width, and what became of it.
 */
export function KeepCopyBanner({ onKeep, onOpen }: { onKeep: () => void; onOpen: (filename: string) => void }) {
  const stuck = useMindMapStore((s) => s.syncStatus === "failed" && s.syncFailure?.kind === "document-conflict" && Boolean(s.syncProvider?.queue));
  const connected = useMindMapStore((s) => s.syncStatus === "connected");
  const filePath = useMindMapStore((s) => s.document?.filePath);
  const running = useKeepCopyStore((s) => s.running);
  const actionPath = useKeepCopyStore((s) => s.filePath);
  const outcome = useKeepCopyStore((s) => s.outcome);
  const [dismissed, setDismissed] = useState<unknown>(null);
  const kept = useKeepCopyStore((s) => s.kept);
  const unstored = useMindMapStore((s) => hasUnstoredInput(kept, s));
  const { t } = useLocale();

  useEffect(() => {
    if (!unstored) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unstored]);

  const here = actionPath === filePath;
  const result = here && outcome !== dismissed ? outcome : null;
  // A queue held because another tab's input cannot be put together with this one's (#1580): no conflict with the
  // server, but input that is stored nowhere must not go unsaid.
  const heldOnly = unstored && !stuck && !result && !(here && running);
  if (!filePath || (!stuck && !result && !heldOnly && !(here && running))) return null;

  const name = result?.copies[0] ?? "";
  const failures: Record<KeepCopyFailure, string> = {
    "other-tab": t.keepCopyOtherTab,
    "copy-failed": t.keepCopyFailed,
    "copy-unread": t.keepCopyUnread,
    "copy-differs": t.keepCopyDiffers,
    "load-failed": t.keepCopyLoadFailed,
    changed: t.keepCopyChanged,
    "queue-kept": t.keepCopyQueueKept,
  };
  // "Done" only once the shared note is really synced: the refusal can come back.
  const message = running
    ? t.keepCopyRunning
    : result?.ok && !stuck
      ? (connected ? t.keepCopyDone : t.keepCopyConnecting).replace("%name%", name)
      : result && !result.ok
        ? `${failures[result.failure ?? "copy-failed"]}${result.copies.length ? ` ${t.keepCopyKept.replace("%name%", result.copies.join(", "))}` : ""}`
        : heldOnly
          ? t.keepCopyQueueKept
          : t.keepCopyHint +
          (globalThis.navigator?.locks ? "" : ` ${t.keepCopyCloseTabs}`) +
          // Refused again after a copy was made: the offer stands, and the copy is named.
          (result ? ` ${t.keepCopyKept.replace("%name%", result.copies.join(", "))}` : "");

  return (
    <div data-testid="keep-copy-banner" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--color-warning)] px-4 py-1.5 text-xs text-[var(--color-ink)]">
      <span role="status">{message}</span>
      {unstored && !running && (
        <span role="alert" data-testid="keep-copy-unstored" className="font-semibold text-[var(--color-warning)]">{t.keepCopyUnstored}</span>
      )}
      {stuck && (
        <button type="button" data-testid="keep-copy-button" disabled={running} className="min-h-6 font-semibold underline underline-offset-2 disabled:opacity-50" onClick={onKeep}>
          {t.keepCopyButton}
        </button>
      )}
      {!running && result?.copies.map((copy) => (
        <button key={copy} type="button" data-testid="keep-copy-open" disabled={unstored} className="min-h-6 font-semibold underline underline-offset-2 disabled:opacity-50" onClick={() => onOpen(copy)}>
          {result.copies.length > 1 ? t.keepCopyOpenNamed.replace("%name%", copy) : t.keepCopyOpen}
        </button>
      ))}
      {!running && result && !stuck && (
        <button type="button" data-testid="keep-copy-dismiss" className="min-h-6 underline underline-offset-2" onClick={() => setDismissed(outcome)}>
          {t.keepCopyDismiss}
        </button>
      )}
    </div>
  );
}
