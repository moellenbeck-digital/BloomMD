/**
 * Ticket #1507 (Option 3 aus #1465): In einem Bündel, dessen index.md `okf_version: "0.3"` deklariert, ist eine
 * `.md`-Datei ohne `type` (z. B. README.md) keine Seite. In 0.1/0.2 und ohne Versionsangabe bleibt sie eine Seite.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  declaredWikiVersion,
  getWikiStatus,
  lintWikiBundle,
  readWikiBundle,
  readWikiBundleFor,
  readWikiBundleLenient,
  regenerateWikiIndex,
  wikiPagesOf,
} from "./wiki";
import { callWikiAgentTool } from "./wiki-agent";
import { exportWikiBundle } from "./wiki-export";
import { searchWikiBundle } from "./wiki-search";

const README = "---\ntitle: Liesmich\n---\n# Liesmich\n\nNur hier steht das Wort Zebrawort.\n";
const ALPHA = "---\ntype: concept\nid: alpha\n---\n# Alpha\n\nTypisierte Seite.\n";
const NOW = new Date("2026-06-01T00:00:00Z");

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A bundle with README.md (no `type`) and concepts/alpha.md (typed); `index` is the complete text of index.md. */
async function bundle(index: string | null): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t1507-"));
  roots.push(root);
  await mkdir(join(root, "concepts"), { recursive: true });
  await writeFile(join(root, "README.md"), README, "utf8");
  await writeFile(join(root, "concepts/alpha.md"), ALPHA, "utf8");
  await writeFile(join(root, "log.md"), "---\ntype: log\n---\n# Wiki log\n", "utf8");
  if (index !== null) await writeFile(join(root, "index.md"), index, "utf8");
  return root;
}

const indexFor = (version: string | null) =>
  `---\ntype: index\ntitle: Test Wiki\n${version ? `okf_version: "${version}"\n` : ""}---\n# Test Wiki\n\n- [Alpha](./concepts/alpha.md)\n- [Liesmich](./README.md)\n`;

const paths = (pages: { path: string }[]) => pages.map((page) => page.path).sort();

describe("OKF v0.3: Datei ohne type ist keine Seite (#1507)", () => {
  test("readWikiBundle lässt die README.md weg, die typisierte Seite bleibt", async () => {
    const root = await bundle(indexFor("0.3"));
    expect(paths((await readWikiBundle(root)).pages)).toEqual(["concepts/alpha.md"]);
    expect(paths((await readWikiBundleLenient(root)).pages)).toEqual(["concepts/alpha.md"]);
    expect(paths((await readWikiBundleFor(root)).pages)).toEqual(["concepts/alpha.md"]);
  });

  test("Status: Seitenzahl zählt die README nicht, Lint meldet kein missing-type", async () => {
    const root = await bundle(indexFor("0.3"));
    const status = await getWikiStatus(root);
    expect(status.okfVersion).toBe("0.3");
    expect(status.pageCount).toBe(1);
    expect(status.statusCounts.draft + status.statusCounts.stable + status.statusCounts.deprecated).toBe(1);
    expect(status.issues.filter((issue) => issue.code === "missing-type")).toEqual([]);
    expect((await lintWikiBundle(root)).filter((issue) => issue.path === "README.md")).toEqual([]);
  });

  test("Suche findet weder Pfad noch Titel der README", async () => {
    const root = await bundle(indexFor("0.3"));
    const read = await readWikiBundle(root);
    expect(searchWikiBundle(read, { text: "readme" })).toEqual([]);
    expect(searchWikiBundle(read, { text: "liesmich" })).toEqual([]);
    expect(searchWikiBundle(read, { text: "alpha" }).map((hit) => hit.page.path)).toEqual(["concepts/alpha.md"]);
  });

  test("Agent-Werkzeuge: get_page liefert die README nicht, status zählt sie nicht", async () => {
    const root = await bundle(indexFor("0.3"));
    await expect(callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "README.md" })).rejects.toThrow("Wiki page not found: README.md");
    const alpha = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "concepts/alpha.md" });
    expect(alpha.isError).toBeUndefined();
    const status = await callWikiAgentTool(root, "knowledge_wiki_status", {});
    expect(status.value).toMatchObject({ pageCount: 1 });
  });

  test("Export: README.md weder als Datei noch in wiki.json noch im HTML", async () => {
    const root = await bundle(indexFor("0.3"));
    const out = join(await mkdtemp(join(tmpdir(), "bloommd-t1507-out-")), "out");
    roots.push(join(out, ".."));
    const result = await exportWikiBundle(root, out, { now: NOW });
    expect(result.pageCount).toBe(1);
    expect(result.files).not.toContain("README.md");
    expect(result.files).toContain("concepts/alpha.md");
    const data = JSON.parse(await readFile(join(out, "wiki.json"), "utf8")) as { pages: { path: string }[] };
    expect(data.pages.map((page) => page.path)).toEqual(["concepts/alpha.md"]);
    expect(await readFile(join(out, "index.html"), "utf8")).not.toContain("Zebrawort");
  });

  test("regenerateWikiIndex verlinkt die README nicht", async () => {
    const root = await bundle('---\ntype: index\ntitle: Test Wiki\nokf_version: "0.3"\n---\n# Test Wiki\n');
    const index = await regenerateWikiIndex(root);
    expect(index).toContain("./concepts/alpha.md");
    expect(index).not.toContain("README.md");
  });

  test("kaputtes Frontmatter in der index.md zählt wie „keine Version“: die README bleibt Seite", async () => {
    const root = await bundle("---\nokf_version: [0.3\n---\n# Test Wiki\n");
    expect(paths((await readWikiBundle(root)).pages)).toEqual(["README.md", "concepts/alpha.md"]);
    expect(declaredWikiVersion("---\nokf_version: [0.3\n---\n")).toBeNull();
  });
});

describe("OKF v0.1/v0.2 und ohne Version: unverändert (#1507)", () => {
  for (const version of ["0.1", "0.2", null, "0.4"]) {
    test(`okf_version ${version ?? "fehlt"}: alle Seiten bleiben, Seitenzahl 2`, async () => {
      const root = await bundle(indexFor(version));
      expect(paths((await readWikiBundle(root)).pages)).toEqual(["README.md", "concepts/alpha.md"]);
      const status = await getWikiStatus(root);
      expect(status.pageCount).toBe(2);
      expect(searchWikiBundle(await readWikiBundle(root), { text: "liesmich" }).map((hit) => hit.page.path)).toEqual(["README.md"]);
    });
  }

  test("ohne index.md bleibt die README eine Seite", async () => {
    const root = await bundle(null);
    expect(paths((await readWikiBundle(root)).pages)).toEqual(["README.md", "concepts/alpha.md"]);
  });

  test("Lint: missing-type bleibt und nennt „wird in v0.3 keine Seite“", async () => {
    for (const version of ["0.1", "0.2", null]) {
      const root = await bundle(indexFor(version));
      const issue = (await lintWikiBundle(root)).find((entry) => entry.code === "missing-type");
      expect(issue?.path).toBe("README.md");
      expect(issue?.message).toContain("wird in v0.3 keine Seite");
      expect(issue?.message).toContain("Every Wiki page needs a non-empty YAML type.");
    }
  });

  test("Export eines 0.2-Bündels enthält die README weiterhin", async () => {
    const root = await bundle(indexFor("0.2"));
    const out = join(await mkdtemp(join(tmpdir(), "bloommd-t1507-out-")), "out");
    roots.push(join(out, ".."));
    const result = await exportWikiBundle(root, out, { now: NOW });
    expect(result.pageCount).toBe(2);
    expect(result.files).toContain("README.md");
  });
});

describe("wikiPagesOf", () => {
  const pages = [{ type: "concept" }, { type: null }, { type: "" }];
  test("nur bei „0.3“ fallen Seiten ohne type weg", () => {
    expect(wikiPagesOf(pages, "0.3")).toEqual([{ type: "concept" }]);
    for (const version of ["0.1", "0.2", "0.4", "", null]) expect(wikiPagesOf(pages, version)).toHaveLength(3);
  });
});
