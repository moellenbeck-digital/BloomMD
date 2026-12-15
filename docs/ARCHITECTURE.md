# BloomMD Architecture

Verified against: 2026-11-24 · BloomMD 0.6.0 · 255c646e

## Principles

1. Markdown remains the portable source format.
2. Local workflows do not require an account or cloud database.
3. Cloud persistence is isolated by workspace and document.
4. Realtime authorization is short-lived and document-scoped.
5. Web, desktop, mobile, and the Obsidian companion share the same file semantics.

## System Map

```text
Markdown / browser folder / Obsidian vault
                  |
          @bloommd/core
    remark parser + Yjs document
                  |
          @bloommd/ui
 React Flow + editor + view modes
       /          |          \
 Next.js      Electrobun    Capacitor
    |              |
 API routes    local RPC/files
    |
 Auth + workspace authorization
    |
 Postgres documents <-> signed sync ticket <-> WebSocket sync
```

## Markdown Model

Headings are structural nodes. Heading depth defines hierarchy; blocks until the next heading are node content. Files remain valid Markdown. Node IDs are transient and are not written as heading comments. Explicit typed-node metadata remains in the Markdown:

```markdown
# Research

## CommonMark <!-- bloommd:meta={"kind":"source","url":"https://spec.commonmark.org/0.31.2/"} -->
```

The shared parser uses `unified` and `remark-parse`, preserves frontmatter and pre-heading content, supports multiple top-level heading trees, ignores apparent headings inside code/HTML/blockquote content, and normalizes serialization to ATX headings. Regression tests cover Setext headings, fenced and indented code, reference links, nested lists, rich Markdown, legacy ID migration, conservative text identity, and metadata roundtrips.

`serializeToMarkdown` writes user files without node IDs. Legacy comments remain readable and disappear on the next save, never merely by opening a file. `serializeForTransport` retains IDs only in internal RPC/cloud snapshots so active Yjs sessions keep their identity. Explicit references use text addresses (title, parent titles and an optional body fingerprint); ambiguous targets remain unresolved. No new sidecar files are introduced. See [Markdown identity and external edits](markdown-identitaet.md) for the contract and limits.

Typed node kinds are `topic`, `workspace`, `folder`, `portal`, `web`, `file`, `pdf`, `source`, `task`, and `decision`. Metadata is optional; removing it returns a node to a plain Markdown topic.

## Workspace Map Model

Opening a folder creates a derived `MindMapDocument`, not a new Markdown source file. The workspace root is synthetic, folders and Markdown files become structural nodes, and every Markdown file is parsed below its file node as the normal heading tree. Cross-file `[[Page]]` and Markdown references are stored as derived references on the document so the shared canvas can render them as relation edges without writing those edges into Markdown.

When a file has exactly one top-level H1 with the same title as its file node and no semantic node metadata, the derived view combines them into the file node. Its child headings attach directly to that node; root content and references are retained, including redirects of heading anchors and local portal targets. Distinct titles, multiple roots, other heading levels and semantic root metadata retain separate heading nodes. The cached source contributions and Markdown files are unchanged.

Derived workspace documents carry `derived.kind = "workspace"` and `writable = false`. Save/export flows must refuse to serialize them as one large Markdown file. Editing remains file-scoped: opening a file node switches into the concrete source document, and only that file is written back.

## LLM Wiki Direction

BloomMD is the visual and deterministic layer for an LLM-maintained Markdown wiki. Raw sources remain preserved, Wiki pages are ordinary Markdown concepts, and a human-defined schema controls metadata and workflows. Agent execution is intentionally not part of the current core runtime.

The Wiki Bundle implements OKF v0.2 (reading v0.1 too): `index.md` declares `okf_version`, `log.md` records the audit trail, and pages carry typed YAML frontmatter, relative links, and OKF trust signals (`sources`, `generated`, `verified`, `status`, `stale_after`). A trust tier is derived, never stored. BloomMD's `contentHash` per source is an optional extension for drift detection. The Core package exposes deterministic `status`, `lint`, `index`, and `log` operations plus a proposal/diff/apply workflow. The CLI runs these operations without an LLM. An agent may propose a Markdown patch; BloomMD validates hashes, renders the diff, records an audit event, and requires explicit approval before applying it.

## Shared UI

`packages/ui` owns the main React Flow canvas used by the web and desktop renderers:

- Dagre hierarchy layout and collapsible branches
- hierarchy, link, backlink, and combined edge modes
- focus, outline, and presentation modes
- local view snapshots containing viewport, focused branch, collapsed IDs, and edge mode
- indexed before/inside/after branch drops
- Shift multi-select and in-app branch copy/paste
- portal/resource actions and typed-node editor controls
- Yjs undo/redo and character-level content updates

The Obsidian plugin has its own React Flow host because it must use Obsidian views and vault APIs. It persists positions and viewport in local plugin data and edits the active Markdown note with conflict checks.

Folder and file cards share the presentational `WorkspaceNodeContent` component through the narrow
`@bloommd/ui/workspace-nodes` export and its `workspace-nodes.css` stylesheet. The app also uses it
for workspace heading previews. Hosts provide translated labels, source paths and an optional
open action; selection, tree semantics, canvas handles and persistence remain host-owned. The
component does not import the app store, Yjs, React Flow or a platform API. Scoped CSS uses semantic
tokens that the Obsidian host maps to its theme. The plugin builds it with Preact, and the public
mirror generates and hashes standalone snapshots of both the component and its stylesheet.
Obsidian folder maps load a file's heading preview only when it is expanded. Preview IDs are
namespaced by source path and cannot enter editing, drag/reparent or mutation shortcuts. Opening a
section reads the source again and checks its ID, title and content before opening the editor;
a changed section opens the file with a notice instead. Returning waits for queued edits, refreshes
the source preview and restores the selection and persisted folder view. Vault changes invalidate
cached previews. Native Vault I/O and conflict-aware mutations stay in the plugin.

The Capacitor shell offers the graphical overview alongside its file drawer for app storage and
opened folders, including empty directories. It reads only the selected directory tree, with at
most four concurrent reads, and uses the shared core workspace builder. Source paths remain relative
to the store. The platform adapter opens files or exact source sections and preselects the creation
folder. `NoteSaver.flush` completes before navigation; derived overviews are detached from the saver.
Selection and collapsed branches survive the return. Files start collapsed on Mobile; touch file
actions appear in the selected node's action bar at a size independent of canvas zoom. Single-file
access and remote account lists do not advertise folder capabilities.

These integrations share presentation, core parsing/structure and source-target resolution; they
do not replace Obsidian's host state with the app's Zustand/Yjs store. Browser device-profile tests
cover the mobile UI but do not substitute for native Files/iCloud/Android or Obsidian Mobile tests.

## Local Storage

Desktop and self-hosted modes use `FileStore` with normalized paths, traversal protection, and backups. The web editor can also open a local directory through the File System Access API. Directory handles remain browser-local; BloomMD requests explicit read/write permission and excludes these documents from API saves and cloud sync.

## Postgres Cloud Storage

A cloud database is optional for local/self-hosted use and required for hosted authenticated workspaces. Connectivity is provider neutral: the private beta targets platform Postgres via CloudNativePG, and any TLS-reachable Postgres behaves the same. The cloud schema contains:

- `bloom_users`, auth tokens, subscriptions, and entitlements
- `bloom_workspaces`
- `bloom_workspace_members` with `owner`, `editor`, and `viewer` roles
- `bloom_workspace_agents`, `bloom_agent_tasks`, and `bloom_agent_proposals` for visible,
  review-only workspace agents
- `bloom_agent_token_rights`, `bloom_agent_token_area_rights`, `bloom_agent_token_proposals`, and
  `bloom_agent_token_changes` for agent access tokens: rights (default plus per area, sub-areas allowed,
  the longest matching area wins; without a row an agent has no access, `kein`, since E4 = V2, #705), proposals the workspace owner
  reviews, and one change log entry per change. The map routes enforce them per calling token.
- `bloom_documents` with `workspace_id`, Markdown, frontmatter, soft deletion, and optimistic `version`
- `bloom_document_views` for future cloud view sharing; current UI presets are deliberately local

Every storage query first resolves membership for the authenticated UUID user. Filenames are unique only inside one active workspace, so two tenants may safely use the same filename. Writes reject viewers and stale versions.

Browser sessions are signed, revocable database records. Native clients use revocable personal access tokens that are stored only as hashes. Cross-tenant saved-view references are rejected twice: by application authorization and by a composite database foreign key from `(document_id, workspace_id)` to the owning document.

Existing legacy filesystem files are not silently assigned to the first cloud user. Migration needs an explicit ownership decision.

## Workspace Agents

The first hosted workspace agent is OpenClaw. It is a separate service identity, not a human user
and not a Sync client. A workspace owner explicitly adds or revokes it; editors can assign it work,
while viewers remain read-only.

An assignment starts in the visible **Agent beauftragen** window with an `@OpenClaw` instruction.
The app sends the deployment-owned adapter exactly one bounded context: the selected document's
filename, Markdown, version, the workspace ID/name, and the task ID. It does not send database URLs,
sync secrets, access tokens, or the rest of the workspace. The adapter can return a summary and one
complete Markdown proposal. BloomMD stores that proposal as an isolated *Vorschlagszweig* bound to
the source hash and version.

Only a human editor or owner can accept or reject a proposal. Acceptance rechecks the document hash
and version, then writes through the sync server using the reviewing human's identity. A changed
source becomes `stale` instead of being overwritten. Agent membership, task lifecycle, rejection,
staleness, and acceptance create content-free audit events; task and proposal content are kept in
their scoped workspace records for review.

Agenten werden lokal gepaart und bauen selbst eine ausgehende Verbindung zu BloomMD auf. Der Server
speichert nur gehashte, widerrufbare Agent-Tokens; ein Agent erhält ausschließlich den Kontext eines
selbst abgeholten Auftrags und kann nur überprüfbare Vorschläge zurückgeben.

## Realtime Sync

The collaboration implementation covers workspace lifecycle, invitations, member removal,
roles, bilingual onboarding, security checks, and rollout.

The web API issues a five-minute HMAC ticket containing:

```text
userId, workspaceId, documentId, filename, permission, exp
```

`permission` is `read` or `write`, `exp` is a Unix timestamp in seconds. A ticket made for an access token also carries its `tokenId`, so the sync server follows that token's state.

The sync server verifies the signature, expiry, exact WebSocket document path, and permission. A cloud room is keyed by document ID rather than filename. Read-only clients may receive Yjs sync and awareness messages but cannot submit updates. Agent tokens are always read-only here: they write over the HTTP API, where proposals, the change log and the knowledge release apply. Node operations of an agent go to a route of their own (`POST /internal/documents/:id/agent-nodes`, field `agent`), where the sync server takes back the release of the old text in the same change. A sync server that does not have the route (older, or rolled back) answers 404 and the app reports 503: nothing is applied, so deploy the sync server before or together with the app. A node call applies completely or not at all. Agents cannot delete or rename a map that carries `reviewers`, cannot move a map to an area with other reviewers (lists in areas the agent may not read count too), and their undo brings back text but never a release. Access is rechecked on every client message and, for clients that send nothing, every `SYNC_ACCESS_RECHECK_MS` (default 5000 ms): a withdrawn access closes the connection with 4003. A connection whose access cannot be confirmed for three intervals (database errors or no answer) is closed with 1013, so about 20 s is the upper bound with the default. Database persistence verifies document/workspace membership on load and rechecks owner/editor membership plus the expected document version on every save.

The sync server is the single cloud-document write authority. Web, desktop, mobile, and other clients do not write `bloom_documents` directly: create, version-checked snapshot, rename, and delete go through the secret-protected internal sync command API. Snapshot commands serialize with room open/close and mutation locks and are rejected while a room has connected clients, pending persistence, or a persistence error. The previous unconditional database-version fallback is intentionally absent; a conflict is surfaced as `VERSION_CONFLICT` instead of overwriting newer Yjs state. The low-level database mutation helpers remain only for the isolated release-verification script and are not part of the runtime request path.

Required hosted configuration:

```text
DATABASE_URL=postgresql://...
BLOOMMD_AUTH_SECRET=<long random secret>
BLOOMMD_REQUIRE_AUTH=1
BLOOMMD_SYNC_SECRET=<at least 32 random characters>
NEXT_PUBLIC_SYNC_URL=wss://sync.bloommd.app
SYNC_REPLICA_COUNT=1
```

`SYNC_API_KEY` remains only as a legacy self-hosted filesystem-sync option. Static sync tokens are not exposed to the browser.

## Security Boundary

Application-level tenant authorization and database-level saved-view integrity are implemented and live-schema isolation has been tested with two temporary users, separate workspaces, identical filenames, denied cross-workspace access, optimistic versions, access-token isolation/revocation, rate limits, account export/deletion, Stripe retry behavior, and cascading cleanup.

Content-free security audit events record session creation/revocation, verification and reset token use, password changes, and personal access-token creation/revocation. They contain user and generated target UUIDs only, never Markdown, file names, email addresses, URLs, token values, or request bodies, and are removed by the configured retention job.

Mutating cookie-authenticated routes require an exact same-origin request. Request bodies are content-type checked and size bounded, API responses are not cached, and the production gate requires TLS URLs, non-placeholder secrets, Resend, Sentry, legal identity, a usable access gate (`BLOOMMD_BETA_ACCESS`, when switched on), and a single sync writer replica. Stripe credentials are demanded only when billing is enabled. Public operation still needs a database restore drill, provider-level smoke tests, load/reconnect tests, signed native artifacts, and an independent production security review.

## Admin App (`apps/cms`)

`apps/cms` is a third deployable service next to the app and marketing, built on Payload 3.93 (headless) and decided in [ADR 0001](adr/0001-payload-cms.md). It is **not public**: it is reachable only inside the cluster mesh (operators through the wave ingress), has its own database (`CMS_DATABASE_URL`, never the app database) and never receives app secrets. It holds the platform identity (accounts, access, trial period), operators and the blog/news content; the app keeps sessions, workspaces and documents and reads the rights state of an account over `/svc/v1`. Until the cutover the app database stays authoritative; nothing of this is switched on in production (ADR 9, 10).

- **Interface `/svc/v1`:** Next route handlers beside Payload's `/api`, described in `apps/cms/openapi/svc-v1.yaml`. `apps/app` signs every call (`X-Svc-Signature`, HMAC-SHA256 over method, path with query, body hash, timestamp and nonce, ±60 s, nonce in a store shared by all replicas, two keys valid at once); marketing reads published blog/news entries with a read token (≥ 256 bit, only its hash stored, rate limit with a shared counter). Every answer carries a request ID; no answer contains a password hash.
- **Layers in the service** (ADR 3, layer 4 and 5): GraphQL off and its route files deleted, every collection denies by default and grants through explicit access functions, a guard in front of `/api` answers 404 without an operator session, CORS and CSRF accept only the admin origin, and an inventory test fails for every route or Payload endpoint that is not on the positive list (`apps/cms/src/inventory`).
- **Media:** files of the `media` collection go to a private S3 bucket at Hetzner when all `CMS_S3_*` variables are set (local directory only as development fallback, partial configuration fails at start); access stays behind the CMS, see [CMS-MEDIEN-S3.md](CMS-MEDIEN-S3.md).
- **Runtime:** Node ≥ 22.23.4 (Payload's engine, pinned in `.nvmrc`), dependencies installed with Bun, build and start under Node. The Docker target is `cms`. The version and build information are shown inside the admin UI only; there is no public version endpoint.
- **Build and start measurements** (CI run on PR #369, GitHub runner, Node v22.23.4, `next build --webpack` with a 4096 MB heap cap, `CMS_BUILD_HEAP_MB`): the production build takes 42 s with a peak of 1983 MB RSS (process tree); `next start` peaks at 181 MB RSS after the probes. The template's 8 GB heap is therefore not needed; 4096 MB leaves about twice the measured peak. The Docker target `cms` builds on the same runner with the same cap (the image check in CI builds it, verifies Node and the refusal to start without configuration); a peak inside the Docker build is not measured separately. `disablePlaygroundInProduction` is moot: GraphQL and the playground route files do not exist (inventory test). `scripts/verify-production.ts` repeats build, migration, start, route probe, signed call and build-info check and prints the numbers as `SUMMARY`.

## Packages

| Package | Responsibility |
|---|---|
| `packages/core` | Markdown AST, tree operations, Yjs bridge, sync tickets, local file store |
| `packages/ui` | Shared React UI and React Flow interactions |
| `apps/app` | Next.js app, auth, billing, APIs, Postgres tenant storage, browser workspaces |
| `apps/marketing` | Public Next.js site: landing page, docs, legal, templates, demo |
| `apps/cms` | Admin app (Payload headless, not public): platform identity, access, trial period, blog/news content and the internal `/svc/v1` interface ([ADR 0001](adr/0001-payload-cms.md)) |
| `packages/sync` | WebSocket rooms, ticket enforcement, filesystem/Postgres persistence |
| `packages/desktop` | Electrobun host, native filesystem and RPC |
| `packages/mobile` | Capacitor renderer |
| `packages/capacitor-folder` | Capacitor plugin: open a user-chosen folder and read/write its Markdown files in place |
| `packages/capacitor-keychain` | Capacitor plugin: sign-in token in iOS Keychain / Android Keystore storage |
| `packages/ink` | Handwriting: the `bloommd-ink` SVG format and editor, shared by the Obsidian plugin and the apps |
| `packages/agent-runtime` | Runtime and native `bloommd-agent` binary for local workspace agents |
| `packages/wiki-cli` | Optional native `bloommd-wiki` binary for local wiki workflows |
| `plugins/obsidian` | Obsidian companion view and vault-safe Markdown editing |
| `plugins/openclaw` | Local, review-first workspace-agent plugin for OpenClaw |

## Verification

Run the complete local gate from the repository root:

```bash
node --version # v22.x
bun run typecheck
bun run test
bun run build
bun audit
bun run --cwd plugins/obsidian release:package
```

The web E2E suite uses a non-production auth bypass and repository fixtures; it does not contact the database. Tenant isolation is validated separately with temporary database records through `bun run --cwd apps/app db:verify`. Production deployment must additionally pass `bun run --cwd apps/app release:check` using the real environment.

## Keeping this document verified

`bun run docs:verify` (`scripts/check-architecture-docs.ts`) compares this document with the repository without network or database: the package table against the workspaces, every `bun run …` command against the real scripts, named `packages/…`, `apps/…` and `plugins/…` paths, the Node major against `engines.node` and `.nvmrc`, and the storage, sync and ticket identifiers named above against the source.

Run it during release preparation. When it reports a deviation, correct the statement, or keep it deliberately and record it with its reason in the script's exception list ("explicitly versioned"). Afterwards renew the `Verified against: <date> · BloomMD <version> · <git SHA>` line at the top. The script checks its format and that the commit exists, not its age.
