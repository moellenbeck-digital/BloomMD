/** Ticket #1411 (@t1411): whatever needs every map (tasks, decisions, overdue, release queue, learnings) reads them in bulk, with the same answer as map by map. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore } from "./knowledge-store";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

const COUNT = 120;
const LOCKED = "Privat – Geheim.md";
const BROKEN = "Offen – Karte 005.md";
const head = "---\ntype: knowledge\nfreigabe: zur-freigabe\nautor: Chris\nreview_by: 2026-01-01\n---\n";
const meta = (value: object) => `<!-- bloommd:meta=${JSON.stringify(value)} -->`;
const markdown = (index: number | string) =>
  `${head}# Karte ${index} <!-- bloommd:id=root -->\n\n## Aufgabe ${index} <!-- bloommd:id=a --> ${meta({ kind: "task", due: "2026-02-01" })}\n\n## Regel ${index} <!-- bloommd:id=n --> ${meta({ kind: "decision", decision: "accepted" })}\n\nText\n`;

/** A stand-in for the server; `bulk: false` is an older one that does not know the bundled read. */
async function cloud(bulk: boolean) {
  const notes = new Map(Array.from({ length: COUNT }, (_, index) => [`Offen – Karte ${String(index).padStart(3, "0")}.md`, markdown(index)]));
  const seen = { singles: 0, bulks: 0, locked: false };
  const body = (name: string) => {
    if (name === LOCKED || name === BROKEN) return null;
    const doc = parseFile(name, notes.get(name)!);
    return { filePath: name, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 3 } };
  };
  const fetcher = (async (input: URL | string, init?: RequestInit) => {
    const path = decodeURIComponent(new URL(String(input)).pathname);
    if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "Bot", unrestricted: false, rights: { access: "write", areas: { Privat: "kein" } } });
    if (path === "/api/mindmaps") return Response.json({ files: [...notes.keys(), LOCKED].map((filename) => ({ filename })) });
    if (path === "/api/mindmaps/agent-access/read-many") {
      if (!bulk) return new Response("not found", { status: 404 });
      seen.bulks += 1;
      const { paths } = JSON.parse(String(init?.body)) as { paths: string[] };
      return Response.json({ documents: paths.map(body) });
    }
    seen.singles += 1;
    const found = body(path.replace("/api/mindmaps/", ""));
    return found ? Response.json(found) : new Response("missing", { status: 404 });
  }) as typeof fetch;
  const stateDir = await mkdtemp(join(tmpdir(), "bloommd-t1411-"));
  dirs.push(stateDir);
  return { notes, seen, service: new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fetcher }), "Bot") };
}

const now = new Date("2026-03-01T12:00:00Z");
const CALLS: Array<[string, (service: KnowledgeService) => Promise<unknown>, number]> = [
  ["tasks", async (service) => (await service.tasks({ now })).tasks, COUNT - 1],
  ["decisions", async (service) => (await service.decisions()).decisions, COUNT - 1],
  ["overdue", async (service) => (await service.stale({ now })).stale, COUNT - 1],
  ["release queue", async (service) => (await service.releaseQueue()).maps, COUNT - 1],
];

describe("reading every listed map (@t1411)", () => {
  for (const [name, call, count] of CALLS) {
    test(`${name}: two packages instead of ${COUNT} requests, same answer; a locked or broken map is left out`, async () => {
      const bundled = await cloud(true);
      const older = await cloud(false);
      const answer = (await call(bundled.service)) as unknown[];
      expect(answer).toHaveLength(count);
      expect(JSON.stringify(answer)).not.toContain("Geheim");
      expect(JSON.stringify(answer)).toBe(JSON.stringify(await call(older.service)));
      expect(bundled.seen).toMatchObject({ bulks: 2, singles: 0 });
    });
  }

  test("nothing is kept: a change counts in the next call", async () => {
    const { notes, service } = await cloud(true);
    await service.tasks({ now });
    notes.set("Offen – Karte 003.md", markdown("neu"));
    expect((await service.tasks({ now })).tasks.map((task) => task.title)).toContain("Aufgabe neu");
  });
});
