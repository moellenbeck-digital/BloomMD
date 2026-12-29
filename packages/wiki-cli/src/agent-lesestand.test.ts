import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { contentRevision } from "@bloommd/core";
import { parseFrontmatter } from "@bloommd/core/frontmatter";
import { hashWikiBody } from "@bloommd/core/wiki";
import { agentVaultService, AGENT_USAGE, runAgentCli } from "./agent-cli";
import { assertDistinctPaths, exportLesestand, type LesestandOptions } from "./agent-lesestand";
import { VAULT_FILE_ACCESS } from "./knowledge-store";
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

/** How a card can name the map `dir/name`; each form gets its own keyword. */
type Form = [title: string, name: (word: string) => string, write: (dir: string, name: string) => { head?: string[]; body?: string }];
const plain = (word: string) => word;
const spaced = (word: string) => `${word} plan`;
const meta = (value: object) => ({ body: `\n## Knoten <!-- bloommd:id=k -->\n\n<!-- bloommd:meta=${JSON.stringify(value)} -->\n` });
const body = (text: string) => ({ body: `\n${text}\n` });
const head = (...lines: string[]) => ({ head: lines });
const percent = (text: string) => [...Buffer.from(text, "utf8")].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");

const FORMS: Form[] = [
  ["meta relations", plain, (d, n) => meta({ relations: [{ target: `${d}/${n}.md#n1`, label: "x" }] })],
  ["meta note", plain, (d, n) => meta({ note: `${d}/${n}` })],
  ["meta note, name only", plain, (_, n) => meta({ note: n })],
  ["header replaced_by", plain, (d, n) => head(`replaced_by: ${d}/${n}`)],
  ["header relations, texts", plain, (d, n) => head("relations:", `  - ${d}/${n}`)],
  ["header relations, objects", plain, (d, n) => head("relations:", `  - { target: ${d}/${n}.md, label: x }`)],
  ["header source", plain, (d, n) => head(`source: ${d}/${n}.md`)],
  ["header source as wiki link", plain, (d, n) => head(`source: "[[${d}/${n}]]"`)],
  ["header YAML escape", plain, (d, n) => head(`source: "${d}\\/${n}"`)],
  ["header unicode escape", plain, (d, n) => head(`herkunft: "${d}\\u002f${n}.md"`)],
  ["header other field", plain, (d, n) => head(`herkunft: ${d}/${n}`)],
  ["wiki link", plain, (d, n) => body(`[[${d}/${n}]]`)],
  ["embed", plain, (d, n) => body(`![[${d}/${n}]]`)],
  ["markdown link", plain, (d, n) => body(`[t](${d}/${n}.md)`)],
  ["relative link", plain, (d, n) => body(`[t](../${d}/${n}.md)`)],
  ["link with %20", spaced, (d, n) => body(`[t](${d}/${encodeURI(n)}.md)`)],
  ["anchor and alias", plain, (d, n) => body(`[[${d}/${n}#Titel|Alias]]`)],
  ["lower case", plain, (d, n) => body(`[[${d.toLowerCase()}/${n.toLowerCase()}]]`)],
  ["leading slash", plain, (d, n) => body(`[t](/${d}/${n}.md)`)],
  ["comment", plain, (d, n) => body(`<!-- [[${d}/${n}]] -->`)],
  ["angle brackets", spaced, (d, n) => body(`[t](<${d}/${n}.md>)`)],
  ["reference link", plain, (d, n) => body(`[t][r]\n\n[r]: ${d}/${n}.md`)],
  ["html link", plain, (d, n) => body(`<a href="${d}/${n}.md">t</a>`)],
  ["brackets in link text", plain, (d, n) => body(`[a [b] c](${d}/${n}.md)`)],
  ["single quoted title", plain, (d, n) => body(`[t](${d}/${n}.md 'Titel')`)],
  ["link over two lines", plain, (d, n) => body(`[t](\n${d}/${n}.md\n)`)],
  ["obsidian address", plain, (d, n) => body(`obsidian://open?vault=v&file=${d}%2F${n}`)],
  ["inline code", plain, (d, n) => body(`\`${d}/${n}.md\``)],
  ["all percent encoded", plain, (d, n) => body(`[t](${percent(`${d}/${n}.md`)})`)],
  ["backslash as separator", plain, (d, n) => body(`${d}\\${n}.md`)],
  ["backslash escape", (w) => `${w}_a`, (d, n) => body(`[t](${d}/${n.replace("_", "\\_")}.md)`)],
  ["entities", (w) => `${w} \u00fcber`, (d, n) => body(`${d}&#47;${n.replace("\u00fc", "&uuml;").replace(" ", "&#x20;")}.md`)],
  ["other unicode form", (w) => `${w} \u00fcber`, (d, n) => body(`[[${d}/${n}]]`.normalize("NFD"))],
  ["name only wiki link", plain, (_, n) => body(`[[${n}]]`)],
  ["name only with alias", plain, (_, n) => body(`![[${n}|Alias]]`)],
  ["path in a sentence", plain, (d, n) => body(`Siehe ${d}/${n}, dort.`)],
];
const keyword = (index: number) => `kw${String(index).padStart(2, "0")}x`;

/** A vault with one card per form in Arbeit, pointing into `dir`. */
async function formVault(dir: string) {
  const base = await temp();
  const root = join(base, "vault");
  const originals: string[] = [];
  for (const [index, [, name, write]] of FORMS.entries()) {
    const target = name(keyword(index));
    await put(root, `${dir}/${target}.md`, released(`ZIEL${index}`));
    const written = write(dir, target);
    const text = released(`KARTE${index}`, written.head ?? [], written.body ?? "");
    await put(root, `Arbeit/Karte${index}.md`, text);
    originals.push(text);
  }
  await agentKey(root, "Alpha", rights("Arbeit"));
  return { base, root, out: join(base, "out"), originals };
}

describe("references into unreadable areas", () => {
  test("no form names a hidden map anywhere in the folder; header and meta stay readable", async () => {
    const { root, out, originals } = await formVault("Geheim");
    expect((await lesestand(root, out, ["--fuer", "Alpha"])).json).toMatchObject({ ok: true, karten: FORMS.length });
    const leaked: string[] = [];
    for (const [index, [title]] of FORMS.entries()) {
      const written = await readFile(join(out, `Arbeit/Karte${index}.md`), "utf8");
      if (written.toLowerCase().includes(keyword(index)) || written.toLowerCase().includes(percent(keyword(index)))) leaked.push(title);
      const before = parseFrontmatter(originals[index]!).data;
      const after = parseFrontmatter(written).data;
      expect([title, Object.keys(after)]).toEqual([title, Object.keys(before)]);
      for (const [field, value] of Object.entries(before)) expect([title, field, Array.isArray(after[field]), typeof after[field]]).toEqual([title, field, Array.isArray(value), typeof value]);
      for (const [, json] of written.matchAll(/bloommd:meta=(\{.*\})\s*-->/g)) expect(() => JSON.parse(json!)).not.toThrow();
    }
    expect(leaked).toEqual([]);
    const all = await readFile(join(out, "lesestand.json"), "utf8");
    expect(all.toLowerCase()).not.toContain("kw");
  });

  test("the same forms pointing at a readable map stay as written", async () => {
    const { root, out, originals } = await formVault("Arbeit");
    expect((await lesestand(root, out, ["--fuer", "Alpha"])).code).toBe(0);
    const changed: string[] = [];
    for (const [index, [title]] of FORMS.entries()) if ((await readFile(join(out, `Arbeit/Karte${index}.md`), "utf8")) !== originals[index]) changed.push(title);
    expect(changed).toEqual([]);
  });

  test("reference fields to a map that does not exist are replaced too", async () => {
    const { root, out } = await vault();
    await identities(root);
    await put(root, "Arbeit/Weg.md", released("AGUT", ["replaced_by: Geheim/kwweg1", "relations:", "  - Geheim/kwweg2.md"], meta({ note: "Geheim/kwweg3", relations: [{ target: "Geheim/kwweg4.md#n" }] }).body));
    expect((await lesestand(root, out, ["--fuer", "Alpha"])).code).toBe(0);
    expect(await readFile(join(out, "Arbeit/Weg.md"), "utf8")).not.toContain("kwweg");
  });

  test("base right read with one locked area: a name of a hidden map goes, a name also visible stays", async () => {
    const { root, out } = await vault();
    await agentKey(root, "Gamma", { access: "read", areas: { Geheim: "kein" } });
    await put(root, "Geheim/kwnur.md", released("ZIELA"));
    await put(root, "Geheim/Doppelt.md", released("ZIELB"));
    await put(root, "Schule/Doppelt.md", released("ZIELC"));
    await put(root, "Arbeit/Namen.md", released("AGUT", [], "\n[[kwnur]] und [[Doppelt]] und kwnur im Satz\n"));
    expect((await lesestand(root, out, ["--fuer", "Gamma"])).code).toBe(0);
    expect(await readFile(join(out, "Arbeit/Namen.md"), "utf8")).toContain("\n[ausgeblendet] und [[Doppelt]] und kwnur im Satz\n");
  });
});

const logLines = async (root: string) => (await readFile(join(root, ".bloommd", "access-log.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>);
const lineKeys = (lines: Record<string, any>[]) => lines.map(({ agent, area, action, decision }) => `${agent} ${area} ${action} ${decision}`).sort();

describe("log, modes and errors", () => {
  test("--fuer writes the same log lines as a key, marked as read by the owner", async () => {
    const { base, root } = await vault();
    const { alpha } = await identities(root);
    await lesestand(root, join(base, "a"), [], alpha);
    const withKey = await logLines(root);
    await rm(join(root, ".bloommd", "access-log.jsonl"));
    await lesestand(root, join(base, "b"), ["--fuer", "alpha"]);
    const forAgent = await logLines(root);
    expect(withKey.length).toBeGreaterThan(0);
    expect(lineKeys(forAgent)).toEqual(lineKeys(withKey));
    expect([...new Set(forAgent.map((line) => line.tool))]).toEqual(["agent lesestand --fuer (Owner)"]);
  });

  test("--fuer with an unknown name logs the refusal", async () => {
    const { root, out } = await vault();
    await identities(root);
    await lesestand(root, out, ["--fuer", "Niemand"]);
    const lines = await logLines(root);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((line) => line.agent === "Niemand" && line.decision === "denied")).toBe(true);
  });

  test.skipIf(process.platform === "win32")("a new folder is private; an empty one keeps its mode", async () => {
    const { base, root } = await vault();
    await identities(root);
    const mode = async (path: string) => (await stat(path)).mode & 0o777;
    await mkdir(join(base, "eng"));
    await chmod(join(base, "eng"), 0o710);
    for (const name of ["eng", "neu"]) expect((await lesestand(root, join(base, name), ["--fuer", "Alpha"])).code).toBe(0);
    expect([await mode(join(base, "eng")), await mode(join(base, "neu"))]).toEqual([0o710, 0o700]);
  });

  test("a vault with more maps than are listed is an error", async () => {
    const { base, root, out } = await vault();
    await identities(root);
    for (const folder of ["Viel1", "Viel2"]) {
      await mkdir(join(root, folder));
      for (let at = 0; at < 5000; at += 500) await Promise.all(Array.from({ length: 500 }, (_, i) => writeFile(join(root, folder, `${at + i}.md`), "")));
    }
    expect(await lesestand(root, out, ["--fuer", "Alpha"])).toMatchObject({ code: 1, json: { code: "vault_zu_gross" } });
    expect(await files(out)).toEqual([]);
    expect(await leftovers(base)).toEqual([]);
  }, 60_000);

  test("a folder the sync service does not deliver is an error without its name", async () => {
    const { root, out } = await vault();
    await identities(root);
    await put(root, "Geheim/kwordner/X.md", released("ZIELA"));
    const real = VAULT_FILE_ACCESS;
    const vaultFiles = {
      ...real,
      retryDelaysMs: [],
      download: async () => {},
      readDir: async (dir: string) => {
        if (dir.endsWith("kwordner")) throw Object.assign(new Error("EDEADLK"), { code: "EDEADLK" });
        return readdir(dir, { withFileTypes: true });
      },
    };
    const error = await direct(root, out, "Alpha", undefined, { files: vaultFiles }).catch((thrown) => thrown);
    expect(error).toMatchObject({ code: "ordner_nicht_verfuegbar" });
    expect(error.message).not.toContain("kwordner");
    expect(await files(out)).toEqual([]);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("an unreadable folder in a hidden area is an error without its name", async () => {
    const { root, out } = await vault();
    await identities(root);
    await put(root, "Geheim/kwzu/X.md", released("ZIELA"));
    await chmod(join(root, "Geheim/kwzu"), 0o000);
    const result = await lesestand(root, out, ["--fuer", "Alpha"]).catch((thrown) => ({ code: -1, json: { code: String(thrown) } }));
    await chmod(join(root, "Geheim/kwzu"), 0o700);
    expect(result).toMatchObject({ code: 1, json: { code: "vault_nicht_lesbar" } });
    expect(JSON.stringify(result.json)).not.toMatch(/kwzu|Geheim/);
  });

  test("rights taken away between the boundary and the read name no path", async () => {
    const { root, out } = await vault();
    const { alpha } = await identities(root);
    const error = await exportLesestand({
      vault: root,
      ordner: out,
      fuer: undefined,
      key: alpha,
      agentService: async (dir, key) => {
        const service = await agentVaultService(dir, "Agent", key);
        const list = service.store.list.bind(service.store);
        service.store.list = async () => {
          const entries = await list();
          await setAgentRights(join(root, ".bloommd"), "Alpha", { access: "kein" });
          return entries;
        };
        return service;
      },
    }).catch((thrown) => thrown);
    expect(error).toMatchObject({ code: "rechte_geaendert" });
    expect(error.message).not.toContain("Arbeit/");
  });

  test("an area named like the list gives a clear error", async () => {
    const { base, root, out } = await vault();
    await agentKey(root, "Delta", rights("lesestand.json"));
    await put(root, "lesestand.json/X.md", released("AGUT"));
    expect(await lesestand(root, out, ["--fuer", "Delta"])).toMatchObject({ code: 1, json: { code: "name_reserviert" } });
    expect(await leftovers(base)).toEqual([]);
  });

  test("a log that cannot be written is an error and no folder", async () => {
    const { base, root, out } = await vault();
    await identities(root);
    await mkdir(join(root, ".bloommd", "access-log.jsonl"));
    const result = await lesestand(root, out, ["--fuer", "Alpha"]).catch((thrown) => ({ code: -1, json: { code: String(thrown) } }));
    expect(result).toMatchObject({ code: 1, json: { code: "protokoll_fehlgeschlagen" } });
    expect(await files(out)).toEqual([]);
    expect(await leftovers(base)).toEqual([]);
  });
});

describe("narrow target folders", () => {
  const skip = process.platform === "win32" || process.getuid?.() === 0;
  const mode = async (path: string) => (await stat(path)).mode & 0o777;

  test.skipIf(skip)("an empty target its owner cannot fill is refused before anything is written", async () => {
    const { base, root } = await vault();
    await identities(root);
    const seen: unknown[] = [];
    for (const narrow of [0o500, 0o555, 0o400]) {
      const target = join(base, `eng${narrow.toString(8)}`);
      await mkdir(target);
      await chmod(target, narrow);
      const result = await lesestand(root, target, ["--fuer", "Alpha"]).catch((thrown) => ({ code: -1, json: { code: String(thrown).slice(0, 40) } }));
      seen.push([result.code, result.json.code, await mode(target) === narrow]);
      await chmod(target, 0o700);
      seen.push(await files(target));
    }
    const left = await leftovers(base);
    for (const name of left) await chmod(join(base, name), 0o700);
    expect(seen).toEqual([1, 2, 3].flatMap(() => [[1, "ordner_ungueltig", true], []]));
    expect(left).toEqual([]);
  });

  test.skipIf(skip)("a failure after writing keeps mode and error, also when the neighbour folder turned narrow", async () => {
    const { base, root, out } = await vault();
    await identities(root);
    await mkdir(out);
    await chmod(out, 0o710);
    const error = await direct(root, out, "Alpha", undefined, {
      beforeCommit: async () => {
        for (const name of await leftovers(base)) await chmod(join(base, name), 0o500);
        throw new Error("Abbruch im Test");
      },
    }).catch((thrown) => thrown);
    const left = await leftovers(base);
    for (const name of left) await chmod(join(base, name), 0o700);
    expect(error).toMatchObject({ code: "schreiben_fehlgeschlagen" });
    expect(error.message).toContain("Abbruch im Test");
    expect([await mode(out), await files(out), left]).toEqual([0o710, [], []]);
  });

  test.skipIf(skip)("a neighbour folder that cannot be removed does not hide the error", async () => {
    const { base, root, out } = await vault();
    await identities(root);
    const error = await direct(root, out, "Alpha", undefined, {
      beforeCommit: async () => {
        await chmod(base, 0o500);
        throw new Error("Abbruch im Test");
      },
    }).catch((thrown) => thrown);
    await chmod(base, 0o700);
    expect(error).toMatchObject({ code: "schreiben_fehlgeschlagen" });
    expect(error.message).toContain("Abbruch im Test");
    expect(error.message).toContain(".lesestand-");
  });
});

describe("free text and relative paths", () => {
  test("free text in source and blockedBy stays, also with base right kein; real references go", async () => {
    const { root, out } = await vault();
    await identities(root);
    await put(root, "Geheim/kwfrei.md", released("ZIELA"));
    const texts = ["Ticket #1474", "Meeting 12/2026", "PR #12", "Freigabe Max/Tom"];
    const card = (word: string, value: string) => released(word, [`source: ${JSON.stringify(value)}`], meta({ blockedBy: value }).body);
    for (const [index, value] of texts.entries()) await put(root, `Arbeit/Frei${index}.md`, card("AGUT", value));
    const references = ["[[Geheim/kwfehlt1]]", "Geheim/kwfehlt2.md", "Geheim/kwfehlt3.md#n", "Geheim/kwfrei", "Geheim/kwfrei#n"];
    for (const [index, value] of references.entries()) await put(root, `Arbeit/Ref${index}.md`, card("ANEU", value));
    await put(root, "Arbeit/Streng.md", released("ASELBST", ["replaced_by: Geheim/kwfehlt4", "relations:", "  - Geheim/kwfehlt5"]));
    expect((await lesestand(root, out, ["--fuer", "Alpha"])).code).toBe(0);
    const changedTexts: string[] = [];
    for (const [index, value] of texts.entries()) if ((await readFile(join(out, `Arbeit/Frei${index}.md`), "utf8")) !== card("AGUT", value)) changedTexts.push(value);
    expect(changedTexts).toEqual([]);
    for (const index of references.keys()) expect(await readFile(join(out, `Arbeit/Ref${index}.md`), "utf8")).not.toMatch(/kwf/);
    expect(await readFile(join(out, "Arbeit/Streng.md"), "utf8")).not.toContain("kwfehlt");
  });

  test("a hidden map written relative to a nested folder is replaced; a readable one stays", async () => {
    const { root, out } = await vault();
    await agentKey(root, "Delta", rights("Team/Arbeit"));
    await put(root, "Team/Geheim/kwrel.md", released("ZIELA"));
    await put(root, "Team/Geheim/kwrel plan.md", released("ZIELB"));
    await put(root, "Team/Arbeit/Neben.md", released("ANEU"));
    const forms = ["[t][r]\n\n[r]: ../Geheim/kwrel.md", '<a href="../Geheim/kwrel.md">t</a>', "[t](<../Geheim/kwrel plan.md>)"];
    for (const [index, form] of forms.entries()) await put(root, `Team/Arbeit/Rel${index}.md`, released("AGUT", [], `\n${form}\n`));
    const readable = released("ASELBST", [], '\n<a href="../Arbeit/Neben.md">t</a>\n');
    await put(root, "Team/Arbeit/Sicht.md", readable);
    expect((await lesestand(root, out, ["--fuer", "Delta"])).code).toBe(0);
    const leaked: number[] = [];
    for (const index of forms.keys()) if ((await readFile(join(out, `Team/Arbeit/Rel${index}.md`), "utf8")).includes("kwrel")) leaked.push(index);
    expect(leaked).toEqual([]);
    expect(await readFile(join(out, "Team/Arbeit/Sicht.md"), "utf8")).toBe(readable);
  });
});
