# Web Collaboration and LLM Wiki

## Yjs collaboration

The web app keeps the active document in a Yjs document. The sync service exchanges Yjs protocol messages over WebSocket and persists the resulting Markdown through the configured storage adapter. Cloud document mutations have one authority: the sync service. Web, desktop, mobile, and other clients call the private document-command endpoints for create, version-checked snapshot, rename, and delete; the web app never writes a cloud document directly to Postgres.

The snapshot command may open an idle room when a client is disconnected, but it refuses to overwrite an active room, a room with pending persistence, or a degraded room (`SYNC_ROOM_ACTIVE`, `SYNC_ROOM_PENDING`, `SYNC_ROOM_DEGRADED`). A stale version returns `VERSION_CONFLICT`; an unavailable or active sync authority returns an explicit error so the client can retain the local Yjs state and retry after reconnecting. Local filesystem/browser workspaces remain independent and continue to use their local storage adapter.

Cloud rooms use short-lived HMAC sync tickets. The browser requests a fresh ticket when a document is opened and refreshes it before every automatic reconnect. The ticket contains the user, workspace, document, filename, expiry, and read/write permission. The sync server validates the ticket before accepting the WebSocket and the persistence adapter remains the final authorization boundary.

Presence is awareness data only. It contains the authenticated display name, an optional account
email for hover/accessibility labels, a collision-resolved color, and the selected node ID. The
email is not rendered as permanent badge text. Markdown contents are not sent as analytics data;
presence remains ephemeral Yjs awareness and is cleared when a client disconnects.

Required web configuration for database-backed collaboration:

```env
NEXT_PUBLIC_SYNC_URL=wss://sync.bloommd.app
BLOOMMD_SYNC_SECRET=<at-least-32-character-secret>
DATABASE_URL=postgresql://bloommd:<password>@<host>:5432/bloommd?sslmode=require
BLOOMMD_AUTH_SECRET=<at-least-32-character-secret>
```

The sync process and the web process must use the same `BLOOMMD_SYNC_SECRET`. `NEXT_PUBLIC_SYNC_URL` is a browser URL and must use `wss://` in production.

## LLM Wiki

The public Wiki route is read-only. It exposes pages, the deterministic audit log, extracted safe references, and provenance hashes. Agent changes use the local MCP transport and the explicit `propose -> approve -> apply` boundary. Applying a proposal validates the page hash first, regenerates `index.md`, and appends an audit entry to `log.md`.

Enable the public read view with:

```env
BLOOMMD_WIKI_PUBLIC=1
BLOOMMD_WIKI_DIR=/srv/bloommd/wiki
```

The public route answers an anonymous reader, and an anonymous reader has no rights in the area model (fallback `kein`, see `RECHTE-UND-DELEGATION.md`). Nothing is released unless the operator names the areas (the folders of the bundle) that may be read:

```env
BLOOMMD_WIKI_PUBLIC_AREAS=handbuch,faq/oeffentlich   # only these areas; a sub-folder belongs to its area
BLOOMMD_WIKI_PUBLIC_AREAS=*                          # the whole bundle (the behavior before #950)
```

Pages at the top level of the bundle are released by `*` only; an entry without a folder name such as `/` or `.` releases nothing. Unset or empty: the route answers with an empty bundle. The same filter applies to pages, `index`/`log` (withheld as soon as one page is not released), the Knowledge Map, status counts, lint issues, cited sources and the availability of referenced files.

For agents the same rule applies to `bloommd-wiki mcp <wiki>`: with `BLOOMMD_AGENT_KEY` the server answers with the areas that agent may read (rights from `<wiki>/.bloommd/agents.json`, set with `bloommd-wiki agent setup <wiki> --agent <name> --area <bereich>=<recht>`); an unknown key gets `kein`. Without a key the server is the person's and unrestricted. `propose` needs `propose` or `write` in the area of each page, `apply` needs `write`.

`knowledge_wiki_approve` and `knowledge_wiki_apply` check in a fixed order for an agent with rights: (1) `write` on every page of the proposal, which needs at least one page and a path per entry; (2) a non-empty reviewer name (`reviewer` for approve, `approvedBy` for apply); (3) the `reviewers` list in `index.md`. `apply` then validates approval, sources and page hashes and writes. A call that fails at step 1 never reads the list. A refusal at step 3 is the same message for every cause. The acting agent's own name plays no part in step 3.

For deterministic source drift checks, provide a server-side JSON register. The file is never sent directly to the browser:

```env
BLOOMMD_WIKI_SOURCE_HASHES=/srv/bloommd/wiki-source-hashes.json
```

Example register:

```json
{
  "docs:architecture": "sha256:...",
  "notes/research.md": "sha256:..."
}
```

Alternatively, let BloomMD read the current hashes from the source folder itself. Each cited local source (`sources[].resource`, a path relative to this folder) is hashed from its raw bytes; a source whose size and modification time did not change is not read again between requests. The folder wins when both variables are set:

```env
BLOOMMD_WIKI_SOURCES_DIR=/srv/bloommd/wiki-sources
```

`/api/wiki` and `/wiki` then show "Quelle geändert" / "Source has changed" and "Quelle fehlt" / "Source is missing" per page and citation; `status` adds `missingSourceFileCount` and `unmonitoredSourceCount`, and `sourceMode` is `live`. `http(s)` sources are not watched. A path that is not a folder is logged and treated as if the variable were unset. The same check is available as `bloommd-wiki status|lint|watch|mcp --sources <folder>`.

To create or refresh the `contentHash` values themselves, use `bloommd-wiki sources refresh <wiki> --sources <folder>`. It shows first which citations would get a hash (`hinzugefügt`), which hash would be replaced (`geändert`) and which sources are skipped with a reason (`übersprungen`: missing, `http(s)`, unsafe path); it writes only with `--write`, and then changes nothing but `sources[].contentHash`. `--hashes-out <file>` writes the current hashes of all cited sources as the JSON register shown above. `status`, `lint`, `watch` and `mcp` never refresh on their own.

Without this register the UI explicitly reports that provenance is not verified. It must not claim that a page is fresh merely because the current source index is unavailable.

When the Wiki counts as correct is fixed by the acceptance criteria K1–K10 (approved 08.12.2026, #698). `bun run wiki:abnahme` measures them against a reference bundle in a temp directory and exits 0 passed, 1 hard limit violated, 2 measurement invalid, 3 minimum or maximum missed. Criteria, run and limits: [`LLM-WIKI-ABNAHME.md`](LLM-WIKI-ABNAHME.md); first run: [`nachweise/t698.md`](nachweise/t698.md).

### Reviewing proposals in the app

The public `/api/wiki` stays read-only and never carries proposals. A signed-in person can review agent proposals on `/wiki` of `apps/app` (view "Vorschläge" / "Proposals") when the folder is configured:

```env
BLOOMMD_WIKI_PROPOSALS_DIR=/srv/bloommd/wiki-proposals
BLOOMMD_WIKI_DIR=/srv/bloommd/wiki
```

Without `BLOOMMD_WIKI_PROPOSALS_DIR` (and `BLOOMMD_WIKI_DIR`) the whole feature is off: the view is hidden and the routes answer 404. Each proposal is one file `<id>.json` — the `WikiProposal` written by the CLI or MCP tools, extended by `status` (`open` when absent, `applied`, `discarded`). A discarded proposal carries `discardReason`, `discardedBy` and `discardedAt` and is never deleted.

| Route | Purpose |
| --- | --- |
| `GET /api/wiki/proposals` | Open proposals with before/after per page, cited sources (hash status `unchanged`, `changed`, `no-hash`, `unverified` against `BLOOMMD_WIKI_SOURCE_HASHES`) and whether the page changed since creation. 401 without session. A signed-in user who is not on a `reviewers` list of `index.md` gets only the proposals whose pages all lie in `BLOOMMD_WIKI_PUBLIC_AREAS`. |
| `POST /api/wiki/proposals/<id>/approve` | `approveWikiProposal` for the session name (name, else email) directly followed by `applyWikiProposal`; the Wiki log names the reviewer. 409 `wiki-page-changed` when the page changed; the bundle stays untouched. |
| `POST /api/wiki/proposals/<id>/discard` | Body `{ "reason": "…" }`, mandatory. The bundle is not changed. |

Both POST routes need a signed-in session (401), a same-origin request (403) and never read the reviewer name from the request.

## Local verification

```bash
bun run typecheck
bun test packages/core/src/wiki.test.ts packages/core/src/wiki-agent.test.ts packages/sync/src
bun run --cwd apps/app build
bun run --cwd apps/app dev -- -p 3001
```

Then open `/demo`, `/app`, and `/wiki`. Real multi-user testing requires two browser sessions with authenticated users and a running sync service configured with the same secret.

## Single-writer verification runbook

Use two authenticated browser sessions, A and B, with the same cloud document open:

1. Edit the document in A and wait until the sync status is healthy. B must receive the Yjs update without a direct database write from the web app.
2. Disconnect A, make a local change, and reconnect A. The local Yjs change must remain present and be advertised during the next handshake; it must not be silently replaced by the older database snapshot.
3. While B is connected, invoke a REST snapshot, rename, or delete for the same document. The command must be rejected with `SYNC_ROOM_ACTIVE` and leave the active Yjs room unchanged.
4. After both clients disconnect and persistence completes, retry the command with the current version. It may proceed once the room is idle and healthy; a stale version must return `VERSION_CONFLICT`.
5. Force a persistence failure and verify `SYNC_ROOM_DEGRADED`/`SYNC_ROOM_PENDING` is visible to the caller. Recovery requires reconciliation or a successful retry, never an unconditional overwrite.

The deterministic test coverage mirrors this sequence for active rooms, competing REST/Yjs writes, stale versions, rename/delete races, reconnects with pending local changes, and persistence failures. The two-session production check is still required after deployment because it validates the actual ingress, database, and sync-service wiring together.
