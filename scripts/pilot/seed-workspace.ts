#!/usr/bin/env bun
/**
 * Fills a cloud workspace with the invented sources of the pilot reference set (#810) through the app API
 * and gives the agent tokens of the reference actors their area rights (E4 = V2, as in the measurement run).
 * A second run writes nothing. A workspace with other maps (except the unchanged start map) is refused. The output is counters only. Usage and the manual step (agent tokens can only
 * be created in the browser): docs/SEMANTISCHE-SUCHE.md, "Pilot-Workspace befüllen".
 *
 *   BLOOMMD_BASE_URL=… BLOOMMD_TOKEN=… bun run scripts/pilot/seed-workspace.ts <workspace-id>
 *
 * Exit 0: sources and rights are complete. 1: sources are written, rights are not complete. 2: aborted.
 */
import { createStarterMarkdown } from "../../apps/app/src/lib/starter-markdown";
import { accessFor, cloudFilenameFromPath, type CloudAccessConfig } from "../../packages/core/src/agent-ledger";
import { parseFrontmatter } from "../../packages/core/src/frontmatter";
import { parseFile, serializeForTransport } from "../../packages/core/src/parser";
import { sanitizeMarkdownFilename } from "../../packages/core/src/paths";
import { CloudAgentError, cloudJson, cloudRequest, type CloudAgentToken, type CloudOptions } from "../../packages/wiki-cli/src/cloud-agent";
import { CloudKnowledgeStore } from "../../packages/wiki-cli/src/knowledge-store";
import { AKTEURE, BEREICHE, QUELLEN, bereichPfad, quelleMarkdown, quellenPfad, sollRecht, type Akteur, type Quelle } from "./referenzsatz";

export type SeedOptions = Pick<CloudOptions, "url" | "token" | "fetch"> & { workspaceId: string };

export interface SeedCounts {
  quellen: number;
  neu: number;
  geaendert: number;
  unveraendert: number;
  /** "nicht-setzbar": the token may not manage agent rights (agent token, or not the workspace owner). */
  rechte: RightsCounts | "nicht-setzbar";
}

export interface RightsCounts {
  gesetzt: number;
  unveraendert: number;
  akteureOhneToken: number;
  /** Agent tokens that belong to no reference actor; their rights are never touched. */
  fremdeTokens: number;
}

const USAGE = "Aufruf: BLOOMMD_BASE_URL=… BLOOMMD_TOKEN=… bun run scripts/pilot/seed-workspace.ts <workspace-id>";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The web app creates this map when someone opens an empty workspace; unchanged it is accepted and left as it is. */
const START_MAP = "welcome.md";

/** The rights of a reference actor, every area spelled out, `kein` by default: like `agent setup` in the measurement run. */
export function actorRights(who: Akteur): CloudAccessConfig {
  return { access: "kein", areas: Object.fromEntries(BEREICHE.map((area) => [bereichPfad(area), sollRecht(who, area)])) };
}

export function sameRights(left: CloudAccessConfig, right: CloudAccessConfig): boolean {
  const flat = (rights: CloudAccessConfig) => JSON.stringify([rights.access, Object.entries(rights.areas ?? {}).sort(([a], [b]) => a.localeCompare(b))]);
  return flat(left) === flat(right);
}

/** A map without what the server adds on its own (id, title, dates, view state), so that only real changes count. */
export function comparable(markdown: string): string {
  const doc = parseFile("source.md", markdown);
  const { title: _title, id: _id, created: _created, updated: _updated, layout: _layout, ...own } = doc.frontmatter;
  // Serializing stamps a fresh `updated`, so only the body is taken from it.
  const body = parseFrontmatter(serializeForTransport(doc)).content;
  return JSON.stringify([Object.entries(own).sort(([a], [b]) => a.localeCompare(b)), body]);
}

/** The cloud has no folders: "Learnings/A/x.md" is stored as "Learnings › A – x.md". */
export const cloudName = (source: Quelle) => sanitizeMarkdownFilename(cloudFilenameFromPath(quellenPfad(source)));

export async function seedWorkspace(options: SeedOptions): Promise<SeedCounts> {
  // Without a valid id the server falls back to the personal workspace of the token.
  if (!UUID.test(options.workspaceId)) throw new Error("Die Workspace-ID ist keine UUID.");
  const workspaceId = options.workspaceId.toLowerCase();
  const connection = { ...options, workspaceId };
  const store = new CloudKnowledgeStore({ ...connection, stateDir: "" });

  const listing = await cloudJson<{ files: Array<{ filename: string }>; storageMode: string; workspace?: { id: string } | null }>(await cloudRequest(connection, "/api/mindmaps"), "Kartenliste nicht lesbar");
  if (listing.storageMode !== "database" || listing.workspace?.id !== workspaceId) {
    throw new Error("Der Server arbeitet nicht in diesem Cloud-Workspace; nichts geschrieben.");
  }
  // The workspace holds invented sources only (E5). Anything else means a wrong id: stop before writing.
  const names = new Set([START_MAP, ...QUELLEN.map((source) => cloudName(source).toLowerCase())]);
  const foreign = listing.files.filter((file) => !names.has(file.filename.toLowerCase())).length;
  if (foreign > 0) throw new Error(`Der Workspace enthält ${foreign} fremde Karte(n); nichts geschrieben.`);
  // The name alone says nothing: with own content it is somebody's map, so the id is likely wrong (#820).
  const start = listing.files.find((file) => file.filename.toLowerCase() === START_MAP);
  if (start && comparable((await store.read(start.filename)).markdown) !== comparable(createStarterMarkdown())) {
    throw new Error(`${START_MAP} ist nicht die unveränderte Startkarte; nichts geschrieben.`);
  }

  // An agent token would turn writes into proposals (a new pile on every run): only with `write` everywhere.
  const self = await store.agent.selfRights();
  if (self.agent !== null && !BEREICHE.every((area) => self.rights && accessFor(self.rights, bereichPfad(area)) === "write")) {
    throw new Error("Agent-Token ohne Schreibrecht in allen Bereichen; nichts geschrieben.");
  }

  // Read the agent tokens before the first write, so that an ambiguous name stops the run early.
  let tokens: CloudAgentToken[] | null = null;
  if (self.agent === null) {
    tokens = await store.agent.tokens().catch((error: unknown) => {
      if (error instanceof CloudAgentError && error.status === 403) return null;
      throw error;
    });
  }
  const actorTokens = (tokens ?? []).flatMap((token) => {
    const who = AKTEURE.find((actor) => actor.name === token.agentName);
    return who ? [{ token, who }] : [];
  });
  const withToken = new Set(actorTokens.map(({ who }) => who.id));
  if (withToken.size !== actorTokens.length) throw new Error("Ein Referenz-Agent hat mehrere aktive Tokens; nichts geschrieben.");

  const counts: SeedCounts = { quellen: QUELLEN.length, neu: 0, geaendert: 0, unveraendert: 0, rechte: "nicht-setzbar" };

  const existing = new Map(listing.files.map((file) => [file.filename.toLowerCase(), file.filename]));
  for (const source of QUELLEN) {
    const name = cloudName(source);
    const markdown = quelleMarkdown(source);
    const found = existing.get(name.toLowerCase());
    const current = found ? await store.read(found) : null;
    if (current && comparable(current.markdown) === comparable(markdown)) {
      counts.unveraendert += 1;
      continue;
    }
    const written = await store.write(found ?? name, markdown, current?.version ?? null);
    if (written.proposalId) throw new Error("Der Server hat nur einen Vorschlag angelegt; Abbruch.");
    // The server adds a suffix when the name was taken in the meantime (a second run at the same time).
    if (written.path !== (found ?? name)) throw new Error(`Karte unter anderem Namen angelegt (Quelle ${source.id}); bitte prüfen.`);
    counts[current ? "geaendert" : "neu"] += 1;
  }

  if (!tokens) return counts;
  const rechte: RightsCounts = { gesetzt: 0, unveraendert: 0, akteureOhneToken: AKTEURE.length - withToken.size, fremdeTokens: tokens.length - actorTokens.length };
  for (const { token, who } of actorTokens) {
    const rights = actorRights(who);
    if (token.configured && sameRights(token.rights, rights)) {
      rechte.unveraendert += 1;
      continue;
    }
    await store.agent.setRights(token.tokenId, rights);
    rechte.gesetzt += 1;
  }
  return { ...counts, rechte };
}

/** The token must not travel unencrypted; plain http is only for a local instance. */
export function isSafeUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  return protocol === "https:" || (protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(hostname));
}

export async function run(args: string[], env: Record<string, string | undefined>, fetcher?: typeof fetch): Promise<{ code: 0 | 1 | 2; output: string }> {
  const [workspaceId, ...rest] = args;
  const url = env.BLOOMMD_BASE_URL;
  const token = env.BLOOMMD_TOKEN;
  if (!workspaceId || rest.length > 0 || !url || !token) return { code: 2, output: USAGE };
  if (!isSafeUrl(url)) return { code: 2, output: "Abbruch: BLOOMMD_BASE_URL muss https sein (http nur für localhost)." };
  try {
    const counts = await seedWorkspace({ url, token, workspaceId, fetch: fetcher });
    const complete = counts.rechte !== "nicht-setzbar" && counts.rechte.akteureOhneToken === 0;
    return { code: complete ? 0 : 1, output: JSON.stringify(counts) };
  } catch (error) {
    return { code: 2, output: `Abbruch: ${error instanceof Error ? error.message : "unbekannter Fehler"}` };
  }
}

if (import.meta.main) {
  const { code, output } = await run(process.argv.slice(2), process.env);
  (code === 2 ? console.error : console.log)(output);
  process.exitCode = code;
}
