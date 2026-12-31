"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * The number of open proposals of agent tokens in a workspace, for the badge of its owner (#1298). Loads when the
 * workspace changes, when the agent panel closes (a review may have changed it), on every workspace-agent event of the
 * server (a proposal came in or was decided) and once a minute as a fallback. `enabled` is false for everyone but the owner.
 */
export function useOpenProposalCount(workspaceId: string | null | undefined, enabled: boolean, panelOpen: boolean): number {
  const [pending, setPending] = useState(0);
  const refresh = useCallback(async () => {
    if (!workspaceId || !enabled) {
      setPending(0);
      return;
    }
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/agent-token-proposals?count=1`, { cache: "no-store" });
      if (!response.ok) throw new Error("count unavailable");
      const body = (await response.json()) as { pending?: number };
      setPending(typeof body.pending === "number" ? body.pending : 0);
    } catch {
      // A badge that cannot be read is no badge; the list in the panel still works.
      setPending(0);
    }
  }, [workspaceId, enabled]);

  useEffect(() => {
    void refresh();
    if (!workspaceId || !enabled) return;
    const events = new EventSource(`/api/workspaces/${encodeURIComponent(workspaceId)}/agent-events`);
    events.addEventListener("workspace-agent", () => void refresh());
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => {
      events.close();
      window.clearInterval(timer);
    };
  }, [refresh, workspaceId, enabled]);

  useEffect(() => {
    if (!panelOpen) void refresh();
  }, [panelOpen, refresh]);

  return pending;
}
