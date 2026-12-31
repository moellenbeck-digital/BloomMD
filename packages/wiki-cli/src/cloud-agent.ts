/**
 * The server side of agent rights for a BloomMD cloud workspace: rights, proposals and the change
 * log of an agent token live in the database and are enforced there. This is the client for both
 * sides: the agent asks for its own rights and log, the workspace owner (command line with a
 * personal token) sets rights, reviews proposals and undoes changes.
 */
import type { GateFinishEvaluation } from "@bloommd/core/agent-gate-finish";
import type { CloudAccessConfig } from "@bloommd/core/agent-ledger";

export interface CloudOptions {
  url: string;
  token: string;
  workspaceId?: string;
  fetch?: typeof fetch;
}

/** The server refused or failed; `message` already names what to do. */
export class CloudAgentError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = "CloudAgentError";
  }
}

export async function cloudRequest(options: CloudOptions, path: string, init: RequestInit = {}): Promise<Response> {
  if (!options.token) throw new Error("BloomMD cloud needs an access token in BLOOMMD_TOKEN.");
  return (options.fetch ?? fetch)(new URL(path, options.url), {
    ...init,
    headers: {
      Authorization: `Bearer ${options.token}`,
      "Content-Type": "application/json",
      ...(options.workspaceId ? { "X-BloomMD-Workspace-ID": options.workspaceId } : {}),
      ...(init.headers ?? {}),
    },
  });
}

export const TOKEN_REFUSED_MESSAGE =
  "BloomMD hat das Zugriffstoken abgelehnt (401): Es ist widerrufen, abgelaufen oder falsch. Neues Token im Konto unter „Desktop- und Agenten-Zugriff“ erstellen und in BLOOMMD_TOKEN setzen. · " +
  "BloomMD refused the access token (401): it is revoked, expired or wrong. Create a new one under “Desktop and agent access” in your account and set it in BLOOMMD_TOKEN.";

/** The JSON body of a response; a refusal becomes a `CloudAgentError` with the server's message. */
export async function cloudJson<T>(response: Response, fallback: string): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string; code?: string };
  // A bare "Unauthorized" does not say what to do (#838).
  if (response.status === 401) throw new CloudAgentError(TOKEN_REFUSED_MESSAGE, 401);
  if (!response.ok) {
    const { error, code, ...details } = body as { error?: string; code?: string } & Record<string, unknown>;
    throw new CloudAgentError(error ?? `${fallback} (${response.status}).`, response.status, code, details);
  }
  return body;
}

export interface CloudAgentToken {
  tokenId: string;
  tokenName: string;
  agentName: string;
  userEmail: string;
  scope: "read" | "write";
  rights: CloudAccessConfig;
  /** Rights were set explicitly (browser or CLI); otherwise the agent only proposes. */
  configured: boolean;
}

export interface CloudProposal {
  id: string;
  /** `area` for a request of an agent for an area (#1297), else `map`. */
  kind?: "map" | "area";
  /** The right an agent asked for in an area request. */
  requestedAccess?: "read" | "propose" | "write" | null;
  tokenId: string;
  agentName: string;
  tool: string;
  filename: string;
  area: string;
  baseVersion: number | null;
  summary: string;
  reason: string | null;
  source: string | null;
  status: "pending" | "approved" | "rejected" | "stale";
  reviewerName: string | null;
  createdAt: string;
  /** The map changed since the proposal was made. */
  stale: boolean;
  changes: Array<{ mark: "+" | "-" | "~"; id: string; title: string; level: number }>;
}

/** An open proposal of the calling agent token (`GET /api/mindmaps/agent-access/proposals`, #1298); only the token's own. */
export interface CloudOwnProposal {
  id: string;
  kind: "map" | "area";
  proposed: true;
  status: "pending";
  /** "nicht freigegeben": waits for the owner. */
  notice: string;
  filename: string | null;
  area: string;
  tool: string;
  summary: string;
  reason: string | null;
  requestedAccess?: "read" | "propose" | "write" | null;
  /** True when the proposal changes a map that is released already (the released text stays what it is until the review). */
  updatesExistingMap?: boolean;
  createdAt: string;
}

export interface CloudChange {
  id: string;
  tokenId: string;
  agentName: string;
  event: string;
  origin: string;
  tool: string | null;
  filename: string | null;
  area: string;
  proposalId: string | null;
  summary: string | null;
  reason: string | null;
  source: string | null;
  reviewerName: string | null;
  undoable: boolean;
  undoneAt: string | null;
  createdAt: string;
  /** Extra fields of an entry (a start note: task, access, maps). */
  details?: Record<string, unknown> | null;
}

/** What the server answers for a gate start (the start note is stored; the id is the start id). */
export interface CloudGateStart {
  startId: string;
  agent: string;
  access: "read" | "propose" | "write";
  at: string;
}

/** What the server answers for an area request (`bloommd_propose_area`, #1297); no right has changed. */
export interface CloudAreaRequest {
  status: "requested" | "already_requested" | "already_allowed";
  area: string;
  proposalId?: string;
  access?: "read" | "propose" | "write";
  message: string;
}

/** What the server answers for a gate finish: the judgement (always 200, `ok` says green or red) and the finish note id. */
export interface CloudGateFinish extends GateFinishEvaluation {
  finishId: string;
  agent: string;
  startId: string | null;
  at: string;
}

/** What the server answers when a proposal is applied. */
export interface CloudApproved {
  applied: string;
  changeId: string;
  path: string;
  reviewer: string;
  overwrote?: number | null;
}

/** An undo restores the map, or (where the agent may only propose) becomes a proposal. */
export type CloudUndone = { undone: string; path: string } | { proposed: string; changeId: string; path: string };

export class CloudAgentApi {
  constructor(private readonly options: CloudOptions) {}

  private get workspace(): string {
    return encodeURIComponent(this.options.workspaceId ?? "personal");
  }

  private async call<T>(path: string, fallback: string, init?: RequestInit): Promise<T> {
    return cloudJson<T>(await cloudRequest(this.options, path, init), fallback);
  }

  /** What the calling token may do (the agent's view); `unrestricted` for a person's own token. */
  async selfRights(): Promise<{ agent: string | null; unrestricted: boolean; rights?: CloudAccessConfig }> {
    return this.call("/api/mindmaps/agent-access/rights", "BloomMD cloud could not read the agent rights");
  }

  /** The open proposals of the calling token (#1298): "not released", also those that are not visible in search yet. */
  async selfProposals(): Promise<CloudOwnProposal[]> {
    return (await this.call<{ proposals: CloudOwnProposal[] }>("/api/mindmaps/agent-access/proposals", "BloomMD cloud could not list your proposals")).proposals;
  }

  async selfChanges(limit: number): Promise<CloudChange[]> {
    return (await this.call<{ changes: CloudChange[] }>(`/api/mindmaps/agent-access/changes?limit=${limit}`, "BloomMD cloud could not read the change log")).changes;
  }

  /**
   * `agent gate start`: the server checks the token's right for the area, refuses `kein` with 403 (and
   * logs the refusal) and otherwise stores the start note with the maps the agent read.
   */
  gateStart(input: { task: string; area: string; maps: Array<{ path: string; version: string }>; limit?: number }): Promise<CloudGateStart> {
    return this.call("/api/mindmaps/agent-access/gate-start", "BloomMD cloud could not record the gate start", { method: "POST", body: JSON.stringify(input) });
  }

  /**
   * `agent gate finish`: the server looks up the start note of this token and task, the maps the token wrote or
   * proposed since, judges them with its current rights and writes the finish note (every call, green or red).
   */
  gateFinish(input: { task: string; nothingNew?: string }): Promise<CloudGateFinish> {
    return this.call("/api/mindmaps/agent-access/gate-finish", "BloomMD cloud could not record the gate finish", { method: "POST", body: JSON.stringify(input) });
  }

  /** `bloommd_propose_area`: asks the workspace owner for an area; the request waits with the proposals, the rights stay as they are. */
  requestArea(input: { area: string; reason: string; access?: "read" | "propose" | "write" }): Promise<CloudAreaRequest> {
    return this.call("/api/mindmaps/agent-access/area-request", "BloomMD cloud could not store the area request", { method: "POST", body: JSON.stringify(input) });
  }

  selfUndo(changeId: string): Promise<CloudUndone> {
    return this.call("/api/mindmaps/agent-access/undo", "BloomMD cloud could not undo the change", { method: "POST", body: JSON.stringify({ changeId }) });
  }

  // --- the workspace owner ---------------------------------------------------------------------

  async tokens(): Promise<CloudAgentToken[]> {
    return (await this.call<{ tokens: CloudAgentToken[] }>(`/api/workspaces/${this.workspace}/agent-rights`, "BloomMD cloud could not list the agent tokens")).tokens;
  }

  async setRights(tokenId: string, rights: CloudAccessConfig): Promise<CloudAccessConfig> {
    return (await this.call<{ rights: CloudAccessConfig }>(`/api/workspaces/${this.workspace}/agent-rights`, "BloomMD cloud could not save the rights", { method: "PUT", body: JSON.stringify({ tokenId, access: rights.access, areas: rights.areas ?? {} }) })).rights;
  }

  async proposals(status: "pending" | "all" = "pending"): Promise<CloudProposal[]> {
    return (await this.call<{ proposals: CloudProposal[] }>(`/api/workspaces/${this.workspace}/agent-token-proposals?status=${status}`, "BloomMD cloud could not list the proposals")).proposals;
  }

  approve(id: string, options: { overwrite?: boolean; access?: "read" | "propose" | "write" } = {}): Promise<CloudApproved> {
    return this.call(`/api/workspaces/${this.workspace}/agent-token-proposals/${encodeURIComponent(id)}`, "BloomMD cloud could not apply the proposal", { method: "POST", body: JSON.stringify({ action: "approve", overwrite: options.overwrite === true, ...(options.access ? { access: options.access } : {}) }) });
  }

  reject(id: string, reason?: string): Promise<{ rejected: string; reviewer: string; reason?: string }> {
    return this.call(`/api/workspaces/${this.workspace}/agent-token-proposals/${encodeURIComponent(id)}`, "BloomMD cloud could not reject the proposal", { method: "POST", body: JSON.stringify({ action: "reject", ...(reason ? { reason } : {}) }) });
  }

  async log(options: { tokenId?: string; limit?: number } = {}): Promise<CloudChange[]> {
    const query = new URLSearchParams({ limit: String(options.limit ?? 20), ...(options.tokenId ? { tokenId: options.tokenId } : {}) });
    return (await this.call<{ changes: CloudChange[] }>(`/api/workspaces/${this.workspace}/agent-log?${query}`, "BloomMD cloud could not read the change log")).changes;
  }

  ownerUndo(changeId: string): Promise<CloudUndone> {
    return this.call(`/api/workspaces/${this.workspace}/agent-log/${encodeURIComponent(changeId)}`, "BloomMD cloud could not undo the change", { method: "POST", body: JSON.stringify({ action: "undo" }) });
  }
}
