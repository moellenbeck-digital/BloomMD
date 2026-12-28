import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentRevision } from "@bloommd/core";
import { lintWikiBundle } from "@bloommd/core/wiki";
import { AGENT_USAGE, runAgentCli } from "./agent-cli";
import { asOkfPage, restoreCard } from "./agent-stand";
import { writeAccessConfig } from "./knowledge-store";
import { AGENT_KEY_ENV, setAgentRights } from "./vault-agents";

const RELEASE = ["# Release <!-- bloommd:id=r1 -->", "", "## Plan <!-- bloommd:id=r2 -->", "", "Version 1", ""].join("\n");
const PLAN = ["# Plan <!-- bloommd:id=p1 -->", "", "## Ziel <!-- bloommd:id=p2 -->", "", "Erst Entwurf", ""].join("\n");
const PHYSIK = ["# Physik <!-- bloommd:id=f1 -->", "", "## Referat <!-- bloommd:id=f2 -->", "", "Vertraulich", ""].join("\n");

const roots: string[] = [];
afterEach(async () => {
  delete process.env[AGENT_KEY_ENV];
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-stand-"));
  roots.push(root);
  await mkdir(join(root, "Arbeit"), { recursive: true });
  await mkdir(join(root, "Schule"), { recursive: true });
  await writeFile(join(root, "Arbeit", "Release.md"), RELEASE, "utf8");
  await writeFile(join(root, "Arbeit", "Plan.md"), PLAN, "utf8");
  await writeFile(join(root, "Schule", "Physik.md"), PHYSIK, "utf8");
  await writeAccessConfig(join(root, ".bloommd"), { access: "write" });
  return root;
}

/** Runs the CLI; `key` is the agent key (unset: the owner). */
async function cli(args: string[], key?: string) {
  const out: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  if (key === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = key;
  try {
    const code = await runAgentCli(args, "test");
    const text = out.join("\n");
    return { code, text, json: JSON.parse(text) as Record<string, any> };
  } finally {
    console.log = original;
    delete process.env[AGENT_KEY_ENV];
  }
}

async function agentKey(root: string, name: string, config: Parameters<typeof setAgentRights>[2]): Promise<string> {
  return (await setAgentRights(join(root, ".bloommd"), name, config)).key!;
}

const files = async (dir: string): Promise<string[]> => (await readdir(dir, { recursive: true }).catch(() => [])).map(String).sort();

describe("agent stand anlegen, liste, zeigen", () => {
  test("the owner freezes maps: per map path, hash and a copy of the content", async () => {
    const root = await vault();
    const created = await cli(["stand", "anlegen", "skills-agent-x-v3", "Arbeit/Release.md", "Arbeit/Plan.md", "--vault", root]);
    expect(created.code).toBe(0);
    expect(created.json).toMatchObject({ ok: true, name: "skills-agent-x-v3", karten: [{ pfad: "Arbeit/Release.md", hash: contentRevision(RELEASE) }, { pfad: "Arbeit/Plan.md", hash: contentRevision(PLAN) }] });
    expect(created.json.angelegt_am).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(await files(join(root, "Staende"))).toEqual(["skills-agent-x-v3", "skills-agent-x-v3/Plan.md", "skills-agent-x-v3/Release.md", "skills-agent-x-v3/Stand-Manifest.md"]);
    expect(await readFile(join(root, "Staende", "skills-agent-x-v3", "Release.md"), "utf8")).toBe(RELEASE);

    const list = await cli(["stand", "liste", "--vault", root]);
    expect(list.json.staende).toEqual([expect.objectContaining({ name: "skills-agent-x-v3", karten: 2 })]);

    const shown = await cli(["stand", "zeigen", "skills-agent-x-v3", "--inhalt", "--vault", root]);
    expect(shown.json.karten).toEqual([
      { pfad: "Arbeit/Release.md", hash: contentRevision(RELEASE), inhalt: RELEASE },
      { pfad: "Arbeit/Plan.md", hash: contentRevision(PLAN), inhalt: PLAN },
    ]);
    expect((await cli(["stand", "zeigen", "skills-agent-x-v3", "--vault", root])).json.karten[0]).toEqual({ pfad: "Arbeit/Release.md", hash: contentRevision(RELEASE) });
  });

  test("an agent key may not create: nur_owner, exit 1 and nothing is written", async () => {
    const root = await vault();
    const key = await agentKey(root, "Skill-Agent", { access: "write" });
    const refused = await cli(["stand", "anlegen", "x", "Arbeit/Release.md", "--vault", root], key);
    expect(refused.code).toBe(1);
    expect(refused.json).toMatchObject({ ok: false, code: "nur_owner" });
    expect(await files(join(root, "Staende"))).toEqual([]);
    // an unknown or empty key is no owner either
    expect((await cli(["stand", "anlegen", "x", "Arbeit/Release.md", "--vault", root], "falsch")).json.code).toBe("nur_owner");
    expect((await cli(["stand", "anlegen", "x", "Arbeit/Release.md", "--vault", root], "")).json.code).toBe("nur_owner");
    expect(await files(join(root, "Staende"))).toEqual([]);
  });

  test("refuses bad names, a missing map and an existing name without writing anything", async () => {
    const root = await vault();
    expect((await cli(["stand", "anlegen", "../boese", "Arbeit/Release.md", "--vault", root])).json.code).toBe("ungueltiger_name");
    const missing = await cli(["stand", "anlegen", "v1", "Arbeit/Release.md", "Arbeit/Gibtsnicht.md", "--vault", root]);
    expect(missing.json).toMatchObject({ ok: false, code: "karte_fehlt", karten: ["Arbeit/Gibtsnicht.md"] });
    expect(await files(join(root, "Staende"))).toEqual([]);
    expect((await cli(["stand", "anlegen", "v1", "Arbeit/Release.md", "--vault", root])).code).toBe(0);
    const again = await cli(["stand", "anlegen", "V1", "Arbeit/Plan.md", "--vault", root]);
    expect(again.json.code).toBe("stand_existiert");
    expect((await cli(["stand", "zeigen", "v1", "--vault", root])).json.karten).toHaveLength(1);
    expect((await cli(["stand", "zeigen", "gibtsnicht", "--vault", root])).json.code).toBe("stand_unbekannt");
  });

  test("an agent reads only maps its rights allow, from a stand too, and never sees a hidden path", async () => {
    const root = await vault();
    await cli(["stand", "anlegen", "alles", "Arbeit/Release.md", "Schule/Physik.md", "--vault", root]);
    const key = await agentKey(root, "Leser", { access: "read", areas: { Schule: "kein" } });
    const shown = await cli(["stand", "zeigen", "alles", "--inhalt", "--vault", root], key);
    expect(shown.json.karten.map((card: { pfad: string }) => card.pfad)).toEqual(["Arbeit/Release.md"]);
    expect(shown.json.ausgeblendet).toBe(1);
    expect(shown.text).not.toContain("Physik");
    expect(shown.text).not.toContain("Vertraulich");
    expect((await cli(["stand", "liste", "--vault", root], key)).json.staende[0].karten).toBe(1);
    const context = await cli(["context", "--stand", "alles", "--vault", root], key);
    expect(context.text).not.toContain("Vertraulich");
    expect(context.json.karten).toHaveLength(1);
  });
});

describe("agent context --stand", () => {
  test("delivers the frozen text although the map changed since", async () => {
    const root = await vault();
    await cli(["stand", "anlegen", "v1", "Arbeit/Release.md", "--vault", root]);
    await writeFile(join(root, "Arbeit", "Release.md"), RELEASE.replace("Version 1", "Version 2 (neu)"), "utf8");
    const key = await agentKey(root, "Skill-Agent", { access: "read" });
    const context = await cli(["context", "--stand", "v1", "--vault", root], key);
    expect(context.code).toBe(0);
    expect(context.json).toMatchObject({ ok: true, stand: "v1", karten: [{ pfad: "Arbeit/Release.md", hash: contentRevision(RELEASE), inhalt: RELEASE }] });
    expect(context.text).not.toContain("Version 2");
  });

  test("without --stand it is the start knowledge (#1300), not a stand: no start page gives a clear message and no content", async () => {
    const root = await vault();
    const none = await cli(["context", "--vault", root]);
    expect(none.code).toBe(1);
    expect(none.json).toMatchObject({ ok: false, code: "bereich_fehlt" });
    expect(none.text).not.toContain("Version");
    // With --stand nothing changed: --bereich and --max-zeichen do not belong to it.
    await expect(cli(["context", "--stand", "v1", "--bereich", "Team/x", "--vault", root])).rejects.toThrow("--stand");
  });

  test("a copy that no longer matches its hash is an error, not content", async () => {
    const root = await vault();
    await cli(["stand", "anlegen", "v1", "Arbeit/Release.md", "--vault", root]);
    await writeFile(join(root, "Staende", "v1", "Release.md"), RELEASE.replace("Version 1", "Manipuliert"), "utf8");
    const broken = await cli(["context", "--stand", "v1", "--vault", root]);
    expect(broken.code).toBe(1);
    expect(broken.json.code).toBe("stand_beschaedigt");
    expect(broken.text).not.toContain("Manipuliert");
  });
});

describe("agent stand vergleich", () => {
  test("per map new, removed, changed (old and new hash) or equal", async () => {
    const root = await vault();
    await cli(["stand", "anlegen", "v1", "Arbeit/Release.md", "Arbeit/Plan.md", "--vault", root]);
    const changed = RELEASE.replace("Version 1", "Version 2");
    await writeFile(join(root, "Arbeit", "Release.md"), changed, "utf8");
    await cli(["stand", "anlegen", "v2", "Arbeit/Release.md", "Schule/Physik.md", "--vault", root]);
    const compared = await cli(["stand", "vergleich", "v1", "v2", "--vault", root]);
    expect(compared.json.karten).toEqual([
      { pfad: "Arbeit/Plan.md", status: "entfernt", alt: contentRevision(PLAN) },
      { pfad: "Arbeit/Release.md", status: "geaendert", alt: contentRevision(RELEASE), neu: contentRevision(changed) },
      { pfad: "Schule/Physik.md", status: "neu", neu: contentRevision(PHYSIK) },
    ]);
    expect(compared.json.zusammenfassung).toEqual({ neu: 1, entfernt: 1, geaendert: 1, gleich: 0 });
    expect((await cli(["stand", "vergleich", "v1", "v1", "--vault", root])).json.zusammenfassung).toEqual({ neu: 0, entfernt: 0, geaendert: 0, gleich: 2 });
  });
});

describe("agent stand zuruecksetzen", () => {
  test("writes the frozen texts back with history, recreates deleted maps and leaves equal ones alone", async () => {
    const root = await vault();
    await cli(["stand", "anlegen", "v1", "Arbeit/Release.md", "Arbeit/Plan.md", "Schule/Physik.md", "--vault", root]);
    await writeFile(join(root, "Arbeit", "Release.md"), RELEASE.replace("Version 1", "Version 2"), "utf8");
    await rm(join(root, "Arbeit", "Plan.md"));
    const reset = await cli(["stand", "zuruecksetzen", "v1", "--vault", root]);
    expect(reset.code).toBe(0);
    expect(reset.json.geschrieben.map((entry: { pfad: string; aktion: string }) => [entry.pfad, entry.aktion])).toEqual([["Arbeit/Release.md", "zurueckgesetzt"], ["Arbeit/Plan.md", "angelegt"]]);
    expect(reset.json.unveraendert).toEqual(["Schule/Physik.md"]);
    expect(await readFile(join(root, "Arbeit", "Release.md"), "utf8")).toBe(RELEASE);
    expect(await readFile(join(root, "Arbeit", "Plan.md"), "utf8")).toBe(PLAN);

    // an ordinary change: the owner can take it back with the change id
    const [release, plan] = reset.json.geschrieben as Array<{ changeId: string }>;
    expect((await cli(["undo", root, release!.changeId])).code).toBe(0);
    expect(await readFile(join(root, "Arbeit", "Release.md"), "utf8")).toContain("Version 2");
    expect((await cli(["undo", root, plan!.changeId])).code).toBe(0);
    expect(await stat(join(root, "Arbeit", "Plan.md")).then(() => true, () => false)).toBe(false);
  });

  test("an agent key may not reset: nur_owner and the maps stay as they are", async () => {
    const root = await vault();
    await cli(["stand", "anlegen", "v1", "Arbeit/Release.md", "--vault", root]);
    await writeFile(join(root, "Arbeit", "Release.md"), RELEASE.replace("Version 1", "Version 2"), "utf8");
    const key = await agentKey(root, "Skill-Agent", { access: "write" });
    const refused = await cli(["stand", "zuruecksetzen", "v1", "--vault", root], key);
    expect(refused.json).toMatchObject({ ok: false, code: "nur_owner" });
    expect(await readFile(join(root, "Arbeit", "Release.md"), "utf8")).toContain("Version 2");
  });
});

describe("agent stand export und import", () => {
  test("round trip: the exported OKF folder imports as the same stand with the same hashes", async () => {
    const source = await vault();
    await cli(["stand", "anlegen", "skills-v3", "Arbeit/Release.md", "Arbeit/Plan.md", "--vault", source]);
    const parent = await mkdtemp(join(tmpdir(), "bloommd-stand-bundle-"));
    roots.push(parent);
    const bundle = join(parent, "out");
    const exported = await cli(["stand", "export", "skills-v3", bundle, "--vault", source]);
    expect(exported.json).toMatchObject({ ok: true, name: "skills-v3", karten: 2 });
    expect(await files(bundle)).toEqual(["index.md", "karten", "karten/001-Release.md", "karten/002-Plan.md", "log.md", "stand.json"]);
    expect(await readFile(join(bundle, "index.md"), "utf8")).toMatch(/okf_version: ["']0\.2["']/);
    // a conformant OKF bundle: the repo's own lint finds nothing
    expect(await lintWikiBundle(bundle, {}, {})).toEqual([]);

    const target = await vault();
    await rm(join(target, "Arbeit"), { recursive: true });
    const imported = await cli(["stand", "import", bundle, "--vault", target]);
    expect(imported.json).toMatchObject({ ok: true, name: "skills-v3" });
    const before = (await cli(["stand", "zeigen", "skills-v3", "--inhalt", "--vault", source])).json;
    const after = (await cli(["stand", "zeigen", "skills-v3", "--inhalt", "--vault", target])).json;
    expect(after.karten).toEqual(before.karten);
    expect(after.angelegt_am).toBe(before.angelegt_am);
    // the imported stand resets the target vault to the exported state
    expect((await cli(["stand", "zuruecksetzen", "skills-v3", "--vault", target])).json.geschrieben).toHaveLength(2);
    expect(await readFile(join(target, "Arbeit", "Plan.md"), "utf8")).toBe(PLAN);
    // twice is refused, nothing is overwritten
    expect((await cli(["stand", "import", bundle, "--vault", target])).json.code).toBe("stand_existiert");
  });

  test("export refuses a folder that is not empty; import refuses a changed copy and an agent key", async () => {
    const root = await vault();
    await cli(["stand", "anlegen", "v1", "Arbeit/Release.md", "--vault", root]);
    const folder = await mkdtemp(join(tmpdir(), "bloommd-stand-bundle-"));
    roots.push(folder);
    await writeFile(join(folder, "da.txt"), "x", "utf8");
    expect((await cli(["stand", "export", "v1", folder, "--vault", root])).json.code).toBe("ordner_nicht_leer");
    expect(await files(folder)).toEqual(["da.txt"]);

    const bundle = join(folder, "bundle");
    await cli(["stand", "export", "v1", bundle, "--vault", root]);
    const target = await vault();
    const key = await agentKey(target, "Skill-Agent", { access: "write" });
    expect((await cli(["stand", "import", bundle, "--vault", target], key)).json.code).toBe("nur_owner");
    await writeFile(join(bundle, "karten", "001-Release.md"), RELEASE.replace("Version 1", "Version X"), "utf8");
    expect((await cli(["stand", "import", bundle, "--vault", target])).json.code).toBe("hash_stimmt_nicht");
    expect(await files(join(target, "Staende"))).toEqual([]);
  });

  test("an agent exports only what it may read", async () => {
    const root = await vault();
    await cli(["stand", "anlegen", "alles", "Arbeit/Release.md", "Schule/Physik.md", "--vault", root]);
    const key = await agentKey(root, "Leser", { access: "read", areas: { Schule: "kein" } });
    const parent = await mkdtemp(join(tmpdir(), "bloommd-stand-bundle-"));
    roots.push(parent);
    const folder = join(parent, "out");
    const exported = await cli(["stand", "export", "alles", folder, "--vault", root], key);
    expect(exported.json).toMatchObject({ ok: true, karten: 1, ausgeblendet: 1 });
    for (const file of ["index.md", "stand.json", "log.md"]) expect(await readFile(join(folder, file), "utf8")).not.toContain("Physik");
    expect((await files(folder)).join()).not.toContain("Physik");
  });
});

describe("OKF pages of an export", () => {
  test("a card without type gets one for the bundle and the import takes it out again, byte for byte", () => {
    const plain = "# Release\n\n## Plan\n\nText\n";
    const withHead = "---\ntitle: Release\nstatus: stable\n---\n# Release\n\nText\n";
    const crlf = "---\r\ntitle: Release\r\n---\r\n# Release\r\n\r\nText\r\n";
    const typed = "---\ntype: konzept\n---\n# Release\n";
    for (const original of [plain, withHead, crlf]) {
      const page = asOkfPage(original);
      expect(page.text).toContain("type: karte");
      expect(restoreCard(page.text, page.ergaenzt!)).toBe(original);
      expect(page.ursprung).toBeUndefined();
    }
    expect(asOkfPage(typed)).toEqual({ text: typed });
  });

  test("lint finds nothing for cards with and without type; the round trip keeps every hash", async () => {
    const source = await vault();
    const typed = "---\ntype: konzept\ntitle: Konzept\n---\n# Konzept <!-- bloommd:id=k1 -->\n\nText\n";
    const headed = "---\ntitle: Kopf\nstatus: stable\n---\n# Kopf <!-- bloommd:id=h1 -->\n\nText\n";
    await writeFile(join(source, "Arbeit", "Konzept.md"), typed, "utf8");
    await writeFile(join(source, "Arbeit", "Kopf.md"), headed, "utf8");
    const names = ["Arbeit/Release.md", "Arbeit/Konzept.md", "Arbeit/Kopf.md"];
    await cli(["stand", "anlegen", "gemischt", ...names, "--vault", source]);
    const parent = await mkdtemp(join(tmpdir(), "bloommd-stand-bundle-"));
    roots.push(parent);
    const bundle = join(parent, "out");
    await cli(["stand", "export", "gemischt", bundle, "--vault", source]);
    expect(await lintWikiBundle(bundle, {}, {})).toEqual([]);
    expect(await readFile(join(bundle, "karten", "002-Konzept.md"), "utf8")).toBe(typed);
    const target = await vault();
    await cli(["stand", "import", bundle, "--vault", target]);
    const before = (await cli(["stand", "zeigen", "gemischt", "--inhalt", "--vault", source])).json.karten;
    const after = (await cli(["stand", "zeigen", "gemischt", "--inhalt", "--vault", target])).json.karten;
    expect(after).toEqual(before);
  });
});

describe("usage", () => {
  test("the help names the stand commands; a wrong call is a usage error", async () => {
    expect(AGENT_USAGE).toContain("agent stand anlegen");
    expect(AGENT_USAGE).toContain("agent context --stand");
    const root = await vault();
    await expect(cli(["stand", "loeschen", "--vault", root])).rejects.toThrow("Unbekannter Befehl");
    await expect(cli(["stand", "anlegen", "nur-name", "--vault", root])).rejects.toThrow("falsche Anzahl");
    await expect(cli(["stand", "liste"])).rejects.toThrow("Ziel fehlt");
  });
});
