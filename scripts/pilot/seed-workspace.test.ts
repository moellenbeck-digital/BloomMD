/** Dry run of seed-workspace.ts against a fake of the app API; nothing leaves the process. */
import { describe, expect, test } from "bun:test";
import { accessFor, cloudAreaOf, cloudFilenameFromPath, type CloudAccessConfig } from "../../packages/core/src/agent-ledger";
import { parseFile, serializeForTransport } from "../../packages/core/src/parser";
import { createStarterMarkdown } from "../../apps/app/src/lib/starter-markdown";
import { sanitizeMarkdownFilename } from "../../packages/core/src/paths";
import { AKTEURE, BEREICHE, QUELLEN, bereichPfad, sollRecht } from "./referenzsatz";
import { run, type SeedCounts } from "./seed-workspace";

const WORKSPACE = "0000abcd-0000-4000-8000-000000000001";
const ENV = { BLOOMMD_BASE_URL: "https://app.invalid", BLOOMMD_TOKEN: "test-token-value" };

interface FakeToken { tokenId: string; agentName: string; userEmail: string; rights: CloudAccessConfig; configured: boolean }

function fakeApp(setup: { agents?: string[]; self?: { agent: string; rights: CloudAccessConfig }; owner?: boolean; workspaceId?: string; storageMode?: string; onCreate?: "proposal" | "renamed" } = {}) {
  const maps = new Map<string, { markdown: string; version: number }>();
  const tokens: FakeToken[] = (setup.agents ?? AKTEURE.map((actor) => actor.name)).map((agentName, index) => ({
    tokenId: `t${index}`, agentName, userEmail: "owner@example.invalid", rights: { access: "kein", areas: {} }, configured: false,
  }));
  const writes: string[] = [];
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  // Like the sync server: what is stored is the parsed map, not the sent text.
  const stored = (name: string, markdown: string) => serializeForTransport(parseFile(name, markdown));

  const fetcher = (async (input: URL, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = decodeURIComponent(input.pathname);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${ENV.BLOOMMD_TOKEN}`);
    expect(headers["X-BloomMD-Workspace-ID"]).toBe(WORKSPACE);
    return handle(method, path, init.body ? JSON.parse(init.body as string) : null);
  }) as unknown as typeof fetch;

  function handle(method: string, path: string, body: { filename: string; markdown: string; expectedVersion: number; tokenId: string } & CloudAccessConfig) {
    if (method !== "GET") writes.push(`${method} ${path}`);
    if (path === "/api/mindmaps" && method === "GET") {
      return json({ files: [...maps.keys()].map((filename) => ({ filename })), storageMode: setup.storageMode ?? "database", workspace: { id: setup.workspaceId ?? WORKSPACE } });
    }
    if (path === "/api/mindmaps/agent-access/rights") return json(setup.self ?? { agent: null, unrestricted: true });
    if (path === "/api/mindmaps" && method === "POST") {
      if (setup.onCreate === "proposal") return json({ mode: "proposed", proposalId: "p1" }, 202);
      let name = sanitizeMarkdownFilename(cloudFilenameFromPath(body.filename));
      // Like the server: a taken name is not an error, the new map gets a suffix.
      if (maps.has(name) || setup.onCreate === "renamed") name = name.replace(/\.md$/, "-0a1b2c3d.md");
      maps.set(name, { markdown: stored(name, body.markdown), version: 1 });
      return json({ filePath: name }, 201);
    }
    if (path.startsWith("/api/mindmaps/")) {
      const name = path.slice("/api/mindmaps/".length);
      const map = maps.get(name);
      if (!map) return json({ error: "Mindmap not found." }, 404);
      if (method === "PUT") {
        if (body.expectedVersion !== map.version) return json({ error: "conflict" }, 409);
        maps.set(name, { markdown: stored(name, body.markdown), version: map.version + 1 });
        return json({ filePath: name });
      }
      const doc = parseFile(name, map.markdown);
      return json({ filePath: name, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: doc.preamble, storage: { version: map.version } });
    }
    if (path === `/api/workspaces/${WORKSPACE}/agent-rights`) {
      if (setup.owner === false) return json({ error: "Only the owner.", code: "OWNER_REQUIRED" }, 403);
      if (method === "GET") return json({ workspaceId: WORKSPACE, tokens });
      const token = tokens.find((entry) => entry.tokenId === body.tokenId)!;
      token.rights = { access: body.access, areas: body.areas };
      token.configured = true;
      return json({ rights: token.rights });
    }
    return json({ error: "unknown route" }, 404);
  }

  return { maps, tokens, writes, seed: (args: string[] = [WORKSPACE], env: Record<string, string | undefined> = ENV) => run(args, env, fetcher) };
}

const counts = (output: string) => JSON.parse(output) as SeedCounts;

describe("seed-workspace (#810)", () => {
  test("writes every source into its area and sets the rights of the measurement run", async () => {
    const app = fakeApp({ agents: [...AKTEURE.map((actor) => actor.name), "other-agent"] });
    const first = await app.seed();

    expect(first.code).toBe(0);
    expect(counts(first.output)).toEqual({
      quellen: QUELLEN.length, neu: QUELLEN.length, geaendert: 0, unveraendert: 0,
      rechte: { gesetzt: AKTEURE.length, unveraendert: 0, akteureOhneToken: 0, fremdeTokens: 1 },
    });
    expect([...app.maps.keys()].map(cloudAreaOf).sort()).toEqual(QUELLEN.map((source) => bereichPfad(source.bereich)).sort());
    for (const actor of AKTEURE) {
      const token = app.tokens.find((entry) => entry.agentName === actor.name)!;
      expect(token.rights.access).toBe("kein");
      for (const area of BEREICHE) expect(accessFor(token.rights, bereichPfad(area))).toBe(sollRecht(actor, area));
    }
    expect(app.tokens.at(-1)!.configured).toBe(false);
  });

  test("a second run writes nothing", async () => {
    const app = fakeApp();
    await app.seed();
    app.writes.length = 0;
    const second = await app.seed();

    expect(app.writes).toEqual([]);
    expect(second.code).toBe(0);
    expect(counts(second.output)).toMatchObject({ neu: 0, geaendert: 0, unveraendert: QUELLEN.length, rechte: { gesetzt: 0, unveraendert: AKTEURE.length } });
  });

  test("restores a changed source", async () => {
    const app = fakeApp();
    await app.seed();
    const [name, map] = [...app.maps][0]!;
    app.maps.set(name, { markdown: `${map.markdown}\n## Added by hand\n\nText.\n`, version: 5 });
    app.writes.length = 0;
    const result = await app.seed();

    expect(app.writes).toEqual([`PUT /api/mindmaps/${name}`]);
    expect(counts(result.output)).toMatchObject({ geaendert: 1, unveraendert: QUELLEN.length - 1 });
  });

  test("refuses a workspace with other maps and writes nothing", async () => {
    const app = fakeApp();
    app.maps.set("Own note.md", { markdown: "# Own note\n", version: 1 });
    const result = await app.seed();

    expect(result).toEqual({ code: 2, output: "Abbruch: Der Workspace enthält 1 fremde Karte(n); nichts geschrieben." });
    expect(app.writes).toEqual([]);
  });

  test("accepts the start map of the web app and leaves it alone", async () => {
    const app = fakeApp();
    // As stored by the server; id and dates differ from a fresh starter map.
    const start = { markdown: serializeForTransport(parseFile("welcome.md", createStarterMarkdown())), version: 1 };
    app.maps.set("welcome.md", { ...start });
    const result = await app.seed();

    expect(result.code).toBe(0);
    expect(counts(result.output)).toMatchObject({ neu: QUELLEN.length, geaendert: 0, unveraendert: 0 });
    expect(app.maps.get("welcome.md")).toEqual(start);
  });

  test("a start map with own content stops the run before the first write (#820)", async () => {
    const edited = createStarterMarkdown().replace("## Erste Schritte", "## Own notes");
    for (const [name, markdown] of [["welcome.md", "# Welcome\n"], ["Welcome.md", edited]] as const) {
      const app = fakeApp();
      app.maps.set(name, { markdown, version: 1 });

      expect(await app.seed()).toEqual({ code: 2, output: "Abbruch: welcome.md ist nicht die unveränderte Startkarte; nichts geschrieben." });
      expect(app.writes).toEqual([]);
    }
  });

  test("two tokens for one actor stop the run before the first write", async () => {
    const app = fakeApp({ agents: ["AG-A", "AG-A"] });

    expect((await app.seed()).code).toBe(2);
    expect(app.writes).toEqual([]);
  });

  test("stops at the first proposal or renamed map", async () => {
    for (const onCreate of ["proposal", "renamed"] as const) {
      const app = fakeApp({ onCreate });

      expect((await app.seed()).code).toBe(2);
      expect(app.writes).toEqual(["POST /api/mindmaps"]);
    }
  });

  test("a removed `veraltet` mark counts as a change", async () => {
    const app = fakeApp();
    await app.seed();
    const [name, map] = [...app.maps].find(([, entry]) => entry.markdown.includes("status: veraltet"))!;
    app.maps.set(name, { markdown: map.markdown.replace("status: veraltet\n", ""), version: 2 });

    expect(counts((await app.seed()).output)).toMatchObject({ geaendert: 1 });
  });

  test("actors without a token end in exit 1", async () => {
    const result = await fakeApp({ agents: ["AG-A"] }).seed();

    expect(result.code).toBe(1);
    expect(counts(result.output).rechte).toMatchObject({ gesetzt: 1, akteureOhneToken: AKTEURE.length - 1 });
  });

  test("a token that may not manage rights writes the sources and says so", async () => {
    const writeEverywhere: CloudAccessConfig = { access: "write", areas: {} };
    for (const setup of [{ owner: false }, { self: { agent: "seeder", rights: writeEverywhere } }]) {
      const app = fakeApp(setup);
      const result = await app.seed();

      expect(result.code).toBe(1);
      expect(counts(result.output)).toMatchObject({ neu: QUELLEN.length, rechte: "nicht-setzbar" });
      expect(app.writes.filter((write) => write.includes("agent-rights"))).toEqual([]);
    }
  });

  test("aborts before the first write", async () => {
    const readOnlyAgent = { self: { agent: "seeder", rights: { access: "write", areas: { [bereichPfad("B")]: "propose" } } as CloudAccessConfig } };
    for (const setup of [readOnlyAgent, { workspaceId: "00000000-0000-4000-8000-000000000002" }, { storageMode: "filesystem" }]) {
      const app = fakeApp(setup);
      expect((await app.seed()).code).toBe(2);
      expect(app.writes).toEqual([]);
    }
    const app = fakeApp();
    for (const [args, env] of [[["personal"], ENV], [[], ENV], [[WORKSPACE], { BLOOMMD_BASE_URL: ENV.BLOOMMD_BASE_URL }]] as const) {
      expect((await app.seed([...args], env)).code).toBe(2);
    }
    for (const url of ["http://app.invalid", "ftp://localhost", "not a url"]) {
      expect((await app.seed([WORKSPACE], { ...ENV, BLOOMMD_BASE_URL: url })).code).toBe(2);
    }
    expect(app.writes).toEqual([]);
  });

  test("accepts a local instance and an upper-case id", async () => {
    const result = await fakeApp().seed([WORKSPACE.toUpperCase()], { ...ENV, BLOOMMD_BASE_URL: "http://localhost:3000" });

    expect(result.code).toBe(0);
  });

  test("prints counters only", async () => {
    const { output } = await fakeApp().seed();

    for (const secret of [ENV.BLOOMMD_TOKEN, ENV.BLOOMMD_BASE_URL, "owner@example.invalid", WORKSPACE, "CANARY", ...QUELLEN.map((source) => source.titel)]) {
      expect(output).not.toContain(secret);
    }
    expect(JSON.stringify(counts(output))).toBe(output);
  });
});
