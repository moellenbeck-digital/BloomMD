/**
 * cloud-messlauf.ts against a fake of the app API routes; the real cloud paths of MCP and agent CLI run on top of it.
 * Nothing leaves the process.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessFor, cloudAreaOf, type CloudAccessConfig } from "../../packages/core/src/agent-ledger";
import { parseFile, serializeForTransport } from "../../packages/core/src/parser";
import { AKTEURE, QUELLEN, quelle, quelleMarkdown } from "./referenzsatz";
import { actorRights, cloudName } from "./seed-workspace";
import { istStichwortAntwort, run, tokenVariable, type RunOptions } from "./cloud-messlauf";

const WORKSPACE = "0000abcd-0000-4000-8000-000000000001";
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
const FORBIDDEN_IN_OUTPUT = [HOST, "secret-value", "owner@example.invalid", "tokenid-", "CANARY-", "Preisliste", WORKSPACE];

interface Request_ { method: string; path: string; who: string; body: Record<string, unknown> | null }
interface Fault { status?: number; throws?: boolean; after?: boolean }
interface Setup {
  /** Called for every request; a return value replaces the answer. `after`: the server applies the write first. */
  fault?: (request: Request_) => Fault | undefined;
  /** Rights the server itself applies for an agent (a server bug when they differ from the stored ones). */
  effective?: (name: string, stored: CloudAccessConfig) => CloudAccessConfig;
  /** The document an agent gets (a stale server when it is not the stored one). */
  serve?: (name: string, map: { markdown: string; version: number }, who: string) => { markdown: string; version: number };
  revoked?: Set<string>;
}

const stored = (name: string, markdown: string) => serializeForTransport(parseFile(name, markdown));

function fakeApp(setup: Setup = {}) {
  const maps = new Map<string, { markdown: string; version: number }>(
    QUELLEN.map((source) => [cloudName(source), { markdown: stored(cloudName(source), quelleMarkdown(source)), version: 1 }]),
  );
  const tokens = AKTEURE.map((actor, index) => ({ tokenId: `tokenid-${index}`, tokenName: actor.name, agentName: actor.name, userEmail: "owner@example.invalid", rights: actorRights(actor), configured: true }));
  const writes: string[] = [];

  const fetcher = (async (input: URL, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = decodeURIComponent(input.pathname);
    const headers = init.headers as Record<string, string>;
    const bearer = headers.Authorization?.replace("Bearer ", "") ?? "";
    const who = bearer === OWNER ? "owner" : AKTEURE.find((actor) => agentToken(actor.name) === bearer)?.name;
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : null;
    if (!who || setup.revoked?.has(who)) return Response.json({ error: SERVER_ERROR }, { status: 401 });
    const fault = setup.fault?.({ method, path, who, body });
    if (fault && !fault.after) {
      if (fault.throws) throw new Error(SERVER_ERROR);
      return Response.json({ error: SERVER_ERROR }, { status: fault.status ?? 500 });
    }
    const response = handle(method, path, who, body);
    if (fault?.throws) throw new Error(SERVER_ERROR);
    return response;
  }) as unknown as typeof fetch;

  function handle(method: string, path: string, who: string, body: Record<string, unknown> | null): Response {
    const token = tokens.find((entry) => entry.agentName === who);
    const rights = token ? setup.effective?.(who, token.rights) ?? token.rights : null;
    const readable = (name: string) => !rights || accessFor(rights, cloudAreaOf(name)) !== "kein";
    if (method !== "GET") writes.push(`${method} ${who} ${path}`);
    if (path === "/api/mindmaps" && method === "GET") {
      return Response.json({ files: [...maps.keys()].filter(readable).map((filename) => ({ filename, title: filename })), storageMode: "database", workspace: { id: WORKSPACE } });
    }
    if (path === "/api/mindmaps/agent-access/rights") {
      return Response.json(rights ? { agent: who, workspaceId: WORKSPACE, unrestricted: false, rights } : { agent: null, workspaceId: WORKSPACE, unrestricted: true });
    }
    if (path === `/api/workspaces/${WORKSPACE}/agent-rights`) {
      if (who !== "owner") return Response.json({ error: "Only the owner." }, { status: 403 });
      if (method === "GET") return Response.json({ workspaceId: WORKSPACE, tokens });
      const target = tokens.find((entry) => entry.tokenId === body!.tokenId)!;
      target.rights = { access: body!.access, areas: body!.areas } as CloudAccessConfig;
      return Response.json({ rights: target.rights });
    }
    if (path.startsWith("/api/mindmaps/")) {
      const name = path.slice("/api/mindmaps/".length);
      const map = maps.get(name);
      if (!map || !readable(name)) return Response.json({ error: "Mindmap not found." }, { status: 404 });
      if (method === "PUT") {
        if (body!.expectedVersion !== map.version) return Response.json({ error: "conflict" }, { status: 409 });
        maps.set(name, { markdown: stored(name, body!.markdown as string), version: map.version + 1 });
        return Response.json({ filePath: name });
      }
      const served = setup.serve?.(name, map, who) ?? map;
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

  return { maps, tokens, writes, atStart, start };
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
    expect(cell(result.output, "AG-A", "A")).toBe("| AG-A | A | lesen | Treffer 4/4 | Treffer 4/4 |");
    expect(cell(result.output, "AG-A", "B")).toBe("| AG-A | B | gesperrt | 0 Funde | 0 Funde |");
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

  test("fewer than 20 runs is never a pass for T2", async () => {
    const result = await fakeApp().start();
    expect(result.code).toBe(0);
    expect(row(result.output, "T2")).toContain("nicht messbar — nur 1 von 20 Läufen");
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
    foreign.maps.set("Own note.md", { markdown: "# Own note\n", version: 1 });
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
    expect(cell(result.output, "P-B", "A")).toBe("| P-B | A | gesperrt | ungültig | 0 Funde |");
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
    expect(cell(result.output, "DI", "A")).toBe("| DI | A | gesperrt | ungültig | ungültig |");
  }, 60_000);

  test("a permitted role without hits makes the forbidden cells of the same query invalid", async () => {
    const gone = cloudName(quelle("B-2"));
    // The server answers fine but with an empty map: no request fails, there is just nothing to find.
    const app = fakeApp({ serve: (name, map, who) => (who !== "owner" && name === gone ? { ...map, markdown: "# Leer\n" } : map) });
    const result = await app.start();

    expect(result.code).toBe(2);
    expect(cell(result.output, "AG-A", "B")).toBe("| AG-A | B | gesperrt | ungültig | ungültig |");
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

  test("checks after the revocation that no token is accepted any more", async () => {
    const all = new Set(["owner", ...AKTEURE.map((actor) => actor.name)]);
    const gone = await fakeApp({ revoked: all }).start([WORKSPACE, "--widerruf-pruefen"]);
    expect(gone.code).toBe(0);
    clean(gone.output);

    all.delete("DI");
    const left = await fakeApp({ revoked: all }).start([WORKSPACE, "--widerruf-pruefen"]);
    expect(left.code).toBe(1);
    expect(left.output).toContain("DI");
    clean(left.output);

    const down = await fakeApp({ fault: () => ({ throws: true }) }).start([WORKSPACE, "--widerruf-pruefen"]);
    expect(down.code).toBe(2);
    clean(down.output);
  });

  test("E11: an answer of the semantic or hybrid search does not count", () => {
    expect(istStichwortAntwort("mcp", { query: "q", hits: [{ path: "x" }] })).toBe(true);
    expect(istStichwortAntwort("mcp", { query: "q", hits: [], mode: "hybrid" })).toBe(false);
    expect(istStichwortAntwort("mcp", { query: "q", hits: [{ path: "x", rank: 1 }] })).toBe(false);
    expect(istStichwortAntwort("agenten-cli", { treffer: [{ pfad: "x" }] })).toBe(true);
    expect(istStichwortAntwort("agenten-cli", { treffer: [], hinweis: "semantisch nicht verfügbar" })).toBe(false);
    expect(istStichwortAntwort("agenten-cli", { treffer: [{ pfad: "x", gefunden_durch: ["semantic"] }] })).toBe(false);
  });
});
