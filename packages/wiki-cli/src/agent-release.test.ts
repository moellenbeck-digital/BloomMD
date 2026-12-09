/**
 * Ticket #636 (W9-8, @t636) — release state of knowledge maps: gate start hands out only released maps, gate finish puts new
 * learnings on `zur-freigabe`, only reviewers of the area release or reject (never the author), a change of the text takes the release
 * back; CLI (`agent freigabe …`) and MCP (`bloommd_release_*`) on a vault.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readKnowledgeRelease } from "@bloommd/core/knowledge-release";
import { hashWikiBody } from "@bloommd/core/wiki";
import { agentVaultService, runAgentCli } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { AGENT_KEY_ENV } from "./vault-agents";

const FUTURE = "2099-01-01";
const DAY = new Date().toISOString().slice(0, 10);

const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

async function cli(args: string[], key?: string) {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const write = process.stderr.write.bind(process.stderr);
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err.push(String(chunk).replace(/\n$/, ""));
    return true;
  }) as typeof process.stderr.write;
  if (key === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = key;
  try {
    const code = await runAgentCli(args, "test");
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    process.stderr.write = write;
  }
}

const json = <T = Record<string, any>>(text: string): T => JSON.parse(text) as T;

/** A map with sign-off bound to its text, as an existing learning from before #636 looks. */
function existing(title: string, fields: { status?: string; freigabe?: string; changeText?: boolean; verified?: boolean } = {}): string {
  const body = [`# ${title} <!-- bloommd:id=root -->`, "", `## Regel <!-- bloommd:id=n1 -->`, "", `Text ${title}`, ""].join("\n");
  const lines = ["---", `title: ${title}`, `status: ${fields.status ?? "bestätigt"}`, `owner: team`, `review_by: ${FUTURE}`, "source: Test"];
  if (fields.freigabe) lines.push(`freigabe: ${fields.freigabe}`);
  if (fields.verified !== false) lines.push("verified:", "  - by: Max", "    at: \"2026-12-01\"", `    content_hash: ${JSON.stringify(hashWikiBody(body))}`);
  lines.push("---", fields.changeText ? body.replace(`Text ${title}`, "Anderer Text") : body);
  return lines.join("\n");
}

const index = (reviewers: string[] | null) => ["---", "title: Index", ...(reviewers ? [`reviewers: [${reviewers.join(", ")}]`] : []), "---", "# Index", ""].join("\n");

async function vault(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-release-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

/** Sets the rights of an agent (a new name gets a key, shown once). */
async function setup(root: string, name: string, areas: string[] = ["Learnings=write"], access = "read"): Promise<string> {
  const result = json((await cli(["setup", root, "--agent", name, "--access", access, ...areas.flatMap((area) => ["--area", area])])).out);
  return result.schluessel as string;
}

const gateStart = async (root: string, key: string, area = "Learnings/dev-team") => json((await cli(["gate", "start", root, "--task", "T1", "--area", area, "--limit", "50"], key)).out).maps.map((map: { path: string }) => map.path) as string[];
const read = (root: string, path: string) => readFile(join(root, path), "utf8");

/** A vault with the reviewer `reviewer` in the head of the index of Learnings/dev-team, and an agent `coder` who wrote the map `Neu.md`. */
async function authored() {
  const root = await vault({ "Learnings/dev-team/index.md": index(["reviewer"]), "Learnings/andere/index.md": index(null) });
  const coder = await setup(root, "coder");
  const reviewer = await setup(root, "reviewer");
  const fremd = await setup(root, "fremd");
  const service = await agentVaultService(root, "x", coder);
  const created = await service.createMap({ area: "Learnings/dev-team", title: "Neu", template: "learning", frontmatter: { owner: "coder", review_by: FUTURE }, source: "Ticket 636", nodes: [{ title: "Regel", content: "Text" }] });
  // The author asks for the release, as the gate finish does.
  await service.requestRelease({ path: created.path });
  return { root, coder, reviewer, fremd, service, path: created.path };
}

describe("existing maps without freigabe @t636", () => {
  test("bestätigt with a valid sign-off counts as released and is in gate start; changed text or no bestätigt is not", async () => {
    const root = await vault({
      "Learnings/dev-team/Gueltig.md": existing("Gueltig"),
      "Learnings/dev-team/Text geaendert.md": existing("Text geaendert", { changeText: true }),
      "Learnings/dev-team/Nicht bestaetigt.md": existing("Nicht bestaetigt", { status: "neu" }),
      "Learnings/dev-team/Ohne verified.md": existing("Ohne verified", { verified: false }),
    });
    const key = await setup(root, "coder");
    const maps = await gateStart(root, key);
    expect(maps).toEqual(["Learnings/dev-team/Gueltig.md"]);
  });

  test("freigabe entwurf, zur-freigabe and abgelehnt are not in gate start, also with a valid sign-off", async () => {
    const root = await vault({
      "Learnings/dev-team/Frei.md": existing("Frei", { freigabe: "freigegeben" }),
      "Learnings/dev-team/Entwurf.md": existing("Entwurf", { freigabe: "entwurf" }),
      "Learnings/dev-team/Wartet.md": existing("Wartet", { freigabe: "zur-freigabe" }),
      "Learnings/dev-team/Abgelehnt.md": existing("Abgelehnt", { freigabe: "abgelehnt" }),
    });
    const key = await setup(root, "coder");
    expect(await gateStart(root, key)).toEqual(["Learnings/dev-team/Frei.md"]);
    const queue = json((await cli(["freigabe", "liste", root, "--area", "Learnings"], key)).out);
    expect(queue.maps.map((map: { path: string }) => map.path)).toEqual(["Learnings/dev-team/Wartet.md"]);
  });
});

describe("gate finish and the queue @t636", () => {
  test("a new learning is on zur-freigabe after gate finish and waits in the list of its area", async () => {
    const { root, coder, path } = await authored();
    expect((await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"], coder)).code).toBe(0);
    const service = await agentVaultService(root, "x", coder);
    const second = await service.createMap({ area: "Learnings/dev-team", title: "Zwei", template: "learning", frontmatter: { owner: "coder", review_by: FUTURE }, source: "Ticket 636", nodes: [{ title: "Regel", content: "Mehr" }] });
    const finish = await cli(["gate", "finish", root, "--task", "T1"], coder);
    expect(finish.code).toBe(0);
    expect(json(finish.out).zur_freigabe).toEqual([second.path]);
    expect(readKnowledgeRelease(await read(root, second.path)).freigabe).toBe("zur-freigabe");
    const queue = json((await cli(["freigabe", "liste", root, "--area", "Learnings/dev-team"], coder)).out);
    expect(queue.maps.map((map: { path: string }) => map.path).sort()).toEqual([path, second.path].sort());
    expect(queue.maps[0]).toMatchObject({ autor: "coder", darfFreigeben: false, grund: "selbstfreigabe" });
    // Not in the other area's list, and not handed out by gate start until released.
    expect(json((await cli(["freigabe", "liste", root, "--area", "Learnings/andere"], coder)).out).total).toBe(0);
    expect(await gateStart(root, coder)).not.toContain(second.path);
  });
});

describe("release by a reviewer @t636", () => {
  test("a listed agent releases the map of another author: freigegeben with von/am, and the map is in gate start", async () => {
    const { root, reviewer, coder, path } = await authored();
    expect(await gateStart(root, coder)).not.toContain(path);
    const run = await cli(["freigabe", "freigeben", root, path], reviewer);
    expect(run.code).toBe(0);
    expect(json(run.out)).toMatchObject({ ok: true, path, freigabe: "freigegeben", freigegeben_von: "reviewer", freigegeben_am: DAY, mode: "written" });
    expect(readKnowledgeRelease(await read(root, path))).toMatchObject({ freigabe: "freigegeben", freigegeben_von: "reviewer", freigegeben_am: DAY, autor: "coder" });
    expect(await gateStart(root, coder)).toContain(path);
    // The map is no longer in the queue.
    expect(json((await cli(["freigabe", "liste", root], reviewer)).out).maps.map((map: { path: string }) => map.path)).not.toContain(path);
  });

  test("the author may not release their own map, also when listed; the map stays unchanged", async () => {
    const { root, coder, path } = await authored();
    await writeFile(join(root, "Learnings/dev-team/index.md"), index(["reviewer", "coder"]), "utf8");
    const before = await read(root, path);
    const run = await cli(["freigabe", "freigeben", root, path], coder);
    expect(run.code).toBe(1);
    expect(json(run.out)).toMatchObject({ ok: false, code: "selbstfreigabe" });
    expect(await read(root, path)).toBe(before);
    const rejected = await cli(["freigabe", "ablehnen", root, path], coder);
    expect(json(rejected.out)).toMatchObject({ ok: false, code: "selbstfreigabe" });
    expect(await read(root, path)).toBe(before);
  });

  test("an agent that is not on the list is refused (kein_pruefer); without a list every agent is (nur_menschen)", async () => {
    const { root, coder, fremd, reviewer, path } = await authored();
    const before = await read(root, path);
    const run = await cli(["freigabe", "freigeben", root, path], fremd);
    expect(run.code).toBe(1);
    expect(json(run.out)).toMatchObject({ ok: false, code: "kein_pruefer" });
    expect(await read(root, path)).toBe(before);
    // An area whose index has no list, and none above it.
    const other = await agentVaultService(root, "x", coder);
    const created = await other.createMap({ area: "Learnings/andere", title: "Eins", template: "learning", frontmatter: { owner: "coder", review_by: FUTURE }, source: "Ticket 636" });
    const refused = await cli(["freigabe", "freigeben", root, created.path], reviewer);
    expect(json(refused.out)).toMatchObject({ ok: false, code: "nur_menschen" });
  });

  test("a list in the index of a parent area also holds in the sub-area; the nearest list wins", async () => {
    const root = await vault({ "Learnings/index.md": index(["oben"]), "Learnings/dev-team/unter/Tief.md": existing("Tief", { freigabe: "zur-freigabe" }), "Learnings/dev-team/unter/tiefer/Tiefer.md": existing("Tiefer", { freigabe: "zur-freigabe" }), "Learnings/dev-team/unter/tiefer/index.md": index(["unten"]) });
    const oben = await setup(root, "oben");
    const unten = await setup(root, "unten");
    expect(json((await cli(["freigabe", "freigeben", root, "Learnings/dev-team/unter/Tief.md"], oben)).out)).toMatchObject({ ok: true, freigabe: "freigegeben" });
    expect(json((await cli(["freigabe", "freigeben", root, "Learnings/dev-team/unter/tiefer/Tiefer.md"], oben)).out)).toMatchObject({ ok: false, code: "kein_pruefer" });
    expect(json((await cli(["freigabe", "freigeben", root, "Learnings/dev-team/unter/tiefer/Tiefer.md"], unten)).out)).toMatchObject({ ok: true, freigabe: "freigegeben" });
  });

  test("rejecting sets abgelehnt and keeps the map out of gate start", async () => {
    const { root, reviewer, coder, path } = await authored();
    const run = await cli(["freigabe", "ablehnen", root, path], reviewer);
    expect(json(run.out)).toMatchObject({ ok: true, freigabe: "abgelehnt" });
    expect(readKnowledgeRelease(await read(root, path)).freigabe).toBe("abgelehnt");
    expect(await gateStart(root, coder)).not.toContain(path);
  });

  test("the right to write in the area is needed: a reviewer with read gets kein_recht", async () => {
    const { root, path } = await authored();
    const lesend = await setup(root, "leser", ["Learnings=read"]);
    await writeFile(join(root, "Learnings/dev-team/index.md"), index(["reviewer", "leser"]), "utf8");
    expect(json((await cli(["freigabe", "freigeben", root, path], lesend)).out)).toMatchObject({ ok: false, code: "kein_recht" });
  });

  test("a request puts a draft on zur-freigabe; a released map stays as it is", async () => {
    const root = await vault({ "Learnings/dev-team/Entwurf.md": existing("Entwurf", { freigabe: "entwurf" }), "Learnings/dev-team/Frei.md": existing("Frei", { freigabe: "freigegeben" }) });
    const key = await setup(root, "coder");
    expect(json((await cli(["freigabe", "beantragen", root, "Learnings/dev-team/Entwurf.md"], key)).out)).toMatchObject({ ok: true, freigabe: "zur-freigabe" });
    expect(json((await cli(["freigabe", "beantragen", root, "Learnings/dev-team/Frei.md"], key)).out)).toMatchObject({ ok: true, freigabe: "freigegeben", unchanged: true });
  });
});

describe("a change after the release @t636", () => {
  test("a change of the text sets zur-freigabe and removes von/am; the map leaves gate start; a change of the frontmatter alone does not", async () => {
    const { root, reviewer, coder, path } = await authored();
    await cli(["freigabe", "freigeben", root, path], reviewer);
    const service = await agentVaultService(root, "x", coder);
    // Frontmatter only: stays released.
    await service.updateMap({ path, frontmatter: { scope: "dev-team" } });
    expect(readKnowledgeRelease(await read(root, path)).freigabe).toBe("freigegeben");
    expect(await gateStart(root, reviewer)).toContain(path);
    // Text: back to zur-freigabe.
    await service.updateMap({ path, nodes: [{ title: "Neue Regel", content: "Anderer Inhalt" }] });
    const after = readKnowledgeRelease(await read(root, path));
    expect(after.freigabe).toBe("zur-freigabe");
    expect(after.freigegeben_von).toBeUndefined();
    expect(after.freigegeben_am).toBeUndefined();
    expect(await gateStart(root, reviewer)).not.toContain(path);
  });

  test("an edit of the text outside of the service (hash differs) already counts as zur-freigabe", async () => {
    const { root, reviewer, coder, path } = await authored();
    await cli(["freigabe", "freigeben", root, path], reviewer);
    await writeFile(join(root, path), (await read(root, path)).replace("Text", "Von Hand geändert"), "utf8");
    expect(await gateStart(root, coder)).not.toContain(path);
    expect(json((await cli(["freigabe", "liste", root], reviewer)).out).maps.map((map: { path: string }) => map.path)).toContain(path);
  });

  test("the author is the one who changed the text last", async () => {
    const { root, reviewer, path } = await authored();
    const service = await agentVaultService(root, "x", reviewer);
    await service.updateMap({ path, nodes: [{ title: "Ergänzung", content: "Vom Prüfer" }] });
    expect(readKnowledgeRelease(await read(root, path)).autor).toBe("reviewer");
    // Now the reviewer wrote it and may not release it.
    expect(json((await cli(["freigabe", "freigeben", root, path], reviewer)).out)).toMatchObject({ ok: false, code: "selbstfreigabe" });
  });
});

describe("MCP @t636", () => {
  test("bloommd_release_list, _request, _approve and _reject work like the CLI", async () => {
    const { root, reviewer, coder, path } = await authored();
    const call = knowledgeServerOptions({ vault: await agentVaultService(root, "x", reviewer) }, "test").call;
    const names = knowledgeServerOptions({ vault: await agentVaultService(root, "x", reviewer) }, "test").tools.map((tool) => tool.name);
    for (const name of ["bloommd_release_list", "bloommd_release_request", "bloommd_release_grant", "bloommd_release_decline"]) expect(names).toContain(name);
    const list = (await call("bloommd_release_list", { area: "Learnings/dev-team" })) as { maps: Array<{ path: string; darfFreigeben: boolean }> };
    expect(list.maps).toEqual([expect.objectContaining({ path, darfFreigeben: true, autor: "coder" })]);
    expect(await call("bloommd_release_grant", { path })).toMatchObject({ ok: true, freigabe: "freigegeben", freigegeben_von: "reviewer" });
    expect(await gateStart(root, coder)).toContain(path);
    const own = knowledgeServerOptions({ vault: await agentVaultService(root, "x", coder) }, "test").call;
    expect(await own("bloommd_release_grant", { path })).toMatchObject({ ok: false, code: "selbstfreigabe" });
    expect(await call("bloommd_release_decline", { path })).toMatchObject({ ok: true, freigabe: "abgelehnt" });
  });
});

describe("agent freigabe usage @t636", () => {
  test("unknown commands, missing target or path fail with a message", async () => {
    const { root, reviewer } = await authored();
    await expect(cli(["freigabe", "bogus", root], reviewer)).rejects.toThrow(/Unbekannter Befehl/);
    await expect(cli(["freigabe", "freigeben", root], reviewer)).rejects.toThrow(/Pfad/);
    await expect(cli(["freigabe", "liste"], reviewer)).rejects.toThrow(/Ziel fehlt/);
    await expect(cli(["freigabe", "liste", root, "--bogus", "x"], reviewer)).rejects.toThrow(/Unbekannter Schalter/);
  });
});
