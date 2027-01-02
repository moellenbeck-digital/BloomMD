/**
 * `bloommd-wiki agent-mcp`: the MCP tools an agent (OpenClaw, Claude) uses to file notes into
 * BloomMD maps and act on them. There is deliberately no tool to approve proposals.
 */
import { KNOWLEDGE_NODE_PATCH_FIELDS, KNOWLEDGE_STATUSES, KNOWLEDGE_TASK_STATUSES, KnowledgeInputError, parseKnowledgeFrontmatterInput, parseKnowledgeNodeInputs, type KnowledgeNodeInput, type KnowledgeTaskStatus } from "@bloommd/core/knowledge";
import { SEARCH_MODES } from "@bloommd/core/hybrid-ranking";
import { AgentLoopGuard, AGENT_LOOP_DEFAULT_MAX_STEPS, AGENT_LOOP_MESSAGES, AgentLoopRefusedError, parseAgentLoopId } from "@bloommd/core/agent-loop";
import { assertForAgentSupported, McpTextResult, mcpResultText, type McpServerOptions, type McpTool } from "./mcp";
import { accessScope } from "./vault-agents";
import { INGEST_MAX_DEPTH, INGEST_MAX_NODES, INGEST_MAX_TEXT_CHARS, INGEST_TEMPLATE_IDS, parseIngestNodes, RELEASE_PAGE_MAX, type KnowledgeService } from "./knowledge-service";

export type KnowledgeTargets = Partial<Record<"vault" | "cloud", KnowledgeService>>;

const targetProperty = {
  target: {
    type: "string",
    enum: ["vault", "cloud"],
    description: "vault = local Markdown folder (private: school, own conversations); cloud = BloomMD workspace (work, shared with colleagues). Defaults to vault when configured.",
  },
};

const loopProperty = {
  loop: {
    type: "string",
    pattern: "^[A-Za-z0-9._:-]{1,128}$",
    description: `Optional loop id (1 to 128 characters: letters, digits, ".", "_", ":", "-"). Calls with the same id are the steps of ONE agent loop: the server keeps who started it, what was readable at the start and the number of steps (at most ${AGENT_LOOP_DEFAULT_MAX_STEPS} per loop). A step is refused, with nothing from the vault or workspace in the answer, when the rights were revoked or the key replaced or expired (\"${AGENT_LOOP_MESSAGES.revoked}\"), when the identity changed (\"${AGENT_LOOP_MESSAGES.identity}\") or when the maximum is reached (\"${AGENT_LOOP_MESSAGES.limit}\"). A refused loop stays refused, even when the rights come back; start a new loop id then. Without loop the call behaves as before, one request at a time.`,
  },
};

const forAgentProperty = {
  forAgent: {
    type: "string",
    description: "Set it when you read to answer another agent: that agent's name. The answer then holds only what BOTH of you may read (it can only narrow your own rights). A name the vault does not know gives nothing. Vault only; tools without this parameter refuse it.",
  },
};

/** The reading and searching tools: with `loop` they run as a step of that loop. Templates (static text) and the owner-side tools are not among them. */
export const LOOP_TOOLS: ReadonlySet<string> = new Set([
  "bloommd_overview",
  "bloommd_search",
  "bloommd_stale",
  "bloommd_gate_start",
  "bloommd_agent_context",
  "bloommd_release_list",
  "bloommd_get_map",
  "bloommd_get_node",
  "bloommd_backlinks",
  "bloommd_workspace_index",
  "bloommd_tasks",
  "bloommd_decisions",
  "bloommd_requests",
  "bloommd_changes",
  "bloommd_my_proposals",
  "bloommd_changed_maps",
]);

const nodeSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", description: "Existing node to update (from bloommd_get_map)." },
    ref: { type: "string", description: "Your handle for a node created in this call; later nodes can use it as parent or relation target." },
    parent: { type: "string", description: "Parent of a new node: existing id or a ref from this call. Default: the root." },
    title: { type: "string", description: "Short node title (max. ~8 words). Required for new nodes; renames existing ones." },
    content: { type: "string", description: "Markdown details shown in the node. Use [[Note]] to link vault notes." },
    contentMode: { type: "string", enum: ["append", "replace"], description: "For updates: append (default) or replace existing content." },
    kind: { type: "string", enum: ["topic", "task", "decision", "source", "web", "file", "pdf", "portal"] },
    status: { type: "string", enum: [...KNOWLEDGE_TASK_STATUSES], description: "Task status; blocked = waiting for a person, a decision or another task. Any other status removes blockedBy." },
    blockedBy: { type: "string", description: "What a blocked task waits for: short text (at most 120 characters), or a node id of the same map or a ref from this call. Only with status blocked (given or already stored)." },
    decision: { type: "string", enum: ["proposed", "accepted", "rejected"] },
    due: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Due date YYYY-MM-DD, only if the source names it." },
    assignee: { type: "string", description: "Responsible person as named in the source." },
    owner: { type: "string", description: "Alias of assignee (stored as assignee); not both with different values." },
    note: { type: "string", description: "Link text of a vault note this node stands for (shows a badge that opens it)." },
    citation: { type: "string", description: "Where this comes from (e.g. 'Teams-Transkript 30.09., 12:40')." },
    url: { type: "string" },
    relations: {
      type: "array",
      description: "Concept-map connections. target is a node of the same map (id, or a ref from this call) or, with a #, a node of another map: \"<map path>#<nodeId>\" (path as in the other tools: relative to the vault, in the cloud the file name; nodeId from bloommd_get_map). A target in another map is refused, with nothing written, when that map or node does not exist or the map is not readable for you (same message as for a missing map). Renaming or moving the target map does not update the relation: bloommd_workspace_index reports it as broken-relation.",
      items: { type: "object", additionalProperties: false, properties: { target: { type: "string" }, label: { type: "string" } }, required: ["target"] },
    },
  },
};

const changeMeta = {
  reason: { type: "string", description: "Why this change, in one sentence (goes to the change log)." },
  source: { type: "string", description: "Where the information came from (file, meeting, recording)." },
};

/** Trust and lifecycle fields of a map (frontmatter); see docs/LEARNINGS.md. */
const trustProperties = {
  status: { type: "string", enum: [...KNOWLEDGE_STATUSES], description: "Lifecycle of the map: neu, bestätigt, veraltet, ersetzt, unbestätigt (derived statement without evidence; still found by the default search) or verworfen (decided against by a person; retired like veraltet)." },
  stale_after: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Date YYYY-MM-DD from which the map is to be checked again. Old name of review_by (treated as review_by when review_by is missing); not together with review_by." },
  owner: { type: "string", description: "Who is responsible for the map: one non-empty line (role, agent or person), at most 120 characters." },
  review_by: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Date YYYY-MM-DD by which the map is to be reviewed (replaces stale_after, which is removed from the map). Setting it later than the date in force (review_by, else stale_after) extends the review period and needs a non-empty source as evidence (bloommd_update_map); a first setting or an earlier date needs none." },
  verified: {
    type: "object",
    additionalProperties: false,
    description: "Who confirmed the map; appended to the existing verified list, never replacing it.",
    properties: { by: { type: "string", description: "Short one-line name of who confirmed it." }, at: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Date YYYY-MM-DD." } },
    required: ["by", "at"],
  },
  scope: { type: "string", description: "Where the map applies (brand, role, component), one line, e.g. 'BloomMD, coder'." },
  replaced_by: { type: "string", description: "Path of the successor map; only together with status ersetzt." },
};

export const KNOWLEDGE_TOOLS: McpTool[] = [
  {
    name: "bloommd_overview",
    title: "Übersicht",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Areas (top-level folders such as Schule, Arbeit, Projekte, Gespräche), the maps in them and what the agent may do per area. Call first.",
    inputSchema: { type: "object", additionalProperties: false, properties: { ...forAgentProperty, ...loopProperty, ...targetProperty } },
  },
  {
    name: "bloommd_search",
    title: "Suchen",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Full-text search over node titles and content and over the frontmatter (tags, scope, source, status, title), to find where new information belongs or which learning applies to a role or component. A map matches when every word of the query occurs somewhere in it (nodes or frontmatter, any order, any case); hits are the nodes containing at least one word. With no hits, similar may name up to 3 maps that cover most of the query in other word forms (path, title): a suggestion, not a match — read the map before you rely on it. Filters: status (exact), tag (exact, any case), scope (substring); query may be empty when a filter is set. Every hit (node, frontmatter and map hits) shows status, stale_after, expired, replaced_by (the successor map of a map with status ersetzt) and ageDays when the map has them. Every node hit has a citation to check it: source (path), section (heading and nodeId), version (the one bloommd_get_map shows for that map; it changes when the map changes) and excerpt (word for word from the node, as bloommd_get_node shows it); a citation names only maps you may read. Expired maps and maps with status veraltet/ersetzt/verworfen are left out unless includeStale is true (a status filter always applies as given); when maps you may read match the query but are left out for that reason only, the answer has hint \"N passende Karten sind überfällig oder veraltet (includeStale: true)\" (\"1 passende Karte ist …\" for one; only the number, also next to other hits): repeat the search with includeStale true before you take the knowledge for missing. mode: keyword (default, the search described above), semantic (nodes nearest in meaning to the query) or hybrid (both, fused by rank); semantic and hybrid answer with at most 5 nodes, each with rank, foundBy (lexikalisch, semantisch, beides) and a citation from the current text of the map. Where there is no semantic search (a vault, switched off for the workspace) hybrid returns the keyword hits and semantic none, both with the hint \"semantisch nicht verfügbar\". With 0 hits for a question (a question mark or more than 3 words) the answer has hint \"Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)\" (in keyword mode too; after \"semantisch nicht verfügbar\" it is appended with \" · \"): search with 2–3 keywords. Any other mode is refused. onlyReleased true keeps only released and valid maps in every mode (freigabe: freigegeben bound to the current text, not replaced, status and review date readable and not expired or retired; no pending proposals), sorted out before the limit on hits.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", description: "Words to find, all of which must occur somewhere in the map; may be empty when status, tag or scope is given. With mode semantic or hybrid: the question or topic in your own words, not empty." },
        mode: { type: "string", enum: [...SEARCH_MODES], description: "keyword (default), semantic or hybrid." },
        area: { type: "string" },
        status: { type: "string", enum: [...KNOWLEDGE_STATUSES], description: "Only maps with this status (also finds veraltet/ersetzt/verworfen)." },
        tag: { type: "string", description: "Only maps with this tag (exact, case-insensitive), e.g. a role like coder." },
        scope: { type: "string", description: "Only maps whose scope contains this text (case-insensitive), e.g. a component." },
        includeStale: { type: "boolean", description: "Also return expired maps and maps with status veraltet, ersetzt or verworfen." },
        onlyReleased: { type: "boolean", description: "Only released and valid maps; wins over includeStale and a status filter." },
        ...forAgentProperty, ...loopProperty, ...targetProperty,
      },
    },
  },
  {
    name: "bloommd_stale",
    title: "Abgelaufene Maps",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Maps whose review_by is today or earlier (review_by, else stale_after as its old name; review_by wins when both are set) — to re-check, renew or retire — most overdue first: path, title, status, review_by, stale_after (as written, when present), owner, daysOverdue (negative = expires in n days) and scope. withoutOwner additionally lists the knowledge maps without owner as withoutOwner (path, title, area); a knowledge map is a map with type learning or at least one of status, stale_after, review_by, owner, verified. days adds maps that expire within the next n days. Filter by area, tag or scope. unreadable lists the maps whose review_by or stale_after cannot be read (path, title, area, field, value shortened) and those whose YAML frontmatter cannot be parsed (field frontmatter, listed whatever tag or scope says): they never show up as due, so correct them. Nothing to check: the text is exactly NO_REPLY. Renew with bloommd_update_map (review_by with source as evidence, verified) or retire with status veraltet/ersetzt/verworfen. nodesUpdatedBefore or nodesOlderThanDays (not both) additionally lists single nodes across maps whose updatedAt is older, oldest first: nodes (path, mapTitle, nodeId, title, updatedAt; at most 200, with nodeCount and truncated) and nodesWithoutUpdatedAt, the number of nodes whose age is unknown — they are neither old nor fresh, so an empty nodes list does not mean everything is current (mapsNotRead counts maps that could not be read). updatedAt is a lower bound set only by agent writes: a listed node may have been edited by a person since.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { area: { type: "string" }, tag: { type: "string" }, scope: { type: "string", description: "Only maps whose scope contains this text." }, days: { type: "integer", minimum: 0, maximum: 3650, description: "Also list maps that expire within the next n days." }, withoutOwner: { type: "boolean", description: "Also list the knowledge maps without owner (withoutOwner: path, title, area)." }, nodesUpdatedBefore: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Also list nodes whose updatedAt lies before this day (YYYY-MM-DD)." }, nodesOlderThanDays: { type: "integer", minimum: 0, maximum: 3650, description: "Also list nodes whose updatedAt lies more than n days before today." }, ...loopProperty, ...targetProperty },
    },
  },
  {
    name: "bloommd_gate_start",
    title: "Gate vor der Arbeit",
    // Not read-only: it writes the start note into the log.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Preflight before you work on a task: call it first. Checks your right for the area, returns the released (freigabe: freigegeben, or an existing map without freigabe that is bestätigt with a valid sign-off), not yet expired maps of the area and its sub-areas (newest confirmation first, at most limit; per map path, title, version, review_by) and writes a start note (agent, task, area, time, maps read) into the log; gate finish needs it. access is your right in the area (read, propose or write). With no right (kein) the call is refused with \"kein Zugriff\": no knowledge, no start note, and the refusal is logged; the answer is the same whether the area exists or not. No match gives maps: [] and the start note is still written. task and area are one line of at most 200 characters.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        task: { type: "string", maxLength: 200, description: "The task you start (id or short text, one line)." },
        area: { type: "string", maxLength: 200, description: "Area whose knowledge you want, e.g. Learnings/dev-team; sub-areas are included." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "At most this many maps (default 5)." },
        ...loopProperty, ...targetProperty,
      },
      required: ["task", "area"],
    },
  },
  {
    name: "bloommd_agent_context",
    title: "Start-Wissen des Agenten",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Load your start knowledge in one call, always the same way, without searching: the start page of an area (bereich/Übersicht; default: your own team area Team/<your name>, else the one Team area your rights name) and the cards it links to directly (one level only, in the order of the links). Only released cards are instructions: status stable, trust tier verified (the newest verified entry matches the current text and was not set by you yourself), freigabe freigegeben (#636, never released by its own author) and not expired. Answer: karten (start page first; per card pfad, titel, typ — the type of the front matter, e.g. skill —, version, hash and gliederung, the content as outline), hinweise (linked cards that are not released: pfad and grund such as entwurf, generated, outdated, nicht_verifiziert, selbst_verifiziert, vorgeschlagen, abgelaufen — never content, never an instruction), abgeschnitten (released cards that did not fit maxZeichen completely; a card is never shown in part) and ausgeblendet (only a number: links into areas you may not read are not followed). Errors come as ok: false with code startseite_fehlt, startseite_nicht_freigegeben, bereich_fehlt, limit_zu_klein or ungueltige_eingabe. Same answer as the CLI agent context.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        bereich: { type: "string", description: "Area with the start page, e.g. Team/ops. Default: your own team area." },
        maxZeichen: { type: "integer", minimum: 500, maximum: 200000, description: "Size limit for all cards together (default 20000)." },
        ...loopProperty, ...targetProperty,
      },
    },
  },
  {
    name: "bloommd_gate_finish",
    title: "Gate nach der Arbeit",
    // Not read-only: it writes the finish note into the log.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Check after you worked on a task: call it last, with the same task as bloommd_gate_start. Finds your start note for the task and checks the maps you wrote or proposed since: at least one must be a knowledge map, or nothingNew gives a reason why there is nothing new (one line, at most 500 characters); every changed knowledge map needs owner, review_by (or stale_after) and source (a proposal is checked as proposed); your right in the area of every changed map must be propose or write now. Answer: ok (true = green), maps (checked) and findings (code kein_startvermerk, kein_wissen, kein_recht or pflichtfeld with path and field). Fix the findings and call again; a finish note (task, time, result, maps, findings or reason) is written into the log on every call. Maps in an area without access are only counted, never named.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        task: { type: "string", maxLength: 200, description: "The task you started with bloommd_gate_start (same text)." },
        nothingNew: { type: "string", maxLength: 500, description: "Reason why the work brought no new or changed knowledge (one line)." },
        ...targetProperty,
      },
      required: ["task"],
    },
  },
  {
    name: "bloommd_release_list",
    title: "Wartet auf Freigabe",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Knowledge maps that wait for their release (freigabe: zur-freigabe) in an area and its sub-areas, by path: per map path, title, area, version, autor (who wrote it last) and darfFreigeben (whether you may release or reject it now; otherwise grund: selbstfreigabe, kein_pruefer, nur_menschen or kein_recht). Only maps in areas you may see are listed. area is optional (default: everything you may see). total is the number of all waiting maps. Without limit every one of them is returned; with limit one page, and while more follow nextCursor, which the next call passes as cursor.",
    inputSchema: { type: "object", additionalProperties: false, properties: { area: { type: "string", maxLength: 200 }, limit: { type: "integer", minimum: 1, maximum: RELEASE_PAGE_MAX, description: "Page size; without it all maps." }, cursor: { type: "string", description: "nextCursor of the page before." }, ...loopProperty, ...targetProperty } },
  },
  {
    name: "bloommd_release_request",
    title: "Freigabe beantragen",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Request the release of a knowledge map: sets freigabe: zur-freigabe, so the map appears in bloommd_release_list and waits for a reviewer. Only released maps count as reliable (bloommd_gate_start hands out nothing else). A map that already waits or is released for its text stays as it is (unchanged: true). bloommd_gate_finish does this for the maps you wrote.",
    inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string" }, version: { type: "string" }, reason: { type: "string" }, ...targetProperty }, required: ["path"] },
  },
  {
    name: "bloommd_release_grant",
    title: "Map freigeben",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Release a knowledge map (freigabe: freigegeben with freigegeben_von and freigegeben_am). Only a reviewer may: you must be listed under reviewers in the head of the index.md of the map's area (the nearest list above counts for sub-areas) and need the right write there. Without a list no agent may release, only people in the app. You never release a map you wrote or last changed yourself. A refusal comes back as ok: false with code selbstfreigabe, kein_pruefer, nur_menschen or kein_recht; the map stays unchanged. A change of the text of a released map sets it back to zur-freigabe.",
    inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string" }, version: { type: "string" }, reason: { type: "string" }, ...targetProperty }, required: ["path"] },
  },
  {
    name: "bloommd_release_decline",
    title: "Map ablehnen",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Reject a knowledge map (freigabe: abgelehnt): it stays out of bloommd_gate_start. Same rules as bloommd_release_grant (reviewer of the area, not the author, right write; refusal as ok: false with code).",
    inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string" }, version: { type: "string" }, reason: { type: "string" }, ...targetProperty }, required: ["path"] },
  },
  {
    name: "bloommd_get_map",
    title: "Map lesen",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "A map as outline: every node with id, parent, title, content and metadata, plus the version for safe updates. On top level it also shows the map's trust fields, each only when the map has it: status, review_by, stale_after, owner, expired (true when review_by is past), replaced_by and ageDays, and for a knowledge map freigabe (entwurf, zur-freigabe or freigegeben, as the release gate sees it; an old map without freigabe but with status bestätigt and a valid sign-off counts as freigegeben), with freigegeben_von and freigegeben_am when freigegeben and the map names them, so you need not read the map head yourself. With nodeId the same fields of the map are shown. updatedAt (YYYY-MM-DD) is the day an agent write last changed the node, present only when known; people's edits do not set it, so the node may be newer, and a missing value means unknown. For a large map pass nodeId: only that node and everything below it (title, rootId and version stay those of the map); an unknown nodeId is refused.",
    inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string" }, nodeId: { type: "string", description: "Only this node and everything below it (id from bloommd_search or bloommd_get_map)." }, ...forAgentProperty, ...loopProperty, ...targetProperty }, required: ["path"] },
  },
  {
    name: "bloommd_get_node",
    title: "Knoten lesen",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "ONE node of a map: title, content, metadata, parent, child ids and relations, plus the map's version for safe updates (bloommd_update_node), and updatedAt when known (day of the last agent change; the node may be newer). An unknown nodeId is refused. A relation into another map (\"<map path>#<nodeId>\") comes back with resolved: state ok (path, nodeId and title of the target), missing (the map or node does not exist any more) or unavailable (the map is not readable for you; no title, no status). Use bloommd_get_map for the whole outline.",
    inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string" }, nodeId: { type: "string", description: "Node id from bloommd_get_map or bloommd_search." }, ...forAgentProperty, ...loopProperty, ...targetProperty }, required: ["path", "nodeId"] },
  },
  {
    name: "bloommd_backlinks",
    title: "Rückverweise",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Which maps and nodes link to a map or note ([[Note]] or Markdown link): per hit path, area, title, nodeId and nodeTitle (empty above the first heading), line and the link as written. Only maps the agent can read are searched.",
    inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string", description: "The map or note that is linked to." }, ...forAgentProperty, ...loopProperty, ...targetProperty }, required: ["path"] },
  },
  {
    name: "bloommd_workspace_index",
    title: "Workspace-Index",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Link health over all maps the agent can read. Without path: summary and findings — broken and ambiguous links, links to a heading that does not exist (stale-anchor), links to a map that is veraltet/ersetzt/verworfen or past stale_after with its replaced_by (stale-document), a bloommd:id that occurs more than once (duplicate-node-id) with every place, and a relation into another map (\"<map path>#<nodeId>\") whose map or node does not exist (broken-relation: source map and node, target as written; a target in a map you may not read is not reported). With path: that map's document node, its headings (level, line, anchor, id) with their backlinks (a link with an anchor counts for the heading, one without for the map; per backlink source map, source heading, line, link as written) and the findings that belong to it (links and relations written in it, a duplicate id first found in it).",
    inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string", description: "Only this map: nodes with backlinks and its findings." }, ...loopProperty, ...targetProperty } },
  },
  {
    name: "bloommd_templates",
    title: "Vorlagen",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Templates for filing material: meeting, conversation, discussion, lesson (school), project, weekly, learning, and the team templates entscheidung, runbook, protokoll (with learning also the four area templates of Team/<team>, see bloommd_team_init). Without id: the list; with id: skeleton and filling guidance. Learnings carry status, scope, stale_after and verified in the frontmatter: set them with bloommd_create_map/bloommd_update_map, find them with the status, tag and scope filters of bloommd_search, and list expired ones with bloommd_stale.",
    inputSchema: { type: "object", additionalProperties: false, properties: { id: { type: "string" } } },
  },
  {
    name: "bloommd_create_map",
    title: "Map anlegen",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Create a new map in an area, optionally from a template whose skeleton refs (e.g. 'aufgaben', 'begriffe') can be used as parents of your nodes. status, stale_after, owner, review_by, verified, scope and replaced_by go into the frontmatter; for the learning template they override the template's defaults (neu, today + 90 days).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        area: { type: "string", description: "Area/folder, e.g. 'Schule/Physik', 'Arbeit', 'Projekte'." },
        title: { type: "string" },
        template: { type: "string" },
        nodes: { type: "array", items: nodeSchema },
        tags: { type: "array", items: { type: "string" } },
        ...trustProperties,
        ...changeMeta,
        ...targetProperty,
      },
      required: ["area", "title"],
    },
  },
  {
    name: "bloommd_propose_area",
    title: "Bereich vorschlagen",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Ask the workspace owner for an area you have no right in. Use it when bloommd_create_map answers 404 AREA_UNKNOWN (the area does not exist for you) or 403 AGENT_NO_ACCESS, and none of allowedAreas fits. It stores a request that the owner sees with your agent name, the area, your reason and the right you ask for; it changes no right and creates no map. The owner accepts (possibly with another right) or declines; after that bloommd_create_map works in the area, otherwise it still answers 404. Asking twice for the same area returns the waiting request. BloomMD cloud only. Never approve the request yourself.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        area: { type: "string", description: "The area you need, e.g. 'Arbeit/Notizen'." },
        reason: { type: "string", maxLength: 500, description: "One sentence: why you need this area." },
        access: { type: "string", enum: ["read", "propose", "write"], description: "The right you ask for; default propose (your changes wait for the owner's review)." },
        ...targetProperty,
      },
      required: ["area", "reason"],
    },
  },
  {
    name: "bloommd_team_init",
    title: "Team-Bereich anlegen",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Create the team area Team/<team>/: the Übersicht (type team-bereich, owner, review periods) and the four template maps Vorlagen/Entscheidung, Runbook, Learning, Protokoll with their scaffold, and the index.md with an empty reviewer list (reviewers: [], the list agent release reads). Existing maps are never overwritten: the result lists angelegt, vorgeschlagen (kept as a proposal for the owner) and übersprungen, so a second call changes nothing. Same rights as bloommd_create_map. Maps made afterwards with bloommd_create_map (template entscheidung, runbook, learning or protokoll, area Team/<team>) get the area's owner, review_by = today + the period of the template (365/180/90/365 days; override per area with review_by_tage in the frontmatter of the Übersicht) and template in the frontmatter.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        team: { type: "string", pattern: "^[a-z0-9-]+$", maxLength: 64, description: "Team name: only a-z, 0-9 and '-' (e.g. dev-team, ops, marketing); no '/', no '..'." },
        owner: { type: "string", description: "Owner of the area and its template maps: one non-empty line. Default: the team name." },
        ...changeMeta,
        ...targetProperty,
      },
      required: ["team"],
    },
  },
  {
    name: "bloommd_ingest",
    title: "Text ablegen",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: `File raw text (transcript, chat, note) as a new map from a template. You hand over the original text AND the sections you already structured; the tool invents nothing and calls no model. The original is stored word for word (no shortening, no normalising) as a node of kind source titled "Originaltext" below "Quellen" (added when the template has none, e.g. weekly), with the source reference (citation, and url for http(s)) and date. nodes use the format of bloommd_create_map; parents are skeleton refs of the template (bloommd_templates). Limits: text at most ${INGEST_MAX_TEXT_CHARS} characters, nodes at most ${INGEST_MAX_NODES} (template skeleton and source node not counted); nodes at most ${INGEST_MAX_DEPTH} levels below the map title (the template skeleton is level 1; with inMap the level of the existing parent counts); above that, with no text or no source, or with an unknown template, nothing is written and the error names the limit. A map with the same title (ignoring case and punctuation) in the same area is a duplicate: nothing is written, the error names the existing map. Rights like bloommd_create_map: read is refused, propose becomes a proposal for the owner (never approve it yourself), write is written; logged, undo with bloommd_undo. With inMap (path of an existing map) the same input adds to that map instead: a section node whose parent already has exactly one child with the same normalized title is not created again (its new children hang below it, its content stays); otherwise it is created (several matches: created, with a hint "mehrdeutig" in hinweise). parent is a ref of your list, a node id of that map, or a skeleton ref of a template whose node the map has; otherwise nothing is written. The original becomes one more source node "Originaltext <date or source>" below "Quellen" (existing sources stay unchanged); a source node with the same citation is a duplicate and nothing is written. relations targets (ref, node id or title) and [[Note]] links in the content of new nodes are connected only when the target is unambiguous, otherwise hinweise says so. template, title and area are not allowed with inMap; a missing map refuses with nothing written. Area hub: per area (Schule, Arbeit, Projekte, Gespräche, or the last segment of a custom area) the tool keeps one hub map in the area folder, named like the area (frontmatter type hub): it is created when missing, otherwise a [[link]] to the map is added below its node "Maps" (never twice). The hub is no duplicate of a map titled like the area, does not count against the node limit, follows the same rights as the map (propose: a second proposal; logged with its own changeId, undo with bloommd_undo) and is reported as hub in the result; if it cannot be written, the ingest still succeeds and hinweise says why. Use template learning's own flow (bloommd_create_map) for learnings, not this tool. Never file credentials (passwords, tokens, keys) or personal data: the tool does not filter them.`,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        template: { type: "string", enum: [...INGEST_TEMPLATE_IDS], description: "Template id; its skeleton refs are the parents of your nodes. Required for a new map, not allowed with inMap." },
        title: { type: "string", description: "Title of the new map. Required for a new map, not allowed with inMap." },
        inMap: { type: "string", description: "Path of an existing map to add to (as bloommd_get_map takes it) instead of creating a new one; then template, title and area are not allowed." },
        text: { type: "string", description: `The original text, unchanged (at most ${INGEST_MAX_TEXT_CHARS} characters).` },
        source: { type: "string", description: "Where the original comes from: file path, URL or ticket. Required." },
        sourceDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Date of the source, YYYY-MM-DD." },
        area: { type: "string", description: "Area/folder; default: the area of the template (e.g. Arbeit)." },
        nodes: { type: "array", items: nodeSchema, description: `Your structured sections (at most ${INGEST_MAX_NODES}); the ref "originaltext" is reserved.` },
        reason: changeMeta.reason,
        ...targetProperty,
      },
      required: ["text", "source"],
    },
  },
  {
    name: "bloommd_update_map",
    title: "Map ergänzen",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Add nodes to or update nodes of an existing map by id, and/or set frontmatter fields (status, stale_after, owner, review_by, verified, scope, replaced_by): only the fields you pass change, the rest of the map stays as it is; give nodes, frontmatter fields or both. Node ids follow the titles and can change with a write. verified appends one sign-off to the list. review_by later than the date in force extends the review period and is refused without a non-empty source (the evidence; it goes into the change log). Pass the version from bloommd_get_map to avoid overwriting edits made meanwhile. Alternatively pass markdown: the WHOLE map as Markdown replaces the map as a whole (like saving the map in the app); then version from bloommd_get_map is mandatory, and nodes and the trust fields are refused (set them in the frontmatter of the markdown). With write access the map is replaced; with propose access it stays as it is and the answer is proposed (the owner reviews it); a version that is no longer current is refused as VERSION_CONFLICT with the current version, nothing is written. The answer is compact: status (applied or proposed), changeId or proposalId, the new version and only the created and changed nodes (ids maps your refs to node ids), never the whole map.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { path: { type: "string" }, version: { type: "string", description: "Map version from bloommd_get_map. Mandatory together with markdown." }, nodes: { type: "array", items: nodeSchema, minItems: 1 }, markdown: { type: "string", description: "The whole map as Markdown (frontmatter and headings): replaces the map as a whole. Needs version; not together with nodes or the trust fields (they belong in the frontmatter of this markdown)." }, ...trustProperties, ...changeMeta, ...targetProperty },
      required: ["path"],
    },
  },
  {
    name: "bloommd_update_node",
    title: "Knoten ändern",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Change ONE existing node partially: only the fields you pass change (title, content, kind, status, blockedBy, decision, due, assignee or its alias owner, note, citation, url, relations); everything else of the node and the map stays as it is. content is appended to the existing content unless contentMode is replace. children adds new nodes below this node, after its existing children (same fields as nodes of bloommd_update_map; a child may use ref and parent to build a sub-tree). Works while people edit the map. Same rights as bloommd_update_map: written directly or kept as a proposal for the owner. An unknown nodeId is refused.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        path: { type: "string" },
        nodeId: { type: "string", description: "Id of the node to change (from bloommd_get_map)." },
        version: { type: "string", description: "Map version from bloommd_get_map, to avoid changing a node of a map that moved on." },
        ...Object.fromEntries(Object.entries(nodeSchema.properties).filter(([key]) => KNOWLEDGE_NODE_PATCH_FIELDS.includes(key))),
        children: { type: "array", description: "New nodes below this node, appended at its end.", items: { ...nodeSchema, properties: Object.fromEntries(Object.entries(nodeSchema.properties).filter(([key]) => key !== "id")) } },
        ...changeMeta,
        ...targetProperty,
      },
      required: ["path", "nodeId"],
    },
  },
  {
    name: "bloommd_tasks",
    title: "Aufgaben",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Open tasks across maps, soonest due first (no due date last, then path and document order): nodes of kind task that are not done, plus open '- [ ]' checkbox lines in node content (a checkbox inherits neither due, owner, citation nor blockedBy). Blocked tasks (status blocked) count as open, also for overdue; check status before proposing a task as doable now. Each task has path, mapTitle, nodeId, title, status, blockedBy (what a blocked task waits for, if stored), due, owner (also as assignee), overdue (due before today), citation (source, if its node has one), relations (only when its node has some; each {target, label?, resolved}: resolved.state is ok with path, nodeId, title and, when the target is a task, its status (open, in_progress, blocked or done), missing (the map or node is gone) or unavailable (a map the caller may not read: no title, no status, nothing else) — a target without # names a node of the same map) and context. Filters: owner (alias assignee; whole name, case-insensitive: also one name of a shared value split at +, comma or & such as \"Ida + Tom\", or the whole stored value) and dueBefore (due on or before that day, overdue included, tasks without due left out unless includeUndated is true, which adds the open ones at the end). With dueBefore and without includeUndated the result has undatedHidden: the number of open tasks without due left out, counted after the other filters. area narrows to one area, includeDone adds done task nodes. status keeps only the listed statuses: [\"open\", \"in_progress\"] leaves blocked ones out, [\"blocked\"] returns only those; listing done returns done tasks even without includeDone, and includeDone adds done to the list. A parameter not listed here or of the wrong type is refused. Use for reminders, planning and preparing meetings.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        area: { type: "string" },
        includeDone: { type: "boolean" },
        status: { type: "array", items: { type: "string", enum: [...KNOWLEDGE_TASK_STATUSES] }, minItems: 1, description: "Only tasks with one of these statuses (checkboxes count as open). Without it: everything not done." },
        owner: { type: "string", description: "Only tasks of this person, also when shared with others; alias of assignee." },
        assignee: { type: "string", description: "Same as owner." },
        dueBefore: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "YYYY-MM-DD; due on or before this day." },
        includeUndated: { type: "boolean", description: "With dueBefore: also open tasks without a due date, listed last. No effect without dueBefore." },
        ...forAgentProperty, ...loopProperty, ...targetProperty,
      },
    },
  },
  {
    name: "bloommd_decisions",
    title: "Entscheidungen",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Decisions across maps with their state (proposed, accepted, rejected). Each has path, mapTitle, nodeId, title, decision, assignee, citation (source; assignee and citation only if the node has them) and context. decision keeps only that state (a decision without a stored state counts as proposed), area narrows to one area. A parameter not listed here or of the wrong type is refused.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        area: { type: "string" },
        decision: { type: "string", enum: ["proposed", "accepted", "rejected"], description: "Only decisions in this state." },
        ...forAgentProperty, ...loopProperty, ...targetProperty,
      },
    },
  },
  {
    name: "bloommd_share_link",
    title: "Lese-Link",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: "A read-only link to a cloud map for colleagues without a BloomMD account (default 30 days). Only for target cloud; share it only when the user asks to.",
    inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string" }, expiresInDays: { type: "integer", minimum: 1, maximum: 365 }, ...targetProperty }, required: ["path"] },
  },
  {
    name: "bloommd_changes",
    title: "Änderungsprotokoll",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "The agent's recent changes (change log, newest first) with change ids for undo. since (ISO date or date-time, e.g. 2026-10-27 or 2026-10-27T08:30:00Z; without an offset UTC) keeps only changes from then on; limit still caps the list.",
    inputSchema: { type: "object", additionalProperties: false, properties: { limit: { type: "integer", minimum: 1, maximum: 200 }, since: { type: "string", description: "Only changes at or after this ISO date or date-time." }, ...loopProperty, ...targetProperty } },
  },
  {
    name: "bloommd_my_proposals",
    title: "Meine offenen Vorschläge",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Your own open proposals in the cloud (not released by the workspace owner yet), newest first: id, kind (map or area request), file name, area, summary, createdAt. Only your own token's proposals, never another agent's. Open proposals of new maps are also in bloommd_search, bloommd_overview and bloommd_get_map, marked proposed: true (\"nicht freigegeben\"); you may link to them. Cloud target only.",
    inputSchema: { type: "object", additionalProperties: false, properties: { ...loopProperty, ...targetProperty } },
  },
  {
    name: "bloommd_changed_maps",
    title: "Geänderte Maps",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Which maps changed since a moment, whoever changed them (vault only), oldest change first: path, title, area, changedAt, modifiedAt, version (as in bloommd_get_map) and origin. origin: agent = only agent writes through BloomMD; external = none of them (a person, a sync or a tool writing files directly); mixed = both; unknown = the change log does not say (also a copy, move or restore of text an agent once wrote). changedAt can move without a content change, so compare version with the one you saw last. With cursor in the answer, call again with the same since and that cursor; the last page gives nextSince for the next run. Deleted maps are not listed.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        since: { type: "string", description: "ISO date or date-time; without an offset UTC." },
        area: { type: "string", description: "Only this area and its sub-areas." },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        cursor: { type: "string", description: "From the previous page of the same since." },
        ...loopProperty, ...targetProperty,
      },
      required: ["since"],
    },
  },
  {
    name: "bloommd_undo",
    title: "Änderung zurücknehmen",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    description: "Undo one of your own direct changes by change id, unless the map was edited since. In areas where you may only propose, the undo becomes a proposal; changes the owner approved cannot be undone by you.",
    inputSchema: { type: "object", additionalProperties: false, properties: { changeId: { type: "string" }, ...targetProperty }, required: ["changeId"] },
  },
  {
    name: "bloommd_requests",
    title: "Anfragen",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Questions and instructions the owner left on map nodes (\"Ask agent…\" in Obsidian): request id, map path, node id and title, question. Open ones by default. Answer each with bloommd_answer_request.",
    inputSchema: { type: "object", additionalProperties: false, properties: { includeDone: { type: "boolean" }, ...loopProperty, ...targetProperty } },
  },
  {
    name: "bloommd_answer_request",
    title: "Anfrage beantworten",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Answer a request: the answer text is shown to the owner next to the node. Optional nodes are added to or update the request's map like bloommd_update_map; your rights decide whether they are written directly or become a proposal. Use failed=true when you cannot answer (say why in answer).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string", description: "Request id from bloommd_requests." },
        answer: { type: "string", description: "Short answer or what you changed, for the owner." },
        failed: { type: "boolean" },
        nodes: { type: "array", items: nodeSchema },
        version: { type: "string", description: "Map version from bloommd_get_map, when nodes are given." },
        ...changeMeta,
        ...targetProperty,
      },
      required: ["id", "answer"],
    },
  },
];

export const KNOWLEDGE_INSTRUCTIONS = [
  "BloomMD shows Markdown notes as mind maps: every heading is a node, the document is the map.",
  "File information so that a person can understand and explain it from the map alone:",
  "1. bloommd_overview to see areas and access; bloommd_search to find an existing map for the topic (filters status, tag, scope for learnings by role or component; expired and veraltet/ersetzt/verworfen maps are left out unless includeStale is true).",
  "2. Existing topic: bloommd_get_map, then bloommd_update_map with new nodes under the right parent (several nodes at once) or bloommd_update_node to change one node (status, content, relations) and/or add children below it. New topic: bloommd_templates, then bloommd_create_map with the fitting template.",
  "3. Only use facts from the source; questions instead of guesses; short titles, details in content; tasks with status/due/assignee; decisions with decision state; connect related nodes with relations.",
  "4. Private material (school, own conversations) goes to target vault; work and team material to target cloud when it is configured.",
  "5. Raw text (transcript, chat, note): structure it yourself, then bloommd_ingest files it as a map from a template with the original word for word as the source node; never put credentials or personal data in it.",
  "If a change comes back as 'proposed', the owner reviews it; tell them. Never try to approve proposals yourself.",
  "At the start: bloommd_agent_context loads your start page and the released cards it links to (everything else is only a hint, never an instruction). Before you work on a task: bloommd_gate_start (task, area) first. It checks your right for the area, returns the released, not expired knowledge of the area (only released maps count as reliable) and writes the start note that gate finish needs. After the work: bloommd_gate_finish (same task) checks that you added or updated knowledge (owner, review_by, source set) or gave a reason why there is nothing new, and puts the knowledge maps you wrote on freigabe: zur-freigabe. A reviewer releases them (bloommd_release_grant); you never release a map you wrote yourself.",
  "Reading: bloommd_get_node returns one node (parent, child ids, relations, map version); bloommd_backlinks lists the maps and nodes that link to a map or note; bloommd_workspace_index reports link health over all readable maps (broken links, stale anchors or targets, duplicate node ids, broken relations into other maps) and, with path, the backlinks of one map's headings; bloommd_changes with since lists your changes from a date or time on; bloommd_my_proposals lists your own open (not yet released) proposals, and open proposals of new maps are found, read and linkable with proposed: true.",
  "Trust fields (status, stale_after, owner, review_by, verified, scope, replaced_by) can be set with bloommd_create_map and bloommd_update_map; verified appends. Every knowledge map names its owner and review_by (stale_after is the old name of review_by); extending review_by needs a source as evidence. bloommd_stale lists maps that are expired (review_by passed) or about to expire (withoutOwner: maps without owner), so they can be re-checked, renewed or retired; with nodesUpdatedBefore or nodesOlderThanDays also single nodes not changed by an agent since then (check their source before relying on them).",
  "The owner can leave requests on map nodes: check bloommd_requests regularly, read the map, and answer each with bloommd_answer_request (optionally with nodes for that map).",
].join("\n");

function string(args: Record<string, unknown>, key: string, required = false): string | undefined {
  const value = args[key];
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || (required && !value.trim())) throw new Error(`"${key}" must be a non-empty string.`);
  return value;
}

/** Fields of `bloommd_update_map` that cannot go with `markdown`: trust fields belong in the frontmatter of the markdown (#1587). */
const TRUST_FIELDS = Object.keys(trustProperties);

/** `markdown` replaces the whole map: refused with nothing written when it comes with `nodes`, trust fields or without `version`. */
function assertReplaceMapArguments(args: Record<string, unknown>): void {
  if (args.nodes !== undefined) throw new KnowledgeInputError("Give either markdown (replaces the whole map) or nodes (adds or changes nodes), not both. Nothing was written.");
  const trust = TRUST_FIELDS.filter((field) => args[field] !== undefined);
  if (trust.length > 0) throw new KnowledgeInputError(`${trust.join(", ")} cannot be given together with markdown: set them in the frontmatter of the markdown. Nothing was written.`);
  if (args.version === undefined || args.version === null || args.version === "") throw new KnowledgeInputError("markdown replaces the whole map and needs version (from bloommd_get_map). Nothing was written.");
}

function nodes(args: Record<string, unknown>, minItems: number): KnowledgeNodeInput[] | undefined {
  if (args.nodes === undefined && minItems === 0) return undefined;
  return parseKnowledgeNodeInputs(args.nodes, { minItems });
}

/** Query tools that refuse what their inputSchema does not allow: an ignored filter makes the result look filtered. */
const STRICT_TOOLS = new Set(["bloommd_changed_maps", "bloommd_tasks", "bloommd_decisions", "bloommd_stale", "bloommd_gate_start", "bloommd_gate_finish", "bloommd_agent_context"]);

/** A name no reading tool declares that callers may still send; it is left unread. */
const TOLERATED_UNDECLARED = new Set(["limit"]);

/**
 * A misspelt `forAgent` must never be ignored (the read would answer unfiltered), and no list of misspellings is
 * complete: a reading tool refuses every name it does not declare.
 */
function refuseUndeclaredOnRead(name: string, args: Record<string, unknown>): void {
  const tool = KNOWLEDGE_TOOLS.find((candidate) => candidate.name === name);
  if (!tool?.annotations?.readOnlyHint) return;
  const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
  const refused = Object.keys(args).find((key) => !Object.hasOwn(properties, key) && !TOLERATED_UNDECLARED.has(key));
  if (refused !== undefined) throw new Error(`${name} does not support "${refused}". Nothing was read or changed.`);
}

/**
 * Checks names, types (string, boolean, integer, array of enum values), enums and integer minimums of
 * the arguments against the tool's inputSchema.
 */
function checkArguments(name: string, args: Record<string, unknown>): void {
  const { properties } = KNOWLEDGE_TOOLS.find((tool) => tool.name === name)!.inputSchema as { properties: Record<string, { type: string; enum?: string[]; items?: { enum: string[] }; minimum?: number }> };
  for (const [key, value] of Object.entries(args)) {
    const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (!property) throw new Error(`Unknown parameter "${key}" for ${name}. Allowed: ${Object.keys(properties).join(", ")}.`);
    if (value === undefined) continue;
    if (property.type === "array") {
      const allowed = property.items!.enum;
      if (!Array.isArray(value) || value.length === 0 || value.some((item) => !allowed.includes(item as string))) {
        throw new Error(`"${key}" must be a non-empty array of ${allowed.join(", ")}.`);
      }
      continue;
    }
    if (property.type === "integer") {
      const minimum = property.minimum ?? Number.NEGATIVE_INFINITY;
      if (!Number.isInteger(value) || (value as number) < minimum) throw new Error(`"${key}" must be an integer of at least ${minimum}.`);
      continue;
    }
    if (typeof value !== property.type) throw new Error(`"${key}" must be a ${property.type}.`);
    if (property.enum && !property.enum.includes(value as string)) throw new Error(`"${key}" must be one of ${property.enum.join(", ")}.`);
  }
}

/** What the server hands to a recorder per tool call (#685): only calls on the vault target, text as the agent receives it. */
export interface ToolCallRecord {
  tool: string;
  query?: string;
  failed: boolean;
  text: string;
}

export interface KnowledgeServerSettings {
  /** At most this many steps per loop (default 5, see `loop` of the reading tools). */
  loopMaxSteps?: number;
}

export function knowledgeServerOptions(targets: KnowledgeTargets, version: string, record?: (call: ToolCallRecord) => Promise<unknown>, settings: KnowledgeServerSettings = {}): McpServerOptions {
  const pick = (args: Record<string, unknown>): KnowledgeService => {
    const requested = string(args, "target") as "vault" | "cloud" | undefined;
    const service = requested ? targets[requested] : targets.vault ?? targets.cloud;
    if (!service) throw new Error(requested ? `Target "${requested}" is not configured for this server.` : "No knowledge target configured.");
    return service;
  };
  // The loop guards (#683): the state of the loops of this process, one guard per target (vault, cloud). Memory only.
  const guards = new Map<string, AgentLoopGuard>();
  const loopTargets = new Map<string, string>();
  const guardOf = (target: string, service: KnowledgeService): AgentLoopGuard => {
    let guard = guards.get(target);
    if (!guard) {
      guard = new AgentLoopGuard(
        { look: (now) => service.loopLook(now), readablePaths: (boundary) => service.readablePaths(boundary) },
        { maxSteps: settings.loopMaxSteps, onRefused: (refusal) => service.logLoopRefusal(refusal.paths) },
      );
      guards.set(target, guard);
    }
    return guard;
  };
  /** One call as a step of its loop: nothing runs, and nothing is handed out, when the guard refuses. */
  const loopStep = (name: string, args: Record<string, unknown>, service: KnowledgeService, run: () => Promise<unknown>): Promise<unknown> => {
    if (args.loop === undefined || !LOOP_TOOLS.has(name)) return run();
    const loop = parseAgentLoopId(args.loop);
    const target = (string(args, "target") ?? (targets.vault ? "vault" : "cloud")) as string;
    const guard = guardOf(target, service);
    // One loop belongs to one target (one identity): a call that names another one ends the loop.
    const first = loopTargets.get(loop) ?? target;
    loopTargets.set(loop, first);
    if (first !== target) {
      guards.get(first)?.abort(loop, "identity");
      return Promise.reject(new AgentLoopRefusedError("identity"));
    }
    return guard.step(loop, run);
  };
  const dispatch = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
      assertForAgentSupported(KNOWLEDGE_TOOLS, name, args);
      if (STRICT_TOOLS.has(name)) checkArguments(name, args);
      else refuseUndeclaredOnRead(name, args);
      const service = pick(args);
      // Only a missing key means "not for another agent": null, a number or "" is refused, never ignored.
      const reader = Object.hasOwn(args, "forAgent") ? service.forAgent(string(args, "forAgent", true)!) : service;
      // The loop guard stays with the caller's own service; only what the step reads is narrowed.
      return loopStep(name, args, service, () => execute(name, args, reader));
  };
  const execute = async (name: string, args: Record<string, unknown>, service: KnowledgeService): Promise<unknown> => {
      const meta = { reason: string(args, "reason"), source: string(args, "source") };
      switch (name) {
        case "bloommd_overview": return { ...(await service.overview()), targets: Object.keys(targets) };
        case "bloommd_search": return service.search(string(args, "query") ?? "", {
          area: string(args, "area"),
          status: string(args, "status"),
          tag: string(args, "tag"),
          scope: string(args, "scope"),
          includeStale: args.includeStale === true,
          onlyReleased: args.onlyReleased === true,
          // Not coerced: the service refuses anything but keyword, semantic and hybrid with a message that names them.
          mode: args.mode,
        });
        case "bloommd_stale": {
          const result = await service.stale({
            area: string(args, "area"),
            tag: string(args, "tag"),
            scope: string(args, "scope"),
            days: args.days as number | undefined,
            withoutOwner: args.withoutOwner === true,
            // The service also checks the date and the range.
            nodesUpdatedBefore: args.nodesUpdatedBefore as string | undefined,
            nodesOlderThanDays: args.nodesOlderThanDays as number | undefined,
          });
          // Like `agent stale`: nothing to check reads as exactly NO_REPLY, so a routine stays silent.
          // With a node filter, nodes of unknown age and unread maps are something to report too.
          const quiet = result.stale.length === 0 && !result.withoutOwner?.length && !result.nodeCount && !result.nodesWithoutUpdatedAt && !result.mapsNotRead && !result.unreadable && !result.unavailableFolders;
          return quiet ? new McpTextResult("NO_REPLY", result) : result;
        }
        case "bloommd_gate_start": return service.gateStart({ task: args.task, area: args.area, limit: args.limit });
        case "bloommd_agent_context": return service.agentContext({ bereich: args.bereich, maxZeichen: args.maxZeichen });
        case "bloommd_gate_finish": return service.gateFinish({ task: args.task, nothingNew: args.nothingNew });
        case "bloommd_release_list": return service.releaseQueue(string(args, "area") ?? "", { limit: args.limit as number | undefined, cursor: string(args, "cursor") });
        case "bloommd_release_request": return service.requestRelease({ path: string(args, "path", true)!, version: string(args, "version"), ...meta });
        case "bloommd_release_grant": return service.decideRelease({ path: string(args, "path", true)!, action: "freigeben", version: string(args, "version"), ...meta });
        case "bloommd_release_decline": return service.decideRelease({ path: string(args, "path", true)!, action: "ablehnen", version: string(args, "version"), ...meta });
        case "bloommd_get_map": return service.getMap(string(args, "path", true)!, string(args, "nodeId"));
        case "bloommd_get_node": return service.getNode(string(args, "path", true)!, string(args, "nodeId", true)!);
        case "bloommd_backlinks": return service.backlinks(string(args, "path", true)!);
        case "bloommd_workspace_index": return service.workspaceIndex(string(args, "path"));
        case "bloommd_templates": return service.templates(string(args, "id"));
        case "bloommd_create_map": return service.createMap({
          area: string(args, "area", true)!,
          title: string(args, "title", true)!,
          template: string(args, "template"),
          nodes: nodes(args, 0),
          tags: Array.isArray(args.tags) ? args.tags.filter((tag): tag is string => typeof tag === "string") : undefined,
          frontmatter: parseKnowledgeFrontmatterInput(args),
          ...meta,
        });
        case "bloommd_propose_area": return service.proposeArea({ area: string(args, "area", true), reason: string(args, "reason", true), access: string(args, "access") });
        case "bloommd_team_init": return service.teamInit({ team: string(args, "team", true)!, owner: string(args, "owner"), ...meta });
        case "bloommd_ingest": {
          // template and title are checked at run time: a new map needs them, inMap must not get them.
          const inMap = string(args, "inMap");
          return service.ingest({
            template: string(args, "template", !inMap),
            title: string(args, "title", !inMap),
            inMap,
            text: string(args, "text", true)!,
            sourceRef: string(args, "source", true)!,
            sourceDate: string(args, "sourceDate"),
            area: string(args, "area"),
            nodes: parseIngestNodes(args.nodes),
            reason: meta.reason,
          });
        }
        case "bloommd_update_map": {
          if (args.markdown !== undefined) {
            assertReplaceMapArguments(args);
            return service.replaceMap({ path: string(args, "path", true)!, version: string(args, "version", true), markdown: string(args, "markdown", true), ...meta });
          }
          const trust = parseKnowledgeFrontmatterInput(args);
          return service.updateMap({ path: string(args, "path", true)!, version: string(args, "version"), nodes: nodes(args, trust ? 0 : 1), frontmatter: trust, ...meta });
        }
        case "bloommd_update_node": return service.updateNode({
          path: string(args, "path", true)!,
          nodeId: string(args, "nodeId", true)!,
          version: string(args, "version"),
          // updatedAt is passed on so the parser refuses it like any unknown field instead of it being dropped here.
          patch: Object.fromEntries([...KNOWLEDGE_NODE_PATCH_FIELDS, "updatedAt"].filter((field) => args[field] !== undefined).map((field) => [field, args[field]])),
          ...meta,
        });
        case "bloommd_tasks": return service.tasks({
          area: string(args, "area"),
          includeDone: args.includeDone === true,
          assignee: string(args, "assignee"),
          owner: string(args, "owner"),
          dueBefore: string(args, "dueBefore"),
          includeUndated: args.includeUndated === true,
          status: args.status as KnowledgeTaskStatus[] | undefined,
        });
        case "bloommd_decisions": return service.decisions(string(args, "area"), string(args, "decision") as "proposed" | "accepted" | "rejected" | undefined);
        case "bloommd_share_link": return service.shareLink(string(args, "path", true)!, typeof args.expiresInDays === "number" ? args.expiresInDays : 30);
        case "bloommd_changed_maps":
        return service.changedMaps({ since: string(args, "since", true)!, area: string(args, "area"), limit: typeof args.limit === "number" ? args.limit : undefined, cursor: string(args, "cursor") });
      case "bloommd_my_proposals": return service.ownProposals();
      case "bloommd_changes": return service.changes(typeof args.limit === "number" ? args.limit : 20, string(args, "since"));
        case "bloommd_undo": return service.undo(string(args, "changeId", true)!, { asOwner: false });
        case "bloommd_requests": return service.requests(args.includeDone === true);
        case "bloommd_answer_request": return service.answerRequest({
          id: string(args, "id", true)!,
          answer: string(args, "answer", true)!,
          failed: args.failed === true,
          nodes: nodes(args, 0),
          version: string(args, "version"),
          ...meta,
        });
        default: throw new Error(`Unknown tool: ${name}`);
      }
  };
  return {
    name: "bloommd-knowledge",
    version,
    instructions: KNOWLEDGE_INSTRUCTIONS,
    tools: KNOWLEDGE_TOOLS,
    // One scope per tool call: the vault's access log gets each distinct decision once, with a count.
    call: (name, args) =>
      accessScope(name, async () => {
        if (!record) return dispatch(name, args);
        // The model context of #685: the result (or error text) exactly as the agent gets it; never for the cloud target.
        const vault = (args.target === undefined ? (targets.vault ? "vault" : "cloud") : args.target) === "vault";
        const query = typeof args.query === "string" ? args.query : undefined;
        try {
          const value = await dispatch(name, args);
          if (vault) await record({ tool: name, query, failed: false, text: mcpResultText(value) });
          return value;
        } catch (error) {
          if (vault) await record({ tool: name, query, failed: true, text: error instanceof Error ? error.message : "Tool failed." });
          throw error;
        }
      }),
  };
}
