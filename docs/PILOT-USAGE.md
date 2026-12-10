# Using the pilot: semantic search

Short guide to the pilot of the semantic search (ticket #801; background: [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md), pilot rules: [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md), both in German). German version with the same structure: [PILOT-NUTZEN.md](PILOT-NUTZEN.md).

## 1. What the pilot is for

The pilot checks whether search by meaning (embeddings, model BGE-M3 in our own cluster, no data leaves it) finds real evidence in addition to keyword search. It runs **with invented test sources only**, never with real content. The semantic search is a switch per workspace (`semantic_search_enabled`), off by default.

## 2. For users

### 2.1 Asking a question (mode `hybrid`)

The parameter is called `mode` (CLI: `--mode`) and takes `keyword` (default), `semantic` and `hybrid` (both, fused by rank). The question goes into the search text in your own words and must not be empty.

- **CLI** (cloud; token from `BLOOMMD_TOKEN`; searches the area `Learnings`):

  ```bash
  bloommd-wiki agent search "Wer bezahlt meine Bahnfahrt zum Kunden?" --mode hybrid --cloud <url> --workspace <id> --name <agent> --limit 5
  ```

- **MCP** (`bloommd-wiki agent mcp --cloud <url> --workspace <id> --name <agent>`, token from `BLOOMMD_TOKEN`): tool `bloommd_search` with `query` and `mode: "semantic"` or `"hybrid"` (optional `limit`).
- **API** (ticket #805): `POST /api/workspaces/<id>/semantic-search` with `Authorization: Bearer <token>` and body `{ "query": "<question>" }` returns the semantic side only: `{ "available": true, "modelId": "…", "hits": [{ "path", "nodeId", "chunkNo", "contentHash" }] }`, without text and without a citation. The CLI and the MCP call it themselves and build the rank, `foundBy` and the citation from it; for the hit list with citations use the CLI or the MCP. Only what the token may read is searched; `"available": false` means there is no semantic side (see 2.3).

**Keyword search only** (`keyword`, or with `semantisch nicht verfügbar`): search with keywords, not with whole questions. **Every** word of the input must occur in the same map (part of a word is enough, order and case do not matter), so a full-sentence question usually finds nothing. Enter it **without punctuation**: the input is split at spaces only, so a comma or question mark stays part of the word and would have to appear like that in the map. Example (German test data): `Fahrkarten Dienstreisen`, not `Welche Fahrkarten zahlt die Firma?` and not `Fahrkarten, Dienstreisen`. The file search `bloommd-wiki workspace search` looks for the whole input as one contiguous string: enter a single word or a literal phrase there.

### 2.2 Hits and citations

The answer holds at most 5 nodes (`limit`, default 5) and `mode`. Each hit has `rank` (CLI: `rang`) and `foundBy` (CLI: `gefunden_durch`) with the value `lexikalisch`, `semantisch` or `beides` (keyword, semantic, both). The citation (`citation`) is made from the text **of now** and holds:

- `source`: path of the map,
- `section`: `heading` and `nodeId`,
- `version`: the version `bloommd_get_map` shows (if the map changes, the citation is outdated, not false),
- `chunkNo` and `excerpt`: the passage word for word as it stands in the map,
- `stale`: only for maps that are expired or marked `veraltet`, `ersetzt` or `verworfen` (with status and review date).

Similarity values never appear.

### 2.3 What "no evidence" means

If no node is above the minimum similarity τ (`BLOOMMD_SEMANTIC_MIN_SIMILARITY`), the answer is an **empty list** (`"hits": []`, CLI: `"treffer": []`): not found. There is no "nearest neighbour" as a fallback. Anyone who answers without evidence anyway is making it up. Different from that is the hint `semantisch nicht verfügbar` (CLI: `hinweis`): then the semantic side is off (switch off, no embedding service, no τ, or an error). `hybrid` then returns the keyword hits only, `semantic` an empty list.

### 2.4 Limits of the pilot

- Invented test sources only; no real content.
- Only maps the requester may read count (membership, or the area right of the agent token; `kein` yields neither a hit nor a citation). The answer goes to the requester; passing it on or delegating to third parties is not part of the pilot.
- New or changed maps are findable by meaning only after indexing (target p95 ≤ 60 s); until then only through the keyword side. A chunk of an older map version is never returned.
- Without τ the semantic side stays empty. A vault has no semantic search.
- State of the code (ticket #805, "Stand W12-15" in [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md)): `createSemanticBackend` is connected in the server (route `semantic-search`); the CLI and the MCP call it in cloud mode. A vault has no semantic side. If the switch is off or the embedding service cannot be reached, `hybrid` and `semantic` answer with `semantisch nicht verfügbar`, without a crash.
- There is no answer generation and no citation quota; the search only returns hits with a citation.

## 3. For operations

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
