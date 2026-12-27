import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { CloudAgentError } from "./cloud-agent";
import { KNOWLEDGE_TOOLS } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";

/** A cloud server that answers like #1297: an area without a rule is 404 AREA_UNKNOWN, an explicit kein 403 AGENT_NO_ACCESS. */
function fakeCloud(rules: Record<string, "kein" | "read" | "propose" | "write">) {
  const calls: Array<{ method: string; path: string; body: Record<string, any> | null }> = [];
  const stored: Record<string, string> = {};
  const allowedAreas = Object.entries(rules).filter(([, access]) => access !== "kein").map(([area, access]) => ({ area, access }));
  const fetcher = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : null;
    calls.push({ method, path, body });
    if (path === "/api/mindmaps" && method === "GET") return Response.json({ files: [] });
    if (path === "/api/mindmaps" && method === "POST") {
      const area = String(body!.filename).includes(" – ") ? String(body!.filename).split(" – ")[0]!.split(" › ").join("/") : "";
      if (rules[area] === undefined) return Response.json({ error: `Bereich „${area}“ existiert für dich nicht / The area "${area}" does not exist for you. Use one of allowedAreas, or ask the workspace owner for this area with bloommd_propose_area.`, code: "AREA_UNKNOWN", allowedAreas }, { status: 404 });
      if (rules[area] === "kein") return Response.json({ error: 'The agent "Bot" has no access to this area.', code: "AGENT_NO_ACCESS", allowedAreas }, { status: 403 });
      stored[String(body!.filename)] = String(body!.markdown);
      return Response.json({ filePath: body!.filename, frontmatter: {}, storage: { version: 1 }, mode: "written", changeId: "c1" }, { status: 201 });
    }
    const name = path.replace("/api/mindmaps/", "");
    if (stored[name] !== undefined) {
      const doc = parseFile(name, stored[name]!);
      return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 1 } });
    }
    if (path === "/api/mindmaps/agent-access/area-request" && method === "POST") return Response.json({ status: "requested", proposalId: "p1", area: body!.area, access: body!.access ?? "propose", message: "The workspace owner was asked." }, { status: 201 });
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  return { fetcher, calls };
}

async function cloudService(rules: Parameters<typeof fakeCloud>[0]) {
  const server = fakeCloud(rules);
  const stateDir = await mkdtemp(join(tmpdir(), "bloommd-area-"));
  return { server, service: new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: server.fetcher }), "Bot") };
}

describe("unknown area (#1297)", () => {
  test("bloommd_create_map passes the refusal on unchanged: the server's text and allowedAreas, with status and code", async () => {
    const { service } = await cloudService({ Arbeit: "propose", Privat: "kein" });
    const error = await service.createMap({ area: "Recherche", title: "Idee" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CloudAgentError);
    const refused = error as CloudAgentError;
    expect(refused.status).toBe(404);
    expect(refused.code).toBe("AREA_UNKNOWN");
    expect(refused.message).toContain("Bereich „Recherche“ existiert für dich nicht");
    expect(refused.message).toContain("bloommd_propose_area");
    expect(refused.message).toContain('allowedAreas: [{"area":"Arbeit","access":"propose"}]');
    expect(refused.details).toEqual({ allowedAreas: [{ area: "Arbeit", access: "propose" }] });
  });

  test("an explicit kein stays the 403 text, with allowedAreas", async () => {
    const { service } = await cloudService({ Arbeit: "write", Privat: "kein" });
    const refused = (await service.createMap({ area: "Privat", title: "Idee" }).catch((caught: unknown) => caught)) as CloudAgentError;
    expect(refused.status).toBe(403);
    expect(refused.code).toBe("AGENT_NO_ACCESS");
    expect(refused.message).toBe('The agent "Bot" has no access to this area. allowedAreas: [{"area":"Arbeit","access":"write"}]');
  });

  test("bloommd_propose_area sends area, reason and right (default propose) and returns the server's answer", async () => {
    const { service, server } = await cloudService({ Arbeit: "propose" });
    expect(await service.proposeArea({ area: " Recherche › Quellen ", reason: " Quellen sammeln " })).toMatchObject({ status: "requested", proposalId: "p1", area: "Recherche/Quellen", access: "propose" });
    await service.proposeArea({ area: "Recherche", reason: "r", access: "write" });
    const sent = server.calls.filter((call) => call.path.endsWith("/area-request")).map((call) => call.body);
    expect(sent).toEqual([{ area: "Recherche/Quellen", reason: "Quellen sammeln", access: "propose" }, { area: "Recherche", reason: "r", access: "write" }]);
  });

  test("bloommd_propose_area refuses missing or malformed input before anything is sent, and a vault", async () => {
    const { service, server } = await cloudService({});
    await expect(service.proposeArea({ reason: "r" })).rejects.toThrow("area is required");
    await expect(service.proposeArea({ area: "A" })).rejects.toThrow("reason is required");
    await expect(service.proposeArea({ area: "A", reason: "r", access: "kein" })).rejects.toThrow("read, propose or write");
    await expect(service.proposeArea({ area: "A ›", reason: "r" })).rejects.toThrow("unfinished");
    expect(server.calls.some((call) => call.path.endsWith("/area-request"))).toBe(false);
    const root = await mkdtemp(join(tmpdir(), "bloommd-area-vault-"));
    await writeAccessConfig(join(root, ".bloommd"), { access: "write", areas: {} });
    await expect(new KnowledgeService(new VaultKnowledgeStore(root), "Bot").proposeArea({ area: "A", reason: "r" })).rejects.toThrow("cloud workspace only");
  });

  test("the tool is listed with area and reason required and access read/propose/write", () => {
    const tool = KNOWLEDGE_TOOLS.find((entry) => entry.name === "bloommd_propose_area")!;
    const schema = tool.inputSchema as { required: string[]; properties: Record<string, { enum?: string[] }> };
    expect(schema.required).toEqual(["area", "reason"]);
    expect(schema.properties.access!.enum).toEqual(["read", "propose", "write"]);
    expect(Object.keys(schema.properties)).toContain("target");
  });
});

describe("file names of new maps (#1297)", () => {
  async function vault() {
    const root = await mkdtemp(join(tmpdir(), "bloommd-name-"));
    await mkdir(join(root, "Arbeit", "Notizen"), { recursive: true });
    await writeAccessConfig(join(root, ".bloommd"), { access: "write", areas: {} });
    return { root, service: new KnowledgeService(new VaultKnowledgeStore(root), "Bot") };
  }

  test("a title that starts with its area gets no second prefix (both spellings)", async () => {
    const { root, service } = await vault();
    const spaced = await service.createMap({ area: "Arbeit/Notizen", title: "Arbeit › Notizen – Plan" });
    expect(spaced.path).toBe("Arbeit/Notizen/Plan.md");
    expect(spaced.warnings).toBeUndefined();
    expect(await readFile(join(root, spaced.path), "utf8")).toContain("# Plan");
    const slashed = await service.createMap({ area: "Arbeit/Notizen", title: "Arbeit/Notizen/Protokoll" });
    expect(slashed.path).toBe("Arbeit/Notizen/Protokoll.md");
  });

  test("in the cloud the name is Area › Sub – Title.md without a doubled prefix", async () => {
    const { service, server } = await cloudService({ "Arbeit/Notizen": "write" });
    const result = await service.createMap({ area: "Arbeit/Notizen", title: "Arbeit › Notizen – Plan" });
    expect(result.path).toBe("Arbeit › Notizen – Plan.md");
    expect(server.calls.find((call) => call.method === "POST")!.body!.filename).toBe("Arbeit › Notizen – Plan.md");
  });

  test("a title of 120 characters is cut at a word boundary to 80, and the result says so", async () => {
    const { service } = await vault();
    const title = Array.from({ length: 15 }, (_, index) => `Planung${index}`).join(" ");
    expect(title.length).toBeGreaterThan(100);
    const result = await service.createMap({ area: "Arbeit", title });
    const name = result.path.split("/").at(-1)!.replace(/\.md$/, "");
    expect(name.length).toBeLessThanOrEqual(80);
    expect(title.startsWith(name)).toBe(true);
    expect(title[name.length]).toBe(" ");
    expect(result.warnings).toEqual(["Titel auf 80 Zeichen gekürzt"]);
  });

  test("a title of exactly 80 characters stays as it is, without a warning", async () => {
    const { service } = await vault();
    const title = `${"Wort ".repeat(15)}12345`.slice(0, 80).trim();
    const result = await service.createMap({ area: "Arbeit", title: title.padEnd(80, "x") });
    expect(result.warnings).toBeUndefined();
  });
});
