/**
 * Ticket #1475 — `agent freigabe freigeben|ablehnen <vault> <pfad> --als <kennung> --anzeige <name> --version <v>`: an
 * embedding program releases or rejects a knowledge map for a person it has signed in. Owner only, reviewer list
 * required, bound to the version the person has seen.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knowledgeVersion } from "@bloommd/core/knowledge";
import { readKnowledgeRelease } from "@bloommd/core/knowledge-release";
import { hashWikiBody } from "@bloommd/core/wiki";
import { agentVaultService } from "./agent-cli";
import { runWikiCli } from "./index";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { writeAccessConfig } from "./knowledge-store";
import { releaseAsPerson } from "./release-as-person";
import { AGENT_KEY_ENV } from "./vault-agents";

const DAY = new Date().toISOString().slice(0, 10);
const AREA = "Learnings/dev-team";
const PATH = `${AREA}/Karte.md`;
const INDEX = `${AREA}/index.md`;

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
    // Through the dispatch of the binary: what it takes away must not reach a test either.
    const code = await runWikiCli(["agent", ...args]);
    const text = out.join("\n");
    return { code, out: text, json: (text.startsWith("{") ? JSON.parse(text) : null) as Record<string, any> };
  } finally {
    console.log = log;
    process.stderr.write = write;
  }
}

/** A waiting knowledge map; `word` makes its text unique. */
function card(word: string, autor?: string): string {
  return [
    "---",
    `title: ${word}`,
    "type: learning",
    "status: neu",
    "owner: team",
    "review_by: 2099-01-01",
    "source: Test",
    "freigabe: zur-freigabe",
    ...(autor === undefined ? [] : [`autor: ${JSON.stringify(autor)}`]),
    "---",
    `# ${word} <!-- bloommd:id=root -->`,
    "",
    "## Regel <!-- bloommd:id=n1 -->",
    "",
    `Kennwort ${word}`,
    "",
  ].join("\n");
}

const index = (line: string | null) => ["---", "title: Index", ...(line ? [line] : []), "---", "# Index", ""].join("\n");
const LIST = "reviewers: [p-17, erika@example.org]";

async function vault(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-person-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

const standard = (autor?: string, list: string | null = LIST) => vault({ [INDEX]: index(list), [PATH]: card("Alpha", autor) });
const read = (root: string, path = PATH) => readFile(join(root, path), "utf8");
const version = async (root: string, path = PATH) => knowledgeVersion(await read(root, path));

/** Every file of the vault with its hash: unchanged means nothing at all was written. */
async function snapshot(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return (await Promise.all(files.map(async (file) => `${file.slice(root.length)} ${createHash("sha256").update(await readFile(file)).digest("hex")}`))).sort();
}

const log = async (root: string) =>
  (await readFile(join(root, ".bloommd", "agent-log.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, any>);

interface Who {
  kennung?: string;
  anzeige?: string;
  seen?: string;
  path?: string;
  key?: string;
  extra?: string[];
}

async function decide(root: string, action: "freigeben" | "ablehnen", who: Who = {}) {
  const path = who.path ?? PATH;
  const seen = who.seen ?? (await version(root, path));
  return cli(["freigabe", action, root, path, "--als", who.kennung ?? "p-17", "--anzeige", who.anzeige ?? "Erika Muster", "--version", seen, ...(who.extra ?? [])], who.key);
}

async function setup(root: string, name: string, access = "read"): Promise<string> {
  return (await cli(["setup", root, "--agent", name, "--access", access, "--area", "Learnings=write"])).json.schluessel as string;
}

async function refused(root: string, code: string, who: Who = {}, action: "freigeben" | "ablehnen" = "freigeben") {
  const before = await read(root, who.path ?? PATH);
  const result = await decide(root, action, who);
  expect({ exit: result.code, ...result.json }).toMatchObject({ exit: 1, ok: false, code });
  expect(await read(root, who.path ?? PATH)).toBe(before);
}

describe("agent freigabe --als: only the owner @t1475", () => {
  test("any set BLOOMMD_AGENT_KEY is refused before everything else, and nothing is written", async () => {
    const root = await standard();
    const agent = await setup(root, "coder", "write");
    const seen = await version(root);
    const before = await snapshot(root);
    for (const key of [agent, "", "   ", "falsch"]) {
      for (const action of ["freigeben", "ablehnen"] as const) {
        const result = await decide(root, action, { key, seen });
        expect(result.code).toBe(1);
        expect(result.json).toMatchObject({ ok: false, code: "nur_owner" });
      }
      // Also before the usage checks: an agent learns nothing about the rest of the call.
      const incomplete = await cli(["freigabe", "freigeben", root, PATH, "--als", "p-17"], key);
      expect(incomplete.json).toMatchObject({ ok: false, code: "nur_owner" });
      const cloud = await cli(["freigabe", "liste", "--cloud", "http://127.0.0.1:1", "--anzeige", "x"], key);
      expect(cloud.json).toMatchObject({ ok: false, code: "nur_owner" });
    }
    expect(await snapshot(root)).toEqual(before);
  });
});

describe("agent freigabe --als: the call @t1475", () => {
  test("--als, --anzeige and --version only together, only for freigeben and ablehnen, not with --cloud", async () => {
    const root = await standard();
    const seen = await version(root);
    const before = await snapshot(root);
    const full = ["--als", "p-17", "--anzeige", "Erika Muster", "--version", seen];
    const calls = [
      ["freigeben", root, PATH, "--als", "p-17"],
      ["freigeben", root, PATH, "--anzeige", "Erika Muster"],
      ["freigeben", root, PATH, "--als", "p-17", "--anzeige", "Erika Muster"],
      ["freigeben", root, PATH, "--als", "p-17", "--version", seen],
      ["freigeben", root, PATH, "--anzeige", "Erika Muster", "--version", seen],
      ["ablehnen", root, PATH, ...full, "--als", "p-17"],
      ["ablehnen", root, PATH, ...full, "--area", "Learnings"],
      ["ablehnen", root, PATH, ...full, "--unbekannt", "x"],
      ["ablehnen", root, PATH, "noch-eins", ...full],
      ["ablehnen", root, ...full],
      ["liste", root, ...full],
      ["beantragen", root, PATH, ...full],
      ["freigeben", PATH, "--cloud", "http://127.0.0.1:1", ...full],
      ["freigeben", root, PATH, "--workspace", "w", ...full],
    ];
    for (const call of calls) await expect(cli(["freigabe", ...call])).rejects.toThrow();
    expect(await snapshot(root)).toEqual(before);
  });

  test("without --als the command says and does what it did before", async () => {
    const root = await standard("coder");
    await expect(cli(["freigabe", "freigeben", root, PATH, "--wer", "x"])).rejects.toThrow('Unbekannter Schalter "--wer" für agent freigabe freigeben. Möglich: --cloud, --workspace, --area, --grund, --version.');
    // An agent without --als is judged as before: the author does not release, and the answer has the old fields only.
    const agent = await setup(root, "coder", "write");
    const result = await cli(["freigabe", "freigeben", root, PATH], agent);
    expect(result.code).toBe(1);
    expect(Object.keys(result.json).sort()).toEqual(["code", "message", "ok", "path"]);
    expect(result.json.code).toBe("selbstfreigabe");
  });
});

describe("agent freigabe --als: the reviewer list @t1475", () => {
  test("no list, an empty list and no index at all: pruefliste_fehlt", async () => {
    await refused(await standard(undefined, null), "pruefliste_fehlt");
    await refused(await standard(undefined, "reviewers: []"), "pruefliste_fehlt");
    await refused(await vault({ [PATH]: card("Ohne") }), "pruefliste_fehlt");
  });

  test("an invalid list: pruefliste_ungueltig, also when a list above would allow the person", async () => {
    for (const line of ["reviewers: 5", "reviewers: [p-17, 3]", "reviewers: [p-17"]) {
      const root = await vault({ "Learnings/index.md": index(LIST), [INDEX]: index(line), [PATH]: card("Ungueltig") });
      await refused(root, "pruefliste_ungueltig");
      await refused(root, "pruefliste_ungueltig", {}, "ablehnen");
    }
  });

  test("only the Kennung counts, never the display name", async () => {
    const root = await standard();
    await refused(root, "kein_pruefer", { kennung: "p-99" });
    await refused(root, "kein_pruefer", { kennung: "p-99", anzeige: "erika@example.org" });
    expect((await decide(root, "freigeben", { kennung: "Erika@Example.org" })).json.ok).toBe(true);
  });
});

describe("agent freigabe --als: names and values @t1475", () => {
  test("a Kennung or display name that is an agent of the vault is refused, whatever the case or Unicode form", async () => {
    const root = await standard(undefined, "reviewers: [p-17, coder, Jörg]");
    await setup(root, "coder", "write");
    await setup(root, "Jörg");
    for (const name of ["coder", "CODER", "Jörg".normalize("NFD"), "JÖRG", "ｃｏｄｅｒ"]) {
      await refused(root, "agentenname", { kennung: name });
      await refused(root, "agentenname", { anzeige: name }, "ablehnen");
    }
  });

  test("an unreadable agents.json refuses", async () => {
    const root = await standard();
    await mkdir(join(root, ".bloommd"), { recursive: true });
    await writeFile(join(root, ".bloommd", "agents.json"), "{ kaputt", "utf8");
    await refused(root, "agenten_unlesbar");
  });

  test("both values are one trimmed line, not empty, of limited length, without control or direction characters", async () => {
    const root = await standard(undefined, `reviewers: [p-17, "${"a".repeat(121)}"]`);
    const bad = ["", "   ", " p-17", "p-17 ", "a\nb", "a\rb", "a\tb", "a\u0000b", "a\u2028b", "a\u202eb", "a\u200bb", "a\u2066b", "a\u3164b", "a".repeat(121)];
    for (const value of bad) {
      await refused(root, "kennung_ungueltig", { kennung: value });
      await refused(root, "anzeige_ungueltig", { anzeige: value });
    }
  });
});

describe("agent freigabe --als: the version @t1475", () => {
  test("an old version is refused", async () => {
    const root = await standard();
    const old = await version(root);
    await writeFile(join(root, PATH), (await read(root)).replace("Kennwort Alpha", "Kennwort Beta"), "utf8");
    await refused(root, "version_veraltet", { seen: old });
    await refused(root, "version_veraltet", { seen: old }, "ablehnen");
    await refused(root, "version_veraltet", { seen: "" });
  });

  test("a change between the check and the write is not released", async () => {
    const root = await standard();
    const seen = await version(root);
    const changed = (await read(root)).replace("Kennwort Alpha", "Kennwort fremd");
    const result = await releaseAsPerson(
      { vault: root, path: PATH, action: "freigeben", kennung: "p-17", anzeige: "Erika Muster", version: seen },
      { beforeWrite: () => writeFile(join(root, PATH), changed, "utf8") },
    );
    expect(result).toMatchObject({ ok: false, code: "version_veraltet" });
    expect(await read(root)).toBe(changed);
  });

  test("a missing map and a map that is no knowledge map are refused", async () => {
    const root = await vault({ [INDEX]: index(LIST), [`${AREA}/Notiz.md`]: "# Notiz\n" });
    const missing = await decide(root, "freigeben", { path: `${AREA}/Fehlt.md`, seen: "x" });
    expect(missing.json).toMatchObject({ ok: false, code: "karte_nicht_gefunden" });
    await refused(root, "keine_wissens_map", { path: `${AREA}/Notiz.md` });
  });
});

describe("agent freigabe --als: the decision @t1475", () => {
  test("a release writes the display name, date and hash, and the log names the person", async () => {
    const root = await standard("coder");
    const before = await read(root);
    const result = await decide(root, "freigeben", { extra: ["--grund", "geprüft"] });
    const after = await read(root);
    expect(result.code).toBe(0);
    expect(result.json).toMatchObject({ ok: true, path: PATH, freigabe: "freigegeben", freigegeben_von: "Erika Muster", freigegeben_am: DAY, kennung: "p-17", selbstfreigabe: false, version: knowledgeVersion(after) });
    expect(readKnowledgeRelease(after)).toEqual({ freigabe: "freigegeben", freigegeben_von: "Erika Muster", freigegeben_am: DAY, freigegeben_hash: hashWikiBody(before), autor: "coder" });
    expect((await log(root)).at(-1)).toMatchObject({ event: "release_person", mensch: true, path: PATH, action: "freigeben", kennung: "p-17", anzeige: "Erika Muster", beforeVersion: knowledgeVersion(before), version: knowledgeVersion(after), selbstfreigabe: false, weg: "durch einbettendes Programm", reason: "geprüft" });
  });

  test("a rejection marks the map and is logged; so is a refusal", async () => {
    const root = await standard("coder");
    const result = await decide(root, "ablehnen");
    expect(result.json).toMatchObject({ ok: true, freigabe: "abgelehnt", selbstfreigabe: false });
    expect(readKnowledgeRelease(await read(root))).toEqual({ freigabe: "abgelehnt", autor: "coder" });
    expect((await log(root)).at(-1)).toMatchObject({ event: "release_person", action: "ablehnen", kennung: "p-17", anzeige: "Erika Muster" });
    await decide(root, "freigeben", { kennung: "p-99" });
    expect((await log(root)).at(-1)).toMatchObject({ event: "release_person_refused", mensch: true, path: PATH, action: "freigeben", kennung: "p-99", anzeige: "Erika Muster", code: "kein_pruefer", weg: "durch einbettendes Programm" });
  });

  test("a person on the list may release what they wrote themselves, marked as selbstfreigabe", async () => {
    for (const autor of ["p-17", "P-17", "Erika Muster"]) {
      const root = await standard(autor);
      const result = await decide(root, "freigeben");
      expect(result.json).toMatchObject({ ok: true, selbstfreigabe: true });
      expect((await log(root)).at(-1)).toMatchObject({ selbstfreigabe: true });
    }
  });

  test("without autor, or with only the owner as autor, selbstfreigabe is unbekannt", async () => {
    for (const autor of [undefined, "Owner (CLI)", "owner", "Owner"]) {
      const root = await standard(autor);
      expect((await decide(root, "freigeben")).json).toMatchObject({ ok: true, selbstfreigabe: "unbekannt" });
      expect((await log(root)).at(-1)).toMatchObject({ selbstfreigabe: "unbekannt" });
    }
  });

  test("what an agent proposed and the owner took over, a person releases", async () => {
    const root = await vault({ [INDEX]: index(LIST) });
    const key = (await cli(["setup", root, "--agent", "coder", "--access", "read", "--area", "Learnings=propose"])).json.schluessel as string;
    process.env[AGENT_KEY_ENV] = key;
    const service = await agentVaultService(root, "x", key);
    const proposed = await service.createMap({ area: AREA, title: "Vorschlag", template: "learning", frontmatter: { owner: "coder", review_by: "2099-01-01" }, source: "Ticket 1475", nodes: [{ title: "Regel", content: "Kennwort Vorschlag" }] });
    delete process.env[AGENT_KEY_ENV];
    const [proposal] = JSON.parse((await cli(["proposals", root])).out) as Array<{ id: string }>;
    expect((await cli(["approve", root, proposal!.id, "--reviewer", "Erika"])).code).toBe(0);
    const result = await decide(root, "freigeben", { path: proposed.path });
    expect(result.json).toMatchObject({ ok: true, freigabe: "freigegeben" });
    expect(result.json.selbstfreigabe).not.toBe(true);
  });

  test("an agent cannot undo the decision, the owner can", async () => {
    const root = await standard("coder");
    const agent = await setup(root, "coder", "write");
    const before = await read(root);
    const { changeId } = (await decide(root, "freigeben")).json;
    const released = await read(root);
    // With its key, and without a key under any label a server without agents could run with.
    for (const [label, key] of [["x", agent], ["Owner (CLI)", undefined], ["coder", undefined], ["Agent", undefined]] as const) {
      const service = await agentVaultService(root, label, key);
      await expect(service.undo(changeId)).rejects.toThrow();
    }
    expect(await read(root)).toBe(released);
    expect((await cli(["undo", root, changeId])).code).toBe(0);
    expect(await read(root)).toBe(before);
  });

  test("agent lesestand takes the released map, also after selbstfreigabe, and drops it when the text changes", async () => {
    const root = await vault({ [INDEX]: index(LIST), [PATH]: card("Alpha", "coder"), [`${AREA}/Selbst.md`]: card("Selbst", "p-17") });
    await setup(root, "leser");
    const listed = async () => {
      const out = join(await mkdtemp(join(tmpdir(), "bloommd-person-out-")), "stand");
      expect((await cli(["lesestand", root, out, "--fuer", "leser"])).code).toBe(0);
      const manifest = JSON.parse(await readFile(join(out, "lesestand.json"), "utf8")) as { karten: Array<{ pfad: string; freigegeben_von: string }> };
      return manifest.karten.map((entry) => [entry.pfad, entry.freigegeben_von]);
    };
    expect(await listed()).toEqual([]);
    await decide(root, "freigeben");
    await decide(root, "freigeben", { path: `${AREA}/Selbst.md` });
    expect(await listed()).toEqual([[PATH, "Erika Muster"], [`${AREA}/Selbst.md`, "Erika Muster"]]);
    await writeFile(join(root, PATH), (await read(root)).replace("Kennwort Alpha", "Kennwort neu"), "utf8");
    expect(await listed()).toEqual([[`${AREA}/Selbst.md`, "Erika Muster"]]);
  });
});

describe("agent freigabe --als: no MCP tool @t1475", () => {
  test("the release tools are the four of #636 and none takes a person", async () => {
    const root = await standard();
    const { tools } = knowledgeServerOptions({ vault: await agentVaultService(root, "x") }, "test");
    const release = tools.filter((tool) => tool.name.includes("release")).map((tool) => [tool.name, Object.keys((tool.inputSchema as { properties: object }).properties).sort()]);
    expect(release.map(([name]) => name).sort()).toEqual(["bloommd_release_decline", "bloommd_release_grant", "bloommd_release_list", "bloommd_release_request"]);
    const all = tools.flatMap((tool) => Object.keys((tool.inputSchema as { properties?: object }).properties ?? {}));
    expect(all.filter((name) => ["als", "anzeige", "kennung"].includes(name))).toEqual([]);
  });
});

/** Runs the command line as the embedding program does: a real process over `cli.ts`. */
async function run(args: string[], key?: string) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env[AGENT_KEY_ENV];
  if (key !== undefined) env[AGENT_KEY_ENV] = key;
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { code, out: out.trim() };
}

describe("agent freigabe --als: the real command line @t1475", () => {
  test("a real process releases, refuses an agent key and refuses a stale version", async () => {
    const root = await standard();
    const seen = await version(root);
    const args = ["agent", "freigabe", "freigeben", root, PATH, "--als", "p-17", "--anzeige", "Erika Muster", "--version", seen];

    const keyed = await run(args, "");
    expect({ exit: keyed.code, ...JSON.parse(keyed.out) }).toMatchObject({ exit: 1, ok: false, code: "nur_owner" });
    expect(await version(root)).toBe(seen);

    const done = await run(args);
    expect({ exit: done.code, ...JSON.parse(done.out) }).toMatchObject({ exit: 0, ok: true, freigabe: "freigegeben" });
    expect(readKnowledgeRelease(await read(root)).freigegeben_von).toBe("Erika Muster");

    const again = await run(args);
    expect({ exit: again.code, ...JSON.parse(again.out) }).toMatchObject({ exit: 1, ok: false, code: "version_veraltet" });
  });

  test("a value that looks like -v or -h never ends as version or help with exit 0", async () => {
    const root = await standard();
    const before = await snapshot(root);
    for (const value of ["-h", "--help"]) {
      const result = await run(["agent", "freigabe", "freigeben", root, PATH, "--als", "p-17", "--anzeige", value, "--version", "x"]);
      expect(result.code).not.toBe(0);
    }
    const dash = await run(["agent", "freigabe", "freigeben", root, PATH, "--als", "-v", "--anzeige", "Erika Muster", "--version", await version(root)]);
    expect(JSON.parse(dash.out)).toMatchObject({ ok: false, code: "kein_pruefer" });
    expect(await read(root)).toBe(card("Alpha"));
    expect(before.length).toBeGreaterThan(0);
  });

  test("--version reaches agent update-node and the agent release without --als", async () => {
    const root = await standard();
    const coder = await setup(root, "coder", "write");
    // update-node without a key is the owner's command, with the rights of agent.json.
    await writeAccessConfig(join(root, ".bloommd"), { access: "write", areas: {} });
    const patch = ["update-node", root, PATH, "n1", "--patch", '{"title":"Neu"}', "--version"];

    await expect(cli([...patch, "0000000000000000"])).rejects.toThrow("changed since");
    expect(await read(root)).toBe(card("Alpha"));
    expect((await cli([...patch, await version(root)])).code).toBe(0);
    expect(await read(root)).toContain("## Neu");

    await expect(cli(["freigabe", "freigeben", root, PATH, "--version", "0000000000000000"], coder)).rejects.toThrow("changed since");
  });

  test("the version question stays as it was", async () => {
    for (const args of [["--version"], ["-v"], ["agent", "--version"], ["agent", "-v"], ["status", ".", "--version"]]) {
      const result = await run(args);
      expect({ args, exit: result.code, version: /^\d+\.\d+\.\d+/.test(result.out) }).toEqual({ args, exit: 0, version: true });
    }
  });
});

const HIGHER = "Learnings/index.md";

/** A higher list allows p-17; `build` makes the index of the area itself doubtful. */
async function doubtful(build: (root: string) => Promise<void>) {
  const root = await vault({ [HIGHER]: index("reviewers: [p-17]"), [PATH]: card("Alpha") });
  await mkdir(join(root, AREA), { recursive: true });
  await build(root);
  return root;
}

const OTHER = index("reviewers: [someone-else]");
const DOUBTS: Array<[string, (root: string) => Promise<void>]> = [
  ["a symlink inside the vault", async (root) => {
    await writeFile(join(root, "Learnings", "liste.md"), OTHER);
    await symlink("../liste.md", join(root, INDEX));
  }],
  ["a broken symlink", (root) => symlink("weg.md", join(root, INDEX))],
  ["a symlink out of the vault", async (root) => {
    const outside = await vault({ "liste.md": OTHER });
    await symlink(join(outside, "liste.md"), join(root, INDEX));
  }],
  ["a folder", async (root) => void (await mkdir(join(root, AREA, "INDEX.md")))],
  ["an evicted iCloud file", (root) => writeFile(join(root, AREA, ".index.md.icloud"), "x")],
  ["a blank line before the head", (root) => writeFile(join(root, INDEX), `\n${OTHER}`)],
  ["a head that is not closed", (root) => writeFile(join(root, INDEX), "---\ntitle: Index\nreviewers: [someone-else]\n# Index\n")],
];

describe("agent freigabe --als: a doubtful index never lets a higher list count @t1475", () => {
  for (const [name, build] of DOUBTS) {
    test(name, async () => {
      const root = await doubtful(build);
      await refused(root, "pruefliste_ungueltig");
      await refused(root, "pruefliste_ungueltig", {}, "ablehnen");
    });
  }

  test("an empty list in the area still inherits the higher one", async () => {
    const root = await doubtful((dir) => writeFile(join(dir, INDEX), index("reviewers: []")));
    expect((await decide(root, "freigeben")).json).toMatchObject({ ok: true });
  });
});

describe("agent freigabe --als: no decision without a trace @t1475", () => {
  const logFile = (root: string) => join(root, ".bloommd", "agent-log.jsonl");
  const blockLog = async (root: string) => {
    await mkdir(join(root, ".bloommd"), { recursive: true });
    await rm(logFile(root), { force: true });
    await mkdir(logFile(root));
  };
  const input = async (root: string) => ({ vault: root, path: PATH, action: "freigeben" as const, kennung: "p-17", anzeige: "Erika Muster", version: await version(root) });

  test("two lines: begun before the card is written, then done", async () => {
    const root = await standard();
    let early: Array<Record<string, any>> = [];
    const result = await releaseAsPerson(await input(root), { beforeWrite: async () => void (early = await log(root)) });
    expect(result).not.toHaveProperty("warnung");
    expect(early).toMatchObject([{ event: "release_person", zustand: "begonnen", kennung: "p-17", anzeige: "Erika Muster", action: "freigeben", path: PATH }]);
    expect((await log(root)).map((line) => line.zustand)).toEqual(["begonnen", "abgeschlossen"]);
  });

  test("a log that cannot be written stops the decision", async () => {
    const root = await standard();
    await blockLog(root);
    await refused(root, "protokoll_fehlgeschlagen");
    await refused(root, "protokoll_fehlgeschlagen", {}, "ablehnen");
  });

  test("a refusal stays a refusal when it cannot be logged, and says so", async () => {
    const root = await standard();
    await blockLog(root);
    const result = await decide(root, "freigeben", { kennung: "nobody" });
    expect(result.json).toMatchObject({ ok: false, code: "kein_pruefer" });
    expect(typeof result.json.warnung).toBe("string");
  });

  test("a history that cannot be written leaves ok with a warning", async () => {
    const root = await standard();
    await mkdir(join(root, ".bloommd"), { recursive: true });
    await writeFile(join(root, ".bloommd", "history"), "x");
    const result = await decide(root, "freigeben");
    expect({ exit: result.code, ...result.json }).toMatchObject({ exit: 0, ok: true });
    expect(result.json.warnung).toContain("Verlauf");
    expect(result.json).not.toHaveProperty("changeId");
    expect((await log(root)).map((line) => line.zustand)).toEqual(["begonnen", "abgeschlossen"]);
  });

  test("a second log line that fails leaves ok with a warning", async () => {
    const root = await standard();
    const result = await releaseAsPerson(await input(root), { beforeWrite: () => blockLog(root) });
    expect(result).toMatchObject({ ok: true });
    expect((result as { warnung?: string }).warnung).toContain("Protokoll");
  });

  test("a card that cannot be written is refused and logged", async () => {
    const root = await standard();
    await chmod(join(root, AREA), 0o555);
    try {
      await refused(root, "karte_nicht_beschreibbar");
    } finally {
      await chmod(join(root, AREA), 0o755);
    }
    expect((await log(root)).at(-1)).toMatchObject({ event: "release_person_refused", zustand: "fehlgeschlagen", code: "karte_nicht_beschreibbar" });
  });
});

describe("agent freigabe --als: paths and reason @t1475", () => {
  test("a path that is none is karte_nicht_gefunden and logged", async () => {
    const root = await standard();
    await mkdir(join(root, AREA, "Ordner.md"));
    for (const path of ["../x.md", join(root, PATH), ".bloommd/x.md", AREA, `${AREA}/Ordner.md`, `${PATH}/x.md`]) {
      const result = await decide(root, "freigeben", { path, seen: "x" });
      expect({ path, exit: result.code, code: result.json?.code }).toEqual({ path, exit: 1, code: "karte_nicht_gefunden" });
      expect((await log(root)).at(-1)).toMatchObject({ code: "karte_nicht_gefunden", path });
    }
  });

  test("--grund has the same character rule and at most 500 characters", async () => {
    const root = await standard();
    for (const grund of ["", "a\nb", "a\u202eb", " x", "x".repeat(501)]) await refused(root, "grund_ungueltig", { extra: ["--grund", grund] });
    expect((await decide(root, "ablehnen", { extra: ["--grund", "x".repeat(500)] })).json).toMatchObject({ ok: true });
  });
});
