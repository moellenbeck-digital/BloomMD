/** #1587 @t1587: `bloommd_update_map` with `markdown` replaces the whole map (write), becomes a proposal (propose) or is refused (conflict, read, wrong arguments). */
import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";
import { mcpResultText } from "./mcp";

const PATH = "Arbeit/Karte.md";
const OLD = "# Alte Karte <!-- bloommd:id=root01 -->\n\n## Alt <!-- bloommd:id=alt001 -->\n\nAlter Inhalt.\n";
const NEW = "# Neue Karte <!-- bloommd:id=root01 -->\n\n## Neu <!-- bloommd:id=neu001 -->\n\nNeuer Inhalt.\n";

async function vault(access: "read" | "propose" | "write" = "write") {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t1587-"));
  await mkdir(join(root, "Arbeit"), { recursive: true });
  await writeFile(join(root, PATH), OLD, "utf8");
  await writeAccessConfig(join(root, ".bloommd"), { access });
  const service = new KnowledgeService(new VaultKnowledgeStore(root), "OpenClaw");
  const mcp = knowledgeServerOptions({ vault: service }, "test");
  const call = async (name: string, args: Record<string, unknown>) => {
    const text = mcpResultText(await mcp.call(name, args));
    return { text, value: JSON.parse(text) as Record<string, any> };
  };
  return { root, call, mcp };
}

describe("bloommd_update_map with markdown (#1587)", () => {
  test("write access: the map is replaced as a whole, get_map shows exactly the new content", async () => {
    const { root, call } = await vault();
    const before = await call("bloommd_get_map", { path: PATH });
    const { value } = await call("bloommd_update_map", { path: PATH, version: before.value.version, markdown: NEW, reason: "Karte neu gefasst" });
    expect(value).toMatchObject({ status: "applied", mode: "written", path: PATH });
    expect(value.changeId).toBeTruthy();
    expect(value.version).not.toBe(before.value.version);
    const text = await readFile(join(root, PATH), "utf8");
    expect(text).toContain("Neuer Inhalt.");
    expect(text).not.toContain("Alter Inhalt.");
    const after = await call("bloommd_get_map", { path: PATH });
    expect(after.value.version).toBe(value.version);
    expect(after.value.nodes.map((node: { title: string }) => node.title)).toEqual(["Neue Karte", "Neu"]);
  });

  test("the replacement is logged for undo like other writes", async () => {
    const { root, call } = await vault();
    const before = await call("bloommd_get_map", { path: PATH });
    const { value } = await call("bloommd_update_map", { path: PATH, version: before.value.version, markdown: NEW });
    const undone = await call("bloommd_undo", { changeId: value.changeId });
    expect(undone.value).toBeTruthy();
    expect(await readFile(join(root, PATH), "utf8")).toContain("Alter Inhalt.");
  });

  test("propose access: the map stays as it is, the answer is proposed with a proposalId", async () => {
    const { root, call } = await vault("propose");
    const before = await call("bloommd_get_map", { path: PATH });
    const { value } = await call("bloommd_update_map", { path: PATH, version: before.value.version, markdown: NEW });
    expect(value).toMatchObject({ status: "proposed", mode: "proposed" });
    expect(value.proposalId).toBeTruthy();
    expect(value).not.toHaveProperty("version");
    expect(await readFile(join(root, PATH), "utf8")).toBe(OLD);
  });

  test("read access: refused, nothing is written", async () => {
    const { root, call } = await vault("read");
    const before = await call("bloommd_get_map", { path: PATH });
    await expect(call("bloommd_update_map", { path: PATH, version: before.value.version, markdown: NEW })).rejects.toThrow(/only read/);
    expect(await readFile(join(root, PATH), "utf8")).toBe(OLD);
  });

  test("stale version: VERSION_CONFLICT with the current version, map unchanged (write and propose)", async () => {
    for (const access of ["write", "propose"] as const) {
      const { root, call } = await vault(access);
      const current = (await call("bloommd_get_map", { path: PATH })).value.version as string;
      const error = await call("bloommd_update_map", { path: PATH, version: "veraltet", markdown: NEW }).catch((caught: Error) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/VERSION_CONFLICT/);
      expect((error as Error).message).toContain(current);
      expect((error as Error & { code?: string }).code).toBe("VERSION_CONFLICT");
      expect(await readFile(join(root, PATH), "utf8")).toBe(OLD);
    }
  });

  test("markdown with nodes, with a trust field or without version is refused before anything is written", async () => {
    const { root, call } = await vault();
    const version = (await call("bloommd_get_map", { path: PATH })).value.version as string;
    await expect(call("bloommd_update_map", { path: PATH, version, markdown: NEW, nodes: [{ parent: "root01", title: "X" }] })).rejects.toThrow(/either markdown .* or nodes/);
    await expect(call("bloommd_update_map", { path: PATH, version, markdown: NEW, status: "bestätigt" })).rejects.toThrow(/status cannot be given together with markdown.*frontmatter/);
    await expect(call("bloommd_update_map", { path: PATH, version, markdown: NEW, owner: "coder", scope: "BloomMD" })).rejects.toThrow(/owner, scope cannot be given together with markdown/);
    await expect(call("bloommd_update_map", { path: PATH, markdown: NEW })).rejects.toThrow(/needs version/);
    await expect(call("bloommd_update_map", { path: PATH, version: "", markdown: NEW })).rejects.toThrow(/needs version/);
    await expect(call("bloommd_update_map", { path: PATH, version, markdown: "   " })).rejects.toThrow(/markdown/);
    await expect(call("bloommd_update_map", { path: PATH, version, markdown: 5 })).rejects.toThrow(/markdown/);
    expect(await readFile(join(root, PATH), "utf8")).toBe(OLD);
  });

  test("existing calls with nodes only or trust fields only work as before", async () => {
    const { root, call } = await vault();
    const first = await call("bloommd_update_map", { path: PATH, version: (await call("bloommd_get_map", { path: PATH })).value.version, nodes: [{ parent: "root01", title: "Zusatz" }] });
    expect(first.value).toMatchObject({ status: "applied", nodes: [{ title: "Zusatz" }] });
    const second = await call("bloommd_update_map", { path: PATH, status: "bestätigt", owner: "coder" });
    expect(second.value).toMatchObject({ status: "applied", frontmatter: expect.arrayContaining(["status", "owner"]) });
    expect(await readFile(join(root, PATH), "utf8")).toContain("Zusatz");
    await expect(call("bloommd_update_map", { path: PATH })).rejects.toThrow(/nodes/);
  });

  test("the tool schema offers markdown next to nodes, and describes the whole-map replacement", async () => {
    const { mcp } = await vault();
    const tool = mcp.tools.find((candidate: { name: string }) => candidate.name === "bloommd_update_map")!;
    expect(Object.keys((tool.inputSchema as { properties: object }).properties)).toEqual(expect.arrayContaining(["markdown", "nodes", "version"]));
    expect((tool.inputSchema as { required: string[] }).required).toEqual(["path"]);
    expect(tool.description).toMatch(/markdown.*WHOLE map.*version.*mandatory/s);
  });

  test("cloud: write goes to PUT with expectedVersion, propose answers proposed, a 409 becomes VERSION_CONFLICT with the server version", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "bloommd-t1587-cloud-"));
    await writeAccessConfig(stateDir, { access: "write" });
    const name = "Arbeit – Karte.md";
    let markdown = OLD;
    let version = 3;
    let mode: "write" | "propose" | "conflict" = "write";
    const puts: Array<{ markdown: string; expectedVersion: number }> = [];
    const fakeFetch = (async (_input: URL | string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { markdown: string; expectedVersion: number };
        puts.push(body);
        if (mode === "propose") return Response.json({ mode: "proposed", proposalId: "p-1" }, { status: 202 });
        if (mode === "conflict") {
          version += 1;
          return Response.json({ error: "conflict" }, { status: 409 });
        }
        markdown = body.markdown;
        version += 1;
        return Response.json({ filePath: name, storage: { version }, mode: "written", changeId: "c-1" });
      }
      const doc = parseFile(name, markdown);
      return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: doc.preamble ?? "", storage: { version } });
    }) as typeof fetch;
    const service = new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "t", workspaceId: "ws1", stateDir, fetch: fakeFetch }), "OpenClaw");

    const written = await service.replaceMap({ path: name, version: "3", markdown: NEW });
    expect(written).toMatchObject({ status: "applied", changeId: "c-1", version: "4" });
    expect(puts[0]).toMatchObject({ expectedVersion: 3 });
    expect(puts[0]!.markdown).toContain("Neuer Inhalt.");

    mode = "propose";
    const proposed = await service.replaceMap({ path: name, version: "4", markdown: OLD });
    expect(proposed).toMatchObject({ status: "proposed", proposalId: "p-1" });

    mode = "conflict";
    await expect(service.replaceMap({ path: name, version: "4", markdown: OLD })).rejects.toThrow(/VERSION_CONFLICT.*now 5/);
    expect(markdown).toContain("Neuer Inhalt.");
  });
});
