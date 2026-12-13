/**
 * Ticket #595 — `owner` and `review_by` of knowledge maps through the service, MCP, the agent CLI
 * and `bloommd lint --team-bereich`.
 */
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { learningDeps, runAgentCli, staleSummary } from "./agent-cli";
import { isLearningCommand, runLearningCommand } from "./agent-learnings";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";

const NOW = new Date("2026-12-04T08:00:00Z");
const TEST_WIKI = new URL("../../../test-wiki", import.meta.url).pathname;
const CLI = new URL("./cli.ts", import.meta.url).pathname;

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-ownership-"));
  await writeAccessConfig(join(root, ".bloommd"), { access: "write", areas: {} });
  await mkdir(join(root, "Learnings"), { recursive: true });
  const note = (name: string, fields: string[]) => writeFile(join(root, "Learnings", `${name}.md`), `---\ntype: learning\ntitle: "${name}"\n${fields.join("\n")}\n---\n\n# ${name}\n\n## Regel\n\nText.\n`, "utf8");
  await note("Nur-Stale-After", ['status: "neu"', 'owner: "coder"', 'stale_after: "2026-12-01"']);
  await note("Review-By-Gewinnt", ['status: "neu"', 'owner: "coder"', 'review_by: "2027-06-30"', 'stale_after: "2026-11-01"']);
  await note("Ohne-Owner", ['status: "neu"', 'review_by: "2026-12-02"']);
  await mkdir(join(root, "Notizen"), { recursive: true });
  await writeFile(join(root, "Notizen", "Gewoehnlich.md"), "# Gewöhnlich\n\nKeine Wissens-Map.\n", "utf8");
  return { root, service: new KnowledgeService(new VaultKnowledgeStore(root), "OpenClaw") };
}

async function agent(args: string[]) {
  const original = { log: console.log, write: process.stderr.write };
  const out: string[] = [];
  let err = "";
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = isLearningCommand(args[0]) ? await runLearningCommand(args[0]!, args.slice(1), learningDeps) : await runAgentCli(args, "test");
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(out[0] ?? "{}") as Record<string, any>;
    } catch {
      // plain text
    }
    return { code, out, err, json };
  } finally {
    console.log = original.log;
    process.stderr.write = original.write;
  }
}

describe("service: stale uses the effective review_by", () => {
  test("a learning with only stale_after expires as before and shows both dates", async () => {
    const { service } = await vault();
    const { stale } = await service.stale({ now: NOW });
    expect(stale.find((entry) => entry.title === "Nur-Stale-After")).toEqual({
      path: "Learnings/Nur-Stale-After.md", title: "Nur-Stale-After", status: "neu", review_by: "2026-12-01", stale_after: "2026-12-01", owner: "coder", daysOverdue: 3,
    });
  });

  test("review_by wins over an older stale_after; stale_after stays in the output", async () => {
    const { service } = await vault();
    expect((await service.stale({ now: NOW })).stale.map((entry) => entry.title)).toEqual(["Nur-Stale-After", "Ohne-Owner"]);
    const later = (await service.stale({ now: NOW, days: 365 })).stale.find((entry) => entry.title === "Review-By-Gewinnt");
    expect(later).toEqual(expect.objectContaining({ review_by: "2027-06-30", stale_after: "2026-11-01", daysOverdue: -208 }));
  });

  test("search shows the effective review_by and the owner", async () => {
    const { service } = await vault();
    const hit = (await service.search("", { now: NOW, status: "neu" })).hits.find((entry) => entry.title === "Review-By-Gewinnt");
    expect(hit).toEqual(expect.objectContaining({ review_by: "2027-06-30", stale_after: "2026-11-01", owner: "coder", expired: false }));
  });

  test("withoutOwner lists knowledge maps without owner (path, title, area) and not those with one", async () => {
    const { service } = await vault();
    expect((await service.stale({ now: NOW })).withoutOwner).toBeUndefined();
    const { withoutOwner } = await service.stale({ now: NOW, withoutOwner: true });
    expect(withoutOwner).toEqual([{ path: "Learnings/Ohne-Owner.md", title: "Ohne-Owner", area: "Learnings" }]);
  });

  test("the text routine names the maps without owner and stays silent without anything", async () => {
    const { service } = await vault();
    const text = await staleSummary(service, 0, NOW, { withoutOwner: true });
    expect(text).toContain("Ohne owner (1):");
    expect(text).toContain("Learnings/Ohne-Owner.md");
    expect(text).toContain("seit 2026-12-01");
    const empty = new KnowledgeService(new VaultKnowledgeStore(await mkdtemp(join(tmpdir(), "bloommd-ownership-"))), "OpenClaw");
    expect(await staleSummary(empty, 0, NOW, { withoutOwner: true })).toBe("NO_REPLY");
  });
});

describe("service: extending review_by needs evidence", () => {
  test("without source an extension is refused and nothing is written; first setting and bringing forward need none", async () => {
    const { root, service } = await vault();
    const path = "Learnings/Ohne-Owner.md";
    await expect(service.updateMap({ path, frontmatter: { review_by: "2026-12-03" } })).rejects.toThrow(/extends the current review date 2026-12-02.*source/);
    await expect(service.updateMap({ path, frontmatter: { review_by: "2026-12-03" }, source: "   " })).rejects.toThrow(/extends/);
    expect(await readFile(join(root, path), "utf8")).toContain('review_by: "2026-12-02"');
    // Bringing forward and the same date: no evidence.
    expect((await service.updateMap({ path, frontmatter: { review_by: "2026-11-30" } })).mode).toBe("written");
    expect((await service.updateMap({ path, frontmatter: { review_by: "2026-11-30" } })).mode).toBe("written");
    // First setting: a map without any review date.
    await writeFile(join(root, "Learnings", "Neu.md"), '---\ntype: learning\ntitle: "Neu"\n---\n\n# Neu\n', "utf8");
    expect((await service.updateMap({ path: "Learnings/Neu.md", frontmatter: { review_by: "2030-01-01", owner: "coder" } })).mode).toBe("written");
  });

  test("with a source the extension is written and the evidence is in the change log", async () => {
    const { root, service } = await vault();
    const result = await service.updateMap({ path: "Learnings/Ohne-Owner.md", frontmatter: { review_by: "2027-03-01" }, source: "Review am 04.12., Protokoll PR 640" });
    expect(result.frontmatter).toEqual(["review_by"]);
    expect(await readFile(join(root, "Learnings", "Ohne-Owner.md"), "utf8")).toContain('review_by: "2027-03-01"');
    const [entry] = (await service.changes(1)).changes;
    expect(JSON.stringify(entry)).toContain("Review am 04.12., Protokoll PR 640");
  });

  test("the date in force may come from stale_after; review_by then replaces it", async () => {
    const { root, service } = await vault();
    const path = "Learnings/Nur-Stale-After.md";
    await expect(service.updateMap({ path, frontmatter: { review_by: "2027-01-01" } })).rejects.toThrow(/extends the current review date 2026-12-01/);
    await service.updateMap({ path, frontmatter: { review_by: "2027-01-01" }, source: "Beleg" });
    const markdown = await readFile(join(root, path), "utf8");
    expect(markdown).toContain('review_by: "2027-01-01"');
    expect(markdown).not.toContain("stale_after");
  });
});

describe("MCP", () => {
  test("create_map and update_map set and change owner and review_by; the schema names them", async () => {
    const { root, service } = await vault();
    const options = knowledgeServerOptions({ vault: service }, "test");
    const tools = new Map(options.tools.map((tool) => [tool.name, tool]));
    for (const name of ["bloommd_create_map", "bloommd_update_map"]) {
      const properties = (tools.get(name)!.inputSchema as { properties: Record<string, unknown> }).properties;
      expect(Object.keys(properties)).toEqual(expect.arrayContaining(["owner", "review_by", "stale_after", "source"]));
    }
    expect(Object.keys((tools.get("bloommd_stale")!.inputSchema as { properties: Record<string, unknown> }).properties)).toContain("withoutOwner");
    expect(tools.get("bloommd_stale")!.description).toContain("withoutOwner");
    expect(tools.get("bloommd_update_map")!.description).toMatch(/source.*evidence/);

    const created = (await options.call("bloommd_create_map", { area: "Learnings", title: "Per MCP", template: "learning", owner: "dev-team-architect", review_by: "2027-04-01" })) as { path: string; frontmatter: string[] };
    expect(created.frontmatter).toEqual(["owner", "review_by", "stale_after"]);
    const markdown = await readFile(join(root, created.path), "utf8");
    expect(markdown).toContain('owner: "dev-team-architect"');
    expect(markdown).toContain('review_by: "2027-04-01"');
    expect(markdown).not.toContain("stale_after");

    await options.call("bloommd_update_map", { path: created.path, owner: "dev-team-coder" });
    expect(await readFile(join(root, created.path), "utf8")).toContain('owner: "dev-team-coder"');
    await expect(options.call("bloommd_update_map", { path: created.path, review_by: "2027-09-01" })).rejects.toThrow(/extends the current review date 2027-04-01/);
    await options.call("bloommd_update_map", { path: created.path, review_by: "2027-09-01", source: "Beleg: Review 04.12." });
    expect(await readFile(join(root, created.path), "utf8")).toContain('review_by: "2027-09-01"');
    await expect(options.call("bloommd_update_map", { path: created.path, owner: "" })).rejects.toThrow(/owner must not be empty/);
    await expect(options.call("bloommd_update_map", { path: created.path, review_by: "2027-02-30" })).rejects.toThrow(/real date/);
  });

  test("bloommd_stale with withoutOwner lists the map without owner, not the one with owner", async () => {
    const { service } = await vault();
    const call = knowledgeServerOptions({ vault: service }, "test").call;
    const result = (await call("bloommd_stale", { withoutOwner: true })) as { withoutOwner: Array<{ path: string }> };
    expect(result.withoutOwner.map((entry) => entry.path)).toEqual(["Learnings/Ohne-Owner.md"]);
  });
});

describe("agent CLI", () => {
  async function learningRoot() {
    const root = await mkdtemp(join(tmpdir(), "bloommd-ownership-cli-"));
    await writeAccessConfig(join(root, ".bloommd"), { access: "read", areas: { Learnings: "write" } });
    return root;
  }
  const base = (root: string) => ["--vault", root, "--name", "coder"];

  test("create takes --owner and --review-by; set changes them; the value is in the frontmatter", async () => {
    const root = await learningRoot();
    const created = await agent(["create", ...base(root), "--ticket", "595", "--titel", "Owner per CLI", "--rolle", "coder", "--beleg", "https://example.org/595", "--inhalt", "Regel", "--owner", "dev-team-coder", "--review-by", "2027-03-01"]);
    expect(created.code).toBe(0);
    const path = created.json.pfad as string;
    const first = await readFile(join(root, path), "utf8");
    expect(first).toContain('owner: "dev-team-coder"');
    expect(first).toContain('review_by: "2027-03-01"');
    expect(first).not.toContain("stale_after");

    const changed = await agent(["set", path, ...base(root), "--owner", "dev-team-architect"]);
    expect(changed).toEqual(expect.objectContaining({ code: 0 }));
    expect(changed.json).toEqual(expect.objectContaining({ ok: true, modus: "geschrieben", owner: "dev-team-architect" }));
    expect(await readFile(join(root, path), "utf8")).toContain('owner: "dev-team-architect"');
    const brought = await agent(["set", path, ...base(root), "--review-by", "2027-02-01"]);
    expect(brought.code).toBe(0);
    expect(await readFile(join(root, path), "utf8")).toContain('review_by: "2027-02-01"');

    const read = await agent(["read", path, "--vault", root]);
    expect(read.json.frontmatter).toEqual(expect.objectContaining({ owner: "dev-team-architect", review_by: "2027-02-01", stale_after: null }));
  });

  test("extending without --beleg is refused with exit 2; with --beleg it works and the log has the evidence", async () => {
    const root = await learningRoot();
    const created = await agent(["create", ...base(root), "--ticket", "595", "--titel", "Verlängern", "--rolle", "coder", "--beleg", "https://example.org/595", "--inhalt", "Regel", "--owner", "coder", "--review-by", "2027-03-01"]);
    const path = created.json.pfad as string;
    const refused = await agent(["set", path, ...base(root), "--review-by", "2027-06-01"]);
    expect(refused.code).toBe(2);
    expect(refused.err).toMatch(/extends the current review date 2027-03-01/);
    expect(refused.err).toContain("--beleg");
    expect(await readFile(join(root, path), "utf8")).toContain('review_by: "2027-03-01"');
    const empty = await agent(["set", path, ...base(root), "--review-by", "2027-06-01", "--beleg", "  "]);
    expect(empty.code).toBe(2);

    const done = await agent(["set", path, ...base(root), "--review-by", "2027-06-01", "--beleg", "Review 04.12., PR 640"]);
    expect(done.code).toBe(0);
    expect(done.json.beleg).toBe("Review 04.12., PR 640");
    expect(await readFile(join(root, path), "utf8")).toContain('review_by: "2027-06-01"');
    const log = (await agent(["log", root])).json.changes as Array<{ tool: string; source?: string }>;
    expect(log[0]?.source).toBe("Review 04.12., PR 640");
  });

  test("set needs owner or review-by and refuses invalid values", async () => {
    const root = await learningRoot();
    const created = await agent(["create", ...base(root), "--ticket", "595", "--titel", "Ungültig", "--rolle", "coder", "--beleg", "https://example.org/595", "--inhalt", "Regel"]);
    const path = created.json.pfad as string;
    expect((await agent(["set", path, ...base(root)])).code).toBe(2);
    expect((await agent(["set", path, ...base(root), "--review-by", "2027-02-30"])).code).toBe(2);
    expect((await agent(["set", path, ...base(root), "--owner", "  "])).code).toBe(2);
  });

  test("append renews review_by (not stale_after) on a map that has review_by", async () => {
    const root = await learningRoot();
    const created = await agent(["create", ...base(root), "--ticket", "595", "--titel", "Erneuern", "--rolle", "coder", "--beleg", "https://example.org/595", "--inhalt", "Regel", "--owner", "coder", "--review-by", "2026-12-10"]);
    const path = created.json.pfad as string;
    const appended = await agent(["append", path, ...base(root), "--ticket", "596", "--inhalt", "Noch eine Regel"]);
    expect(appended.code).toBe(0);
    const markdown = await readFile(join(root, path), "utf8");
    expect(markdown).not.toContain("stale_after");
    expect(markdown.match(/^review_by: "(\d{4}-\d{2}-\d{2})"/m)?.[1]! > "2026-12-10").toBe(true);
  });

  test("stale --ohne-owner lists the map without owner, not the one with owner", async () => {
    const { root } = await vault();
    const result = await agent(["stale", "--vault", root, "--ohne-owner"]);
    expect(result.code).toBe(0);
    expect(result.json.ohne_owner).toEqual([{ pfad: "Learnings/Ohne-Owner.md", titel: "Ohne-Owner", bereich: "Learnings" }]);
    expect(result.json.anzahl).toBe(1);
    const plain = await agent(["stale", "--vault", root, "--json"]);
    const entry = (plain.json.stale as Array<Record<string, unknown>>).find((item) => item.titel === "Nur-Stale-After");
    expect(entry).toEqual(expect.objectContaining({ review_by: "2026-12-01", stale_after: "2026-12-01", owner: "coder" }));
  });

  test("agent stale <ordner> --ohne-owner (text routine) names the map without owner", async () => {
    const { root } = await vault();
    const original = console.log;
    const out: string[] = [];
    console.log = (...values: unknown[]) => void out.push(values.join(" "));
    try {
      expect(await runAgentCli(["stale", root, "--ohne-owner"], "test")).toBe(0);
    } finally {
      console.log = original;
    }
    expect(out.join("\n")).toContain("Ohne owner (1):");
  });
});

describe("bloommd lint --team-bereich on test-wiki", () => {
  async function lint(args: string[]) {
    const proc = Bun.spawn(["bun", "run", CLI, "workspace", "lint", ...args, "--format", "json"], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const code = await proc.exited;
    return { code, stderr, result: JSON.parse(stdout) as { findings: Array<{ code: string; severity: string; path: string }>; summary: { errors: number; infos: number } } };
  }
  const knowledge = (result: Awaited<ReturnType<typeof lint>>["result"]) => result.findings.filter((finding) => finding.code.startsWith("knowledge-") && finding.path.startsWith("wissen/")).map((finding) => `${finding.severity} ${finding.code} ${finding.path}`);

  test("with the example folder as team area: one error each for the map without owner and the one with an invalid review_by, none for the valid one (exit 1)", async () => {
    const { code, result } = await lint([TEST_WIKI, "--team-bereich", "wissen"]);
    expect(knowledge(result)).toEqual(["error knowledge-missing-owner wissen/ohne-owner.md", "error knowledge-invalid-review-by wissen/ungueltiges-review-by.md"]);
    expect(code).toBe(1);
  });

  test("without --team-bereich the same cases are hints, and the folder alone exits 0", async () => {
    const whole = await lint([TEST_WIKI]);
    expect(knowledge(whole.result)).toEqual(["info knowledge-missing-owner wissen/ohne-owner.md", "info knowledge-invalid-review-by wissen/ungueltiges-review-by.md"]);
    const folder = await lint([join(TEST_WIKI, "wissen")]);
    expect(folder.code).toBe(0);
    expect(folder.result.summary).toEqual(expect.objectContaining({ errors: 0, infos: 2 }));
    // --strict only turns warnings into failures, never hints.
    expect((await lint([join(TEST_WIKI, "wissen"), "--strict"])).code).toBe(0);
  });

  test("--team-bereich is repeatable and needs a folder", async () => {
    const both = await lint([TEST_WIKI, "--team-bereich", "wissen", "--team-bereich", "konzepte"]);
    expect(both.result.findings.some((finding) => finding.severity === "error" && finding.path.startsWith("konzepte/") && finding.code.startsWith("knowledge-"))).toBe(true);
    const proc = Bun.spawn(["bun", "run", CLI, "workspace", "lint", TEST_WIKI, "--team-bereich"], { stdout: "pipe", stderr: "pipe" });
    expect(await proc.exited).toBe(2);
    expect(await new Response(proc.stderr).text()).toContain("--team-bereich braucht einen Ordner");
  });
});
