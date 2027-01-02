---
title: Let an agent file your notes
description: An AI agent such as OpenClaw files conversations, meetings, study material and projects as BloomMD maps by itself – with adjustable rights, a change log and undo.
order: 7
draft: true
---

# Let an agent file your notes

An agent (e.g. OpenClaw or Claude) receives raw material – a transcript, a chat log, class notes –
and turns it into a clear map: topics, decisions, tasks with due dates and owners, open questions,
concepts with explanations and review questions. If a map for the topic already exists, it extends
that map instead of creating a second one.

Everything is stored as plain Markdown:

- **Vault** (a local folder, e.g. an Obsidian vault in iCloud) for private things such as school
  and your own conversations. Areas are folders: `Schule/Physik`, `Gespräche`, `Projekte`.
- **BloomMD cloud workspace** for work and anything colleagues should see.

## Setup

1. Install `bloommd-wiki` (release binary or from source).
2. Set the agent's rights – without a setting it has **no access** (`kein`):

   ```bash
   bloommd-wiki agent setup "~/…/Obsidian Vault" --access write --area Arbeit=propose
   ```

   | Right | Meaning |
   |---|---|
   | `kein` | no access at all: the map does not exist for the agent (default without an entry) |
   | `read` | read and search only |
   | `propose` | changes become proposals; you apply them |
   | `write` | the agent writes directly, with change log and undo |

   An area may be a sub-area: `--area Learnings/dev-team=write` applies to everything below
   `Learnings/dev-team`. The longest matching area always wins – sub-area before parent area before
   default. So `Learnings` can be `read` while `Learnings/dev-team` is `write`.

   In a cloud workspace the rights are kept **per agent token on the server** (see below): you set
   them in the browser under **Manage agents** or with `agent setup --cloud …`, and the server
   enforces them – even against a modified client.

3. Add the MCP server to the agent, for OpenClaw:

   ```bash
   openclaw mcp add bloommd --command bloommd-wiki \
     --arg agent --arg mcp --arg --vault --arg "/path/to/vault" --arg --name --arg OpenClaw
   openclaw mcp doctor bloommd --probe
   ```

   For a cloud workspace add `--arg --cloud --arg https://… --arg --workspace --arg <id>`; the access
   token goes into the `BLOOMMD_TOKEN` environment variable, never into the command.

4. For OpenClaw, install the `bloommd-knowledge` skill (part of BloomMD's OpenClaw plugin). It tells
   the agent how to file, which template fits and what belongs in the vault or the cloud.

### Setup in Claude Code

Claude Code starts the MCP server as a local process (stdio). The rights (step 2) apply unchanged;
`--name` appears in the change log.

For a **vault**, register the server for all your projects (`--scope user`) and check it:

```bash
claude mcp add --scope user bloommd -- \
  bloommd-wiki agent mcp --vault "/path/to/vault" --name "Claude Code"
claude mcp list
```

For a **cloud workspace** (or both together) add `--cloud` and `--workspace`. The access token never
goes into the command or the configuration: set `BLOOMMD_TOKEN` in the environment you start Claude
Code from and let Claude Code insert the variable at startup (the single quotes keep the shell from
replacing it earlier):

```bash
export BLOOMMD_TOKEN=…   # the agent's access token, e.g. from your password manager
claude mcp add-json --scope user bloommd '{
  "type": "stdio",
  "command": "bloommd-wiki",
  "args": ["agent", "mcp", "--vault", "/path/to/vault",
           "--cloud", "https://…", "--workspace", "<id>", "--name", "Claude Code"],
  "env": { "BLOOMMD_TOKEN": "${BLOOMMD_TOKEN}" }
}'
```

Without `--vault` the server works with the cloud only, without `--cloud` with the vault only; tools
choose between the two with `target`. Once it runs, the server is listed under `/mcp` in Claude Code.
Teams can put the same entry into the project's `.mcp.json` with `--scope project` – it contains only
`${BLOOMMD_TOKEN}` there as well, never the value.

## Tools

The server offers 30 tools `bloommd_*`, 21 of them reading and 9 writing. Reading (no changes):

| Tool | Purpose |
|---|---|
| `bloommd_overview` | areas, rights and maps |
| `bloommd_search` | search in nodes, tags and frontmatter (filters `status`, `tag`, `scope`) |
| `bloommd_get_map` | a map as an outline with its `version`; with `nodeId` only that subtree |
| `bloommd_get_node` | **one** node: title, content, metadata, parent, child ids, relations and the map's `version` |
| `bloommd_backlinks` | **backlinks**: maps and nodes that link to a map or note |
| `bloommd_workspace_index` | **link health**: broken links, stale anchors and targets, duplicate node ids; with `path` the backlinks per heading of one map |
| `bloommd_gate_start` | **preflight before work**: `task`, `area`, `limit?`; checks your right in the area, returns the released, not yet expired knowledge (path, title, version, `review_by`) and writes the start note to the log; with `kein` (no access): "kein Zugriff" |
| `bloommd_agent_context` | **start knowledge in one call**: `bereich?` (default: your team area), `maxZeichen?` (default 20000); returns the start page `<bereich>/Übersicht` and the released cards it links to directly (path, title, `typ`, version, hash, outline), cards that are not released only as `hinweise` without content, what does not fit as `abgeschnitten`, links into areas you may not read only as the number `ausgeblendet` |
| `bloommd_gate_finish` | **gate after work**: `task`, `nothingNew?`; finds your start note for the task and checks the maps you wrote or proposed since: at least one knowledge map or a reason in `nothingNew`, `owner`, `review_by` and `source` on every changed knowledge map, your right in the area at least `propose`; answers `ok`, the checked `maps`, `zur_freigabe` and `findings` (`kein_startvermerk`, `kein_wissen`, `kein_recht`, `pflichtfeld`); puts your knowledge maps on `zur-freigabe`; writes the finish note to the log |
| `bloommd_release_list`, `bloommd_release_request`, `bloommd_release_grant`, `bloommd_release_decline` | **release**: list of maps waiting for release per area, request release, release, reject (only reviewers on the `reviewers` list, never the author; see "Release") |
| `bloommd_changes` | the agent's change log, with `since` from a point in time |
| `bloommd_my_proposals` | your own open proposals (not released yet); new maps among them are found in search, overview and when reading a map with `proposed: true` ("not released"), linking to them is allowed; cloud only |
| `bloommd_changed_maps` | **changed maps** since a point in time, also those changed by people (vault only, see below) |
| `bloommd_tasks`, `bloommd_decisions`, `bloommd_stale`, `bloommd_templates`, `bloommd_requests` | tasks, decisions, expiring maps, templates, requests |

Writing, according to the agent's rights: `bloommd_create_map`, `bloommd_ingest`, `bloommd_team_init` (create a team area), `bloommd_update_map`,
`bloommd_update_node`, `bloommd_answer_request`, `bloommd_undo`, `bloommd_share_link` and `bloommd_propose_area` (ask the owner for an area, cloud only).

### Unknown area and asking for an area

If an agent has no rule of its own for an area, `bloommd_create_map` answers 404 `AREA_UNKNOWN`: "The area 'X' does not exist for you", together with `allowedAreas` (its own areas with their right, without "no access"). If the area is explicitly set to "no access" for the agent, the answer stays 403 `AGENT_NO_ACCESS` (also with `allowedAreas`). Both depend only on the rights of the token, never on whether maps exist there.

With `bloommd_propose_area {area, reason, access?}` (`access`: `read`, `propose` or `write`, default `propose`) the agent asks the workspace owner for the area. The owner sees the request under "Manage agents" among the open proposals and can accept it (also with a different right) or decline it. Only "Accept" gives the token a rule for the area; until then the request changes nothing.

If the title of a new map already starts with its area ("Arbeit › Notizen – Plan" in the area "Arbeit/Notizen"), the prefix is not doubled in the file name. Titles over 80 characters are cut at a word boundary; the result then carries the note "Titel auf 80 Zeichen gekürzt" in `warnings`.

### Changed maps since

`bloommd_changed_maps {since, area?, limit?, cursor?}` (CLI: `bloommd-wiki agent changed <folder> --since <iso>`)
lists the maps that changed since `since`, oldest change first: `path`, `title`, `area`, `changedAt`,
`modifiedAt`, `version` and `origin`:

- `agent`: only agent writes through BloomMD.
- `external`: none of them. A person, a sync or a tool that writes files directly.
- `mixed`: both.
- `unknown`: the change log does not allow a safe answer. Equal text is no proof: when someone copies,
  moves or restores what an agent once wrote, it is `unknown`. The same holds when the file time no longer
  matches the log (after a sync, for example) or the log entry has no file time (older entries, approvals
  from the Obsidian plugin).

With `cursor` in the answer there is another page (same `since`); the last page gives `nextSince` for the
next run. `changedAt` can move without a text change, so `version` counts. Limits: vault only (not cloud),
deleted maps are not listed, areas with `kein` never appear, and on a device without the change log
(`.bloommd/`) agent changes show up as `external` or `unknown`.

### Single node, backlinks, changes since

- `bloommd_get_node {path, nodeId}` reads one node together with the map's `version`, without loading
  the whole map. An unknown `nodeId` is refused.
- `bloommd_backlinks {path}` names, per hit, the map, the node (`nodeId`, `nodeTitle`), the line and the
  link as written (`[[Note]]` or Markdown link). Only maps the agent can read are searched; hits from
  maps the store does not let it read are left out.
- `bloommd_workspace_index {path?}` checks all readable maps: without `path` a summary and the findings
  (`broken-link`, `ambiguous-link`, `stale-anchor`, `stale-document` naming the successor from
  `replaced_by`, `duplicate-node-id` with every place); with `path` the map, its headings and their
  backlinks (source, source heading, line, link). A link with an anchor counts for the heading, one
  without for the map.
- In the cloud a map is named `Area – Title.md` (sub-area: `Area › Sub-area – Title.md`). Backlinks and
  the index therefore also resolve `[[Title]]`, `[[Title#Anchor]]` and `[[Title|Label]]` when exactly
  one readable map has that title. A matching file name comes first. With several equal titles the
  index reports `ambiguous-link`; link the whole name then (`[[Area – Title]]`). In a vault only the
  file name counts.
- `bloommd_changes {since}` shows only changes from an ISO date (`2026-10-27`, start of the day in UTC)
  or point in time (`2026-10-27T08:30:00Z`; without a time zone UTC applies). Without `since` nothing
  changes; `limit` still caps the list. An invalid `since` is refused.

All four work for `target` `vault` and `cloud` and never change anything.

### Query tasks and decisions

- `bloommd_decisions {area?, decision?}` returns `{ "decisions": [...] }`. Each decision has `path`,
  `mapTitle`, `nodeId`, `title`, `decision` and `context`, plus `assignee` and `citation` if the node has
  them. `decision` (`proposed`, `accepted`, `rejected`) keeps only that state; a decision without a stored
  state counts as `proposed`. "What is still open, and where does it come from?" is one call:
  `{ "decision": "proposed" }`.
- `bloommd_tasks` also names `citation` per task if the node has one. A checkbox does not inherit it.
  Filters and fields are described in the section "Routines".
- Both tools refuse an unknown parameter (such as `state`, `limit` or `reason`), a wrong type (such as
  `includeDone: "true"`) and an invalid value for `decision` or `target` with an error instead of skipping
  it. The error for an unknown parameter names the allowed ones. `bloommd_stale` checks just as strictly
  (see "Last change per node"). The other tools and the CLI commands behave as before.

### Blocked tasks

A task that waits for a person, a decision or another task gets `status: "blocked"`. This lets the agent
tell "I can do this now" from "waiting". The statuses are `open`, `in_progress`, `blocked` and `done`.

- `blockedBy` names the reason: short text (at most 120 characters) or the id of a node of the same map. A
  `ref` from the same call becomes the id of the new node. Anything else stays text; whether such a node
  exists is not checked. The field is optional.
- `blockedBy` is only valid together with `blocked`, given in the same call or already stored. Otherwise the
  call fails and nothing is written.
- Changing to `open`, `in_progress` or `done` removes the reason. An empty `blockedBy` changes nothing.
- Blocked tasks count as open and can be overdue.

```json
{ "path": "Work/Application.md", "nodes": [
  { "ref": "signature", "title": "Get signature", "status": "open" },
  { "title": "Submit application", "status": "blocked", "blockedBy": "signature" }
] }
```

In the web, desktop and mobile apps you choose **Blocked** in the node editor and enter the reason under
**Blocked by**; the Obsidian plugin uses the same labels. A node shows an icon and the word, followed by the
reason cut to one line (full text in the tooltip). The Obsidian presentation shows the state as text. The shared
view (German only) names state and reason in words in its outline tab (**Gliederung**); its **Map** tab shows
titles only. If `blockedBy` names a node of the map, these places show its title. The checkbox on the node also
finishes a blocked task.

Like `assignee`, the reason is **visible in public share links**. Do not put anything into it that outsiders
should not read.

**Older versions** know neither `blocked` nor `blockedBy`. They show the task as open, never as done. If an
older app saves the map, or an older plugin or CLI changes the node's metadata, status and reason are lost.
Update the app and the sync server together with the CLI and the Obsidian plugin;
if several people work on the same maps, update everyone.

### Last change per node

An agent should be able to tell how old the knowledge in a node is. For that its writing tools store the
calendar day (`YYYY-MM-DD`, the local day of the writing machine or server) in the node metadata `updatedAt`.

- It is set when a node is **created** or its title, content or metadata **really change**:
  `bloommd_create_map` (root and template nodes included), `bloommd_update_map`, `bloommd_update_node`,
  `bloommd_answer_request`, `bloommd_ingest`, the learning commands, `agent update-node` and the node routes
  of the server. A new child does not change its parent. A call without a real change leaves the file byte
  for byte as it is.
- For an **agent proposal** it is the day of the proposal, even if the approval comes later: the proposal brings
  the value along and the approval does not overwrite it. For an **app proposal** (a proposal without that
  value) the day of the approval counts: on approval every node whose text or metadata the proposal changes
  gets the day of the approval. `bloommd_undo` restores the
  old state including the old value. Changes to the frontmatter only (such as `verified`) set nothing.
- Setting it only adds `updatedAt` to the heading's metadata comment; everything else in there stays, also
  fields this version does not read. A comment that is not valid JSON stays untouched and the node gets no
  value. A call that changes metadata fields writes the metadata anew, as before.
- In an offline conflict the value travels with the text: the conflict copy gets the value of its text, the
  node that of the text it shows, or none. The same applies when the copy is adopted.
- Nobody can supply the value: `updatedAt` as input is an unknown field and is refused.
- **Edits by people do not set it**, and neither do tools that write whole files. The value is therefore only
  a lower bound: the node may be newer than stated, but is never shown as fresher than it is. The web,
  desktop, mobile and Obsidian views do not show it and keep it unchanged through edits and type changes; a
  copied node keeps it.
- `bloommd_get_map` and `bloommd_get_node` return `updatedAt` per node when it is known. Otherwise the field
  is missing; that includes an invalid date and a date in the future.

`bloommd_stale` finds old nodes across all maps, with exactly one of two filters:

```json
{ "nodesOlderThanDays": 90, "area": "Work" }
{ "nodesUpdatedBefore": "2026-09-01", "tag": "release" }
```

In addition to `stale` the result has:

| Field | Meaning |
|---|---|
| `nodesUpdatedBefore` | the day compared with; listed is what lies **before** it |
| `nodes` | `path`, `mapTitle`, `nodeId`, `title`, `updatedAt`; oldest first, at most 200 |
| `nodeCount`, `truncated` | number of all matches; `true` when the list is cut (then narrow the filter) |
| `nodesWithoutUpdatedAt` | nodes **of unknown age**: neither old nor fresh |
| `mapsNotRead` | maps that could not be read (only if there are any) |

So an empty `nodes` list does not mean that everything is current. With these filters the answer is `NO_REPLY`
only when no map expires, no node is old, none is of unknown age and every map was read. `area`, `tag` and
`scope` apply to the nodes too. Without the two parameters `bloommd_stale` returns the same as before. Any
unknown parameter (such as `olderThanDays` or `limit`; the error names the allowed ones), a wrong type (such as
`days: "14"`), a negative `days`, an invalid date and both filters at once are refused with an error instead of
being skipped. The CLI (`agent stale`) does not have this filter.

**Older versions** do not know `updatedAt`. They show the content of the map, but treat metadata that only
carries the value as metadata too. A map newly created by an agent has such metadata on its root: the older
workspace map and the older folder preview then do not fold the file and its identically named heading and show
the root twice. Older versions lose the value as soon as they rewrite the node's metadata or the whole map; the
age is then unknown, never wrong. An older sync server removes it when saving and does not set it.

## Use

- "File the team meeting in BloomMD" plus the notes.
- "Here are my physics notes, make a study map."
- "What is due this week?" – the agent reads all open tasks with due dates.
- "Prepare me for the talk with Lea." – it finds the relevant maps and summarises them.
- "Quiz me on thermodynamics."

Templates: **meeting**, **conversation**, **discussion**, **lesson**, **project**, **weekly**. The
maps can be presented in BloomMD, quizzed in study mode and exported as PNG/PDF – easy to explain
and share.

## File text as a map (ingest)

When the agent has raw text (transcript, chat, note) and has already structured the sections,
`bloommd_ingest` creates the map from a template and keeps the original as the source. The tool
invents nothing and calls no model: the structure comes from the agent, it is only a create-and-check
layer over `bloommd_create_map` with the same rights (read: refused, propose: a proposal that only a
person approves, write: written), log and undo.

```bash
bloommd-wiki agent ingest --vault ~/Vault --name coder --vorlage meeting \
  --titel "Weekly product team" --text transcript.txt \
  --quelle "Teams recording 20 Oct" --quelle-datum 2026-10-20 \
  --abschnitte sections.json          # file, or - for stdin
```

- **Input:** original text (`--text <file|->`, MCP: `text`), template (`meeting`, `conversation`,
  `discussion`, `lesson`, `project`, `weekly`; not `learning`, which has `agent create|append`), title,
  optionally an area (default: the template's area), a source reference (`--quelle`, MCP: `source`; path,
  URL or ticket) and the date of the source (`--quelle-datum`, MCP: `sourceDate`, `YYYY-MM-DD`), plus the
  sections as a JSON array of nodes in the format of `bloommd_create_map` (`--abschnitte`, MCP: `nodes`);
  `parent` is a skeleton ref of the template (`themen`, `aufgaben`, …). Only one input may be stdin (`-`).
- **Source:** the original text stands word for word as the node "Originaltext" (`kind: source`) below
  "Quellen", with reference and date in `citation` (an http(s) URL also as `url`) and in the map's
  `source`. It sits in a code block so headings, lists and `---` inside the text stay text; nothing is
  shortened or reworded (the only change: line breaks are stored as `\n`). A template without a "Quellen"
  node (`weekly`) gets one. Without original text or source reference nothing is written ("Missing source").
- **Limits:** original text at most **200,000 characters**, sections at most **150 nodes** (template
  skeleton and source node not counted) and at most **5 levels** below the map title (a skeleton node of
  the template = level 1, a section below it = level 2; Markdown has only six heading levels anyway).
  Above that you get an error with the actual value and the limit, and nothing is written. The depth
  also applies when adding with `--in-map`: the level of the existing parent counts.
- **Adding instead of creating:** with `--in-map <path>` (MCP: `inMap`) the sections go into an existing
  map, e.g. the second meeting of the same project. A section whose parent already has exactly one child
  with the same title is not created again; its new children hang below it and its content stays.
  `relations` targets (ref, node id or title) and `[[Note]]` links are connected when the target is
  unambiguous, otherwise `hinweise` says so. The original becomes one more source node "Originaltext
  <date>"; the same source twice is a duplicate.
- **Area hub:** per area (Schule, Arbeit, Projekte, Gespräche; for a custom area the last segment of the
  path) `ingest` keeps one entry map: the map in the area folder that is named like the area (e.g.
  `Schule/Schule.md`, frontmatter `type: hub`). If it is missing it is created; otherwise an entry with
  `[[title of the map]]` is added below the fixed node "Maps". A second ingest into the same map adds
  nothing twice. The hub follows the rights of the map: with "propose" it is a second proposal, with
  "read" nothing happens (the map is not created either), with "write" it is logged with its own change
  id and can be taken back with `undo` (undoing the map leaves the hub). It appears in the answer as
  `hub` (path, `angelegt`, `verlinkt`, change or proposal id) and in `hinweise`. The hub does not count
  against the 150 nodes, is no duplicate of a map titled like the area, and can be extended with
  `--in-map` like any map (then without an entry of its own). If it cannot be written, the ingest does
  not fail: the map is saved and `hinweise` gives the reason. Your own notes in the hub are left alone;
  if you delete the node "Maps" it comes back with the next ingest.
- **Duplicates:** if the target area already has a map with the same title (case and punctuation do not
  count), nothing is created; the error names the path. The same title in another area is not a
  duplicate. There is no `--force`.
- **Exit codes** (`agent ingest`): 0 ok, 1 error (e.g. unknown template, no permission), 2 wrong call or
  refused input (limits, missing source), 3 duplicate (`{"duplicate":true,"pfad":…}`).
- **No credentials and no personal data** (passwords, tokens, keys, private details) in the original text
  or the sections: the tool filters nothing. Remove what does not belong in the map first (as with
  learnings).

### Photo of a note, a board or a notebook

A photo is not an input of its own: `bloommd_ingest` and `agent ingest` take **text** and call no model
that could read images. The agent does the work itself:

1. It reads the photo (handwriting, board, notebook page) with its own image understanding and copies it
   **word for word**; anything illegible it marks as `[unleserlich]` instead of guessing.
2. It structures the transcription into sections with the fitting template (e.g. `lesson` for a board).
3. It files both with `ingest`: the transcription as `--text`, the structure as `--abschnitte`. As
   `--quelle` it names the photo (file name or a description like "photo board Physics 8b") and as
   `--quelle-datum` the day it was taken.

The image itself is not stored; the transcription stands as the "Originaltext" in the map. With photos,
check especially that names or details on them do not belong in the map (no personal data, no
credentials).

## Change a single node

To change one node partially – set a status, append text, draw a connection, add new sub-items – use
`bloommd_update_node`. Only the fields you name change; the rest of the node and the map stays, and
the map is never replaced. The change also works while someone is editing the map. Rights, proposal
or direct write and the log are the same as for `bloommd_update_map`, in a vault as in a cloud
workspace:

```bash
bloommd-wiki agent update-node --cloud https://… --workspace <id> "Arbeit – Plan.md" <node-id> \
  --patch '{"status":"done","children":[{"title":"Follow-up","status":"open"}]}' \
  --reason "Task done" --source "Teams transcript 27 Oct"
```

Use a vault folder instead of `--cloud`; `--patch -` reads the JSON from stdin. With an agent token the
token's rights apply; with your owner token the command writes as you.

Fields: `title`, `content` (appended; `contentMode: "replace"` replaces), `kind`, `status`,
`blockedBy` (only with `blocked`), `decision`, `due`, `assignee` (also `owner` as an alias; `assignee` is what is stored), `note`, `citation`, `url`, `relations` and `children`. New
`children` go to the end of the node (same fields as the `nodes` of `bloommd_update_map`; with `ref`
and `parent` they can form sub-trees). Metadata can be set, not cleared.

Through the server API (agent token, session or personal token):

```http
PATCH /api/mindmaps/<file>/nodes/<node-id>
{ "status": "done", "children": [{ "title": "Follow-up" }], "agentMeta": { "source": "Teams transcript 27 Oct", "reason": "Task done" } }
```

| Response | Meaning |
| --- | --- |
| 200 `{ ids, created, updated, version, mode, changeId }` | written directly; `mode` and `changeId` (for undo) for agent tokens |
| 202 `{ mode: "proposed", proposalId }` | the agent may only propose in this area; the proposal carries the map's base version |
| 403 `AGENT_READ_ONLY` | the agent may only read in this area |
| 404 `NODE_NOT_FOUND` | the node id is not in the map |
| 400 `INVALID_NODES` | invalid or unknown fields, invalid date, `children` with an `id` |

`POST /api/mindmaps/<file>/nodes` stays for several nodes at once (create and update by id).

The answer of the tools that create or change a map is compact: `status` (`applied` or `proposed`), `changeId` or
`proposalId`, the new `version` and only the created and changed nodes (`nodes`; `ids` maps your `ref`s).
`bloommd_get_map` reads the whole map, or one subtree with `nodeId`.

## Share with colleagues

For maps in a cloud workspace, **Read-only links** (chain icon in the toolbar) opens the overview:
create a link (valid for 1, 7, 30 or 90 days) that others can open without an account – as a map or
an outline, read-only. The same dialog lists all links of the map and revokes them; a revoked link
stops working immediately. A link shows only titles, visible text and task details – no frontmatter,
comments or drawings. Search engines do not index these pages.

The agent can create links too ("send Lea a link to the project map"), but only if you allow it for
its token: **Account → Desktop and agent access → May create read-only links**. Every link the agent
creates appears in the audit log with its name.

## In Obsidian: the agent panel

With the BloomMD plugin for Obsidian you keep an eye on the agent right in the vault – on the Mac and
on the iPad. Open the panel from the robot icon in the ribbon or with **BloomMD: Open agent panel**.
The icon counts open proposals, and a notice appears when a new one arrives.

- **Proposals:** agent, time, note, reason and source, an outline of the change (+ added,
  ~ changed, − removed) and the full text. **Approve** applies the proposal; if the note changed
  since, the panel shows the difference and you decide: **Apply anyway** or **Reject**. When
  rejecting you can give the agent a reason.
- **Requests:** see below.
- On the map, a small purple dot marks nodes the agent changed since you last opened the map on
  this device.
- **History:** who changed what and when. **Undo** restores the state before an agent change or an
  approved proposal – after a confirmation, and only if nobody edited the note since.
- **Rights:** the default and, per top-level folder, `kein`, `read`, `propose` or `write`, exactly like
  `bloommd-wiki agent setup`. Sub-areas such as `Learnings/dev-team` are set with
  `agent setup --area …`. For your own agent, `write` is the usual choice.

The panel and `bloommd-wiki agent …` share the same files in `.bloommd/` and the same rules. Only a
person can approve; the agent has no tool for it.

## Ask the agent about a node

A node's menu on the map (right click, long press on the iPad) has **Ask agent…**: type a question
or instruction such as "Add the next steps here". The request is stored in `.bloommd/requests/` and
shows under **Requests** in the panel with its status. The agent picks up open requests with the
`bloommd_requests` tool and answers with `bloommd_answer_request`. Its answer appears in the panel;
nodes it adds on the way follow its rights – written directly or as a proposal for you to approve.
Without a map: **Ask agent about current note**.

To let OpenClaw work through requests on its own, add a routine, e.g. every 15 minutes:

```bash
openclaw cron add --name bloommd-requests --cron "*/15 * * * *" --tz Europe/Berlin \
  --message "Check open BloomMD requests with bloommd_requests. Read each map, answer every request with bloommd_answer_request and only add nodes when asked to. If there are none: NO_REPLY."
```

## Routines

`bloommd-wiki agent due <vault>` lists due and overdue tasks across all maps and prints `NO_REPLY`
when nothing is due. As an OpenClaw automation it therefore only speaks up when there is work:

```bash
openclaw cron add --name bloommd-due-tasks --cron "50 7 * * *" --tz Europe/Berlin \
  --command-argv '["bloommd-wiki","agent","due","/path/to/vault"]' \
  --announce --channel telegram --to <chat-id>
```

For reports, `bloommd-wiki agent tasks <vault> [--owner <name>] [--faellig-bis <YYYY-MM-DD>] [--auch-ohne-frist] [--status <list>]`
(also `--vault <folder>` or `--cloud <url>`) prints all open tasks as JSON, just like the MCP tool
`bloommd_tasks`: `{ "tasks": [...] }`, sorted by due date (no date last, then path and document order).
Each task has `path`, `mapTitle`, `nodeId`, `title`, `status`, `blockedBy` (only on blocked tasks with a
stored reason), `due`, `owner`, `overdue` (due before
today), `citation` (the source, only if the node has one) and `context`. Tasks are nodes of `kind: task`
(not done) and open `- [ ]` lines in a node's content (code blocks are skipped); a checkbox inherits neither due date, owner nor source from its node.
`owner` is the name of the stored field `assignee`, and `--faellig-bis` includes overdue tasks. Without
a match `tasks` is empty (`[]`) and the exit code is 0.

`--status` (MCP: `status`, a list) keeps only the named statuses: `--status blocked` shows the waiting
tasks, `--status open,in_progress` (MCP: `["open","in_progress"]`) everything you can do now. Without the
filter you get every task that is not done, blocked ones included. With `done` in the list, done tasks are
returned even without `includeDone`; the other way round, `includeDone` adds `done` to the list. Checkboxes
count as `open`. An empty list or an unknown status is an error. `agent due` marks blocked tasks with
`[blockiert: <reason>]` (the message is German); the reason is shown as stored, so a node reference appears
as its id.

`--owner` (MCP: `owner` or `assignee`) compares whole names, ignoring case. When several people share a
task, separate the names with `+`, `,` or `&`: a task with `Ida + Tom` is found under `Ida` and under
`Tom`, but "Tom" does not match "Tomke". The whole value exactly as stored (`Ida + Tom`) stays a valid
filter; other combinations or another order do not match. The comma also splits "Last, First":
`Muster, Erika` is found under `Muster`, under `Erika` and under `Muster, Erika`, not under
`Erika Muster`. The output shows the field unchanged, and nothing changes in your maps.

`--faellig-bis` (MCP: `dueBefore`) leaves out tasks without a due date. The result then names their
number as `undatedHidden` (also `0`), counted after all other filters: `{ "tasks": [], "undatedHidden": 3 }`
does not mean "nothing open". With `--auch-ohne-frist` (MCP: `includeUndated: true`) the open tasks
without a due date are listed in addition at the end, checkboxes included, and `undatedHidden` is
omitted. Done tasks without a due date are never added or counted, even with `includeDone`. Without
`dueBefore` the switch changes nothing.

`--days 7` shows the whole coming week.

Likewise `bloommd-wiki agent stale <vault>` reports maps whose `stale_after` has been reached or passed
(with `--days 14` also those of the next two weeks) and prints `NO_REPLY` when nothing expires.

### Trust and expiry

The agent can set `status` (`neu`, `bestätigt`, `veraltet`, `ersetzt`, `verworfen`), `stale_after`, `verified` (appended),
`scope` and `replaced_by` when creating a map and later on; `bloommd_update_map` then changes only those
fields. `bloommd_search` also finds tags and frontmatter values and filters by `status`, `tag` and `scope`.
Expired maps and maps marked `veraltet`, `ersetzt` or `verworfen` are only returned with `includeStale: true` (or with a
`status` filter). `bloommd_stale` lists the expired maps and, on request, old nodes (see "Last change per
node").

### Release: only released knowledge counts as reliable

Every knowledge map carries a release state `freigabe` in its frontmatter: `entwurf` (draft), `zur-freigabe` (waiting for release), `freigegeben` (released) or `abgelehnt` (rejected),
plus `freigegeben_von` and `freigegeben_am`. The preflight `bloommd_gate_start` returns released maps only. An existing map without `freigabe` counts as released when it has
`status: bestätigt` and its sign-off (`verified`) matches the current text; otherwise it is a draft.

- `bloommd_gate_finish` puts your new or changed knowledge maps on `zur-freigabe`; `bloommd_release_request` does that for a single map.
- `bloommd_release_list` shows what waits for release in an area (per map `autor` and `darfFreigeben`).
- `bloommd_release_grant` releases, `bloommd_release_decline` rejects. Only **reviewers** may: you are listed under `reviewers` in the head of the area's `index.md`
  (sub-areas take the nearest list above) and have the right `write`. Without a list only people in the app release, never an agent.
- You never release a map you wrote or last changed yourself, even when you are on the list. A refusal comes back as `ok: false` with a `code`
  (`selbstfreigabe`, `kein_pruefer`, `nur_menschen`, `kein_recht`); the map stays unchanged.
- When the **text** of a released map changes, it is back on `zur-freigabe`. A change in the frontmatter alone changes nothing.

In the app the page `/freigabe` (in the account under "Release knowledge") lists the waiting maps per area; an authorised person releases or rejects them there.
On the command line: `bloommd-wiki agent freigabe liste|beantragen|freigeben|ablehnen <target> [<path>]`.

## Control

```bash
bloommd-wiki agent log "/path/to/vault"             # what did the agent change?
bloommd-wiki agent undo "/path/to/vault" <change-id> # undo a change
bloommd-wiki agent proposals "/path/to/vault"        # open proposals
bloommd-wiki agent approve "/path/to/vault" <id> --reviewer Max
bloommd-wiki agent reject "/path/to/vault" <id> --reviewer Max --reason "Belongs in Projects"
```

For the cloud workspace use `--cloud <url> --workspace <id>` instead of the folder – the same values
as for the MCP server. Rights, proposals and log live there **per agent token on the server** and are
enforced there, no longer on the agent's machine; several pods or machines using the same token share
the same rights and the same log. All commands with `--cloud` need your owner token in
`BLOOMMD_TOKEN`; `--agent <name|id>` picks the agent token (not needed with only one):

```bash
bloommd-wiki agent setup --cloud https://… --workspace <id> --agent OpenClaw --access propose \
  --area Learnings=read --area Learnings/dev-team=write
bloommd-wiki agent rights --cloud https://… --workspace <id>
bloommd-wiki agent proposals --cloud https://… --workspace <id>
bloommd-wiki agent approve --cloud https://… --workspace <id> <proposal-id>
bloommd-wiki agent log --cloud https://… --workspace <id> --agent OpenClaw
```

### Approve and set rights in the browser

As workspace owner open **Manage agents** (workspace menu) in the cloud workspace and find
**Agent access**:

- **Open proposals** with agent, area, time, reason and an outline of the change (+ added,
  ~ changed, − removed). **Approve** applies the proposal, **Reject** discards it (with an optional
  reason). If the map changed since, you see that and decide whether to apply it anyway. The log
  records who approved or rejected – with your signed-in name. `agent approve|reject` with your
  token takes the same server path; `--reviewer` is not needed there.
- **Rights** per agent token: a default right and rights per area (sub-areas too). Without an entry
  the agent has no access (`kein`).
- The **change log** with **Undo**.

Rights apply immediately. An expired or revoked token is refused with 401 on every route on its next
call (only a live editing session that is already open keeps the right it was given when it opened,
until it is closed). A token with scope `read` writes nowhere, not even proposals. Rights, proposals, the
log and undo are tools of the workspace owner; an agent token cannot reach them and cannot approve itself.
For every change the log names the agent, the tool and – when the agent gives them – source and reason;
the interface shows them. What the server checks:
`kein` treats the map as if it did not exist (like an unknown map: not in the list, "not found" on read and change); `read` refuses every change with a message naming the area; `propose` only stores a proposal;
`write` writes directly and logs. Renaming, deleting, read-only links and live editing need `write`
in the area as well.

### Old local rights

Rights of a cloud workspace used to live in `agent.json` under
`~/.bloommd/agent-cloud/<host>-<workspace>/`. The first start with a cloud target says so once.
**Local rights are never carried over silently:** until you decide, the server's right applies
(without an entry: `kein`).

```bash
bloommd-wiki agent migrate --cloud https://… --workspace <id> --agent OpenClaw           # only shows what applies
bloommd-wiki agent migrate --cloud https://… --workspace <id> --agent OpenClaw --apply   # set exactly the old rights
bloommd-wiki agent migrate --cloud https://… --workspace <id> --agent OpenClaw --discard # discard them
```

`--apply` sets at most the former local rights, and only if nothing has been set for the token on
the server yet. Old local logs and proposals stay untouched; they are neither carried over to the
server nor deleted.

- The agent never rewrites whole files; it adds or extends nodes. If someone changed the map
  meanwhile, it stops and reads again.
- Only a person can apply proposals; the agent has no tool for it.
- The agent can only undo its own direct changes, and only within its rights: in a `propose` area
  the undo becomes a proposal. Approved proposals can only be undone by you (`agent undo`).
- Areas match regardless of spelling: a rule for `Arbeit` also covers `arbeit`. In a cloud workspace
  the area is part of the file name (`Learnings › dev-team – Idee.md`).
- In the cloud, whole maps can only be replaced (undo, approved proposal) while nobody has them open;
  otherwise you get a message and try again after closing the map.
- In a vault, log, history and proposals live under `.bloommd/` and sync with it; in a cloud
  workspace they live on the server.
- Files that iCloud keeps only in the cloud are skipped and reported in the overview.
