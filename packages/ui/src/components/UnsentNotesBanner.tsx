"use client";

import { useEffect, useState } from "react";
import { getOfflineStorage, useMindMapStore } from "../hooks/useMindMapStore";
import { useLocale } from "../i18n/LocaleContext";
import { usePlatform } from "../platform/PlatformContext";
import { offlineKey } from "../sync/offline-queue";
import { findQueuedNotes, type QueuedNote } from "../sync/queued-notes";

interface UnsentNotesBannerProps {
  workspaceId: string | null;
  onOpen: (filename: string) => void;
}

/** Changes of other cloud notes that have not reached the server (#1307): named here, without opening those notes. */
export function UnsentNotesBanner({ workspaceId, onOpen }: UnsentNotesBannerProps) {
  const openKey = useMindMapStore((s) => {
    const doc = s.document;
    return doc ? offlineKey({
      workspaceId: doc.storage?.workspaceId,
      documentId: doc.storage?.documentId ?? doc.frontmatter.id,
      filename: doc.filePath.split("/").pop() ?? doc.filePath,
    }) : null;
  });
  const syncStatus = useMindMapStore((s) => s.syncStatus);
  const offlinePending = useMindMapStore((s) => s.offlinePending);
  const platform = usePlatform();
  const { t } = useLocale();
  const [result, setResult] = useState<{ workspaceId: string | null; notes: QueuedNote[] }>({ workspaceId: null, notes: [] });
  // A result can be older than what is on screen, and stays when the list cannot be read.
  const notes = result.workspaceId === workspaceId ? result.notes.filter((note) => note.key !== openKey) : [];

  useEffect(() => {
    const storage = getOfflineStorage();
    if (!storage || !workspaceId) return;
    let stale = false;
    const scan = () => {
      findQueuedNotes({ storage, workspaceId, openKey, list: () => platform.files.list() })
        .then((found) => {
          if (!stale) setResult({ workspaceId, notes: found });
        })
        // Offline the list cannot be read: what is shown stays.
        .catch((error: unknown) => console.warn("[BloomMD] Unsent changes of other notes could not be read:", { error: error instanceof Error ? error.name : "unknown" }));
    };
    scan();
    // The session that was just left writes its queue a moment later; a delivery elsewhere shows with the next round.
    const soon = setTimeout(scan, 500);
    const again = setInterval(scan, 10_000);
    return () => {
      stale = true;
      clearTimeout(soon);
      clearInterval(again);
    };
  }, [workspaceId, openKey, syncStatus, offlinePending, platform]);

  // The status region stays in place while it is empty, so that a notice appearing later is announced.
  return (
    <div role="status" className="shrink-0">
      {notes.length > 0 && (
        <div data-testid="unsent-notes-banner" className="flex max-h-28 flex-wrap items-center gap-x-3 gap-y-1 overflow-y-auto border-b border-[var(--color-warning)] px-4 py-1.5 text-xs text-[var(--color-warning)]">
          <span>{t.syncUnsentOtherNotes}</span>
          {notes.map((note) => (
            <button key={note.filename} type="button" title={note.filename} data-filename={note.filename} className="min-h-6 max-w-64 truncate font-semibold underline underline-offset-2 pointer-coarse:min-h-11" onClick={() => onOpen(note.filename)}>
              {note.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
