/**
 * #982: Das Betreiberlog zeigt bei einem fehlgeschlagenen `apply` `partial` und `cause.code`, sonst nichts aus dem
 * Fehler: keinen Pfad, keinen Seiteninhalt, keinen Betriebssystemtext.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wikiApplyLogFields } from "./wiki";
import { callWikiAgentTool, type WikiAgentRights } from "./wiki-agent";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const rights: WikiAgentRights = { actor: "schreiber", access: "write", areas: {} };
const page = (id: string, text: string): string => `---\ntype: concept\nid: ${id}\nsources:\n  - id: docs:${id}\n---\n# ${id}\n\n${text}\n`;

async function bundle(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-982-"));
  roots.push(root);
  await mkdir(join(root, "offen"), { recursive: true });
  await writeFile(join(root, "offen", "seite.md"), page("seite", "Alt."), "utf8");
  await writeFile(join(root, "index.md"), "---\ntype: index\n---\n# Index\n", "utf8");
  return root;
}

async function logOfFailedApply(root: string, changes: Array<{ path: string; content: string }>, breakBundle: () => Promise<void>): Promise<string[]> {
  const proposal = (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: changes.map((change) => ({ ...change, reason: "t" })) })).value as Record<string, unknown>;
  await breakBundle();
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const approved = { ...proposal, approvedBy: "ada", approvedAt: new Date().toISOString() };
    await expect(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: approved }, { rights })).rejects.toThrow();
    return spy.mock.calls.map((call) => call.join(" "));
  } finally {
    spy.mockRestore();
  }
}

const PREFIX = "[BloomMD] Wiki apply failed for an actor with rights:";

describe("Betreiberlog bei fehlgeschlagenem apply", () => {
  test("Fehler vor dem ersten Schreiben: partial=false", async () => {
    const root = await bundle();
    const lines = await logOfFailedApply(root, [{ path: "offen/seite.md", content: page("seite", "Neu.") }], () =>
      writeFile(join(root, "index.md"), "---\ntype: index\n---\n# Index\n\n<!-- bloommd:index:end -->\n", "utf8"));
    expect(lines).toEqual([`${PREFIX} WikiApplyError partial=false cause.code=none`]);
  });

  test("Fehler nach dem ersten Schreiben: partial=true mit cause.code", async () => {
    const root = await bundle();
    // "neu" is a file, so the second page cannot be created.
    await writeFile(join(root, "neu"), "Datei", "utf8");
    const lines = await logOfFailedApply(root, [
      { path: "offen/seite.md", content: page("seite", "Neu.") },
      { path: "neu/zwei.md", content: page("zwei", "Zwei.") },
    ], async () => {});
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^\\${PREFIX} WikiApplyError partial=true cause\\.code=(ENOTDIR|EEXIST)$`));
  });

  test("ein code, der kein Fehlerschlüssel ist, wird nicht ausgegeben", () => {
    expect(wikiApplyLogFields(new Error("x", { cause: { code: "/srv/wiki/geheim.md" } }))).toBe("partial=false cause.code=none");
  });
});
