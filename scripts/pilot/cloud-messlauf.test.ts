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
import { istStichwortAntwort, normiereZwilling, run, tokenVariable, type RunOptions } from "./cloud-messlauf";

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
    if (!who || setup.revoked?.has(who) || (twin && setup.unbound?.has(who))) return Response.json({ error: SERVER_ERROR }, { status: 401 });
    const fault = setup.fault?.({ method, path, who, body, twin });
    if (fault && !fault.after) {
      if (fault.throws) throw new Error(SERVER_ERROR);
      return Response.json({ error: SERVER_ERROR }, { status: fault.status ?? 500 });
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
    expect(normiereZwilling("agenten-cli", JSON.stringify({ treffer: [hit] }))).toBe(JSON.stringify({ treffer: [hit] }));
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
