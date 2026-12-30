/** #1366: `bloommd_get_map` shows expired, review_by, status, owner, replaced_by and freigabe on top level — vault and cloud alike. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { hashWikiBody } from "@bloommd/core/wiki";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";
import { mcpResultText } from "./mcp";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const BODY = ["# Karte <!-- bloommd:id=root01 -->", "", "## Regel <!-- bloommd:id=n1 -->", "", "Text.", "", "### Detail <!-- bloommd:id=n2 -->", "", "Mehr.", "", "## Andere <!-- bloommd:id=n3 -->", ""].join("\n");

function card(fields: string[], body = BODY): string {
  return ["---", ...fields, "---", body].join("\n");
}

const SIGNED = ["verified:", "  - by: Max", '    at: "2026-12-01"', `    content_hash: ${JSON.stringify(hashWikiBody(BODY))}`];

const FILES: Record<string, string> = {
  "Arbeit/Abgelaufen.md": card(["title: Abgelaufen", "status: bestätigt", "owner: team", "review_by: 2000-01-01"]),
  "Arbeit/Gueltig.md": card(["title: Gueltig", "status: bestätigt", "owner: team", "review_by: 2999-01-01"]),
  "Arbeit/Freigegeben.md": card(["title: Freigegeben", "status: bestätigt", "owner: team", "review_by: 2999-01-01", "freigabe: freigegeben", "freigegeben_von: Anna", `freigegeben_hash: ${JSON.stringify(hashWikiBody(BODY))}`]),
  "Arbeit/Entwurf.md": card(["title: Entwurf", "status: entwurf", "owner: team", "review_by: 2999-01-01", "freigabe: entwurf"]),
  "Arbeit/ZurFreigabe.md": card(["title: Zur Freigabe", "status: entwurf", "owner: team", "review_by: 2999-01-01", "freigabe: zur-freigabe"]),
  "Arbeit/Alt.md": card(["title: Alt", "status: bestätigt", "owner: team", "review_by: 2999-01-01", ...SIGNED]),
  "Arbeit/Ersetzt.md": card(["title: Ersetzt", "status: ersetzt", "replaced_by: Arbeit/Gueltig.md", "review_by: 2999-01-01"]),
  "Arbeit/Notiz.md": BODY,
};

type Setup = { call: (name: string, args: Record<string, unknown>) => Promise<Record<string, any>> };

async function vault(): Promise<Setup> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t1366-"));
  roots.push(root);
  for (const [path, markdown] of Object.entries(FILES)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), markdown, "utf8");
  }
  await writeAccessConfig(join(root, ".bloommd"), { access: "read" });
  return wrap(new KnowledgeService(new VaultKnowledgeStore(root), "Test"));
}

async function cloud(): Promise<Setup> {
  const maps = Object.fromEntries(Object.entries(FILES).map(([path, markdown]) => [path.replace("/", " › ").replace(/^/, ""), markdown]));
  const fetcher = (async (input: URL | string) => {
    const path = decodeURIComponent(new URL(String(input)).pathname);
    if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "Test", unrestricted: true, rights: { access: "read", areas: {} } });
    if (path === "/api/mindmaps") return Response.json({ files: Object.keys(maps).map((filename) => ({ filename })) });
    const name = path.replace("/api/mindmaps/", "");
    if (!maps[name]) return new Response("missing", { status: 404 });
    const doc = parseFile(name, maps[name]!);
    return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 3 } });
  }) as typeof fetch;
  const stateDir = await mkdtemp(join(tmpdir(), "bloommd-t1366-cloud-"));
  roots.push(stateDir);
  return wrap(new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fetcher }), "Test"));
}

function wrap(service: KnowledgeService): Setup {
  const mcp = knowledgeServerOptions({ vault: service }, "test");
  return { call: async (name, args) => JSON.parse(mcpResultText(await mcp.call(name, args))) };
}

const name = (cloudMode: boolean, file: string) => (cloudMode ? `Arbeit › ${file}` : `Arbeit/${file}`);

for (const mode of ["vault", "cloud"] as const) {
  describe(`bloommd_get_map shows trust fields (${mode}) @t1366`, () => {
    const isCloud = mode === "cloud";
    const open = () => (isCloud ? cloud() : vault());
    const get = async (file: string, nodeId?: string) => (await open()).call("bloommd_get_map", { path: name(isCloud, file), ...(nodeId ? { nodeId } : {}) });

    test("review_by in the past: expired true with the date of the head", async () => {
      expect(await get("Abgelaufen.md")).toMatchObject({ expired: true, review_by: "2000-01-01", status: "bestätigt", owner: "team" });
    });

    test("review_by in the future: expired false with review_by", async () => {
      expect(await get("Gueltig.md")).toMatchObject({ expired: false, review_by: "2999-01-01" });
    });

    test("freigabe comes as written: freigegeben, entwurf, zur-freigabe", async () => {
      expect((await get("Freigegeben.md")).freigabe).toBe("freigegeben");
      expect((await get("Entwurf.md")).freigabe).toBe("entwurf");
      expect((await get("ZurFreigabe.md")).freigabe).toBe("zur-freigabe");
    });

    test("an old map without freigabe, status bestätigt and a valid sign-off counts as freigegeben (rule of the gate)", async () => {
      expect((await get("Alt.md")).freigabe).toBe("freigegeben");
    });

    test("status and replaced_by come along", async () => {
      expect(await get("Ersetzt.md")).toMatchObject({ status: "ersetzt", replaced_by: "Arbeit/Gueltig.md" });
    });

    test("a plain note gets no empty or invented values; outline and version stay", async () => {
      const note = await get("Notiz.md");
      for (const key of ["status", "review_by", "stale_after", "owner", "expired", "replaced_by", "freigabe"]) expect(note).not.toHaveProperty(key);
      expect(note.nodes.map((node: { id: string }) => node.id)).toEqual(["root01", "n1", "n2", "n3"]);
      expect(typeof note.version).toBe("string");
    });

    test("with nodeId the same fields of the map appear", async () => {
      const whole = await get("Abgelaufen.md");
      const part = await get("Abgelaufen.md", "n1");
      expect(part.nodes.map((node: { id: string }) => node.id)).toEqual(["n1", "n2"]);
      expect(part).toMatchObject({ expired: true, review_by: "2000-01-01", status: "bestätigt", owner: "team", freigabe: whole.freigabe });
      expect(part.version).toBe(whole.version);
    });
  });
}

describe("bloommd_get_map description @t1366", () => {
  test("names expired, review_by and freigabe", () => {
    const tool = knowledgeServerOptions({ vault: new KnowledgeService(new VaultKnowledgeStore("/nonexistent"), "Test") }, "test").tools.find((entry) => entry.name === "bloommd_get_map")!;
    for (const word of ["expired", "review_by", "freigabe"]) expect(tool.description).toContain(word);
  });
});

test("vault and cloud return the same trust fields", async () => {
  const [inVault, inCloud] = [await vault(), await cloud()];
  // ageDays counts from `created`, which the cloud's frontmatter carries on its own; path, version and area differ by store.
  const trust = (map: Record<string, any>) => {
    const copy = { ...map };
    for (const key of ["path", "version", "area", "ageDays"]) delete copy[key];
    return { ...copy, nodes: (map.nodes as Array<{ id: string }>).map((node) => node.id) };
  };
  for (const file of ["Abgelaufen.md", "Freigegeben.md", "Alt.md", "Ersetzt.md", "Notiz.md"]) {
    const a = trust(await inVault.call("bloommd_get_map", { path: `Arbeit/${file}` }));
    const b = trust(await inCloud.call("bloommd_get_map", { path: `Arbeit › ${file}` }));
    expect(b).toEqual(a);
  }
});
