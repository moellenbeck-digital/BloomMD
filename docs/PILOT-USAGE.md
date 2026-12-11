# Using the pilot: keyword search (semantic search after the pilot)

Short guide to the pilot (tickets #801, #821). The pilot runs the keyword search only; the semantic search is switched off (E11, see below). Background: [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md), pilot rules: [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md) (both in German). German version with the same structure: [PILOT-NUTZEN.md](PILOT-NUTZEN.md).

## 1. What the pilot is for

The pilot starts on 22.12.2026 and, per decision E11 (addendum 10.12.2026, [#689](https://github.com/moellenbeck-digital/BloomMD/issues/689)), runs **purely lexically: only the keyword search is active, the semantic search is off.** It checks whether the keyword search finds real evidence with a citation and respects the rights. It runs **with invented test sources only**, never with real content. The search by meaning (embeddings, model BGE-M3 in our own cluster, no data leaves it) is built but stays off: a switch per workspace (`semantic_search_enabled`), off by default. Everything about it in this guide (2.1, 2.3, 2.4 and section 3) applies only **after the pilot / with the switch on**.

## 2. For users

### Preparation: access for the person and the agent

1. **Account and workspace.** Create an account (password: at least 10 characters, with letters and numbers), confirm the e-mail, sign in. Create a team workspace in the workspace selector at the top.
2. **Upload maps with an area.** The area is part of the file name: `Area – Title.md` (en dash "–" with a space on both sides; sub-area: `A › B – Title.md`). Example: `Finanzen – Reisekosten.md`. Name the files like this and upload them with "Import Markdown or OPML". "New mindmap" creates a map without an area.
3. **Create an agent token.** Account page, "Desktop and agent access": For "AI agent", access **"Read only"**, workspace **the pilot workspace** (the defaults are wider). Copy the token right away; it is shown only once.
4. **Grant rights (owner).** A new agent sees nothing. In the app open "Assign OpenClaw", under "Agent access" use "Add area" for the token, enter the area exactly as in the file name, choose "Read only", "Save rights".
5. **Download the CLI:** [guide](https://bloommd.io/docs/command-line-tools?lang=en). Check the version with `bloommd-wiki --version`.
6. **Address and workspace id.** `<url>` is the address of the app without `/app`. `<id>` is in the address bar after `?workspace=` while the team workspace is selected. Always pass `--workspace`, otherwise the agent searches a different workspace.
7. **Connect the agent (MCP).** Enter this command in the MCP client and pass the token as the environment variable `BLOOMMD_TOKEN` (never inside the command itself):

   ```bash
   bloommd-wiki agent mcp --cloud <url> --workspace <id> --name <agent>
   ```

### 2.0 In the pilot: keyword search (E11)

**a) Search with keywords.** 2–3 words, not a full question, no punctuation. **Every** word of the input must occur in the same map (part of a word is enough, order and case do not matter), so a full-sentence question usually finds nothing. The input is split at spaces only: a comma or question mark stays part of the word and would have to appear like that in the map.

The same rule applies to map contents in the web app: the command palette (Ctrl+K, Cmd+K on a Mac) also finds text of maps that are not open; a hit opens the map at the node. Map names and node titles of the open map are still searched with the whole input as one string. The desktop and mobile apps do not search map contents.

- Right: `Fahrkarten Dienstreisen` (German test data)
- Wrong: `Welche Fahrkarten zahlt die Firma?` (full question) and `Fahrkarten, Dienstreisen` (comma)

Anyone who asks a question and gets 0 hits sees the hint "Search with keywords (2–3 words, not a full question)": in the app (command palette, Ctrl+K) below "No results found.", in the CLI as the field `hinweis`, in the MCP as the field `hint`. An input counts as a question with a "?" or more than 3 words. The file search `bloommd-wiki workspace search` looks for the whole input as one contiguous string: enter a single word or a literal phrase there.

**In the pilot the agent searches through MCP:** tool `bloommd_search` with `query`. The CLI does the same with `bloommd-wiki agent search "<keywords>" --alle-bereiche --cloud <url> --workspace <id> --name <agent>` (token from `BLOOMMD_TOKEN`): it searches every area the agent may read and shows a `citation` per hit. Without `--alle-bereiche` the command only searches the area `Learnings`.

**As of 10.12.2026:** the published CLI 0.4.5 does not yet return `citation` or the hint `hint`/`hinweis` through MCP ([#836](https://github.com/moellenbeck-digital/BloomMD/issues/836)). The pilot needs a newer version.

**b) What a citation shows.** Every hit of `bloommd_search` has a citation (`citation`) made from the text **of now**:

- the **map** (`source`: path),
- the **section** (`section`: heading and `nodeId`),
- the **version** (the same as `bloommd_get_map`; if the map changes, the citation is outdated, not false),
- the **excerpt** (`excerpt`) word for word as it stands in the map,
- the **"outdated"** note (`stale`, with status and review date), only for maps that are expired or marked `veraltet`, `ersetzt` or `verworfen`. The agent search returns such maps only on request: with `includeStale: true` in the MCP, with `--include-stale` in the CLI, or with a matching status filter (`status` or `--status`).

`rang` / `rank` and `gefunden_durch` / `foundBy` matter only in mode `hybrid`/`semantic`, so not in the pilot (details: 2.2).

**c) Why an agent only sees its areas.** An agent only gets hits from areas its token may read (`kein` yields neither a hit nor a citation). If an expected hit is missing, it can be the right, not the content. The right for an area is granted by the workspace owner ("Assign OpenClaw", "Agent access"): ask them. A withdrawn right takes effect immediately.

**d) Reporting findings.** In the app through "Help and settings", "Send feedback" (screenshot optional), or as an issue in the public repository [moellenbeck-digital/BloomMD](https://github.com/moellenbeck-digital/BloomMD/issues) with: search text, tool (app, CLI or MCP), the expected map and the answer you got. No real content, no tokens (not in excerpts or logs either).

### 2.1 After the pilot / with the switch on: asking a question (mode `hybrid`)

The parameter is called `mode` (CLI: `--mode`) and takes `keyword` (default), `semantic` and `hybrid` (both, fused by rank). The question goes into the search text in your own words and must not be empty.

- **CLI** (cloud; token from `BLOOMMD_TOKEN`; searches the area `Learnings`):

  ```bash
  bloommd-wiki agent search "Wer bezahlt meine Bahnfahrt zum Kunden?" --mode hybrid --cloud <url> --workspace <id> --name <agent> --limit 5
  ```

- **MCP** (`bloommd-wiki agent mcp --cloud <url> --workspace <id> --name <agent>`, token from `BLOOMMD_TOKEN`): tool `bloommd_search` with `query` and `mode: "semantic"` or `"hybrid"` (optional `limit`).
- **API** (ticket #805): `POST /api/workspaces/<id>/semantic-search` with `Authorization: Bearer <token>` and body `{ "query": "<question>" }` returns the semantic side only: `{ "available": true, "modelId": "…", "hits": [{ "path", "nodeId", "chunkNo", "contentHash" }] }`, without text and without a citation. The CLI and the MCP call it themselves and build the rank, `foundBy` and the citation from it; for the hit list with citations use the CLI or the MCP. Only what the token may read is searched; `"available": false` means there is no semantic side (see 2.3).

**Keyword search only** (`keyword`, or with `semantisch nicht verfügbar`): the rule from 2.0 a applies (keywords, not a full question, no punctuation).

### 2.2 Hits and citations

Details for 2.0 b. `rank` and `foundBy` exist only in the modes `hybrid` and `semantic`.

The answer holds at most 5 nodes (`limit`, default 5) and `mode`. Each hit has `rank` (CLI: `rang`) and `foundBy` (CLI: `gefunden_durch`) with the value `lexikalisch`, `semantisch` or `beides` (keyword, semantic, both). The citation (`citation`) is made from the text **of now** and holds:

- `source`: path of the map,
- `section`: `heading` and `nodeId`,
- `version`: the version `bloommd_get_map` shows (if the map changes, the citation is outdated, not false),
- `chunkNo` and `excerpt`: the passage word for word as it stands in the map,
- `stale`: only for maps that are expired or marked `veraltet`, `ersetzt` or `verworfen` (with status and review date).

Similarity values never appear.

### 2.3 What "no evidence" means (after the pilot / with the switch on)

If no node is above the minimum similarity τ (`BLOOMMD_SEMANTIC_MIN_SIMILARITY`), the answer is an **empty list** (`"hits": []`, CLI: `"treffer": []`): not found. There is no "nearest neighbour" as a fallback. Anyone who answers without evidence anyway is making it up. Different from that is the hint `semantisch nicht verfügbar` (CLI: `hinweis`): then the semantic side is off (switch off, no embedding service, no τ, or an error). `hybrid` then returns the keyword hits only, `semantic` an empty list.

### 2.4 Limits of the pilot

- Invented test sources only; no real content.
- Only maps the requester may read count (membership, or the area right of the agent token; `kein` yields neither a hit nor a citation). The answer goes to the requester; passing it on or delegating to third parties is not part of the pilot.
- New or changed maps are findable by meaning only after indexing (target p95 ≤ 60 s); until then only through the keyword side. A chunk of an older map version is never returned.
- Without τ the semantic side stays empty. A vault has no semantic search.
- State of the code (ticket #805, "Stand W12-15" in [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md)): `createSemanticBackend` is connected in the server (route `semantic-search`); the CLI and the MCP call it in cloud mode. A vault has no semantic side. If the switch is off or the embedding service cannot be reached, `hybrid` and `semantic` answer with `semantisch nicht verfügbar`, without a crash.
- There is no answer generation and no citation quota; the search only returns hits with a citation.

## 3. For operations (semantic search: after the pilot / with the switch on)

The operator sets up the worker, configuration and switch on the test system. All commands run in the repository with `DATABASE_URL`.

1. **Prerequisites:** `BLOOMMD_EMBEDDING_URL` (embedding service) is set, τ is in `BLOOMMD_SEMANTIC_MIN_SIMILARITY`, the worker runs: `bun run --cwd apps/app embedding:worker` (once: `bun run --cwd apps/app embedding:worker --once`). **Status 10.12.2026:** there is currently no τ that satisfies the rule ([SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md), „Nachkalibrierung 10.12.2026“, #689). Do not use earlier values.
2. **Switch on:**

   ```bash
   bun run --cwd apps/app embedding:switch --workspace <id> --on
   ```

   The output names the next step. A second call reports "war schon an" (already on, exit 0). Exit 2 for a wrong call, without `DATABASE_URL` or for an unknown workspace id; nothing is changed then.
3. **Rebuild** (embeds the living maps that exist; with the switch off it stops with exit 2):

   ```bash
   bun run --cwd apps/app embedding:rebuild --workspace <id>
   ```

   The worker queues new maps after the switch-on by itself.
4. **Report** (read-only, one JSON line; exit 1 on warnings):

   ```bash
   bun run --cwd apps/app embedding:report
   ```

   For the workspace `perWorkspace` shows `semanticSearchEnabled`, `chunks` and `queueRows`; `warnings` names `queue_lag`, `queue_errors`, `service_down`, `quota_reached`.
5. **Switch off:**

   ```bash
   bun run --cwd apps/app embedding:switch --workspace <id> --off
   ```

   Resets the switch and deletes the queue rows and chunks of **this** workspace; afterwards `semantic` returns no hits for it. A second call reports "war schon aus" (already off). If the worker is still running, a row it had already started may in rare cases write after the delete: check `embedding:report` afterwards and repeat `--off` if `chunks` is not 0.
