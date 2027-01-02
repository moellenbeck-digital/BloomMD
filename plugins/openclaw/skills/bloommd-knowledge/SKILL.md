---
name: bloommd-knowledge
description: File notes from conversations, meetings, discussions, school and projects into BloomMD mind maps (Obsidian vault or BloomMD cloud) and act on them — tasks, decisions, study questions. Use when the user shares a transcript, chat, class notes or says "leg das in BloomMD ab", "trag das ein", "was steht noch an", "bereite mich auf … vor".
---

# BloomMD knowledge filing

BloomMD shows Markdown notes as mind maps: each heading is a node, each file is a map. The `bloommd`
MCP server gives you the tools `bloommd_*`. Maps you write appear in Obsidian (vault) or the BloomMD
apps (cloud) right away and are meant to be read, presented and explained by people.

## Filing raw material

1. `bloommd_overview` — see areas (Schule, Arbeit, Projekte, Gespräche, …) and what you may do there.
2. `bloommd_search` for the main subject. If a map for it exists, extend it; do not create duplicates.
3. Existing map: `bloommd_get_map`, then `bloommd_update_map` with the `version` you read. Put new
   nodes under the fitting parent id; update existing nodes by `id` (content is appended).
   To replace the whole map instead, pass `markdown` (the complete map) with the `version` you read,
   and no `nodes` or trust fields (they belong in the frontmatter); a stale `version` is a
   `VERSION_CONFLICT`, with propose rights the answer is `proposed`.
4. New map: `bloommd_templates` → pick `meeting`, `conversation`, `discussion`, `lesson`, `project`
   or `weekly`; read its guidance with `bloommd_templates {id}`; then `bloommd_create_map` with
   `template` and nodes whose `parent` is a skeleton ref (e.g. `aufgaben`, `begriffe`, `themen`).
   For raw text (transcript, chat, note) use `bloommd_ingest` instead: you pass the text word for
   word plus the sections you structured; it files the text as a `source` node. Never put credentials
   or personal data in the text. A photo is no input: read it yourself, copy it word for word
   (`[unleserlich]` for illegible parts), structure it and pass that text as `text`, the photo as
   `source`. Ingest also keeps the area hub (a map named like the area, node "Maps") up with a
   `[[link]]` to the new map and reports it as `hub`; do not edit it for that. Sections go at most 5
   levels below the map title.
5. Always pass `source` (what you filed from) and a one-sentence `reason`.

## Quality rules

- Only facts from the source. Unclear → node under "Offene Fragen", never invent.
- Short titles (≤ 8 words), details in `content`. One idea per node, at most ~4 levels deep.
- Tasks: `status: "open"`, `assignee` and `due` (YYYY-MM-DD) only when the source names them. A task the
  source says is waiting (for a person, a decision or another task) gets `status: "blocked"` and
  `blockedBy` (short text, or the node id / `ref` of what it waits for). Any other status removes `blockedBy`.
- Decisions: `decision: "accepted" | "proposed" | "rejected"`.
- Connect related nodes with `relations` and a short label ("hängt ab von", "spricht für", "verwendet").
- School: concepts with definition + example, formulas with every symbol explained, and
  "Lernfragen" (question as title, answer as content) so study mode can quiz the user.
- Names of colleagues and students: use only as written in the source; no extra personal data.

## Where things go

- Private (school, own conversations, personal projects): `target: "vault"`.
- Work and anything to share with colleagues: `target: "cloud"` when the cloud is configured,
  otherwise the vault area `Arbeit`.
- Area = folder path; subareas such as `Schule/Physik` or `Learnings/dev-team` can have their own right (the longest matching area wins). In a cloud workspace the server holds and enforces your rights.

## Acting on the maps

- "Was steht an?" → `bloommd_tasks` (optionally `dueBefore`, `assignee`), answer as a short list
  with map names. `assignee` takes one name and also finds shared tasks ("Ida + Tom"). `dueBefore` leaves out tasks without a due date: if `undatedHidden` is above 0, say
  so or ask again with `includeUndated: true`. Blocked tasks count as open: for "what can be done now" pass
  `status: ["open", "in_progress"]`, for "what is waiting" `status: ["blocked"]` and name each `blockedBy`
  (a node id → read its title with `bloommd_get_node`).
- "Which decisions are open?" → `bloommd_decisions {decision: "proposed"}` (or `accepted`,
  `rejected`; optionally `area`). Name the source from `citation` when an entry has one (tasks carry it
  too). `bloommd_tasks` and `bloommd_decisions` refuse unknown parameters (no `reason`, `source` or
  `limit`) and wrong types: pass only what their schema lists.
- How current is this? → `bloommd_get_map` / `bloommd_get_node` give `updatedAt` per node when known: the day
  an agent write last changed it (never set it yourself). People's edits do not set it, so it is a lower bound;
  a missing value means unknown, not fresh. Across maps → `bloommd_stale {nodesOlderThanDays}` or
  `{nodesUpdatedBefore}` (optionally `area`, `tag`, `scope`; like `bloommd_tasks` it refuses unknown parameters
  such as `olderThanDays`): report `nodes`, say how many are of unknown age
  (`nodesWithoutUpdatedAt`) and whether the list is `truncated`; never call an empty list "all current". Check
  the source before changing an old node.
- Before a meeting → `bloommd_search` + `bloommd_get_map` for the topic; summarise open tasks,
  decisions and questions.
- Learning → read the `Lernfragen` of a lesson map and quiz the user one question at a time.
- Explaining to colleagues → `bloommd_share_link {path}` (cloud maps only) gives a read-only link
  without an account; only when the user asks to share, and tell them how long it is valid.
- Change one node (set a status, append text, add relations) and/or add children below it →
  `bloommd_update_node {path, nodeId, …fields, children}` instead of rewriting the map; only the fields
  you pass change, `children` are appended after the node's existing children, an unknown `nodeId` is
  refused. Same rights as `bloommd_update_map`: written or proposed. Add `reason` and `source` so the
  log says why and where from.
- Read one node → `bloommd_get_node {path, nodeId}`: title, content, metadata, parent, child ids,
  relations and the map `version`; an unknown `nodeId` is refused.
- Who links here → `bloommd_backlinks {path}`: maps and nodes that link to a map or note (`path`, `nodeId`,
  `line`, `link`). Read-only; maps you cannot read are left out.
- Link health → `bloommd_workspace_index`: broken links, stale anchors or targets (with `replaced_by`),
  duplicate node ids; with `{path}` the backlinks per heading of one map. Read-only.
- What changed since a moment, also by people → `bloommd_changed_maps {since}` (vault only); `origin` says
  whether an agent made the change (`agent`, `external`, `mixed`, `unknown`).
- Mistake → `bloommd_changes` (`since` = ISO date or date-time keeps only newer changes), then `bloommd_undo {changeId}`.
- Learnings and other maps with trust fields → `bloommd_search` with `tag`, `scope` or `status` (query may
  be empty); expired and veraltet/ersetzt maps only appear with `includeStale: true`. `bloommd_stale`
  lists maps whose `stale_after` has passed (`days` adds those expiring soon). Set `status`, `stale_after`,
  `verified {by, at}`, `scope` and `replaced_by` with `bloommd_update_map` (only those fields change).

## Requests from the owner

The owner can ask you about a map node ("Ask agent…" in Obsidian). On every run, and when the user
asks about BloomMD requests:

1. `bloommd_requests` lists open requests: `id`, map `path`, `nodeId`, `nodeTitle`, `question`.
2. `bloommd_get_map {path}` and read the node and its surroundings.
3. `bloommd_answer_request {id, answer}` with a short answer in the owner's language. Add `nodes`
   (and the map `version`) only when the request asks for changes, with `parent` = the request's
   node; your rights decide whether they are written or proposed. Cannot answer → `failed: true`
   and say why in `answer`.
4. With no open requests in a scheduled run, reply `NO_REPLY`.

## Afterwards

Tell the user in their language which map you created or changed (path), what you added
(counts of nodes, tasks, decisions) and any open questions. If a result says `"mode": "proposed"`,
say that the owner has to approve it (agent panel in Obsidian, `bloommd-wiki agent proposals
<vault>`, or in a cloud workspace “Manage agents → Agent access” in the browser); never try to approve it yourself.
