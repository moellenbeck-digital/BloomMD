"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, History, LoaderCircle, Plus, Save, ShieldCheck, Trash2, Undo2, X } from "lucide-react";
import { provenanceParts } from "./agent-provenance";
import {
  AGENT_ACCESS_LEVELS,
  accessLabel,
  areaWarning,
  draftFromRights,
  rightsFromDraft,
  sameRights,
  type AgentAccessLevel,
  type AgentRights,
  type RightsDraft,
} from "./agent-rights-form";
import { planBatch, pruneSelection, runBatch, toggleAll, toggleOne, type BatchAction, type BatchOutcome } from "./agent-proposal-batch";

interface AgentToken {
  tokenId: string;
  tokenName: string;
  agentName: string;
  userEmail: string;
  scope: "read" | "write";
  rights: AgentRights;
  configured: boolean;
}

interface OutlineChange {
  mark: "+" | "-" | "~";
  id: string;
  title: string;
  level: number;
}

interface TokenProposal {
  id: string;
  /** `area`: an agent asks for an area (#1297); no map changes. */
  kind?: "map" | "area";
  requestedAccess?: AgentAccessLevel | null;
  agentName: string;
  tool: string;
  filename: string;
  area: string;
  summary: string;
  reason: string | null;
  source: string | null;
  createdAt: string;
  stale: boolean;
  changes: OutlineChange[];
}

interface TokenChange {
  id: string;
  agentName: string;
  event: string;
  filename: string | null;
  area: string;
  summary: string | null;
  tool: string | null;
  reason: string | null;
  source: string | null;
  reviewerName: string | null;
  undoable: boolean;
  createdAt: string;
}

const copy = {
  de: {
    title: "Agent-Zugriff",
    intro: "Agenten, die per Zugriffstoken arbeiten: Rechte, Vorschläge und Protokoll liegen auf dem Server und gelten für jeden Rechner mit diesem Token.",
    proposals: "Offene Vorschläge",
    noProposals: "Keine offenen Vorschläge.",
    approve: "Freigeben",
    areaRequest: "Bereichsanfrage",
    areaRequestSummary: "möchte den Bereich nutzen",
    requestedRight: "Gewünschtes Recht",
    grantRight: "Recht vergeben",
    accept: "Annehmen",
    approveAnyway: "Trotzdem übernehmen",
    reject: "Ablehnen",
    rejectReason: "Grund (optional)",
    confirmReject: "Ablehnen bestätigen",
    cancel: "Abbrechen",
    stale: "Die Map hat sich seit dem Vorschlag geändert.",
    selectAll: "Alle auswählen",
    selectOne: "Vorschlag auswählen",
    approveSelection: "Auswahl freigeben",
    rejectSelection: "Auswahl ablehnen",
    selectedCount: (count: number) => `${count} ausgewählt`,
    previewApprove: (count: number) => `Vorschau: ${count} Vorschläge freigeben`,
    previewReject: (count: number) => `Vorschau: ${count} Vorschläge ablehnen`,
    previewStale: "Veraltet: wird übersprungen und gemeldet.",
    previewArea: "Bereichsanfrage: vergibt das gewünschte Recht",
    previewNoChanges: "Keine Änderungen in der Gliederung.",
    confirmApprove: "Freigabe bestätigen",
    confirmRejectBatch: "Ablehnung bestätigen",
    batchDone: (done: number, skipped: number, failed: number) => `${done} erledigt, ${skipped} übersprungen, ${failed} fehlgeschlagen.`,
    batchSkipped: "Übersprungen (veraltet, bitte einzeln prüfen): ",
    batchFailed: "Fehlgeschlagen: ",
    area: "Bereich",
    topLevel: "(oberste Ebene)",
    rights: "Rechte je Agent-Token",
    noTokens: "Keine Agent-Tokens. Lege unter Konto → Desktop- und Agenten-Zugriff ein Token mit Agent-Namen an.",
    notSet: "Noch nichts gesetzt: kein Zugriff. Rechte setzt du hier.",
    defaultRight: "Standardrecht",
    areaRights: "Rechte je Bereich (Unterbereiche wie Learnings/dev-team sind möglich; der längste passende Bereich gilt). „Kein Zugriff“ blendet die Karten eines Bereichs für diesen Agenten ganz aus: weder lesen noch finden noch vorschlagen.",
    areaPlaceholder: "Bereich, z. B. Learnings/dev-team",
    addArea: "Bereich hinzufügen",
    removeArea: "Bereich entfernen",
    save: "Rechte speichern",
    saved: "Gespeichert.",
    log: "Protokoll",
    noLog: "Noch keine Änderungen.",
    undo: "Rückgängig",
    undoConfirm: "Diese Änderung zurücknehmen? Das geht nur, wenn die Map seitdem niemand bearbeitet hat.",
    undone: "Zurückgenommen.",
    by: "von",
    source: "Quelle",
    via: "über",
    duplicate: "Ein Bereich ist doppelt eingetragen: ",
    tooLong: "Ein Bereichsname ist zu lang.",
    unfinished: "Unvollständiger Bereichsname, nichts gespeichert: ",
    warnings: {
      unfinished: "Der Bereichsname ist unvollständig (neben „›“ fehlt ein Teil). Bitte den ganzen Namen schreiben. So wird nicht gespeichert.",
      unknown: "Diese Regel trifft derzeit keine Karte. Bitte Schreibweise prüfen (Unterbereich: A/B oder A › B).",
    },
    loading: "Lädt…",
    events: { written: "geschrieben", proposed: "vorgeschlagen", approved: "freigegeben", rejected: "abgelehnt", undone: "zurückgenommen", renamed: "umbenannt", deleted: "gelöscht", gate_start: "Start der Arbeit", gate_denied: "Start der Arbeit abgelehnt", gate_finish: "Abschluss der Arbeit" } as Record<string, string>,
  },
  en: {
    title: "Agent access",
    intro: "Agents that work with an access token: rights, proposals and log live on the server and apply to every machine using that token.",
    proposals: "Open proposals",
    noProposals: "No open proposals.",
    approve: "Approve",
    areaRequest: "Area request",
    areaRequestSummary: "asks to use the area",
    requestedRight: "Requested right",
    grantRight: "Grant right",
    accept: "Accept",
    approveAnyway: "Apply anyway",
    reject: "Reject",
    rejectReason: "Reason (optional)",
    confirmReject: "Confirm rejection",
    cancel: "Cancel",
    stale: "The map changed since the proposal was made.",
    selectAll: "Select all",
    selectOne: "Select proposal",
    approveSelection: "Approve selection",
    rejectSelection: "Reject selection",
    selectedCount: (count: number) => `${count} selected`,
    previewApprove: (count: number) => `Preview: approve ${count} proposals`,
    previewReject: (count: number) => `Preview: reject ${count} proposals`,
    previewStale: "Outdated: skipped and reported.",
    previewArea: "Area request: grants the requested right",
    previewNoChanges: "No changes in the outline.",
    confirmApprove: "Confirm approval",
    confirmRejectBatch: "Confirm rejection",
    batchDone: (done: number, skipped: number, failed: number) => `${done} done, ${skipped} skipped, ${failed} failed.`,
    batchSkipped: "Skipped (outdated, review them one by one): ",
    batchFailed: "Failed: ",
    area: "Area",
    topLevel: "(top level)",
    rights: "Rights per agent token",
    noTokens: "No agent tokens. Create a token with an agent name under Account → Desktop and agent access.",
    notSet: "Nothing set yet: no access. Set the rights here.",
    defaultRight: "Default right",
    areaRights: "Rights per area (sub-areas such as Learnings/dev-team work; the longest matching area wins). “No access” hides the maps of an area from this agent completely: no reading, finding or proposing.",
    areaPlaceholder: "Area, e.g. Learnings/dev-team",
    addArea: "Add area",
    removeArea: "Remove area",
    save: "Save rights",
    saved: "Saved.",
    log: "Change log",
    noLog: "No changes yet.",
    undo: "Undo",
    undoConfirm: "Undo this change? This only works if nobody edited the map since.",
    undone: "Undone.",
    by: "by",
    source: "Source",
    via: "via",
    duplicate: "An area is listed twice: ",
    tooLong: "An area name is too long.",
    unfinished: "Unfinished area name, nothing saved: ",
    warnings: {
      unfinished: "The area name is unfinished (a part is missing next to “›”). Write the full name; it cannot be saved like this.",
      unknown: "This rule matches no map right now. Check the spelling (sub-area: A/B or A › B).",
    },
    loading: "Loading…",
    events: { written: "written", proposed: "proposed", approved: "approved", rejected: "rejected", undone: "undone", renamed: "renamed", deleted: "deleted", gate_start: "work started", gate_denied: "work start refused", gate_finish: "work finished" } as Record<string, string>,
  },
} as const;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!response.ok) throw Object.assign(new Error(payload.error || `Request failed (${response.status}).`), { code: payload.code });
  return payload;
}

/** Whether a draft still stands for the saved rights; a draft with a duplicate name is being edited. */
function draftMatches(draft: RightsDraft, rights: AgentRights): boolean {
  try {
    return sameRights(rightsFromDraft(draft), rights);
  } catch {
    return false;
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : "Request failed.");

/**
 * Rights, open proposals and the change log of the agent tokens of a workspace, for its owner.
 * Approving names the signed-in owner in the log; the CLI takes the same server path.
 */
export function AgentTokenAccess({ workspaceId, locale, refreshTick, onApplied }: { workspaceId: string; locale: "de" | "en"; refreshTick: number; onApplied: () => Promise<void> }) {
  const text = copy[locale];
  const base = `/api/workspaces/${encodeURIComponent(workspaceId)}`;
  const [tokens, setTokens] = useState<AgentToken[]>([]);
  const [knownAreas, setKnownAreas] = useState<string[]>();
  const [proposals, setProposals] = useState<TokenProposal[]>([]);
  const [changes, setChanges] = useState<TokenChange[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, RightsDraft>>({});
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [conflict, setConflict] = useState<Record<string, string>>({});
  /** The right the owner grants for an area request; without a choice the one the agent asked for. */
  const [granted, setGranted] = useState<Record<string, AgentAccessLevel>>({});
  /** Batch review (#1298): the ticked proposals, the open preview (what the owner is about to do) and the reason for a batch rejection. */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<BatchAction | null>(null);
  const [batchReason, setBatchReason] = useState("");
  const [batchResult, setBatchResult] = useState<BatchOutcome | null>(null);

  const load = useCallback(async () => {
    try {
      const [rights, open, log] = await Promise.all([
        api<{ tokens: AgentToken[]; areas?: string[] }>(`${base}/agent-rights`),
        api<{ proposals: TokenProposal[] }>(`${base}/agent-token-proposals?status=pending`),
        api<{ changes: TokenChange[] }>(`${base}/agent-log?limit=20`),
      ]);
      setTokens(rights.tokens);
      setKnownAreas(rights.areas);
      setProposals(open.proposals);
      setSelected((current) => pruneSelection(current, open.proposals));
      setChanges(log.changes);
      // A saved draft follows the server; one the owner is editing stays.
      setDrafts((current) => Object.fromEntries(rights.tokens.map((token) => [token.tokenId, current[token.tokenId] && !draftMatches(current[token.tokenId]!, token.rights) ? current[token.tokenId]! : draftFromRights(token.rights)])));
      setError(null);
    } catch (loadError) {
      setError(message(loadError));
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (actionError) {
      setError(message(actionError));
    } finally {
      setBusy(null);
    }
  };

  const review = (proposal: TokenProposal, action: "approve" | "reject", overwrite = false) =>
    run(proposal.id, async () => {
      try {
        await api(`${base}/agent-token-proposals/${encodeURIComponent(proposal.id)}`, { method: "POST", body: JSON.stringify({ action, ...(action === "reject" && reason.trim() ? { reason: reason.trim() } : {}), ...(overwrite ? { overwrite: true } : {}), ...(action === "approve" && proposal.kind === "area" ? { access: granted[proposal.id] ?? proposal.requestedAccess ?? "propose" } : {}) }) });
      } catch (reviewError) {
        // The map changed since: the owner has seen the outline and may apply it anyway.
        if ((reviewError as { code?: string }).code === "AGENT_PROPOSAL_CONFLICT") {
          setConflict((current) => ({ ...current, [proposal.id]: message(reviewError) }));
          return;
        }
        throw reviewError;
      }
      setRejecting(null);
      setReason("");
      setConflict(({ [proposal.id]: _done, ...rest }) => rest);
      if (action === "approve") await onApplied();
      await load();
    });

  /** The existing way for one proposal; a conflict (the map moved on) is not overwritten in a batch. */
  const reviewOne = (proposal: TokenProposal, action: BatchAction, reasonText: string) =>
    api(`${base}/agent-token-proposals/${encodeURIComponent(proposal.id)}`, {
      method: "POST",
      body: JSON.stringify({ action, ...(action === "reject" && reasonText.trim() ? { reason: reasonText.trim() } : {}), ...(action === "approve" && proposal.kind === "area" ? { access: granted[proposal.id] ?? proposal.requestedAccess ?? "propose" } : {}) }),
    }).then(() => undefined);

  const confirmBatch = (action: BatchAction) =>
    run("batch", async () => {
      const outcome = await runBatch(action, selected, proposals, (proposal, kind) => reviewOne(proposal, kind, batchReason));
      setBatchResult(outcome);
      setPreview(null);
      setBatchReason("");
      setSelected(new Set());
      if (action === "approve" && outcome.done.length > 0) await onApplied();
      await load();
    });

  const save = (token: AgentToken) =>
    run(token.tokenId, async () => {
      let rights: AgentRights;
      try {
        rights = rightsFromDraft(drafts[token.tokenId] ?? draftFromRights(token.rights));
      } catch (formError) {
        const code = message(formError);
        if (code.startsWith("UNFINISHED_AREA:")) throw new Error(`${text.unfinished}${code.slice("UNFINISHED_AREA:".length)}`);
        throw new Error(code.startsWith("DUPLICATE_AREA:") ? `${text.duplicate}${code.slice("DUPLICATE_AREA:".length)}` : text.tooLong);
      }
      await api(`${base}/agent-rights`, { method: "PUT", body: JSON.stringify({ tokenId: token.tokenId, access: rights.access, areas: rights.areas }) });
      setNotice(`${text.saved} (${token.agentName})`);
      await load();
    });

  const undo = (change: TokenChange) => {
    if (!window.confirm(text.undoConfirm)) return Promise.resolve();
    return run(change.id, async () => {
      await api(`${base}/agent-log/${encodeURIComponent(change.id)}`, { method: "POST", body: JSON.stringify({ action: "undo" }) });
      setNotice(text.undone);
      await onApplied();
      await load();
    });
  };

  const setDraft = (tokenId: string, update: (draft: RightsDraft) => RightsDraft) =>
    setDrafts((current) => ({ ...current, [tokenId]: update(current[tokenId] ?? { access: "kein", rows: [] }) }));
  const when = (iso: string) => new Date(iso).toLocaleString(locale === "de" ? "de-DE" : "en-GB", { dateStyle: "short", timeStyle: "short" });
  const area = (value: string) => value || text.topLevel;
  const entryLabel = (id: string) => {
    const proposal = proposals.find((entry) => entry.id === id);
    return proposal ? `${proposal.agentName} · ${proposal.kind === "area" ? text.areaRequest : proposal.filename}` : id;
  };
  // The preview shows the selection in list order; the stale ones are marked and will be skipped.
  const { run: willRun, skip: willSkip } = planBatch(selected, proposals);
  const planBatchView = proposals.filter((proposal) => willRun.includes(proposal) || willSkip.includes(proposal));
  const selectClass = "rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] px-2 py-1 text-xs";

  return (
    <section className="mt-5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-4" data-testid="agent-token-access">
      <datalist id={`agent-areas-${workspaceId}`} data-testid="agent-area-suggestions">
        {(knownAreas ?? []).filter(Boolean).map((known) => <option key={known} value={known} />)}
      </datalist>
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <ShieldCheck size={15} />
        {text.title}
      </h3>
      <p className="mt-1 text-xs leading-5 text-[var(--color-ink-faint)]">{text.intro}</p>
      {error && <p className="mt-3 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300" role="alert">{error}</p>}
      {notice && <p className="mt-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200" role="status">{notice}</p>}
      {loading ? (
        <p className="mt-3 flex items-center gap-2 text-xs text-[var(--color-ink-muted)]"><LoaderCircle size={14} className="animate-spin" />{text.loading}</p>
      ) : (
        <>
          <h4 className="mt-4 text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-muted)]">{text.proposals} ({proposals.length})</h4>
          {batchResult && (
            <div className="mt-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200" role="status" data-testid="agent-batch-result">
              <p>{text.batchDone(batchResult.done.length, batchResult.skipped.length, batchResult.failed.length)}</p>
              {batchResult.skipped.length > 0 && <p data-testid="agent-batch-skipped">{text.batchSkipped}{batchResult.skipped.map((entry) => entryLabel(entry.id)).join(", ")}</p>}
              {batchResult.failed.length > 0 && <p data-testid="agent-batch-failed">{text.batchFailed}{batchResult.failed.map((entry) => `${entryLabel(entry.id)} (${entry.message})`).join(", ")}</p>}
            </div>
          )}
          {proposals.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-testid="agent-batch-toolbar">
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={proposals.every((proposal) => selected.has(proposal.id))} onChange={() => setSelected((current) => toggleAll(current, proposals))} data-testid="agent-proposal-select-all" />
                {text.selectAll}
              </label>
              <span className="text-[var(--color-ink-faint)]" data-testid="agent-batch-count">{text.selectedCount(selected.size)}</span>
              <button type="button" disabled={busy !== null || selected.size === 0} onClick={() => { setPreview("approve"); setBatchResult(null); }} className="rounded bg-[#FF6B35] px-2 py-1 font-semibold text-white disabled:opacity-50" data-testid="agent-batch-approve"><Check size={12} className="mr-1 inline" />{text.approveSelection}</button>
              <button type="button" disabled={busy !== null || selected.size === 0} onClick={() => { setPreview("reject"); setBatchResult(null); }} className="rounded border border-red-500/30 px-2 py-1 text-red-700 disabled:opacity-50 dark:text-red-300" data-testid="agent-batch-reject"><X size={12} className="mr-1 inline" />{text.rejectSelection}</button>
            </div>
          )}
          {preview && (
            <div className="mt-2 rounded border border-[var(--color-border)] bg-[var(--color-surface-sunken)] p-3 text-xs" data-testid="agent-batch-preview" role="dialog" aria-label={preview === "approve" ? text.previewApprove(selected.size) : text.previewReject(selected.size)}>
              <p className="font-semibold">{preview === "approve" ? text.previewApprove(selected.size) : text.previewReject(selected.size)}</p>
              <ul className="mt-2 grid gap-2">
                {planBatchView.map((proposal) => (
                  <li key={proposal.id} className="rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-2" data-testid="agent-batch-preview-item">
                    <span className="font-semibold">{proposal.agentName}</span> · {proposal.kind === "area" ? text.areaRequest : proposal.filename} · {text.area}: {area(proposal.area)}
                    {proposal.kind === "area" ? (
                      <p className="mt-1">{text.previewArea}: {accessLabel(granted[proposal.id] ?? proposal.requestedAccess ?? "propose", locale)}</p>
                    ) : (
                      <>
                        <p className="mt-1">{proposal.summary}</p>
                        {proposal.changes.length > 0 ? (
                          <ul className="mt-1 font-mono text-[11px] leading-5" data-testid="agent-batch-preview-outline">
                            {proposal.changes.map((change) => (
                              <li key={`${change.mark}${change.id}`} style={{ paddingLeft: `${Math.max(0, change.level - 1) * 12}px` }}>{change.mark} {change.title}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-1 text-[var(--color-ink-faint)]">{text.previewNoChanges}</p>
                        )}
                      </>
                    )}
                    {proposal.stale && <p className="mt-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-900 dark:text-amber-200" data-testid="agent-batch-preview-stale">{text.previewStale}</p>}
                  </li>
                ))}
              </ul>
              {preview === "reject" && <input value={batchReason} onChange={(event) => setBatchReason(event.target.value)} maxLength={500} placeholder={text.rejectReason} aria-label={text.rejectReason} className={`${selectClass} mt-2 w-full`} />}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy !== null} onClick={() => void confirmBatch(preview)} className={preview === "approve" ? "rounded bg-[#FF6B35] px-2 py-1 font-semibold text-white disabled:opacity-50" : "rounded bg-red-600 px-2 py-1 font-semibold text-white disabled:opacity-50"} data-testid="agent-batch-confirm">{preview === "approve" ? text.confirmApprove : text.confirmRejectBatch}</button>
                <button type="button" onClick={() => { setPreview(null); setBatchReason(""); }} className="rounded border border-[var(--color-border)] px-2 py-1" data-testid="agent-batch-cancel">{text.cancel}</button>
              </div>
            </div>
          )}
          {proposals.length === 0 ? (
            <p className="mt-2 text-xs text-[var(--color-ink-faint)]">{text.noProposals}</p>
          ) : (
            <ul className="mt-2 grid gap-2" data-testid="agent-token-proposals">
              {proposals.map((proposal) => (
                <li key={proposal.id} className="rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-3 text-xs" data-testid={proposal.kind === "area" ? "agent-area-request" : "agent-token-proposal"}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input type="checkbox" checked={selected.has(proposal.id)} onChange={() => setSelected((current) => toggleOne(current, proposal.id))} aria-label={`${text.selectOne}: ${proposal.kind === "area" ? text.areaRequest : proposal.filename}`} data-testid="agent-proposal-select" />
                    <div className="flex-1">
                      <span className="font-semibold" data-testid="agent-proposal-agent">{proposal.agentName}</span> · {proposal.kind === "area" ? text.areaRequest : proposal.filename}
                      <div className="mt-0.5 text-[var(--color-ink-faint)]">{text.area}: <span data-testid="agent-proposal-area">{area(proposal.area)}</span> · {when(proposal.createdAt)}</div>
                    </div>
                  </div>
                  {proposal.kind === "area" ? (
                    <p className="mt-2">{proposal.agentName} {text.areaRequestSummary} „{area(proposal.area)}“. {text.requestedRight}: <span data-testid="agent-proposal-requested">{accessLabel(proposal.requestedAccess ?? "propose", locale)}</span></p>
                  ) : (
                    <p className="mt-2">{proposal.summary}</p>
                  )}
                  {proposal.reason && <p className="mt-1 text-[var(--color-ink-muted)]">„{proposal.reason}“</p>}
                  {(proposal.source || proposal.tool) && <p className="mt-1 text-[var(--color-ink-faint)]">{provenanceParts({ source: proposal.source, tool: proposal.tool }, text).join(" · ")}</p>}
                  {proposal.changes.length > 0 && (
                    <ul className="mt-2 font-mono text-[11px] leading-5">
                      {proposal.changes.map((change) => (
                        <li key={`${change.mark}${change.id}`} style={{ paddingLeft: `${Math.max(0, change.level - 1) * 12}px` }}>
                          <span className={change.mark === "+" ? "text-emerald-700 dark:text-emerald-300" : change.mark === "-" ? "text-red-700 dark:text-red-300" : "text-amber-700 dark:text-amber-300"}>{change.mark}</span> {change.title}
                        </li>
                      ))}
                    </ul>
                  )}
                  {(proposal.stale || conflict[proposal.id]) && <p className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-900 dark:text-amber-200">{conflict[proposal.id] ?? text.stale}</p>}
                  {rejecting === proposal.id ? (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} placeholder={text.rejectReason} aria-label={text.rejectReason} className={`${selectClass} min-w-48 flex-1`} />
                      <button type="button" disabled={busy !== null} onClick={() => void review(proposal, "reject")} className="rounded bg-red-600 px-2 py-1 font-semibold text-white disabled:opacity-50"><X size={12} className="mr-1 inline" />{text.confirmReject}</button>
                      <button type="button" onClick={() => { setRejecting(null); setReason(""); }} className="rounded border border-[var(--color-border)] px-2 py-1">{text.cancel}</button>
                    </div>
                  ) : (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {proposal.kind === "area" && (
                        <label className="flex items-center gap-1">
                          {text.grantRight}
                          <select value={granted[proposal.id] ?? proposal.requestedAccess ?? "propose"} onChange={(event) => setGranted((current) => ({ ...current, [proposal.id]: event.target.value as AgentAccessLevel }))} className={selectClass} data-testid="agent-area-request-access">
                            {AGENT_ACCESS_LEVELS.filter((level) => level !== "kein").map((level) => <option key={level} value={level}>{accessLabel(level, locale)}</option>)}
                          </select>
                        </label>
                      )}
                      <button type="button" disabled={busy !== null} onClick={() => void review(proposal, "approve", Boolean(conflict[proposal.id]))} className="rounded bg-[#FF6B35] px-2 py-1 font-semibold text-white disabled:opacity-50" data-testid="agent-proposal-approve"><Check size={12} className="mr-1 inline" />{proposal.kind === "area" ? text.accept : conflict[proposal.id] ? text.approveAnyway : text.approve}</button>
                      <button type="button" disabled={busy !== null} onClick={() => { setRejecting(proposal.id); setReason(""); }} className="rounded border border-red-500/30 px-2 py-1 text-red-700 disabled:opacity-50 dark:text-red-300" data-testid="agent-proposal-reject"><X size={12} className="mr-1 inline" />{text.reject}</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          <h4 className="mt-5 text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-muted)]">{text.rights}</h4>
          {tokens.length === 0 ? (
            <p className="mt-2 text-xs text-[var(--color-ink-faint)]">{text.noTokens}</p>
          ) : (
            <div className="mt-2 grid gap-3" data-testid="agent-token-rights">
              {tokens.map((token) => {
                const draft = drafts[token.tokenId] ?? draftFromRights(token.rights);
                const dirty = !draftMatches(draft, token.rights);
                return (
                  <div key={token.tokenId} className="rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-3 text-xs">
                    <div className="font-semibold">{token.agentName} <span className="font-normal text-[var(--color-ink-faint)]">· {token.tokenName} · {token.userEmail}</span></div>
                    {!token.configured && <p className="mt-1 text-[var(--color-ink-faint)]">{text.notSet}</p>}
                    <label className="mt-2 flex items-center gap-2">
                      {text.defaultRight}
                      <select value={draft.access} onChange={(event) => setDraft(token.tokenId, (current) => ({ ...current, access: event.target.value as AgentAccessLevel }))} className={selectClass}>
                        {AGENT_ACCESS_LEVELS.map((level) => <option key={level} value={level}>{accessLabel(level, locale)}</option>)}
                      </select>
                    </label>
                    <p className="mt-2 text-[var(--color-ink-faint)]">{text.areaRights}</p>
                    <div className="mt-1 grid gap-1">
                      {draft.rows.map((row, index) => {
                        const warning = areaWarning(row, knownAreas);
                        return (
                        <div key={index} className="flex flex-wrap items-center gap-2">
                          <input value={row.area} list={`agent-areas-${workspaceId}`} placeholder={text.areaPlaceholder} aria-label={text.area} onChange={(event) => setDraft(token.tokenId, (current) => ({ ...current, rows: current.rows.map((entry, position) => (position === index ? { ...entry, area: event.target.value } : entry)) }))} className={`${selectClass} min-w-48 flex-1`} />
                          <select value={row.access} aria-label={`${text.area} ${row.area}`} onChange={(event) => setDraft(token.tokenId, (current) => ({ ...current, rows: current.rows.map((entry, position) => (position === index ? { ...entry, access: event.target.value as AgentAccessLevel } : entry)) }))} className={selectClass}>
                            {AGENT_ACCESS_LEVELS.map((level) => <option key={level} value={level}>{accessLabel(level, locale)}</option>)}
                          </select>
                          <button type="button" aria-label={text.removeArea} onClick={() => setDraft(token.tokenId, (current) => ({ ...current, rows: current.rows.filter((_, position) => position !== index) }))} className="rounded p-1 text-[var(--color-ink-faint)] hover:bg-[var(--color-surface-sunken)]"><Trash2 size={13} /></button>
                          {warning && <p className="basis-full rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-900 dark:text-amber-200" role="status" data-testid="agent-area-warning">{text.warnings[warning]}</p>}
                        </div>
                        );
                      })}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" onClick={() => setDraft(token.tokenId, (current) => ({ ...current, rows: [...current.rows, { area: "", access: "propose" }] }))} className="rounded border border-[var(--color-border)] px-2 py-1"><Plus size={12} className="mr-1 inline" />{text.addArea}</button>
                      <button type="button" disabled={busy !== null || (!dirty && token.configured)} onClick={() => void save(token)} className="rounded bg-[#FF6B35] px-2 py-1 font-semibold text-white disabled:opacity-50"><Save size={12} className="mr-1 inline" />{text.save}</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <h4 className="mt-5 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-muted)]"><History size={13} />{text.log}</h4>
          {changes.length === 0 ? (
            <p className="mt-2 text-xs text-[var(--color-ink-faint)]">{text.noLog}</p>
          ) : (
            <ul className="mt-2 grid gap-1" data-testid="agent-token-log">
              {changes.map((change) => (
                <li key={change.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--color-border)] px-2 py-1 text-xs">
                  <span>
                    <span className="font-semibold">{change.agentName}</span> {text.events[change.event] ?? change.event}
                    {change.filename ? ` · ${change.filename}` : ""} · {when(change.createdAt)}
                    {change.reviewerName ? ` · ${text.by} ${change.reviewerName}` : ""}
                    {change.summary ? <span className="text-[var(--color-ink-faint)]"> — {change.summary}</span> : null}
                    {provenanceParts(change, text).length > 0 && <span className="block text-[var(--color-ink-faint)]" data-testid="agent-token-log-source">{provenanceParts(change, text).join(" · ")}</span>}
                  </span>
                  {change.undoable && (
                    <button type="button" disabled={busy !== null} onClick={() => void undo(change)} className="rounded border border-[var(--color-border)] px-2 py-0.5 disabled:opacity-50"><Undo2 size={12} className="mr-1 inline" />{text.undo}</button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
