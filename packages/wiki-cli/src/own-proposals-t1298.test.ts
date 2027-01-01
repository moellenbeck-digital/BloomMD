/**
 * @t1298 Own open proposals through the MCP side: an agent finds, reads and links its own proposal, marked "nicht freigegeben";
 * another agent token in the same area sees nothing. The fake server answers like the real one: the list and read of a token
 * contain only that token's open proposals of new maps, `proposed: true`; the proposals of other tokens do not exist for it.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { KNOWLEDGE_TOOLS, knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService, PROPOSED_NOTICE } from "./knowledge-service";
import { CloudKnowledgeStore } from "./knowledge-store";

interface Stored { token: string; id: string; filename: string; markdown: string; status: "pending" | "approved" | "rejected" }

function fakeServer() {
  const proposals: Stored[] = [];
  // `bulk`: the server knows the bundled read of #1364 (POST read-many) and answers like the real one, proposals marked at the top level.
  const state = { bulk: false, bulkCalls: 0 };
  const released: Record<string, string> = { "Wiki – Alt.md": "# Alt <!-- bloommd:id=root -->\n\n## Altes Wissen <!-- bloommd:id=alt001 -->\nBestand\n" };
  const fetchFor = (token: string) => (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : null;
    const own = () => proposals.filter((entry) => entry.token === token && entry.status === "pending" && !(entry.filename in released));
    if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "Bot", unrestricted: false, rights: { access: "propose", areas: {} } });
    if (path === "/api/mindmaps/agent-access/proposals") {
      return Response.json({ proposals: proposals.filter((entry) => entry.token === token && entry.status === "pending").map((entry) => ({ id: entry.id, kind: "map", proposed: true, status: "pending", notice: "nicht freigegeben", filename: entry.filename, area: "Wiki", tool: "bloommd_create_map", summary: "s", reason: null, createdAt: "2026-12-28T08:00:00Z" })) });
    }
    if (path === "/api/mindmaps" && method === "GET") {
      return Response.json({ files: [...Object.keys(released).map((filename) => ({ filename })), ...own().map((entry) => ({ filename: entry.filename, proposed: true }))] });
    }
    if (path === "/api/mindmaps" && method === "POST") {
      // An agent with the right to propose: nothing is written, a proposal is stored (202).
      const id = `p${proposals.length + 1}`;
      proposals.push({ token, id, filename: String(body!.filename), markdown: String(body!.markdown), status: "pending" });
      return Response.json({ mode: "proposed", proposalId: id, filename: body!.filename, area: "Wiki" }, { status: 202 });
    }
    if (path === "/api/mindmaps/agent-access/read-many" && state.bulk) {
      state.bulkCalls++;
      const shape = (name: string) => {
        const markdown = released[name];
        const proposal = markdown === undefined ? own().find((entry) => entry.filename === name) : undefined;
        const text = markdown ?? proposal?.markdown;
        if (text === undefined) return null;
        const doc = parseFile(name, text);
        return { filePath: name, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: proposal ? { version: 0, proposed: true } : { version: 3 }, ...(proposal ? { proposed: true, proposalId: proposal.id } : {}) };
      };
      return Response.json({ documents: (body!.paths as string[]).map(shape) });
    }
    const name = path.replace("/api/mindmaps/", "");
    const markdown = released[name] ?? undefined;
    const proposal = markdown === undefined ? own().find((entry) => entry.filename === name) : undefined;
    const text = markdown ?? proposal?.markdown;
    if (text === undefined) return Response.json({ error: "Mindmap not found." }, { status: 404 });
    const doc = parseFile(name, text);
    return Response.json({ filePath: name, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: proposal ? { version: 0, proposed: true } : { version: 3 }, ...(proposal ? { proposed: true, proposalId: proposal.id } : {}) });
  }) as typeof fetch;
  return { proposals, released, fetchFor, state };
}

async function agents() {
  const server = fakeServer();
  const make = async (token: string) => new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token, workspaceId: "ws1", stateDir: await mkdtemp(join(tmpdir(), "bloommd-t1298-")), fetch: server.fetchFor(token) }), "Bot");
  return { server, a: await make("tok-A"), b: await make("tok-B") };
}

const WORD = "Quarkstrudel";
const card = `# Quelle <!-- bloommd:id=root -->\n\n## ${WORD} Abschnitt <!-- bloommd:id=q00001 -->\nInhalt zur ${WORD}-Quelle\n`;

describe("own open proposals (#1298)", () => {
  test("search finds the proposal of the same agent right away, marked; the released map has no mark", async () => {
    const { server, a } = await agents();
    server.proposals.push({ token: "tok-A", id: "p0", filename: "Wiki – Quelle.md", markdown: card, status: "pending" });
    const found = await a.search(WORD);
    expect(found.hits.length).toBeGreaterThan(0);
    expect(found.hits.every((hit) => hit.path === "Wiki – Quelle.md" && hit.proposed === true && hit.notice === PROPOSED_NOTICE)).toBe(true);
    const released = await a.search("Bestand");
    expect(released.hits[0]).toBeDefined();
    expect(released.hits[0]).not.toHaveProperty("proposed");
  });

  test("search through the bundled read (#1364) finds the proposal of the same agent, marked; another agent finds nothing", async () => {
    const { server, a, b } = await agents();
    server.state.bulk = true;
    server.proposals.push({ token: "tok-A", id: "p0", filename: "Wiki – Quelle.md", markdown: card, status: "pending" });
    const found = await a.search(WORD);
    expect(server.state.bulkCalls).toBeGreaterThan(0);
    expect(found.hits.length).toBeGreaterThan(0);
    expect(found.hits.every((hit) => hit.path === "Wiki – Quelle.md" && hit.proposed === true && hit.notice === PROPOSED_NOTICE)).toBe(true);
    expect((await a.search("Bestand")).hits[0]).not.toHaveProperty("proposed");
    expect((await b.search(WORD)).hits).toEqual([]);
  });

  test("overview lists it and get_map / get_node read it with the same mark", async () => {
    const { server, a } = await agents();
    server.proposals.push({ token: "tok-A", id: "p0", filename: "Wiki – Quelle.md", markdown: card, status: "pending" });
    const overview = await a.overview();
    expect(overview.maps.find((entry) => entry.path === "Wiki – Quelle.md")).toMatchObject({ proposed: true });
    expect(overview.maps.find((entry) => entry.path === "Wiki – Alt.md")).not.toHaveProperty("proposed");
    expect(await a.getMap("Wiki – Quelle.md")).toMatchObject({ path: "Wiki – Quelle.md", proposed: true, notice: PROPOSED_NOTICE });
    expect(await a.getNode("Wiki – Quelle.md", "q00001")).toMatchObject({ proposed: true });
    expect(await a.getMap("Wiki – Alt.md")).not.toHaveProperty("proposed");
  });

  test("a relation to the open proposal is accepted, not refused as broken", async () => {
    const { server, a } = await agents();
    server.proposals.push({ token: "tok-A", id: "p0", filename: "Wiki – Quelle.md", markdown: card, status: "pending" });
    const result = await a.createMap({ area: "Wiki", title: "Wiki-Karte", nodes: [{ title: "Aussage", relations: [{ target: "Wiki – Quelle.md#q00001" }] }] });
    expect(result).toMatchObject({ proposalId: expect.any(String) });
    expect(server.proposals.map((entry) => entry.filename)).toContain("Wiki – Wiki-Karte.md");
  });

  test("the same relation to a map that does not exist is still refused", async () => {
    const { a } = await agents();
    await expect(a.createMap({ area: "Wiki", title: "Karte", nodes: [{ title: "Aussage", relations: [{ target: "Wiki – Gibt es nicht.md#x00001" }] }] })).rejects.toThrow("does not exist");
  });

  test("bloommd_my_proposals lists only the proposals of the own token", async () => {
    const { server, a, b } = await agents();
    server.proposals.push({ token: "tok-A", id: "p0", filename: "Wiki – Quelle.md", markdown: card, status: "pending" });
    const own = await a.ownProposals();
    expect(own.proposals.map((entry) => entry.filename)).toEqual(["Wiki – Quelle.md"]);
    expect(own.proposals[0]).toMatchObject({ proposed: true, status: "pending" });
    expect((await b.ownProposals()).proposals).toEqual([]);
    expect(KNOWLEDGE_TOOLS.map((tool) => tool.name)).toContain("bloommd_my_proposals");
    const call = knowledgeServerOptions({ cloud: a }, "test").call;
    expect(JSON.stringify(await call("bloommd_my_proposals", {}))).toContain("Wiki – Quelle.md");
  });

  test("another agent in the same area finds nothing, cannot list and cannot read the proposal", async () => {
    const { server, b } = await agents();
    server.proposals.push({ token: "tok-A", id: "p0", filename: "Wiki – Quelle.md", markdown: card, status: "pending" });
    expect((await b.search(WORD)).hits).toEqual([]);
    expect((await b.overview()).maps.map((entry) => entry.path)).toEqual(["Wiki – Alt.md"]);
    await expect(b.getMap("Wiki – Quelle.md")).rejects.toThrow("not found");
  });

  test("a rejected proposal is no open proposal any more, also for its agent", async () => {
    const { server, a } = await agents();
    server.proposals.push({ token: "tok-A", id: "p0", filename: "Wiki – Quelle.md", markdown: card, status: "pending" });
    expect((await a.search(WORD)).hits.length).toBeGreaterThan(0);
    server.proposals[0]!.status = "rejected";
    expect((await a.search(WORD)).hits).toEqual([]);
    expect((await a.ownProposals()).proposals).toEqual([]);
  });

  test("a vault has no open proposals", async () => {
    const root = await mkdtemp(join(tmpdir(), "bloommd-t1298-vault-"));
    const { VaultKnowledgeStore } = await import("./knowledge-store");
    const service = new KnowledgeService(new VaultKnowledgeStore(root), "Bot");
    expect(await service.ownProposals()).toMatchObject({ proposals: [] });
  });
});
