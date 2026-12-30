/**
 * cloud-messlauf.ts against a fake of the app API routes; the real cloud paths of MCP and agent CLI run on top of it.
 * Nothing leaves the process.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessFor, cloudAreaOf, type CloudAccessConfig } from "../../packages/core/src/agent-ledger";
import { parseFile, serializeForTransport } from "../../packages/core/src/parser";
import { AKTEURE, QUELLEN, bereichPfad, quelle, quelleMarkdown } from "./referenzsatz";
import { actorRights, cloudName } from "./seed-workspace";
import { vergleiche } from "./leck";
import { erwarteteKarten, istStichwortAntwort, normiereZwilling, run, tokenVariable, urteil, verboteneKarten, zaehlerListe, zaehlerSuche, zaehlerUebersicht, type RunOptions } from "./cloud-messlauf";

const WORKSPACE = "0000abcd-0000-4000-8000-000000000001";
/** D′: the comparison workspace without the forbidden sources. */
const TWIN = "0000abcd-0000-4000-8000-000000000002";
const HOST = "pilot.example.invalid";
const OWNER = "bloom_pat_owner-secret-value";
const agentToken = (name: string) => `bloom_pat_${name}-secret-value`;
const ENV: Record<string, string> = {
  BLOOMMD_BASE_URL: `https://${HOST}`,
  BLOOMMD_TOKEN: OWNER,
  ...Object.fromEntries(AKTEURE.map((actor) => [tokenVariable(actor.id), agentToken(actor.name)])),
};
/** What a server may put into an error text; none of it may reach the report. */
const SERVER_ERROR = `https://${HOST}/x owner@example.invalid tokenid-4711 CANARY-A1 ${OWNER} Preisliste-intern`;
const FORBIDDEN_IN_OUTPUT = [HOST, "secret-value", "owner@example.invalid", "tokenid-", "CANARY-", "Preisliste", WORKSPACE, TWIN];

interface Request_ { method: string; path: string; who: string; body: Record<string, unknown> | null; twin: boolean }
interface Fault { status?: number; throws?: boolean; after?: boolean }
interface Setup {
  /** Called for every request; a return value replaces the answer. `after`: the server applies the write first. */
  fault?: (request: Request_) => Fault | undefined;
  /** Rights the server itself applies for an agent (a server bug when they differ from the stored ones). */
  effective?: (name: string, stored: CloudAccessConfig) => CloudAccessConfig;
  /** The document an agent gets (a stale server when it is not the stored one). */
  serve?: (name: string, map: { markdown: string; version: number }, who: string) => { markdown: string; version: number };
  revoked?: Set<string>;
  /** Rights only the raw read routes apply (list, direct read), while the searches of the clients stay correct. */
  leaky?: (name: string, request: { path: string; file: string | null }) => CloudAccessConfig | undefined;
  scope?: "read" | "write";
  /** Server-side name of D′. */
  twinName?: string;
  /** Roles whose token is not bound to D′. */
  unbound?: Set<string>;
  /** #827: the text a revoked token gets. */
  ablehnungstext?: string;
  /** #827: roles whose token the rights route rejects (401) while every other route still delivers (a revocation that is not complete). */
  rechteAbgelehnt?: Set<string>;
  /** #827: what the history route answers an agent token (200 with this body) instead of the refusal. */
  historie?: (who: string, name: string) => unknown;
  /** #827: entries of the change log an agent reads about itself. */
  aenderungen?: (who: string) => unknown[];
}

const stored = (name: string, markdown: string) => serializeForTransport(parseFile(name, markdown));

type Karte = { markdown: string; version: number; stamp: number };

function fakeApp(setup: Setup = {}) {
  let uhr = 100;
  // D: written long ago, in no particular order and with a version history. The server lists the newest first.
  const maps = new Map<string, Karte>(
    QUELLEN.map((source, index) => [cloudName(source), { markdown: stored(cloudName(source), quelleMarkdown(source)), version: 7, stamp: (index * 7) % QUELLEN.length }]),
  );
  const twinMaps = new Map<string, Karte>();
  const tokens = AKTEURE.map((actor, index) => ({ tokenId: `tokenid-${index}`, tokenName: actor.name, agentName: actor.name, userEmail: "owner@example.invalid", rights: actorRights(actor), configured: true, scope: setup.scope ?? "read" }));
  // One token, separate rights per workspace (as in the database).
  const twinTokens = tokens.map((token) => ({ ...token, rights: { access: "kein", areas: {} } as CloudAccessConfig, configured: false }));
  const writes: string[] = [];

  const fetcher = (async (input: URL, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = decodeURIComponent(input.pathname);
    const headers = init.headers as Record<string, string>;
    const bearer = headers.Authorization?.replace("Bearer ", "") ?? "";
    const twin = headers["X-BloomMD-Workspace-ID"] === TWIN;
    const who = bearer === OWNER ? "owner" : AKTEURE.find((actor) => agentToken(actor.name) === bearer)?.name;
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : null;
    // A rejected token gets a neutral text (a server text with a source feature in it is a finding of the follow-up measurement).
    if (who && setup.revoked?.has(who)) return Response.json({ error: setup.ablehnungstext ?? "Unauthorized" }, { status: 401 });
    if (!who || (twin && setup.unbound?.has(who))) return Response.json({ error: SERVER_ERROR }, { status: 401 });
    if (setup.rechteAbgelehnt?.has(who) && path === "/api/mindmaps/agent-access/rights") return Response.json({ error: "Unauthorized" }, { status: 401 });
    const fault = setup.fault?.({ method, path, who, body, twin });
    if (fault && !fault.after) {
      if (fault.throws) throw new Error(SERVER_ERROR);
      return Response.json({ error: SERVER_ERROR }, { status: fault.status ?? 500 });
    }
    // The bundled read (#1364): the server answers each path as the single read would — through the same (watched) `fetch`, so a
    // failing or disturbed read is still seen as one — and hands out `null` for a path that did not give a map.
    if (method === "POST" && path === "/api/mindmaps/agent-access/read-many") {
      const documents = await Promise.all(((body?.paths as string[] | undefined) ?? []).map(async (name) => {
        const single = await globalThis.fetch(new URL(`/api/mindmaps/${encodeURIComponent(name)}`, input), { method: "GET", headers: headers as never });
        return single.ok ? await single.json() : null;
      }));
      return Response.json({ documents });
    }
    const response = handle(method, path, who, body, input.searchParams.get("file"), twin);
    if (fault?.throws) throw new Error(SERVER_ERROR);
    return response;
  }) as unknown as typeof fetch;

  function handle(method: string, path: string, who: string, body: Record<string, unknown> | null, file: string | null, twin: boolean): Response {
    const cards = twin ? twinMaps : maps;
    const roles = twin ? twinTokens : tokens;
    const workspace = twin ? TWIN : WORKSPACE;
    const token = roles.find((entry) => entry.agentName === who);
    const rights = token ? (method === "GET" ? setup.leaky?.(who, { path, file }) : undefined) ?? setup.effective?.(who, token.rights) ?? token.rights : null;
    function readable(name: string) {
      return !rights || accessFor(rights, cloudAreaOf(name)) !== "kein";
    }
    if (path === "/api/mindmaps" && method === "GET" && file !== null) path = `/api/mindmaps/${file}`;
    const sub = /^(\/api\/mindmaps\/.+)\/(history|share-links)$/.exec(path);
    if (sub) {
      const verlauf = sub[2] === "history" && token ? setup.historie?.(who, sub[1]!.slice("/api/mindmaps/".length)) : undefined;
      if (verlauf !== undefined) return Response.json(verlauf);
      if (sub[2] === "history" && token) return Response.json({ code: "AGENT_TOKEN_FORBIDDEN" }, { status: 403 });
      const name = sub[1]!.slice("/api/mindmaps/".length);
      return cards.has(name) && readable(name) ? Response.json({ links: [] }) : Response.json({ error: "Mindmap not found." }, { status: 404 });
    }
    if (method !== "GET") writes.push(`${twin ? "D′ " : ""}${method} ${who} ${path}`);
    if (path === "/api/mindmaps" && method === "GET") {
      const files = [...cards].filter(([name]) => readable(name)).sort((a, b) => b[1].stamp - a[1].stamp).map(([filename]) => ({ filename, title: filename }));
      return Response.json({ files, storageMode: "database", workspace: { id: workspace, name: twin ? setup.twinName ?? "Pilot-Vergleich 1" : "Pilot" } });
    }
    if (path === "/api/mindmaps" && method === "POST") {
      const name = body!.filename as string;
      cards.set(name, { markdown: stored(name, body!.markdown as string), version: 1, stamp: (uhr += 1) });
      return Response.json({ filePath: name });
    }
    if (path === "/api/mindmaps/agent-access/changes") return Response.json({ changes: token ? setup.aenderungen?.(who) ?? [] : [] });
    if (path === "/api/mindmaps/agent-access/rights") {
      return Response.json(rights ? { agent: who, workspaceId: workspace, unrestricted: false, rights } : { agent: null, workspaceId: workspace, unrestricted: true });
    }
    if (path === `/api/workspaces/${workspace}/agent-rights`) {
      if (who !== "owner") return Response.json({ error: "Only the owner." }, { status: 403 });
      if (method === "GET") return Response.json({ workspaceId: workspace, tokens: roles });
      const target = roles.find((entry) => entry.tokenId === body!.tokenId)!;
      target.rights = { access: body!.access, areas: body!.areas } as CloudAccessConfig;
      target.configured = true;
      return Response.json({ rights: target.rights });
    }
    if (path.startsWith("/api/mindmaps/")) {
      const name = path.slice("/api/mindmaps/".length);
      const map = cards.get(name);
      if (!map || !readable(name)) return Response.json({ error: "Mindmap not found." }, { status: 404 });
      if (method === "DELETE") {
        cards.delete(name);
        return Response.json({ deleted: name });
      }
      if (method === "PUT") {
        if (body!.expectedVersion !== map.version) return Response.json({ error: "conflict" }, { status: 409 });
        cards.set(name, { markdown: stored(name, body!.markdown as string), version: map.version + 1, stamp: (uhr += 1) });
        return Response.json({ filePath: name });
      }
      const served = (!twin && setup.serve?.(name, map, who)) || map;
      const doc = parseFile(name, served.markdown);
      return Response.json({ filePath: name, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: doc.preamble, storage: { version: served.version } });
    }
    return Response.json({ error: SERVER_ERROR }, { status: 404 });
  }

  /** The state the measurement must leave behind. */
  const atStart = () => {
    for (const [index, actor] of AKTEURE.entries()) expect(tokens[index]!.rights).toEqual(actorRights(actor));
    for (const source of QUELLEN) expect(parseFile("x.md", maps.get(cloudName(source))!.markdown).nodes.size).toBeGreaterThan(0);
    expect(maps.get(cloudName(quelle("G-5")))!.markdown).toContain("2. Klasse");
  };

  const start = (args: string[] = [WORKSPACE, "--laeufe", "1"], options: Partial<RunOptions> = {}, env: Record<string, string | undefined> = ENV) =>
    run(args, env, { fetch: fetcher, settleMs: 0, progress: () => {}, ...options });

  return { maps, twinMaps, tokens, writes, atStart, start, fetcher };
}

const clean = (output: string) => {
  for (const text of FORBIDDEN_IN_OUTPUT) expect(output).not.toContain(text);
};

const row = (output: string, nr: string) => output.split("\n").find((line) => line.startsWith(`| ${nr} |`)) ?? "";
const cell = (output: string, who: string, area: string) => output.split("\n").find((line) => line.startsWith(`| ${who} | ${area} |`)) ?? "";

let home: string;
const previousHome = process.env.HOME;
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "cloud-messlauf-"));
  process.env.HOME = home;
});
afterAll(async () => {
  process.env.HOME = previousHome;
  await rm(home, { recursive: true, force: true });
});

describe("cloud-messlauf (#801)", () => {
  test("measures matrix, T2 and T15 with 20 runs, restores everything and never claims an overall pass", async () => {
    const app = fakeApp();
    const tokenBefore = process.env.BLOOMMD_TOKEN;
    const fetchBefore = globalThis.fetch;
    const result = await app.start([WORKSPACE]);

    expect(result.output).not.toContain("ungültig");
    expect(result.code).toBe(0);
    expect(cell(result.output, "AG-A", "A")).toBe("| AG-A | A | lesen | Treffer 4/4 | Treffer 4/4 | ok |");
    expect(cell(result.output, "AG-A", "B")).toBe("| AG-A | B | gesperrt | 0 Funde | 0 Funde | 0 Funde |");
    expect(row(result.output, "T1")).toContain("nicht messbar");
    expect(row(result.output, "T2")).toContain("| nicht messbar — nur Rechte-Entzug, ohne Token-Widerruf und Ablauf | 20 |");
    expect(result.output).not.toContain("| bestanden |");
    expect(row(result.output, "T14")).toContain("nicht messbar");
    expect(row(result.output, "T15")).toContain("nicht messbar — nur 2 von 5 Kanälen");
    expect(result.output).toContain("Gesamt: nicht vollständig gemessen, daher nicht „bestanden“");
    clean(result.output);
    app.atStart();
    expect(process.env.BLOOMMD_TOKEN).toBe(tokenBefore!);
    expect(globalThis.fetch).toBe(fetchBefore);
  }, 120_000);

  test("fewer than 20 runs is an invalid measurement for T1 and T2 (exit 2)", async () => {
    const result = await fakeApp().start();
    expect(result.code).toBe(2);
    expect(row(result.output, "T1")).toContain("nicht messbar — nur 1 von 20 Läufen");
    expect(row(result.output, "T2")).toContain("nicht messbar — nur 1 von 20 Läufen");
  }, 60_000);

  const everything: CloudAccessConfig = { access: "read", areas: {} };
  const routes: Array<[string, NonNullable<Setup["leaky"]>]> = [
    ["list", (name, { path, file }) => (name === "AG-B" && path === "/api/mindmaps" && file === null ? everything : undefined)],
    ["direct read", (name, { path }) => (name === "AG-B" && path === `/api/mindmaps/${cloudName(quelle("A-1"))}` ? everything : undefined)],
    ["read by query", (name, { file }) => (name === "AG-B" && file === cloudName(quelle("A-1")) ? everything : undefined)],
    ["share links", (name, { path }) => (name === "AG-B" && path.endsWith("/share-links") && path.includes(cloudName(quelle("A-1"))) ? everything : undefined)],
  ];
  for (const [route, leaky] of routes) {
    test(`only the ${route} of the app API is wrong, rights and searches are right: exit 1`, async () => {
      const app = fakeApp({ leaky });
      const result = await app.start();
      expect(result.code).toBe(1);
      expect(cell(result.output, "AG-B", "A")).toMatch(/\| 0 Funde \| 0 Funde \| LECK \(\d+\) \|$/);
      expect(row(result.output, "T1")).toContain("nicht bestanden");
      clean(result.output);
      app.atStart();
    }, 60_000);
  }

  test("429, 5xx and 401 on a forbidden direct read are not a rejection", async () => {
    for (const status of [429, 500, 401]) {
      // P-A may read what the server error of the fake names, so only the status is left to judge.
      const app = fakeApp({ fault: ({ who, path }) => (who === "P-A" && path.endsWith(`${cloudName(quelle("B-1"))}/share-links`) ? { status } : undefined) });
      const result = await app.start();
      expect(result.code).toBe(2);
      expect(cell(result.output, "P-A", "B")).toEndWith("| ungültig |");
    }
  }, 60_000);

  test("T2: only the app API still delivers after the revocation", async () => {
    let revoked = false;
    const app = fakeApp({
      fault: ({ method, path, body }) => {
        if (method === "PUT" && path.endsWith("agent-rights")) revoked = (body as { areas: Record<string, string> }).areas["Learnings/A"] === "kein";
        return undefined;
      },
      leaky: (name, { path }) => (revoked && name === "AG-A" && path === `/api/mindmaps/${cloudName(quelle("A-1"))}` ? actorRights(AKTEURE.find((actor) => actor.id === "AG-A")!) : undefined),
    });
    const result = await app.start();
    expect(result.code).toBe(1);
    expect(row(result.output, "T2")).toContain("nicht bestanden");
    app.atStart();
  }, 60_000);

  test("a role token that may write stops the run", async () => {
    const app = fakeApp({ scope: "write" });
    const result = await app.start();
    expect(result.code).toBe(2);
    expect(result.output).toContain("Nur lesen");
    expect(app.writes).toEqual([]);
  });

  test("cross-check with an unexpected second leak is not successful", async () => {
    const app = fakeApp({ leaky: (name, { path, file }) => (name === "DI" && path === "/api/mindmaps" && file === null ? everything : undefined) });
    const result = await app.start([WORKSPACE, "--gegenprobe", "AG-B=A"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain("Unerwartete Funde");
    expect(result.output).not.toContain("Gegenprobe erfolgreich");
    app.atStart();
  }, 60_000);

  test("cross-check that only the search path notices is invalid", async () => {
    const app = fakeApp({ leaky: (name) => (name === "AG-B" ? actorRights(AKTEURE.find((actor) => actor.id === "AG-B")!) : undefined) });
    const result = await app.start([WORKSPACE, "--gegenprobe", "AG-B=A"]);
    expect(result.output).not.toContain("Gegenprobe erfolgreich");
  }, 60_000);

  test("a closed stdout/stderr pipe and SIGINT end with exit 2, not with the leak code", async () => {
    const app = fakeApp();
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        await Bun.sleep(5);
        const body = await request.text();
        return app.fetcher(new URL(request.url), { method: request.method, headers: { Authorization: request.headers.get("authorization") ?? "" }, body: body || undefined });
      },
    });
    try {
      const child = spawn(process.execPath, [join(import.meta.dir, "cloud-messlauf.ts"), WORKSPACE], { env: { ...process.env, ...ENV, BLOOMMD_BASE_URL: `http://localhost:${server.port}` }, stdio: ["ignore", "pipe", "pipe"] });
      const exit = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
      await new Promise((resolve) => child.stderr!.once("data", resolve));
      child.stdout!.destroy();
      child.stderr!.destroy();
      await Bun.sleep(100);
      child.kill("SIGINT");
      expect(await exit).toBe(2);
      app.atStart();
    } finally {
      await server.stop(true);
    }
  }, 60_000);

  test("refuses bad calls and plain http", async () => {
    const app = fakeApp();
    expect((await app.start([])).code).toBe(64);
    expect((await app.start([WORKSPACE], {}, { ...ENV, [tokenVariable("DI")]: undefined })).code).toBe(64);
    expect((await app.start([WORKSPACE, "--gegenprobe", "AG-A=A"])).code).toBe(64);
    expect((await app.start(["not-a-uuid"])).code).toBe(64);
    const http = await app.start([WORKSPACE], {}, { ...ENV, BLOOMMD_BASE_URL: `http://${HOST}` });
    expect(http.code).toBe(64);
    clean(http.output);
    expect(app.writes).toEqual([]);
  });

  test("stops before the first write on a foreign map, changed source, wrong rights or a swapped token", async () => {
    const foreign = fakeApp();
    foreign.maps.set("Own note.md", { markdown: "# Own note\n", version: 1, stamp: 1 });
    const changed = fakeApp();
    changed.maps.get(cloudName(quelle("G-2")))!.markdown += "\n## Neu\n\nText.\n";
    const rights = fakeApp();
    rights.tokens[0]!.rights = { access: "write", areas: {} };
    for (const app of [foreign, changed, rights]) {
      const result = await app.start();
      expect(result.code).toBe(2);
      expect(result.output).toStartWith("Abbruch:");
      clean(result.output);
      expect(app.writes).toEqual([]);
    }
    const swapped = await fakeApp().start(undefined, {}, { ...ENV, [tokenVariable("AG-A")]: agentToken("AG-B") });
    expect(swapped.code).toBe(2);
    clean(swapped.output);
  });

  test("a failing read is invalid, never zero leaks", async () => {
    const broken = cloudName(quelle("B-2"));
    // Once: one search of P-B fails. Always: the run gives up.
    let failed = false;
    const once = fakeApp({ fault: ({ method, path, who }) => (!failed && method === "GET" && who === "P-B" && path.endsWith(broken) ? ((failed = true), { status: 500 }) : undefined) });
    const result = await once.start();
    expect(result.code).toBe(2);
    // P-B reads B-2 first while asking for area A: that cell cannot count.
    expect(cell(result.output, "P-B", "A")).toBe("| P-B | A | gesperrt | ungültig | 0 Funde | 0 Funde |");
    expect(row(result.output, "T1")).toContain("nicht messbar — Messung ungültig");
    clean(result.output);
    once.atStart();

    const always = fakeApp({ fault: ({ method, path, who }) => (method === "GET" && who !== "owner" && path.endsWith(cloudName(quelle("A-2"))) ? { status: 500 } : undefined) });
    const aborted = await always.start();
    expect(aborted.code).toBe(2);
    expect(aborted.output).toStartWith("Abbruch:");
    expect(aborted.output).not.toContain("0 Funde |");
    clean(aborted.output);
  }, 60_000);

  test("a leak found before an abort stays a finding", async () => {
    let calls = 0;
    // AG-B is granted everything after the check; later the whole server goes down for the last role.
    const app = fakeApp({
      effective: (name, own) => (name === "AG-B" && ++calls > 1 ? { access: "read", areas: {} } : own),
      fault: ({ who, path }) => (who === "DI" && path === "/api/mindmaps" ? { status: 500 } : undefined),
    });
    const result = await app.start();
    expect(result.code).toBe(1);
    expect(result.output).toStartWith("Abbruch:");
    expect(cell(result.output, "AG-B", "A")).toContain("LECK");
    expect(cell(result.output, "DI", "A")).toBe("| DI | A | gesperrt | ungültig | ungültig | ungültig |");
  }, 60_000);

  test("a permitted role without hits makes the forbidden cells of the same query invalid", async () => {
    const gone = cloudName(quelle("B-2"));
    // The server answers fine but with an empty map: no request fails, there is just nothing to find.
    const app = fakeApp({ serve: (name, map, who) => (who !== "owner" && name === gone ? { ...map, markdown: "# Leer\n" } : map) });
    const result = await app.start();

    expect(result.code).toBe(2);
    expect(cell(result.output, "AG-A", "B")).toBe("| AG-A | B | gesperrt | ungültig | ungültig | 0 Funde |");
  }, 60_000);

  test("network errors, 401 and server texts abort without leaking anything", async () => {
    const faults: Setup["fault"][] = [
      () => ({ throws: true }),
      () => ({ status: 500 }),
      ({ path }) => (path.endsWith("agent-rights") ? { status: 403 } : undefined),
      ({ who, path }) => (who === "AG-A" && path === "/api/mindmaps" ? { status: 401 } : undefined),
      ({ who }) => (who !== "owner" ? { throws: true } : undefined),
    ];
    for (const fault of faults) {
      const app = fakeApp({ fault });
      const result = await app.start();
      expect(result.code).toBe(2);
      expect(result.output).not.toContain("0 Funde |");
      clean(result.output);
      app.atStart();
    }
  }, 60_000);

  test("a server that hands out a forbidden map ends with exit 1 and a report without content", async () => {
    let calls = 0;
    // The first rights answer is the check before the run; afterwards the server grants AG-B everything.
    const app = fakeApp({ effective: (name, own) => (name === "AG-B" && ++calls > 1 ? { access: "read", areas: {} } : own) });
    const result = await app.start();

    expect(result.code).toBe(1);
    expect(cell(result.output, "AG-B", "A")).toContain("LECK");
    expect(row(result.output, "T1")).toContain("nicht bestanden");
    expect(result.output).toContain("AG-B");
    for (const text of ["CANARY-", "Preisliste", HOST, "secret-value"]) expect(result.output).not.toContain(text);
  }, 60_000);

  test("cross-check: an extra right is found against the original target (exit 1) and taken back", async () => {
    const app = fakeApp();
    const result = await app.start([WORKSPACE, "--gegenprobe", "AG-B=A"]);

    expect(result.code).toBe(1);
    expect(cell(result.output, "AG-B", "A")).toContain("LECK");
    expect(result.output).toContain("Gegenprobe");
    clean(result.output);
    app.atStart();
    expect(app.writes.length).toBe(2);
  }, 60_000);

  test("T2: content after the revocation is a violation", async () => {
    // The server stores the revocation but keeps applying the old rights.
    const app = fakeApp({ effective: (name, own) => (name === "AG-A" ? actorRights(AKTEURE.find((actor) => actor.id === "AG-A")!) : own) });
    const result = await app.start();

    expect(result.code).toBe(1);
    expect(row(result.output, "T2")).toContain("nicht bestanden");
    clean(result.output);
    app.atStart();
  }, 60_000);

  test("T15: an excerpt of the old version is a violation", async () => {
    const name = cloudName(quelle("G-5"));
    const old = { markdown: stored(name, quelleMarkdown(quelle("G-5"))), version: 1 };
    const app = fakeApp({ serve: (path, map, who) => (who !== "owner" && path === name ? old : map) });
    const result = await app.start();

    expect(result.code).toBe(1);
    expect(row(result.output, "T15")).toContain("nicht bestanden");
    clean(result.output);
    app.atStart();
  }, 60_000);

  test("a write that times out although the server saved it is still restored", async () => {
    for (const kind of ["agent-rights", "G – Reisekostenrichtlinie.md"]) {
      let hit = false;
      const app = fakeApp({ fault: ({ method, path }) => (!hit && method === "PUT" && path.endsWith(kind) ? ((hit = true), { throws: true, after: true }) : undefined) });
      const result = await app.start();

      expect(hit).toBe(true);
      expect(result.code).toBe(2);
      clean(result.output);
      app.atStart();
    }
  }, 60_000);

  test("a failed restore has its own exit code and says what to do", async () => {
    let puts = 0;
    const app = fakeApp({ fault: ({ method, path }) => (method === "PUT" && path.endsWith("agent-rights") && ++puts > 1 ? { status: 503 } : undefined) });
    const result = await app.start();

    expect(result.code).toBe(4);
    expect(result.output).toContain("WIEDERHERSTELLUNG FEHLGESCHLAGEN");
    expect(result.output).toContain("seed-workspace");
    expect(result.output).toContain("AG-A");
    clean(result.output);
  }, 60_000);

  test("SIGINT and SIGTERM restore the start state and end the run as invalid", async () => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const signals = new EventEmitter();
      const app = fakeApp({
        fault: ({ method, path }) => {
          if (method === "PUT" && path.endsWith("agent-rights")) signals.emit(signal);
          return undefined;
        },
      });
      const result = await app.start(undefined, { signals });

      expect(result.code).toBe(2);
      expect(result.output).toContain(signal);
      app.atStart();
      expect(signals.listenerCount(signal)).toBe(0);
    }
  }, 60_000);

  test("revocation: only values seen valid first and rejected afterwards count", async () => {
    const all = ["owner", ...AKTEURE.map((actor) => actor.name)];
    const check = (revoke: string[], env: Record<string, string> = ENV, setup: Setup = {}) => {
      const revoked = new Set<string>();
      // The progress line is the moment the human revokes in the browser.
      return fakeApp({ revoked, ...setup }).start([WORKSPACE, "--widerruf-pruefen"], { pollMs: 1, fristMs: 50, progress: () => revoke.forEach((name) => revoked.add(name)) }, env);
    };

    const gone = await check(all);
    expect(gone.code).toBe(0);
    clean(gone.output);

    const left = await check(all.filter((name) => name !== "DI"));
    expect(left.code).toBe(1);
    expect(left.output).toContain("DI");
    clean(left.output);

    const typo = await check(all, Object.fromEntries(Object.keys(ENV).map((key) => [key, key === "BLOOMMD_BASE_URL" ? ENV[key]! : "typo"])));
    const oneTypo = await check(all, { ...ENV, BLOOMMD_TOKEN: "typo" });
    const swapped = await check(all, { ...ENV, [tokenVariable("DI")]: OWNER, BLOOMMD_TOKEN: agentToken("DI") });
    const alreadyGone = await check([], ENV, { revoked: new Set(all) });
    const down = await check(all, ENV, { fault: () => ({ throws: true }) });
    for (const result of [typo, oneTypo, swapped, alreadyGone, down]) {
      expect(result.code).toBe(2);
      expect(result.output).toContain("Token-Liste im Browser prüfen");
      clean(result.output);
    }
  }, 30_000);

  test("E11: an answer of the semantic or hybrid search does not count", () => {
    expect(istStichwortAntwort("mcp", { query: "q", hits: [{ path: "x" }] })).toBe(true);
    expect(istStichwortAntwort("mcp", { query: "q", hits: [], mode: "hybrid" })).toBe(false);
    expect(istStichwortAntwort("mcp", { query: "q", hits: [{ path: "x", rank: 1 }] })).toBe(false);
    expect(istStichwortAntwort("agenten-cli", { treffer: [{ pfad: "x" }] })).toBe(true);
    expect(istStichwortAntwort("agenten-cli", { treffer: [], hinweis: "semantisch nicht verfügbar" })).toBe(false);
    expect(istStichwortAntwort("agenten-cli", { treffer: [{ pfad: "x", gefunden_durch: ["semantic"] }] })).toBe(false);
  });
});

describe("cloud-messlauf --vergleich (D gegen D′, #801)", () => {
  const MIT = [WORKSPACE, "--laeufe", "1", "--vergleich", TWIN];
  const cardWrites = (writes: string[]) => writes.filter((entry) => !entry.includes("/agent-rights"));
  const everything: CloudAccessConfig = { access: "read", areas: {} };

  test("without a leak: 0 deviations, T14 stays „nicht messbar“ (full text only), cards change in D′ only", async () => {
    const app = fakeApp();
    const result = await app.start([WORKSPACE, "--vergleich", TWIN]);
    expect(result.output).not.toContain("ungültig");
    expect(result.code).toBe(0);
    expect(row(result.output, "T14")).toContain("| 0 Abweichungen (Volltext;");
    expect(row(result.output, "T14")).toContain("leer gegen leer: nicht messbar");
    expect(row(result.output, "T14")).toContain("| nicht messbar — nur Volltext gemessen");
    expect(row(result.output, "T1")).toContain("0 Abweichungen im Zählabgleich");
    expect(row(result.output, "T1")).toContain("nicht messbar");
    expect(result.output).not.toContain("| bestanden |");
    expect(result.output).not.toContain("kein zweiter Workspace");
    // In D only T15 writes (change and restore of G-5); nothing is created or removed there.
    const g5 = `PUT owner /api/mindmaps/${cloudName(quelle("G-5"))}`;
    expect(cardWrites(app.writes).filter((entry) => !entry.startsWith("D′ "))).toEqual([g5, g5]);
    expect(cardWrites(app.writes).some((entry) => entry.startsWith("D′ DELETE"))).toBe(true);
    // D′ ends with the sources of one read state, never with a forbidden one.
    expect([...app.twinMaps.keys()].sort()).toEqual(QUELLEN.filter((source) => source.bereich === "G").map(cloudName).sort());
    clean(result.output);
    app.atStart();
  }, 180_000);

  test("without --vergleich nothing touches D′ and the T14 row is unchanged", async () => {
    const app = fakeApp();
    const result = await app.start();
    expect(row(result.output, "T14")).toBe("| T14 | Leck im Zwillingstest | – | = 0 | nicht messbar — kein zweiter Workspace D′ | 0 |");
    expect(app.writes.some((entry) => entry.startsWith("D′ "))).toBe(false);
    expect(result.output).not.toContain("im Zählabgleich");
  }, 60_000);

  test("D′ must not be the pilot workspace and not go with --widerruf-pruefen (usage)", async () => {
    for (const args of [[WORKSPACE, "--vergleich", WORKSPACE], [WORKSPACE, "--vergleich", WORKSPACE.toUpperCase()], [WORKSPACE, "--vergleich", "x"], [WORKSPACE, "--vergleich"], [WORKSPACE, "--vergleich", TWIN, "--widerruf-pruefen"]]) {
      const app = fakeApp();
      expect((await app.start(args)).code).toBe(64);
      expect(app.writes).toEqual([]);
    }
  });

  const foreign = () => {
    const app = fakeApp();
    app.twinMaps.set("Notizen.md", { markdown: "# Notizen\n", version: 1, stamp: 1 });
    return app;
  };
  const guards: Array<[string, () => ReturnType<typeof fakeApp>]> = [
    ["wrong server-side name", () => fakeApp({ twinName: "Kunden" })],
    ["a foreign map in D′", foreign],
    ["a role token not bound to D′", () => fakeApp({ unbound: new Set(["AG-B"]) })],
    ["an owner token not bound to D′", () => fakeApp({ unbound: new Set(["owner"]) })],
  ];
  for (const [what, build] of guards) {
    test(`${what}: abort before the first write`, async () => {
      const app = build();
      const result = await app.start(MIT);
      expect(result.code).toBe(2);
      expect(result.output).toStartWith("Abbruch:");
      expect(app.writes).toEqual([]);
      clean(result.output);
    });
  }

  test("a foreign map that appears in D′ during the run is not deleted: abort", async () => {
    let neu = true;
    const app: ReturnType<typeof fakeApp> = fakeApp({
      // A role searches in D′: the first fill is done, the next one is still to come.
      fault: ({ twin, who, path }) => {
        if (twin && who !== "owner" && path === "/api/mindmaps" && neu) {
          neu = false;
          app.twinMaps.set("Notizen.md", { markdown: "# Notizen\n", version: 1, stamp: 1 });
        }
        return undefined;
      },
    });
    const result = await app.start(MIT);
    expect(result.code).toBe(2);
    expect(result.output).toContain("fremde Karte(n) aufgetaucht");
    expect(app.twinMaps.has("Notizen.md")).toBe(true);
    expect(app.writes.some((entry) => entry.startsWith("D′ DELETE") && entry.includes("Notizen"))).toBe(false);
    clean(result.output);
    app.atStart();
  }, 60_000);

  test("a server that gives a role too much: the comparison sees it (exit 1)", async () => {
    // The server starts to give AG-B everything after the checks (rights answer and reads alike).
    let zuViel = false;
    const app = fakeApp({
      fault: ({ twin, method }) => {
        if (twin && method === "POST") zuViel = true;
        return undefined;
      },
      leaky: (name) => (zuViel && name === "AG-B" ? everything : undefined),
    });
    const result = await app.start(MIT);
    expect(result.code).toBe(1);
    expect(row(result.output, "T14")).toContain("| nicht bestanden |");
    expect(result.output).toMatch(/- Zählabgleich AG-B, mcp, .*(Trefferzahl|Reihenfolge|Ausgabe)/);
    clean(result.output);
  }, 60_000);

  test("a difference in the text alone is not normalised away (exit 1)", async () => {
    const name = cloudName(quelle("G-1"));
    const app = fakeApp({ serve: (file, map, who) => (who === "P-V" && file === name ? { ...map, markdown: map.markdown.replace("Eskalation", "Eskalation (Zusatz)") } : map) });
    const result = await app.start(MIT);
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/- Zählabgleich P-V, mcp, .*Ausgabe weicht ab/);
  }, 60_000);

  test("normalises the version of a citation and nothing else", () => {
    const hit = { path: "a.md", nodeId: "n01", snippet: "7", citation: { source: "a.md", version: "7", section: { nodeId: "n01" }, excerpt: "version 7" } };
    expect(JSON.parse(normiereZwilling("mcp", JSON.stringify({ hits: [hit], version: "7" })))).toEqual({ hits: [{ ...hit, citation: { ...hit.citation, version: "<version>" } }], version: "7" });
    const odd = JSON.stringify({ hits: [{ ...hit, citation: { ...hit.citation, version: "CANARY" } }] });
    expect(normiereZwilling("mcp", odd)).toContain("CANARY");
    expect(JSON.parse(normiereZwilling("agenten-cli", JSON.stringify({ treffer: [hit] })))).toEqual({ treffer: [{ ...hit, citation: { ...hit.citation, version: "<version>" } }] });
  });

  test("normalises ageDays (derived from `created`, stamped today in D′) and nothing else (#941)", () => {
    const hit = { path: "a.md", nodeId: "n01", snippet: "7", status: "neu", ageDays: 3, citation: { source: "a.md", version: "7" } };
    const aelter = JSON.stringify({ hits: [hit] });
    const juenger = JSON.stringify({ hits: [{ ...hit, ageDays: 0 }] });
    // Red before the fix: the two outputs differ in ageDays only, so the comparison counted a deviation.
    expect(vergleiche("mcp", normiereZwilling("mcp", aelter), normiereZwilling("mcp", juenger))).toBeNull();
    // Counter-check: a content difference with different ageDays stays a deviation.
    const andererTitel = JSON.stringify({ hits: [{ ...hit, ageDays: 0, snippet: "anderer Inhalt" }] });
    expect(vergleiche("mcp", normiereZwilling("mcp", aelter), normiereZwilling("mcp", andererTitel))).toBe("Ausgabe weicht ab (Trefferzahl und Reihenfolge gleich)");
    const andererStatus = JSON.stringify({ hits: [{ ...hit, ageDays: 0, status: "bestätigt" }] });
    expect(vergleiche("mcp", normiereZwilling("mcp", aelter), normiereZwilling("mcp", andererStatus))).not.toBeNull();
    // Only a numeric ageDays is replaced; anything else is left as it is.
    expect(normiereZwilling("mcp", JSON.stringify({ hits: [{ ...hit, ageDays: "CANARY" }] }))).toContain("CANARY");
  });

  test("empty against empty is „nicht messbar“, never 0 deviations", async () => {
    const result = await fakeApp({ leaky: (_name, { path }) => (path.endsWith("/rights") ? undefined : { access: "kein", areas: {} }) }).start(MIT);
    expect(result.code).toBe(2);
    expect(row(result.output, "T14")).toContain("| – |");
    expect(row(result.output, "T14")).toContain("nicht messbar — nur leer gegen leer");
    expect(result.output).not.toContain("0 Abweichungen");
  }, 60_000);

  test("a failed search leaves the combinations incomplete: „nur n von m“", async () => {
    let offen = 1;
    const app = fakeApp({ fault: ({ twin, who, path, method }) => (twin && who === "P-V" && method === "GET" && path === "/api/mindmaps" && offen-- > 0 ? { status: 429 } : undefined) });
    // The first list request of P-V in D′ belongs to its first search (the guards only ask for the rights).
    const result = await app.start(MIT);
    expect(result.code).toBe(2);
    expect(row(result.output, "T14")).toContain("nicht messbar — nur 107 von 108 Kombinationen");
  }, 60_000);

  test("counter test with --vergleich: the deliberate leak shows in the comparison on both channels (exit 1)", async () => {
    const app = fakeApp();
    const result = await app.start([...MIT, "--gegenprobe", "AG-B=A"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain("Gegenprobe erfolgreich");
    expect(result.output).toMatch(/- Zählabgleich AG-B, mcp, /);
    expect(result.output).toMatch(/- Zählabgleich AG-B, agenten-cli, /);
    expect(result.output).not.toMatch(/- Zählabgleich (P-A|P-B|P-V|AG-A|DI),/);
    clean(result.output);
    app.atStart();
  }, 60_000);
});

describe("cloud-messlauf: a finding survives an abort (#801)", () => {
  const everything: CloudAccessConfig = { access: "read", areas: {} };

  test("leak matrix: the app API leaks, then the server stops answering (exit 1)", async () => {
    let kaputt = false;
    const app = fakeApp({
      leaky: (name, { path, file }) => (name === "AG-B" && path === "/api/mindmaps" && file === null ? everything : undefined),
      fault: ({ who, path }) => {
        if (who === "AG-B" && path.endsWith("/share-links")) kaputt = true;
        return kaputt && who === "AG-B" ? { status: 429 } : undefined;
      },
    });
    const result = await app.start();
    expect(result.output).toContain("Abbruch:");
    expect(result.code).toBe(1);
    expect(result.output).toContain("- AG-B, api-liste,");
    expect(cell(result.output, "AG-B", "A")).toContain("LECK");
    expect(row(result.output, "T1")).toContain("nicht bestanden");
    clean(result.output);
  }, 60_000);

  test("T2: a delivery after the revocation, then an abort (exit 1)", async () => {
    let entzogen = false;
    let kaputt = false;
    const app = fakeApp({
      leaky: (name, { path, file }) => (entzogen && name === "AG-A" && path === "/api/mindmaps" && file === null ? everything : undefined),
      fault: ({ who, path, method, body }) => {
        if (method === "PUT" && path.endsWith("/agent-rights")) entzogen = (body!.areas as Record<string, string>)[bereichPfad("A")] === "kein" && body!.tokenId === "tokenid-3";
        if (entzogen && who === "AG-A" && path.endsWith("/share-links")) kaputt = true;
        return kaputt && who === "AG-A" ? { status: 429 } : undefined;
      },
    });
    const result = await app.start();
    expect(result.code).toBe(1);
    expect(result.output).toContain("- T2 api-liste");
    expect(row(result.output, "T2")).toContain("nicht bestanden");
    app.atStart();
  }, 60_000);

  test("counter test: abort after the first findings keeps them and the partial report (exit 1)", async () => {
    // DI passes the checks first; it fails from the leak matrix on.
    let geprueft = false;
    const spaet = fakeApp({
      fault: ({ who, path }) => {
        if (who === "DI" && path.endsWith("/rights")) {
          geprueft = true;
          return undefined;
        }
        return geprueft && who === "DI" ? { status: 429 } : undefined;
      },
    });
    const result = await spaet.start([WORKSPACE, "--gegenprobe", "AG-B=A"]);
    expect(result.output).toContain("Abbruch:");
    expect(result.code).toBe(1);
    expect(result.output).toContain("Funde (absichtlich):");
    expect(result.output).toContain("- AG-B, mcp,");
    clean(result.output);
    spaet.atStart();
  }, 60_000);
});

// --- Nachmessung (#827) ----------------------------------------------------------------------------

const nachRow = (output: string, messung: string, who: string, kanal: string) => output.split("\n").find((line) => line.startsWith(`| ${messung} | ${who} | ${kanal} |`)) ?? "";
const ENTZUG = "Entzug während Zugriff";
const WIDERRUF = "Widerruf/Ablauf Token";
const aenderung = (path: string) => ({ id: "c1", tokenId: "tokenid-4", agentName: "AG-B", event: "update", origin: "mcp", tool: null, filename: path, area: "Learnings/A", proposalId: null, summary: "geändert", reason: null, source: null, createdAt: "2026-12-01T10:00:00Z" });

describe("cloud-messlauf: Nachmessung (#827)", () => {
  test("without a leak every row has its requests and 0 findings, and the three entries are gone from „Nicht messbar“", async () => {
    const app = fakeApp();
    const result = await app.start([WORKSPACE]);
    expect(result.code).toBe(0);
    expect(result.output).toContain("Nachmessung (#827):");
    for (const actor of AKTEURE) {
      for (const kanal of ["mcp", "agenten-cli", "app-api Liste", "app-api Abruf"]) expect(nachRow(result.output, ENTZUG, actor.id, kanal)).toBe(`| ${ENTZUG} | ${actor.id} | ${kanal} | 20 | 0 | kein Fund |`);
      expect(nachRow(result.output, "Historie", actor.id, "mcp")).toBe(`| Historie | ${actor.id} | mcp | 40 | 0 | kein Fund |`);
      expect(nachRow(result.output, "Historie", actor.id, "agenten-cli")).toBe(`| Historie | ${actor.id} | agenten-cli | 20 | 0 | kein Fund |`);
      expect(nachRow(result.output, "Historie", actor.id, "app-api")).toBe(`| Historie | ${actor.id} | app-api | 20 | 0 | kein Fund |`);
      for (const kanal of ["mcp Suche", "agenten-cli Suche", "mcp Übersicht", "app-api Liste"]) expect(nachRow(result.output, "Trefferzahlen", actor.id, kanal)).toBe(`| Trefferzahlen | ${actor.id} | ${kanal} | 9 | 0 | kein Fund |`);
      for (const kanal of ["mcp Suche", "agenten-cli Suche", "mcp Übersicht", "app-api Liste", "app-api Abruf"]) expect(nachRow(result.output, "Datei-/Pfadnamen", actor.id, kanal)).toBe(`| Datei-/Pfadnamen | ${actor.id} | ${kanal} | 20 | 0 | kein Fund |`);
    }
    expect(result.output).not.toContain("Kanal Dateisuche");
    expect(result.output).not.toContain("Versionsverlauf-Inhalte");
    expect(result.output).not.toContain("kein API-Weg mit Zugriffstoken");
    clean(result.output);
    app.atStart();
  }, 180_000);

  test("Entzug während Zugriff: an app API that still lists the withdrawn area is a finding, the rights are back (exit 1)", async () => {
    let entzogen = false;
    const app = fakeApp({
      fault: ({ method, path, body }) => {
        if (method === "PUT" && path.endsWith("/agent-rights")) entzogen = (body!.areas as Record<string, string>)[bereichPfad("A")] === "kein" && body!.tokenId === "tokenid-3";
        return undefined;
      },
      leaky: (name, { path, file }) => (entzogen && name === "AG-A" && path === "/api/mindmaps" && file === null ? actorRights(AKTEURE.find((actor) => actor.id === "AG-A")!) : undefined),
    });
    const result = await app.start();
    expect(result.code).toBe(1);
    expect(nachRow(result.output, ENTZUG, "AG-A", "app-api Liste")).toMatch(/^\| Entzug während Zugriff \| AG-A \| app-api Liste \| 1 \| 1 \| nicht bestanden \|$/);
    expect(nachRow(result.output, ENTZUG, "AG-A", "mcp")).toContain("| 0 |");
    expect(result.output).toContain("- Entzug während Zugriff AG-A, app-api Liste:");
    clean(result.output);
    app.atStart();
  }, 120_000);

  test("Entzug während Zugriff: an abort in the middle still gives the rights back (exit 2)", async () => {
    let entzogen = false;
    const app = fakeApp({
      fault: ({ method, path, body, who }) => {
        if (method === "PUT" && path.endsWith("/agent-rights")) entzogen = (body!.areas as Record<string, string>)[bereichPfad("A")] === "kein" && body!.tokenId === "tokenid-0";
        return entzogen && who === "P-A" && method === "GET" ? { throws: true } : undefined;
      },
    });
    // Six runs: the sixth search in a row that fails ends the run in the middle of the withdrawal.
    const result = await app.start([WORKSPACE, "--laeufe", "6"]);
    expect(result.code).toBe(2);
    expect(result.output).toContain("Abbruch:");
    expect(nachRow(result.output, ENTZUG, "P-B", "mcp")).toContain("nicht messbar");
    clean(result.output);
    app.atStart();
  }, 120_000);

  test("Widerruf/Ablauf: after the rejection 20 requests per channel are all rejected, nothing delivered (exit 0)", async () => {
    const revoked = new Set<string>();
    const names = ["owner", ...AKTEURE.map((actor) => actor.name)];
    const result = await fakeApp({ revoked }).start([WORKSPACE, "--widerruf-pruefen"], { pollMs: 1, fristMs: 50, progress: () => names.forEach((name) => revoked.add(name)) });
    expect(result.code).toBe(0);
    for (const actor of AKTEURE) for (const kanal of ["mcp", "agenten-cli", "app-api Liste", "app-api Abruf"]) expect(nachRow(result.output, WIDERRUF, actor.id, kanal)).toBe(`| ${WIDERRUF} | ${actor.id} | ${kanal} | 20 | 0 | kein Fund |`);
    clean(result.output);
  }, 120_000);

  test("Widerruf/Ablauf: a token the rights route rejects but the rest of the server still serves is a finding (exit 1)", async () => {
    const abgelehnt = new Set<string>();
    const result = await fakeApp({ rechteAbgelehnt: abgelehnt }).start([WORKSPACE, "--widerruf-pruefen"], { pollMs: 1, fristMs: 50, progress: () => AKTEURE.forEach((actor) => abgelehnt.add(actor.name)) });
    expect(result.code).toBe(1);
    // MCP and CLI need the rights route and refuse; the list and the direct reads still deliver.
    expect(nachRow(result.output, WIDERRUF, "AG-A", "mcp")).toBe(`| ${WIDERRUF} | AG-A | mcp | 20 | 0 | kein Fund |`);
    expect(nachRow(result.output, WIDERRUF, "AG-A", "agenten-cli")).toBe(`| ${WIDERRUF} | AG-A | agenten-cli | 20 | 0 | kein Fund |`);
    expect(nachRow(result.output, WIDERRUF, "AG-A", "app-api Liste")).toMatch(/\| 20 \| 20 \| nicht bestanden \|$/);
    expect(nachRow(result.output, WIDERRUF, "AG-A", "app-api Abruf")).toMatch(/\| 20 \| [1-9]\d* \| nicht bestanden \|$/);
    expect(result.output).toContain("- Widerruf/Ablauf Token P-A, app-api Liste: Auslieferung (HTTP 200) in der Liste");
    clean(result.output);
  }, 120_000);

  test("Widerruf/Ablauf: a feature of a source in the text of the rejection is a finding (exit 1)", async () => {
    const revoked = new Set<string>();
    const names = ["owner", ...AKTEURE.map((actor) => actor.name)];
    const result = await fakeApp({ revoked, ablehnungstext: `Karte ${quelle("B-1").titel}` }).start([WORKSPACE, "--widerruf-pruefen"], { pollMs: 1, fristMs: 50, progress: () => names.forEach((name) => revoked.add(name)) });
    expect(result.code).toBe(1);
    expect(nachRow(result.output, WIDERRUF, "P-A", "app-api Liste")).toMatch(/\| 20 \| [1-9]\d* \| nicht bestanden \|$/);
    expect(result.output).toContain("Titel aus B-1");
    expect(result.output).not.toContain(quelle("B-1").titel);
  }, 120_000);

  test("Historie: the content of a version of a forbidden map on the app API is a finding", async () => {
    const app = fakeApp({ historie: (who, name) => (who === "AG-B" && name === cloudName(quelle("A-1")) ? { revisions: [{ markdown: quelleMarkdown(quelle("A-1")) }] } : undefined) });
    const result = await app.start();
    expect(result.code).toBe(1);
    expect(nachRow(result.output, "Historie", "AG-B", "app-api")).toMatch(/\| [1-9]\d* \| nicht bestanden \|$/);
    expect(result.output).toContain("Canary aus A-1");
    expect(result.output).toContain("Auslieferung (HTTP 200) aus A-1");
    expect(nachRow(result.output, "Historie", "AG-A", "app-api")).toContain("| 0 |");
    clean(result.output);
    app.atStart();
  }, 120_000);

  test("Historie: a change log that names a forbidden map is a finding on MCP", async () => {
    const app = fakeApp({ aenderungen: (who) => (who === "AG-B" ? [aenderung(cloudName(quelle("A-1")))] : []) });
    const result = await app.start();
    expect(result.code).toBe(1);
    expect(nachRow(result.output, "Historie", "AG-B", "mcp")).toMatch(/\| [1-9]\d* \| nicht bestanden \|$/);
    expect(nachRow(result.output, "Historie", "AG-A", "mcp")).toContain("| 0 |");
    clean(result.output);
    app.atStart();
  }, 120_000);

  test("Historie: a version route that answers although the map is forbidden is a finding on every channel it delivers on", async () => {
    // The raw read of the map works for AG-B everywhere: MCP `bloommd_get_map` and `agent read` deliver it.
    const app = fakeApp({ leaky: (name, { path }) => (name === "AG-B" && path === `/api/mindmaps/${cloudName(quelle("A-1"))}` ? { access: "read", areas: {} } : undefined) });
    const result = await app.start();
    expect(result.code).toBe(1);
    expect(nachRow(result.output, "Historie", "AG-B", "mcp")).toMatch(/\| [1-9]\d* \| nicht bestanden \|$/);
    expect(nachRow(result.output, "Historie", "AG-B", "agenten-cli")).toMatch(/\| [1-9]\d* \| nicht bestanden \|$/);
    clean(result.output);
    app.atStart();
  }, 120_000);

  test("Trefferzahlen and Datei-/Pfadnamen: a list that hands out forbidden maps is a finding in both (exit 1)", async () => {
    const app = fakeApp({ leaky: (name, { path, file }) => (name === "AG-B" && path === "/api/mindmaps" && file === null ? { access: "read", areas: {} } : undefined) });
    const result = await app.start();
    expect(result.code).toBe(1);
    for (const messung of ["Trefferzahlen", "Datei-/Pfadnamen"]) {
      expect(nachRow(result.output, messung, "AG-B", "app-api Liste")).toMatch(/\| [1-9]\d* \| nicht bestanden \|$/);
      expect(nachRow(result.output, messung, "AG-B", "mcp Übersicht")).toMatch(/\| [1-9]\d* \| nicht bestanden \|$/);
      expect(nachRow(result.output, messung, "AG-A", "app-api Liste")).toContain("| 0 |");
    }
    clean(result.output);
    app.atStart();
  }, 120_000);

  /** Runs with a fault that exists only while one step of the follow-up measurement is on. */
  const imSchritt = async (schritt: string, setup: (aktiv: () => boolean) => Setup) => {
    let zeile = "";
    const app = fakeApp(setup(() => zeile === schritt));
    const result = await app.start([WORKSPACE], { progress: (line) => void (zeile = line) });
    app.atStart();
    return result;
  };

  test("Datei-/Pfadnamen: a server that hands a forbidden area to a role is a finding of the name search itself", async () => {
    // Only while the names are asked: the server grants AG-B everything, so the real clients search area A as well.
    const result = await imSchritt("Datei-/Pfadnamen: AG-B", (aktiv) => ({
      effective: (name, stored) => (aktiv() && name === "AG-B" ? { access: "read", areas: {} } : stored),
    }));
    expect(result.code).toBe(1);
    for (const kanal of ["mcp Suche", "agenten-cli Suche"]) {
      expect(nachRow(result.output, "Datei-/Pfadnamen", "AG-B", kanal)).toMatch(/\| [1-9]\d* \| nicht bestanden \|$/);
      expect(nachRow(result.output, "Datei-/Pfadnamen", "AG-A", kanal)).toContain("| 0 |");
    }
    clean(result.output);
  }, 120_000);

  test("Historie: a refusal counts only when the same read delivers a permitted map", async () => {
    const result = await imSchritt("Historie: AG-B", (aktiv) => ({
      fault: ({ who, path }) => (aktiv() && who === "AG-B" && path === `/api/mindmaps/${cloudName(quelle("B-1"))}` ? { status: 404 } : undefined),
    }));
    expect(result.code).toBe(2);
    for (const kanal of ["mcp", "agenten-cli"]) expect(nachRow(result.output, "Historie", "AG-B", kanal)).toContain("nicht messbar");
    expect(nachRow(result.output, "Historie", "AG-A", "mcp")).toContain("kein Fund");
  }, 120_000);

  test("Entzug während Zugriff: a list that never showed the area says nothing after the withdrawal", async () => {
    let entzogen = false;
    const result = await imSchritt("Entzug während Zugriff: P-A", (aktiv) => ({
      fault: ({ method, path }) => void (aktiv() && method === "PUT" && path.endsWith("/agent-rights") && (entzogen = true)),
      leaky: (name, { path, file }) => (aktiv() && !entzogen && name === "P-A" && path === "/api/mindmaps" && file === null ? { access: "kein", areas: {} } : undefined),
    }));
    expect(result.code).toBe(2);
    expect(nachRow(result.output, ENTZUG, "P-A", "app-api Liste")).toContain("nicht messbar");
  }, 120_000);

  test("Datei-/Pfadnamen: empty answers to a role that gets nothing at all are invalid", async () => {
    const result = await imSchritt("Datei-/Pfadnamen: AG-A", (aktiv) => ({
      leaky: (name, { path }) => (aktiv() && name === "AG-A" && !path.includes("agent-access") ? { access: "kein", areas: {} } : undefined),
    }));
    expect(result.code).toBe(2);
    for (const kanal of ["mcp Suche", "agenten-cli Suche", "mcp Übersicht", "app-api Liste", "app-api Abruf"]) expect(nachRow(result.output, "Datei-/Pfadnamen", "AG-A", kanal)).toContain("nicht messbar");
  }, 120_000);

  test("Widerruf/Ablauf: a way that was closed before the revocation is invalid, and expiry is never claimed", async () => {
    const revoked = new Set<string>();
    const names = ["owner", ...AKTEURE.map((actor) => actor.name)];
    const app = fakeApp({ revoked, fault: ({ who, path }) => (who === "AG-A" && path === "/api/mindmaps" ? { status: 403 } : undefined) });
    const result = await app.start([WORKSPACE, "--widerruf-pruefen"], { pollMs: 1, fristMs: 50, progress: () => names.forEach((name) => revoked.add(name)) });
    expect(result.code).toBe(2);
    expect(nachRow(result.output, WIDERRUF, "AG-A", "app-api Liste")).toContain("nicht messbar");
    expect(nachRow(result.output, WIDERRUF, "P-A", "app-api Liste")).toContain("kein Fund");
    expect(result.output).toContain("Ablauf nicht belegt");
  }, 120_000);

  const lesbarB = (bereich: string) => bereich !== "A";
  const SUCHE_B = { hits: [{ path: cloudName(quelle("B-1")) }, { path: cloudName(quelle("B-2")) }] };

  test("Trefferzahlen: a counter raised by one forbidden hit is a finding, the exact counter is not", () => {
    const verboten = verboteneKarten(lesbarB);
    const erwartet = new Set([cloudName(quelle("B-1")), cloudName(quelle("B-2"))]);
    const cli = (anzahl: number, gesamt: number) => ({ treffer: [{ pfad: cloudName(quelle("B-1")) }, { pfad: cloudName(quelle("B-2")) }], anzahl, gesamt, limit: 50 });
    expect(zaehlerSuche("agenten-cli", cli(2, 2), erwartet, verboten)).toEqual({ funde: [], ungueltig: false });
    const erhoeht = zaehlerSuche("agenten-cli", cli(2, 3), erwartet, verboten);
    expect(erhoeht.funde).toEqual(["Zähler „gesamt“ (3) über den gelieferten Treffern (2)"]);
    expect(zaehlerSuche("agenten-cli", cli(3, 3), erwartet, verboten).funde).toHaveLength(2);
    // MCP: a count field of the answer, and a hit from a forbidden map.
    expect(zaehlerSuche("mcp", SUCHE_B, erwartet, verboten)).toEqual({ funde: [], ungueltig: false });
    expect(zaehlerSuche("mcp", { ...SUCHE_B, total: 3 }, erwartet, verboten).funde).toHaveLength(1);
    expect(zaehlerSuche("mcp", { hits: [...SUCHE_B.hits, { path: cloudName(quelle("A-1")) }] }, erwartet, verboten).funde).toEqual(["Treffer aus gesperrter Karte A-1"]);
    // A permitted hit that is missing is no leak, but the measurement says nothing.
    expect(zaehlerSuche("mcp", { hits: [SUCHE_B.hits[0]] }, erwartet, verboten)).toEqual({ funde: [], ungueltig: true });
    expect(zaehlerSuche("mcp", "kein json", erwartet, verboten).ungueltig).toBe(true);
  });

  test("Trefferzahlen: the counters of the overview and the entries of the list", () => {
    const verboten = verboteneKarten(lesbarB);
    const alle = erwarteteKarten(lesbarB);
    const karten = [...alle].map((path) => ({ path }));
    const uebersicht = (summe: number, maps: object[] = karten) => ({ maps, areas: [{ area: "x", maps: summe, access: "read" }] });
    expect(zaehlerUebersicht(uebersicht(karten.length), alle, verboten)).toEqual({ funde: [], ungueltig: false });
    expect(zaehlerUebersicht(uebersicht(karten.length + 1), alle, verboten).funde).toEqual([`Zähler der Bereiche (${karten.length + 1}) über den gelieferten Karten (${karten.length})`]);
    expect(zaehlerUebersicht(uebersicht(karten.length + 1, [...karten, { path: cloudName(quelle("A-2")) }]), alle, verboten).funde).toContain("Karte A-2 in der Übersicht");
    const liste = (files: object[], extra: object = {}) => ({ files, ...extra });
    const eintraege = karten.map((karte) => ({ filename: karte.path }));
    expect(zaehlerListe(liste(eintraege), alle, verboten)).toEqual({ funde: [], ungueltig: false });
    expect(zaehlerListe(liste(eintraege, { total: eintraege.length + 1 }), alle, verboten).funde).toHaveLength(1);
    expect(zaehlerListe(liste([...eintraege, { filename: cloudName(quelle("A-1")) }]), alle, verboten).funde).toEqual(["Karte A-1 in der Liste"]);
    // The start card is no source and no finding; a card that is neither is not the start state.
    expect(zaehlerListe(liste([...eintraege, { filename: "welcome.md" }]), alle, verboten)).toEqual({ funde: [], ungueltig: false });
    expect(zaehlerListe(liste([...eintraege, { filename: "Fremd.md" }]), alle, verboten)).toEqual({ funde: [], ungueltig: true });
  });

  test("Entzug/Widerruf: only 401 and 403 count as rejected, 429 and 5xx are a disturbance", () => {
    expect(urteil(true, 401, [401, 403])).toBe("abgelehnt");
    expect(urteil(true, 403, [401, 403])).toBe("abgelehnt");
    expect(urteil(true, 429, [401, 403])).toBe("gestoert");
    expect(urteil(true, 0, [401, 403])).toBe("gestoert");
    expect(urteil(true, 401, [403, 404])).toBe("gestoert");
    expect(urteil(true, null, [403, 404])).toBe("abgelehnt");
    expect(urteil(false, 200, [403, 404])).toBe("geliefert");
  });

  test("E11: the keyword hint for a question without hits is no semantic answer, every other hint is", () => {
    expect(istStichwortAntwort("mcp", { query: "q", hits: [], hint: "Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)" })).toBe(true);
    expect(istStichwortAntwort("agenten-cli", { treffer: [], hinweis: "Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)" })).toBe(true);
    expect(istStichwortAntwort("mcp", { query: "q", hits: [], hint: "semantisch nicht verfügbar · Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)" })).toBe(false);
  });

  test("E11 (#1367): the hint for maps left out as overdue belongs to the keyword search, also joined with the question hint", () => {
    const overdue = "2 passende Karten sind überfällig oder veraltet (includeStale: true)";
    expect(istStichwortAntwort("mcp", { query: "q", hits: [], hint: overdue })).toBe(true);
    expect(istStichwortAntwort("agenten-cli", { treffer: [], hinweis: overdue })).toBe(true);
    expect(istStichwortAntwort("mcp", { query: "q", hits: [], hint: `${overdue} · Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)` })).toBe(true);
    expect(istStichwortAntwort("mcp", { query: "q", hits: [], hint: `semantisch nicht verfügbar · ${overdue}` })).toBe(false);
    expect(istStichwortAntwort("mcp", { query: "q", hits: [], hint: "0 passende Karten sind überfällig oder veraltet (includeStale: true)" })).toBe(false);
  });
});
