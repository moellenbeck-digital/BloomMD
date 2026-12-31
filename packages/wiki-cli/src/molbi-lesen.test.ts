/** Reading needs of an embedding app: released-only search, unreadable review dates, release pages, release names, full output. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hashWikiBody } from "@bloommd/core/wiki";
import type { SemanticBackendHit } from "@bloommd/core/hybrid-ranking";
import { chunkContentHash, chunkMap } from "@bloommd/core/chunking";
import { agentVaultService, staleSummary } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { writeAccessConfig } from "./knowledge-store";

const created: string[] = [];
afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

const body = (title: string) => [`# ${title} <!-- bloommd:id=root -->`, "", `## Regel <!-- bloommd:id=n1 -->`, "", `Zebrawort ${title}`, ""].join("\n");

function card(title: string, fields: string[]): string {
  return ["---", `title: ${title}`, ...fields, "---", body(title)].join("\n");
}

const released = (title: string, extra: string[] = []) =>
  card(title, ["status: bestätigt", "owner: team", "freigabe: freigegeben", "freigegeben_von: Anna", "freigegeben_am: \"2026-12-01\"", `freigegeben_hash: ${JSON.stringify(hashWikiBody(body(title)))}`, ...extra]);

async function vault(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-molbi-"));
  created.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  await writeAccessConfig(join(root, ".bloommd"), { access: "read" });
  return root;
}

async function setup(files: Record<string, string>, semanticHits?: SemanticBackendHit[]) {
  const root = await vault(files);
  const base = await agentVaultService(root, "Owner", "");
  const service = semanticHits
    ? new KnowledgeService(base.store, "Owner", { semantic: { search: async () => ({ available: true, modelId: "m1", hits: semanticHits }) } })
    : base;
  const call = knowledgeServerOptions({ vault: service }, "test").call;
  return { root, service, call };
}

/** 45 unreleased cards that sort before the one released card: without the option it never reaches the 40 hits. */
function crowded(): Record<string, string> {
  const files: Record<string, string> = {};
  for (let index = 0; index < 45; index++) files[`Wissen/A${String(index).padStart(2, "0")}.md`] = card(`A${index}`, ["status: entwurf"]);
  files["Wissen/Z.md"] = released("Z");
  return files;
}

async function semanticHit(service: KnowledgeService, path: string): Promise<SemanticBackendHit> {
  const document = await service.store.read(path);
  const chunk = chunkMap({ path, version: document.version, markdown: document.markdown }).find((entry) => entry.nodeId === "n1")!;
  return { path, nodeId: "n1", chunkNo: chunk.chunkNo, contentHash: chunkContentHash(chunk, "m1") };
}

describe("search with onlyReleased", () => {
  const paths = (answer: unknown) => (answer as { hits: Array<{ path: string }> }).hits.map((hit) => hit.path);

  test("keyword: sorted out before the 40 hit cap; without the option the answer is as before", async () => {
    const { service, call } = await setup(crowded());
    expect(paths(await call("bloommd_search", { query: "Zebrawort" }))).not.toContain("Wissen/Z.md");
    expect(paths(await call("bloommd_search", { query: "Zebrawort", onlyReleased: false }))).toHaveLength(40);
    expect(paths(await call("bloommd_search", { query: "Zebrawort", onlyReleased: true }))).toEqual(["Wissen/Z.md"]);
    expect(paths(await service.search("", { status: "bestätigt", onlyReleased: true }))).toEqual(["Wissen/Z.md"]);
  });

  test("the rule is that of the Lesestand: changed text, expired, unreadable date and includeStale do not get through", async () => {
    const { call } = await setup({
      "Gut.md": released("Gut"),
      "Geaendert.md": released("Geaendert").replace("Zebrawort Geaendert", "Zebrawort neu"),
      "Alt.md": released("Alt", ["review_by: 2000-01-01"]),
      "Krumm.md": released("Krumm", ["review_by: irgendwann"]),
      "Ersetzt.md": released("Ersetzt", ["superseded_by: Gut.md"]),
    });
    expect(paths(await call("bloommd_search", { query: "Zebrawort", onlyReleased: true, includeStale: true }))).toEqual(["Gut.md"]);
  });

  test("semantic and hybrid: unreleased hits take no place of a released one before the cap", async () => {
    const files = crowded();
    const { service } = await setup(files);
    const hits = await Promise.all(Object.keys(files).map((path) => semanticHit(service, path)));
    const semantic = new KnowledgeService(service.store, "Owner", { semantic: { search: async () => ({ available: true, modelId: "m1", hits }) } });
    for (const mode of ["semantic", "hybrid"]) {
      expect(paths(await semantic.search("Zebrawort", { mode, limit: 1 }))).not.toEqual(["Wissen/Z.md"]);
      expect(paths(await semantic.search("Zebrawort", { mode, limit: 5, onlyReleased: true }))).toEqual(["Wissen/Z.md"]);
    }
  });
});

describe("stale list with unreadable review dates", () => {
  const files = {
    "Offen/Krumm.md": card("Krumm", ["review_by: bald, sobald jemand Zeit hat und alles andere erledigt ist"]),
    "Offen/Alt.md": card("Alt", ["stale_after: 31.12.2026"]),
    "Offen/Kaputt.md": "---\ntitle: [offen\n---\n# Kaputt\n",
    "Geheim/Krumm.md": card("Geheim", ["review_by: nie"]),
    "Offen/Gut.md": card("Gut", ["review_by: 2999-01-01"]),
  };

  test("names them with a shortened value although nothing is due, within the rights only", async () => {
    const root = await vault(files);
    const owner = await agentVaultService(root, "Owner", "");
    const answer = await owner.stale({});
    expect(answer.stale).toEqual([]);
    expect(answer.unreadable).toEqual([
      { path: "Geheim/Krumm.md", title: "Geheim", area: "Geheim", field: "review_by", value: "nie" },
      { path: "Offen/Alt.md", title: "Alt", area: "Offen", field: "stale_after", value: "31.12.2026" },
      { path: "Offen/Kaputt.md", title: expect.any(String), area: "Offen", field: "frontmatter" },
      { path: "Offen/Krumm.md", title: "Krumm", area: "Offen", field: "review_by", value: "bald, sobald jemand Zeit hat und alles a…" },
    ]);
    await writeFile(join(root, ".bloommd", "agents.json"), JSON.stringify({ agents: [] }), "utf8");
    const stranger = await agentVaultService(root, "x", "bmk_unknown");
    expect(JSON.stringify(await stranger.stale({}))).not.toContain("Krumm");
  });

  test("MCP answers them instead of NO_REPLY, and so does the text routine", async () => {
    const { call, service } = await setup(files);
    const answer = await call("bloommd_stale", {});
    expect(JSON.stringify(answer)).toContain("Offen/Krumm.md");
    expect(JSON.stringify(answer)).not.toContain("NO_REPLY");
    expect(await staleSummary(service, 0)).toContain("Nicht lesbar (4):");
  });
});

describe("release list and get_map", () => {
  const waiting = Object.fromEntries(["a", "b", "c"].map((name) => [`Wissen/${name}.md`, card(name, ["status: neu", "freigabe: zur-freigabe"])]));
  type Queue = { total: number; maps: Array<{ path: string }>; nextCursor?: string };

  test("without limit everything; with limit page by page, total always the whole number", async () => {
    const { call } = await setup(waiting);
    const all = (await call("bloommd_release_list", {})) as Queue;
    expect(all.maps).toHaveLength(3);
    expect(all).not.toHaveProperty("nextCursor");
    const first = (await call("bloommd_release_list", { limit: 2 })) as Queue;
    expect([first.total, first.maps.map((map) => map.path), first.nextCursor]).toEqual([3, ["Wissen/a.md", "Wissen/b.md"], "Wissen/b.md"]);
    const second = (await call("bloommd_release_list", { limit: 2, cursor: first.nextCursor })) as Queue;
    expect([second.total, second.maps.map((map) => map.path), second.nextCursor]).toEqual([3, ["Wissen/c.md"], undefined]);
    await expect(call("bloommd_release_list", { limit: 0 })).rejects.toThrow("limit");
  });

  test("get_map names who released a map and when, only while the release holds", async () => {
    const { call } = await setup({ "Gut.md": released("Gut"), "Geaendert.md": released("Geaendert").replace("Zebrawort Geaendert", "neu") });
    expect(await call("bloommd_get_map", { path: "Gut.md" })).toMatchObject({ freigabe: "freigegeben", freigegeben_von: "Anna", freigegeben_am: "2026-12-01" });
    const changed = await call("bloommd_get_map", { path: "Geaendert.md" });
    expect(changed).toMatchObject({ freigabe: "zur-freigabe" });
    expect(changed).not.toHaveProperty("freigegeben_von");
  });
});

describe("large output through a pipe", () => {
  /** Reads late, as a busy client does: whatever the process had not handed over at its exit would be missing. */
  async function piped(args: string[], input: string): Promise<string> {
    const cli = join(import.meta.dir, "cli.ts");
    const env = { ...process.env };
    delete env.BLOOMMD_AGENT_KEY;
    const proc = Bun.spawn(["sh", "-c", `"$0" "$@" | { sleep 2; cat; }`, process.execPath, cli, ...args], { stdin: new Blob([input]), stdout: "pipe", stderr: "ignore", env });
    return new Response(proc.stdout).text();
  }

  const big = () => ({ "Gross.md": `# Gross <!-- bloommd:id=root -->\n\n## Text <!-- bloommd:id=n1 -->\n\n${"Lange Zeile mit erfundenem Inhalt. ".repeat(9000)}ENDE\n` });

  test("MCP server: the whole answer arrives after stdin closed", async () => {
    const root = await vault(big());
    const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "bloommd_get_map", arguments: { path: "Gross.md" } } });
    const out = await piped(["agent", "mcp", "--vault", root], `${request}\n`);
    expect(out.length).toBeGreaterThan(300_000);
    expect(JSON.parse(out.trim()).result).toBeDefined();
    expect(out).toContain("ENDE");
  }, 30_000);
});
