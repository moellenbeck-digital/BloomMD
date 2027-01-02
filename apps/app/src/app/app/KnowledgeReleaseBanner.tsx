"use client";

import { useCallback, useEffect, useState } from "react";
import type { AppLocale } from "../../lib/locale";
import { releaseBannerCopy, releaseBannerMode, releaseRefusalText, releaseStatusUrl, type ReleaseStatusView } from "./knowledge-release-banner";

interface KnowledgeReleaseBannerProps {
  /** The map as the API knows it (cloud file name); null: nothing to show (no cloud map open). */
  filename: string | null;
  workspaceId: string | null;
  /** Changes when the stored map changes (version), so the state is read again after an edit or an agent's write. */
  revision: string | number | null;
  locale: AppLocale;
  /**
   * Runs `send` while this client does not occupy the map's sync room (the sync server refuses to store a map that is open in a session)
   * and shows the stored map afterwards. Without it (tests, no live session) `send` runs as it is.
   */
  withClosedSession?: (send: () => Promise<Response>) => Promise<Response>;
}

/**
 * Release of a knowledge map on the map itself (#1596). The button does what `/freigabe` does: `POST /api/knowledge-release`
 * with `freigeben`; the server applies the rule (reviewers, never the author) and signs the card off for agent context.
 * Shown only for a person who may release the open map; right after the release it shows the new state.
 */
export function KnowledgeReleaseBanner({ filename, workspaceId, revision, locale, withClosedSession }: KnowledgeReleaseBannerProps) {
  // One instance per map: the state of the map left behind cannot show on the next one.
  return filename ? <BannerOfMap key={JSON.stringify([workspaceId, filename])} filename={filename} workspaceId={workspaceId} revision={revision} locale={locale} withClosedSession={withClosedSession} /> : null;
}

function BannerOfMap({ filename, workspaceId, revision, locale, withClosedSession }: KnowledgeReleaseBannerProps & { filename: string }) {
  const copy = releaseBannerCopy[locale];
  const [status, setStatus] = useState<ReleaseStatusView | null>(null);
  const [releasedHere, setReleasedHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(releaseStatusUrl(filename, workspaceId), { cache: "no-store" });
      if (!response.ok) {
        await response.body?.cancel();
        // Tokens, other workspaces, a map that is gone: nothing to offer here.
        setStatus(null);
        return;
      }
      setStatus((await response.json()) as ReleaseStatusView);
    } catch (loadError) {
      console.error("[BloomMD] Release state could not be loaded:", loadError instanceof Error ? loadError.message : "unknown");
      setStatus(null);
    }
  }, [filename, workspaceId]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const release = async () => {
    setBusy(true);
    setError(null);
    try {
      const send = () =>
        fetch(`/api/knowledge-release${workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : ""}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename, action: "freigeben" }),
        });
      const response = await (withClosedSession ? withClosedSession(send) : send());
      const body = (await response.json().catch(() => ({}))) as { code?: string };
      if (response.ok) setReleasedHere(true);
      else if (response.status === 401) setError(copy.errUnauthorized);
      else if (response.status === 409) setError(copy.errConflict);
      else setError(releaseRefusalText(body.code, locale));
    } catch (releaseError) {
      console.error("[BloomMD] Release failed:", releaseError instanceof Error ? releaseError.message : "unknown");
      setError(copy.errGeneric);
    } finally {
      setBusy(false);
      await load();
    }
  };

  const mode = releaseBannerMode(status, releasedHere);
  if (mode === "freigegeben") {
    return (
      <div role="status" data-testid="knowledge-release-state" data-state="freigegeben" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-emerald-600/30 bg-emerald-500/10 px-4 py-1.5 text-xs text-emerald-800 dark:text-emerald-300">
        <span className="font-semibold">{copy.released}</span>
        <span>{copy.releasedHint}</span>
      </div>
    );
  }
  if (mode !== "freigeben" || !status) return null;
  return (
    <div data-testid="knowledge-release-banner" data-state={status.freigabe} className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-raised)] px-4 py-1.5 text-xs text-[var(--color-ink-muted)]">
      <span data-testid="knowledge-release-text">{status.freigabe === "freigegeben" ? copy.unverified : status.freigabe === "entwurf" ? copy.draft : copy.waiting}</span>
      <button
        type="button"
        data-testid="knowledge-release-approve"
        disabled={busy}
        onClick={() => void release()}
        className="h-7 rounded bg-[var(--color-ink)] px-3 text-xs font-semibold text-[var(--color-surface-raised)] disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:h-11"
      >
        {busy ? copy.approving : copy.approve}
      </button>
      {error && <span role="alert" data-testid="knowledge-release-error" className="text-[var(--color-warning)]">{error}</span>}
    </div>
  );
}
