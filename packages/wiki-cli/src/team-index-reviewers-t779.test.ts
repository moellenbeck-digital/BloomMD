/**
 * Ticket #779 — `agent team init` makes the `index.md` of the team area with the reviewer list (`reviewers`, rule #636):
 * empty by default, `--reviewer <id>` (repeatable) fills it, an existing `index.md` stays byte for byte, and the list is the
 * one `agent freigabe` reads.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWikiReviewers } from "@bloommd/core/wiki";
import { AGENT_USAGE, agentVaultService, runAgentCli } from "./agent-cli";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";
import { AGENT_KEY_ENV } from "./vault-agents";

const FUTURE = "2099-01-01";
const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

async function cli(args: string[], key?: string) {
  const out: string[] = [];
  const log = console.log;
  const write = process.stderr.write.bind(process.stderr);
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  process.stderr.write = (() => true) as typeof process.stderr.write;
  if (key === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = key;
  try {
    const code = await runAgentCli(args, "test");
    return { code, json: JSON.parse(out[0] ?? "{}") as Record<string, any> };
  } finally {
    console.log = log;
    process.stderr.write = write;
  }
}

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t779-"));
  await writeAccessConfig(join(root, ".bloommd"), { access: "write", areas: {} });
  return { root, service: new KnowledgeService(new VaultKnowledgeStore(root), "OpenClaw") };
}

const INDEX = "Team/ops/index.md";
const read = (root: string, path: string) => readFile(join(root, path), "utf8");

describe("team init: index.md with the reviewer list @t779", () => {
  test("without --reviewer the index.md is made with reviewers: [] and is reported as angelegt", async () => {
    const { root, service } = await vault();
    const result = await service.teamInit({ team: "ops" });
    expect(result.angelegt).toContain(INDEX);
    expect(result.maps.find((map) => map.path === INDEX)).toMatchObject({ status: "angelegt" });
    expect(result.reviewers).toEqual([]);
    const markdown = await read(root, INDEX);
    expect(markdown).toMatch(/^reviewers: \[\]$/m);
    // No names: the check `freigeben` reads sees no list, so no agent may release (see the last test).
    expect(parseWikiReviewers(markdown)).toBeNull();
  });

  test("--reviewer, repeated, writes the names in the order given, without duplicates", async () => {
    const { root, service } = await vault();
    const run = await cli(["team", "init", root, "ops", "--reviewer", "ops-reviewer", "--reviewer", "max", "--reviewer", "max"]);
    expect(run.code).toBe(0);
    expect(run.json).toMatchObject({ ok: true, reviewers: ["ops-reviewer", "max"] });
    expect(run.json.maps.find((map: { path: string }) => map.path === INDEX)).toMatchObject({ status: "angelegt" });
    const markdown = await read(root, INDEX);
    expect(markdown).toMatch(/^reviewers: \[ops-reviewer, max\]$/m);
    expect(parseWikiReviewers(markdown)).toEqual(["ops-reviewer", "max"]);
    expect((await service.reviewersFor("Team/ops")).reviewers).toEqual(["ops-reviewer", "max"]);
  });

  test("names with special characters are quoted so they come back unchanged", async () => {
    const { root, service } = await vault();
    await service.teamInit({ team: "ops", reviewers: ["Anna Beispiel", "a, b", "x]: y"] });
    expect(parseWikiReviewers(await read(root, INDEX))).toEqual(["Anna Beispiel", "a, b", "x]: y"]);
  });

  test("a second run, with or without --reviewer, leaves an existing index.md byte for byte and reports it as übersprungen", async () => {
    const { root } = await vault();
    await cli(["team", "init", root, "ops", "--reviewer", "ops-reviewer"]);
    const before = await read(root, INDEX);
    for (const extra of [[], ["--reviewer", "max"]]) {
      const again = await cli(["team", "init", root, "ops", ...extra]);
      expect(again.code).toBe(0);
      expect(again.json.angelegt).toEqual([]);
      expect(again.json.uebersprungen).toContain(INDEX);
      expect(again.json.maps.find((map: { path: string }) => map.path === INDEX)).toMatchObject({ status: "übersprungen" });
      expect(await read(root, INDEX)).toBe(before);
    }
  });

  test("a hand-written index.md (any title, own list) is never touched, also with --reviewer", async () => {
    const { root } = await vault();
    const handwritten = "---\ntitle: Index\nreviewers: [alt]\n---\n# Index\n\nEigener Text.\n";
    await mkdir(join(root, "Team/ops"), { recursive: true });
    await writeFile(join(root, INDEX), handwritten, "utf8");
    const run = await cli(["team", "init", root, "ops", "--reviewer", "neu"]);
    expect(run.json.uebersprungen).toEqual([INDEX]);
    expect(run.json.angelegt).toHaveLength(5);
    expect(await read(root, INDEX)).toBe(handwritten);
    expect((await readFile(join(root, "Team/ops/Übersicht.md"), "utf8")).length).toBeGreaterThan(0);
  });

  test("a --reviewer without a value or with an empty one is a usage error and writes nothing", async () => {
    const { root } = await vault();
    await expect(cli(["team", "init", root, "ops", "--reviewer"])).rejects.toThrow(/--reviewer braucht einen Wert/);
    await expect(cli(["team", "init", root, "ops", "--reviewer", "--owner", "x"])).rejects.toThrow(/--reviewer braucht einen Wert/);
    const { service } = await vault();
    await expect(service.teamInit({ team: "ops", reviewers: ["  "] })).rejects.toThrow(/reviewer/);
    await expect(service.teamInit({ team: "ops", reviewers: ["a\nb"] })).rejects.toThrow(/reviewer/);
    expect((await service.store.list()).length).toBe(0);
  });

  test("help and usage name --reviewer", () => {
    expect(AGENT_USAGE).toContain("agent team init <ziel> <team> [--owner <name>] [--reviewer <id>]");
    expect(AGENT_USAGE).toContain("Team/<team>/index.md");
  });
});

describe("the list from team init is the one agent freigabe reads @t779", () => {
  test("a listed agent releases a learning of the area; an agent that is not named gets kein_pruefer", async () => {
    const { root } = await vault();
    await cli(["team", "init", root, "ops", "--reviewer", "ops-reviewer", "--reviewer", "max"]);
    const setup = async (name: string) => (await cli(["setup", root, "--agent", name, "--access", "read", "--area", "Team=write"])).json.schluessel as string;
    const author = await setup("autor");
    const reviewer = await setup("ops-reviewer");
    const fremd = await setup("fremd");
    const service = await agentVaultService(root, "x", author);
    const created = await service.createMap({ area: "Team/ops", title: "Neu", template: "learning", frontmatter: { review_by: FUTURE }, source: "Ticket 779", nodes: [{ title: "Regel", content: "Text" }] });
    await service.requestRelease({ path: created.path });

    const refused = await cli(["freigabe", "freigeben", root, created.path], fremd);
    expect(refused.code).toBe(1);
    expect(refused.json).toMatchObject({ ok: false, code: "kein_pruefer" });
    const released = await cli(["freigabe", "freigeben", root, created.path], reviewer);
    expect(released.code).toBe(0);
    expect(released.json).toMatchObject({ ok: true, freigabe: "freigegeben", freigegeben_von: "ops-reviewer" });
  });

  test("with the empty list no agent may release (nur_menschen)", async () => {
    const { root } = await vault();
    await cli(["team", "init", root, "ops"]);
    const author = (await cli(["setup", root, "--agent", "autor", "--access", "read", "--area", "Team=write"])).json.schluessel as string;
    const reviewer = (await cli(["setup", root, "--agent", "ops-reviewer", "--access", "read", "--area", "Team=write"])).json.schluessel as string;
    const service = await agentVaultService(root, "x", author);
    const created = await service.createMap({ area: "Team/ops", title: "Neu", template: "learning", frontmatter: { review_by: FUTURE }, source: "Ticket 779", nodes: [{ title: "Regel", content: "Text" }] });
    await service.requestRelease({ path: created.path });
    expect((await cli(["freigabe", "freigeben", root, created.path], reviewer)).json).toMatchObject({ ok: false, code: "nur_menschen" });
  });
});
