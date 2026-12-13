/** #950: the Wiki MCP server takes the rights of the asking agent from the vault registry of the bundle. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callWikiAgentTool } from "@bloommd/core/wiki-agent";
import { setAgentRights } from "./vault-agents";
import { wikiAgentRights } from "./wiki-rights";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function bundle(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-rights-"));
  roots.push(root);
  for (const area of ["offen", "intern"]) {
    await mkdir(join(root, area), { recursive: true });
    await writeFile(join(root, area, "seite.md"), `---\ntype: concept\ntitle: Seite ${area}\nsources:\n  - id: q\n    resource: q.md\n---\n# Seite ${area}\n\nTEXT-${area.toUpperCase()}\n`);
  }
  await writeFile(join(root, "index.md"), "---\ntype: index\nokf_version: \"0.2\"\n---\n# Index\n");
  await writeFile(join(root, "log.md"), "# Log\n");
  return root;
}

describe("wikiAgentRights", () => {
  test("without a key (variable not set) the caller is the person: no limit", async () => {
    expect(await wikiAgentRights(await bundle(), undefined)).toBeUndefined();
  });

  test("a key that is set but empty gets `kein`, not the person's view", async () => {
    const root = await bundle();
    for (const key of ["", "  ", "\t\n"]) {
      const rights = await wikiAgentRights(root, key);
      expect(rights?.access).toBe("kein");
      const status = await callWikiAgentTool(root, "knowledge_wiki_status", {}, { rights });
      expect((status.value as { pageCount: number }).pageCount).toBe(0);
      await expect(callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "offen/seite.md" }, { rights })).rejects.toThrow("Wiki page not found");
    }
  });

  test("a key gives the rights of its agent, and only for its areas", async () => {
    const root = await bundle();
    const { key } = await setAgentRights(join(root, ".bloommd"), "lena", { access: "kein", areas: { offen: "read" } });
    const rights = await wikiAgentRights(root, key);
    expect(rights).toMatchObject({ actor: "lena", access: "kein", areas: { offen: "read" } });
    const status = await callWikiAgentTool(root, "knowledge_wiki_status", {}, { rights });
    expect((status.value as { pageCount: number }).pageCount).toBe(1);
    await expect(callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "intern/seite.md" }, { rights })).rejects.toThrow("Wiki page not found: intern/seite.md");
  });

  test("an unknown key gets `kein`, also when the registry does not exist", async () => {
    const root = await bundle();
    const rights = await wikiAgentRights(root, "bmk_" + "A".repeat(43));
    expect(rights?.access).toBe("kein");
    const status = await callWikiAgentTool(root, "knowledge_wiki_status", {}, { rights });
    expect((status.value as { pageCount: number }).pageCount).toBe(0);
  });

  test("a right taken away applies to the next call", async () => {
    const root = await bundle();
    const { key } = await setAgentRights(join(root, ".bloommd"), "lena", { access: "kein", areas: { offen: "read" } });
    expect((await wikiAgentRights(root, key))?.areas).toEqual({ offen: "read" });
    await setAgentRights(join(root, ".bloommd"), "lena", { access: "kein", areas: {} });
    expect((await wikiAgentRights(root, key))?.areas).toEqual({});
  });
});
