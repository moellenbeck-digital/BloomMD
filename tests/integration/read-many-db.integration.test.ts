/**
 * Bundled read of maps for agent tokens (#1364) against a real Postgres: `POST /api/mindmaps/agent-access/read-many`
 * hands out the same maps as the single read and nothing the single read would refuse. A map in an area with `kein`
 * and a name that never existed are the same `null`; the single read of both answers the same 404.
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is migrated here), see
 * agent-token-rights-db.integration.test.ts. Tag: @t1364.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const BASE = "https://app.bloommd.test";

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET" | "POST" | "PUT", Handler>;

describe.skipIf(!url)("read-many @t1364 (Postgres)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let routes: { mindmap: RouteModule; readMany: RouteModule; rights: RouteModule };
  const run = Date.now().toString(36);
  let aliceId: string;
  let teamA: string;
  let ownerToken: string;

  const call = async (handler: Handler, method: string, path: string, token: string, options: { body?: unknown; params?: Record<string, string> } = {}) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, "X-BloomMD-Workspace-ID": teamA };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await handler(new Request(`${BASE}${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) }), { params: Promise.resolve((options.params ?? {}) as never) });
    const text = await response.text();
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = null;
    }
    return { status: response.status, body, text };
  };
  const agent = async (name: string) => {
    const created = await db.createAccessToken({ userId: aliceId, name: `${name} ${run}`, scope: "read", agentName: name });
    return { id: created.id, token: created.token };
  };
  const setRights = (tokenId: string, access: string, areas: Record<string, string> = {}) =>
    call(routes.rights.PUT, "PUT", `/api/workspaces/${teamA}/agent-rights`, ownerToken, { body: { tokenId, access, areas }, params: { workspaceId: teamA } });
  const createMap = async (filename: string, body = "Geheimer Inhalt.") => {
    await db.writeCloudDocument({ userId: aliceId, workspaceId: teamA, filename, markdown: `# ${filename}\n\n${body}\n`, frontmatter: {} });
    return filename;
  };
  const readMany = (token: string, paths: string[]) => call(routes.readMany.POST, "POST", "/api/mindmaps/agent-access/read-many", token, { body: { paths } });
  const single = (token: string, filename: string) => call(routes.mindmap.GET, "GET", `/api/mindmaps/${encodeURIComponent(filename)}`, token, { params: { filename } });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = "read-many-sync-secret-with-enough-entropy-1364";
    process.env.BLOOMMD_AUTH_SECRET = "read-many-auth-secret-with-enough-entropy-1364";
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    await sql`delete from bloom_rate_limits where action in ('agent-rights-manage')`;
    const apiRoot = "../../apps/app/src/app/api";
    routes = {
      mindmap: (await import(`${apiRoot}/mindmaps/[filename]/route`)) as unknown as RouteModule,
      readMany: (await import(`${apiRoot}/mindmaps/agent-access/read-many/route`)) as unknown as RouteModule,
      rights: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-rights/route`)) as unknown as RouteModule,
    };
    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-t1364-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    teamA = (await db.createTeamWorkspace({ userId: aliceId, name: `Team A t1364 ${run}` })).id;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
  });

  afterAll(async () => {
    await sql?.end();
  });

  test("the same maps as the single read, in the order asked; a map in a `kein` area is null, exactly like a name that never existed", async () => {
    const open = await createMap("Offen › Team A – Eins.md", "Gemeinwort offen");
    const hidden = await createMap("Privat › Team A – Gehaltsliste.md", "Quarkstrudel");
    const invented = "Privat › Team A – Gibt es nicht.md";
    const bot = await agent("Bundel-Leser");
    expect((await setRights(bot.id, "read", { Privat: "kein" })).status).toBe(200);

    const bundled = await readMany(bot.token, [hidden, open, invented, "Offen › Team A – Gibt es nicht.md"]);
    expect(bundled.status).toBe(200);
    const { documents } = bundled.body as { documents: Array<Record<string, unknown> | null> };
    expect(documents).toHaveLength(4);
    expect(documents[0]).toBeNull();
    expect(documents[2]).toBeNull();
    expect(documents[3]).toBeNull();
    for (const word of ["Privat", "Gehaltsliste", "Quarkstrudel"]) expect({ word, leaks: bundled.text.includes(word) }).toEqual({ word, leaks: false });

    // The map it may read is what the single read returns. Node ids and timestamps are made up at every parse of a map
    // without them, so compare what is stored: the path, the storage record and the node texts.
    const one = await single(bot.token, open);
    expect(one.status).toBe(200);
    const texts = (body: Record<string, unknown> | null) => Object.values(body!.nodes as Record<string, { title?: string; content?: string }>).map((node) => `${node.title}|${node.content ?? ""}`).sort();
    expect(documents[1]!.filePath).toBe(one.body!.filePath);
    expect(documents[1]!.storage).toEqual(one.body!.storage);
    expect(texts(documents[1])).toEqual(texts(one.body));
    expect(JSON.stringify(documents[1])).toContain("Gemeinwort offen");

    // The single read of the locked map and of the invented name are the same answer.
    const lockedSingle = await single(bot.token, hidden);
    const inventedSingle = await single(bot.token, invented);
    expect(lockedSingle.status).toBe(404);
    expect({ status: lockedSingle.status, body: lockedSingle.body }).toEqual({ status: inventedSingle.status, body: inventedSingle.body });
  });

  test("the right counts at the moment of the call: opened, the map comes; locked again, it is null again", async () => {
    const hidden = await createMap("Privat › Team A – Wechsel.md", "Wechselwort");
    const bot = await agent("Wechsel-Leser");
    await setRights(bot.id, "read", { Privat: "kein" });
    expect(((await readMany(bot.token, [hidden])).body as { documents: unknown[] }).documents).toEqual([null]);
    await setRights(bot.id, "read", {});
    expect(((await readMany(bot.token, [hidden])).body as { documents: Array<{ filePath: string }> }).documents[0]?.filePath).toBe(hidden);
    await setRights(bot.id, "read", { Privat: "kein" });
    expect(((await readMany(bot.token, [hidden])).body as { documents: unknown[] }).documents).toEqual([null]);
  });

  test("readCloudDocuments answers every name like readCloudDocument: case, duplicates, deleted and unknown names, order", async () => {
    const names = [await createMap("Offen › Team A – Bündel Eins.md", "eins"), await createMap("Offen › Team A – Bündel Zwei.md", "zwei"), await createMap("Offen › Team A – Bündel Weg.md", "weg")];
    await sql`update bloom_documents set deleted_at = now() where workspace_id = ${teamA} and filename = ${names[2]}`;
    const asked = [names[1]!, names[0]!.toUpperCase().replace(".MD", ".md"), "offen › team a – bündel zwei.md", names[2]!, "Offen › Team A – Gibt es nicht.md", names[0]!, names[0]!];
    const bundled = await db.readCloudDocuments(aliceId, asked, teamA);
    expect(bundled).toHaveLength(asked.length);
    for (const [index, name] of asked.entries()) {
      const one = await db.readCloudDocument(aliceId, name, teamA);
      expect({ index, record: bundled[index] }).toEqual({ index, record: one });
    }
    expect(bundled[3]).toBeNull();
    expect(bundled[4]).toBeNull();
    expect(await db.readCloudDocuments(aliceId, [], teamA)).toEqual([]);
  });

  test("a bundle of 100 names: the readable ones come in the order asked, the locked and invented ones are null in their place", async () => {
    const readable: string[] = [];
    for (let index = 0; index < 12; index++) readable.push(await createMap(`Offen › Team A – Reihe ${String(index).padStart(2, "0")}.md`, `reihe ${index}`));
    const hidden = await createMap("Privat › Team A – Reihe Geheim.md", "Quarkstrudel");
    const bot = await agent("Reihen-Leser");
    await setRights(bot.id, "read", { Privat: "kein" });
    const asked: string[] = [];
    for (let index = 0; index < 100; index++) asked.push(index % 10 === 3 ? hidden : index % 10 === 7 ? `Offen › Team A – Gibt es nicht ${index}.md` : readable[index % readable.length]!);
    const { body } = await readMany(bot.token, asked);
    const documents = (body as { documents: Array<{ filePath: string } | null> }).documents;
    expect(documents).toHaveLength(100);
    for (const [index, name] of asked.entries()) {
      const expected = name === hidden || name.includes("Gibt es nicht") ? null : name;
      expect({ index, path: documents[index]?.filePath ?? null }).toEqual({ index, path: expected });
    }
    expect(JSON.stringify(documents)).not.toContain("Quarkstrudel");
  });

  test("a person's own token reads everything; more than 100 paths are refused", async () => {
    const hidden = await createMap("Privat › Team A – Eigen.md", "Eigenwort");
    const own = await readMany(ownerToken, [hidden]);
    expect((own.body as { documents: Array<{ filePath: string }> }).documents[0]?.filePath).toBe(hidden);
    const tooMany = await readMany(ownerToken, Array.from({ length: 101 }, () => hidden));
    expect(tooMany.status).toBe(400);
  });
});
