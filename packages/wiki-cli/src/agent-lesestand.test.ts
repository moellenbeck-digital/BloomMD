import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { contentRevision } from "@bloommd/core";
import { hashWikiBody } from "@bloommd/core/wiki";
import { agentVaultService, AGENT_USAGE, runAgentCli } from "./agent-cli";
import { assertDistinctPaths, exportLesestand, type LesestandOptions } from "./agent-lesestand";
import { AGENT_KEY_ENV, setAgentRights } from "./vault-agents";

const roots: string[] = [];
afterEach(async () => {
  delete process.env[AGENT_KEY_ENV];
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function temp(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-lesestand-"));
  roots.push(root);
  return root;
}

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text, "utf8");
}

/** A released card with its own keyword; `fields` are added to the frontmatter. */
function released(word: string, fields: string[] = [], extra = ""): string {
  const body = `# ${word} <!-- bloommd:id=${word.toLowerCase()} -->\n\n${word}\n${extra}`;
  return `---\n${["freigabe: freigegeben", `freigegeben_hash: ${hashWikiBody(body)}`, ...fields].join("\n")}\n---\n${body}`;
}

/** One card per state in an area; only the first three are to be delivered. */
function states(tag: string): Record<string, string> {
  const plain = (word: string, head: string[]) => `---\n${head.join("\n")}\n---\n# ${word}\n\n${word}\n`;
  return {
    Gut: released(`${tag}GUT`, ["freigegeben_von: Max", "freigegeben_am: 2026-06-01", "review_by: 2099-01-01", "verified:", "  - { by: Max, at: \"2026-06-01\" }"]),
    Neu: released(`${tag}NEU`, ["status: neu"]),
    Selbst: released(`${tag}SELBST`, ["autor: Max", "freigegeben_von: Max"]),
    Ohne: plain(`${tag}OHNE`, ["title: Ohne"]),
    Wartet: plain(`${tag}WARTET`, ["freigabe: zur-freigabe"]),
    Altregel: plain(`${tag}ALTREGEL`, ["status: bestätigt", "verified:", "  - { by: Max, at: \"2026-06-01\" }"]),
    OhneHash: plain(`${tag}OHNEHASH`, ["freigabe: freigegeben"]),
    Geaendert: `${released(`${tag}GEAENDERT`)}Nachtrag\n`,
    Draft: released(`${tag}DRAFT`, ["status: draft"]),
    Deprecated: released(`${tag}DEPRECATED`, ["status: deprecated"]),
    Veraltet: released(`${tag}VERALTET`, ["status: veraltet"]),
    Ersetzt: released(`${tag}ERSETZT`, ["status: ersetzt"]),
    Verworfen: released(`${tag}VERWORFEN`, ["status: verworfen"]),
    Unbekannt: released(`${tag}UNBEKANNT`, ["status: irgendwas"]),
    Abgeloest: released(`${tag}ABGELOEST`, ["superseded_by: Gut.md"]),
    Datum: released(`${tag}DATUM`, ["review_by: 2026-02-31"]),
    Abgelaufen: released(`${tag}ABGELAUFEN`, ["stale_after: 2020-01-01"]),
  };
}

const REASONS = { nicht_freigegeben: 3, freigabe_ohne_hash: 1, text_geaendert: 1, abgeloest: 1, status_ausgeschlossen: 5, status_unbekannt: 1, datum_unlesbar: 1, abgelaufen: 1 };

async function vault() {
  const base = await temp();
  const root = join(base, "vault");
  for (const [area, tag] of [["Arbeit", "A"], ["Schule", "S"]] as const) for (const [name, text] of Object.entries(states(tag))) await put(root, `${area}/${name}.md`, text);
  await put(root, "Staende/v1/Gut.md", released("STANDKOPIE"));
  await put(root, ".bloommd/Intern.md", released("INTERNKARTE"));
  return { base, root, out: join(base, "out") };
}

const rights = (area: string) => ({ access: "kein" as const, areas: { [area]: "read" as const } });
async function agentKey(root: string, name: string, config: Parameters<typeof setAgentRights>[2], newKey = false): Promise<string> {
  return (await setAgentRights(join(root, ".bloommd"), name, config, { newKey })).key!;
}
async function identities(root: string) {
  return { alpha: await agentKey(root, "Alpha", rights("Arbeit")), beta: await agentKey(root, "Beta", rights("Schule")) };
}

async function cli(args: string[], key?: string) {
  const out: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  if (key === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = key;
  try {
    const code = await runAgentCli(args, "test");
    return { code, json: JSON.parse(out.join("\n")) as Record<string, any> };
  } finally {
    console.log = original;
    delete process.env[AGENT_KEY_ENV];
  }
}
const lesestand = (root: string, out: string, extra: string[] = [], key?: string) => cli(["lesestand", root, out, ...extra], key);

const direct = (root: string, out: string, fuer: string | undefined, key: string | undefined, options: LesestandOptions = {}) =>
  exportLesestand({ vault: root, ordner: out, fuer, key, agentService: (dir, agent) => agentVaultService(dir, "Agent", agent) }, options);

const files = async (dir: string): Promise<string[]> => (await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])).filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1)).sort();
/** Every keyword (upper case word starting with A or S, or one of the internal ones) anywhere in the folder, list included. */
async function words(dir: string): Promise<string[]> {
  let all = "";
  for (const path of await files(dir)) all += `${path}\n${await readFile(join(dir, path), "utf8")}\n`;
  return [...new Set(all.match(/\b(?:[AS](?:GUT|NEU|SELBST|OHNE|WARTET|ALTREGEL|OHNEHASH|GEAENDERT|DRAFT|DEPRECATED|VERALTET|ERSETZT|VERWORFEN|UNBEKANNT|ABGELOEST|DATUM|ABGELAUFEN)|STANDKOPIE|INTERNKARTE|FREMD)\b/g) ?? [])].sort();
}
const list = async (out: string) => JSON.parse(await readFile(join(out, "lesestand.json"), "utf8")) as Record<string, any>;
const leftovers = async (base: string) => (await readdir(base)).filter((name) => name.startsWith(".lesestand-"));

describe("agent lesestand", () => {
  test("each identity gets exactly the released, valid cards of its area", async () => {
    const { base, root } = await vault();
    const { alpha, beta } = await identities(root);
    for (const [key, name, area, tag] of [[alpha, "Alpha", "Arbeit", "A"], [beta, "Beta", "Schule", "S"]] as const) {
      const target = join(base, name);
      const result = await lesestand(root, target, [], key);
      expect(result.code).toBe(0);
      expect(result.json).toMatchObject({ ok: true, identitaet: name, karten: 3, ausgelassen: REASONS });
      expect(await files(target)).toEqual([`${area}/Gut.md`, `${area}/Neu.md`, `${area}/Selbst.md`, "lesestand.json"]);
      expect(await words(target)).toEqual([`${tag}GUT`, `${tag}NEU`, `${tag}SELBST`]);
      const manifest = await list(target);
      expect(manifest.ausgelassen).toEqual(REASONS);
      expect(manifest.karten.map((card: { pfad: string }) => card.pfad)).toEqual([`${area}/Gut.md`, `${area}/Neu.md`, `${area}/Selbst.md`]);
    }
    expect(await leftovers(base)).toEqual([]);
  });

  test("--fuer without a key gives the same cards; the list has all fields", async () => {
    const { root, out } = await vault();
    await identities(root);
    const original = await readFile(join(root, "Arbeit/Gut.md"), "utf8");
    const result = await lesestand(root, out, ["--fuer", "alpha"]);
    expect(result.json).toMatchObject({ ok: true, identitaet: "Alpha", karten: 3 });
    const manifest = await list(out);
    expect(manifest.erzeugt_am).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(manifest.identitaet).toBe("Alpha");
    const written = await readFile(join(out, "Arbeit/Gut.md"), "utf8");
    expect(written).toBe(original);
    expect(manifest.karten[0]).toEqual({ pfad: "Arbeit/Gut.md", titel: "AGUT", version: expect.any(String), hash: contentRevision(original), dateiHash: `sha256:${createHash("sha256").update(written).digest("hex")}`, freigegeben_von: "Max", freigegeben_am: "2026-06-01", review_by: "2099-01-01", verified: [{ by: "Max", at: "2026-06-01" }] });
  });

  test("links into areas without the right to read are replaced", async () => {
    const { root, out } = await vault();
    await identities(root);
    await put(root, "Arbeit/Links.md", released("LINKS", [], "\nSiehe [[Schule/Gut]] und [hier](../Schule/Neu.md), dazu [[Arbeit/Gut]].\n"));
    await lesestand(root, out, ["--fuer", "Alpha"]);
    const written = await readFile(join(out, "Arbeit/Links.md"), "utf8");
    expect(written).toContain("Siehe [ausgeblendet] und [ausgeblendet], dazu [[Arbeit/Gut]].");
    const entry = (await list(out)).karten.find((card: { pfad: string }) => card.pfad === "Arbeit/Links.md");
    expect(entry.hash).toBe(contentRevision(await readFile(join(root, "Arbeit/Links.md"), "utf8")));
    expect(entry.dateiHash).toBe(`sha256:${createHash("sha256").update(written).digest("hex")}`);
  });

  test("an unknown name reads nothing and is no error", async () => {
    const { root, out } = await vault();
    await identities(root);
    const result = await lesestand(root, out, ["--fuer", "Niemand"]);
    expect(result).toMatchObject({ code: 0, json: { ok: true, karten: 0, ausgelassen: {} } });
    expect(await files(out)).toEqual(["lesestand.json"]);
    expect(await words(out)).toEqual([]);
  });

  test.each([["a wrong key", `bmk_${"x".repeat(43)}`], ["an empty key", ""], ["a blank key", "  "]])("%s is an error and writes nothing", async (_label, key) => {
    const { root, out } = await vault();
    await identities(root);
    expect(await lesestand(root, out, [], key)).toMatchObject({ code: 1, json: { ok: false, code: "schluessel_ungueltig" } });
    expect(await files(out)).toEqual([]);
  });

  test("--fuer with a key, and neither, are errors", async () => {
    const { root, out } = await vault();
    const { alpha } = await identities(root);
    expect(await lesestand(root, out, ["--fuer", "Beta"], alpha)).toMatchObject({ code: 1, json: { code: "fuer_mit_schluessel" } });
    expect(await lesestand(root, out, ["--fuer", "Beta"], "")).toMatchObject({ code: 1, json: { code: "fuer_mit_schluessel" } });
    expect(await lesestand(root, out)).toMatchObject({ code: 1, json: { code: "fuer_fehlt" } });
    expect(await files(out)).toEqual([]);
  });

  test("a broken agents.json is an error, not an empty result", async () => {
    const { root, out } = await vault();
    await put(root, ".bloommd/agents.json", "{");
    expect(await lesestand(root, out, ["--fuer", "Alpha"])).toMatchObject({ code: 1, json: { code: "rechte_unlesbar" } });
    expect(await files(out)).toEqual([]);
  });

  test("expiry follows the set clock", async () => {
    const { base, root } = await vault();
    await identities(root);
    await put(root, "Arbeit/Frist.md", released("FRIST", ["review_by: 2030-03-01"]));
    const has = async (name: string, now: string) => {
      await direct(root, join(base, name), "Alpha", undefined, { now: new Date(now) });
      return (await list(join(base, name))).karten.some((card: { pfad: string }) => card.pfad === "Arbeit/Frist.md");
    };
    expect(await has("davor", "2030-03-01T23:59:59Z")).toBe(true);
    expect(await has("danach", "2030-03-02T00:00:00Z")).toBe(false);
  });

  test.each(["key", "fuer"])("rights taken away during the run (%s): error, no folder", async (mode) => {
    const { base, root, out } = await vault();
    const { alpha } = await identities(root);
    const run = direct(root, out, mode === "fuer" ? "Alpha" : undefined, mode === "key" ? alpha : undefined, { beforeCommit: async () => void (await agentKey(root, "Alpha", { access: "kein", areas: {} })) });
    await expect(run).rejects.toMatchObject({ code: "rechte_geaendert" });
    expect(await files(out)).toEqual([]);
    expect(await leftovers(base)).toEqual([]);
  });

  test("a key replaced during the run: error, also with no card", async () => {
    const { base, root, out } = await vault();
    const key = await agentKey(root, "Leer", { access: "kein", areas: {} });
    const run = direct(root, out, undefined, key, { beforeCommit: async () => void (await agentKey(root, "Leer", { access: "kein", areas: {} }, true)) });
    await expect(run).rejects.toMatchObject({ code: "rechte_geaendert" });
    expect(await leftovers(base)).toEqual([]);
  });

  test("a linked area taken away during the run is an error too", async () => {
    const { root, out } = await vault();
    await agentKey(root, "Gamma", { access: "kein", areas: { Arbeit: "read", Schule: "read" } });
    await put(root, "Arbeit/Links.md", released("LINKS", [], "\n[[Schule/Ohne]]\n"));
    const run = direct(root, out, "Gamma", undefined, { beforeCommit: async () => void (await agentKey(root, "Gamma", rights("Arbeit"))) });
    await expect(run).rejects.toMatchObject({ code: "rechte_geaendert" });
  });

  test.each(["neu", "leer"])("a failure while writing leaves the target as it was (%s) and no neighbour folder", async (state) => {
    const { base, root, out } = await vault();
    await identities(root);
    if (state === "leer") await mkdir(out);
    let count = 0;
    const run = direct(root, out, "Alpha", undefined, {
      write: async (path, data) => {
        if ((count += 1) === 2) throw new Error("Platte voll");
        await writeFile(path, data, "utf8");
      },
    });
    await expect(run).rejects.toMatchObject({ code: "schreiben_fehlgeschlagen" });
    expect(count).toBe(2);
    expect((await readdir(base)).sort()).toEqual(state === "leer" ? ["out", "vault"] : ["vault"]);
    expect(await files(out)).toEqual([]);
  });

  test("the list is written last; an existing file is never overwritten", async () => {
    const { root, out } = await vault();
    await identities(root);
    const written: string[] = [];
    await direct(root, out, "Alpha", undefined, { write: async (path, data) => (written.push(path), writeFile(path, data, "utf8")) });
    expect(written.at(-1)).toEndWith("lesestand.json");
    const exists = Object.assign(new Error("da"), { code: "EEXIST" });
    await expect(direct(root, `${out}2`, "Alpha", undefined, { write: async () => Promise.reject(exists) })).rejects.toMatchObject({ code: "pfad_kollision" });
  });

  test("paths differing only in case or Unicode form are a collision", () => {
    expect(() => assertDistinctPaths(["A/x.md", "A/y.md"])).not.toThrow();
    expect(() => assertDistinctPaths(["A/x.md", "a/X.md"])).toThrow(expect.objectContaining({ code: "pfad_kollision" }));
    expect(() => assertDistinctPaths(["A/ä.md", "A/a\u0308.md"])).toThrow(expect.objectContaining({ code: "pfad_kollision" }));
  });

  test("symlinks into a hidden area or out of the vault are not followed", async () => {
    const { base, root, out } = await vault();
    await identities(root);
    await put(base, "draussen/Fremd.md", released("FREMD"));
    await symlink(join(root, "Schule", "Gut.md"), join(root, "Arbeit", "Verknuepft.md"));
    await symlink(join(base, "draussen", "Fremd.md"), join(root, "Arbeit", "Fremd.md"));
    await symlink(join(root, "Schule"), join(root, "Arbeit", "Ordner"));
    await symlink(join(base, "draussen"), join(root, "Arbeit", "Aussen"));
    expect((await lesestand(root, out, ["--fuer", "Alpha"])).json.karten).toBe(3);
    expect(await words(out)).toEqual(["AGUT", "ANEU", "ASELBST"]);
  });

  test("target: no ../, no symlink, not in the vault, not around the vault", async () => {
    const { base, root } = await vault();
    await identities(root);
    await mkdir(join(base, "echt"));
    await symlink(join(base, "echt"), join(base, "link"));
    await symlink(root, join(base, "insvault"));
    for (const target of [`${base}/echt/../out`, join(base, "link"), join(root, "out"), join(root, "Arbeit"), root, base, join(base, "insvault", "neu")]) {
      expect(await lesestand(root, target, ["--fuer", "Alpha"])).toMatchObject({ code: 1, json: { code: "ordner_ungueltig" } });
    }
    expect(await readdir(join(base, "echt"))).toEqual([]);
    expect(await leftovers(base)).toEqual([]);
    expect(await leftovers(root)).toEqual([]);
  });

  test("a folder that is not empty, or a file, stays untouched", async () => {
    const { base, root, out } = await vault();
    await identities(root);
    await put(out, "alt.txt", "alt");
    expect(await lesestand(root, out, ["--fuer", "Alpha"])).toMatchObject({ code: 1, json: { code: "ordner_nicht_leer" } });
    expect(await files(out)).toEqual(["alt.txt"]);
    await put(base, "datei", "alt");
    expect(await lesestand(root, join(base, "datei"), ["--fuer", "Alpha"])).toMatchObject({ code: 1, json: { code: "ordner_ungueltig" } });
    expect(await readFile(join(base, "datei"), "utf8")).toBe("alt");
  });

  test("an empty target folder is filled; a missing vault is an error", async () => {
    const { base, root, out } = await vault();
    await identities(root);
    await mkdir(out);
    expect((await lesestand(root, out, ["--fuer", "Alpha"])).code).toBe(0);
    expect(await files(out)).toContain("lesestand.json");
    expect(await lesestand(join(base, "fehlt"), join(base, "x"), ["--fuer", "Alpha"])).toMatchObject({ code: 1, json: { code: "vault_fehlt" } });
  });

  test("the command is in the help", () => {
    expect(AGENT_USAGE).toContain("agent lesestand <vault> <ordner> [--fuer <agent>]");
  });
});
