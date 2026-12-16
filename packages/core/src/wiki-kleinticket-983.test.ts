/**
 * #983: Schreibfehler bei `apply`. Vor der ersten geschriebenen Seite bleibt die Platte unverändert und die Meldung
 * sagt das; danach meldet `apply` einen möglichen Teilzustand, auch bei mehreren Fehlerquellen.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { applyWikiProposal, WikiApplyError, type WikiProposal } from "./wiki";
import { callWikiAgentTool, type WikiAgentRights } from "./wiki-agent";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const TEILZUSTAND = "Apply failed; the wiki may be partially updated. Check the wiki state before retrying.";
const UNVERAENDERT = "Apply failed before any page was written; the wiki was not changed.";
const rights: WikiAgentRights = { actor: "schreiber", access: "write", areas: {} };
const page = (id: string, text: string): string => `---\ntype: concept\nid: ${id}\nsources:\n  - id: docs:${id}\n---\n# ${id}\n\n${text}\n`;

async function bundle(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-983-"));
  roots.push(root);
  await mkdir(join(root, "offen"), { recursive: true });
  await writeFile(join(root, "offen", "seite.md"), page("seite", "Alt."), "utf8");
  await writeFile(join(root, "index.md"), "---\ntype: index\n---\n# Index\n", "utf8");
  await writeFile(join(root, "log.md"), "# Log\n", "utf8");
  return root;
}

/** Every file and folder of the bundle with its content, so that leftovers of a failed write show up too. */
async function platte(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.map(async (entry) => {
    const path = join(entry.parentPath, entry.name);
    return [relative(root, path), entry.isDirectory() ? "<folder>" : await readFile(path, "utf8")] as const;
  });
  return Object.fromEntries(await Promise.all(files));
}

async function freigegeben(root: string, paths: string[]): Promise<WikiProposal> {
  const changes = paths.map((path, i) => ({ path, content: page(i === 0 ? "seite" : `seite${i}`, "Neu."), reason: "t" }));
  const proposal = (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes })).value as WikiProposal;
  return { ...proposal, approvedBy: "ada", approvedAt: new Date().toISOString() };
}

/** The message an agent gets and the `partial` flag a person's route gets, each on a fresh attempt. */
async function scheitern(paths: string[], stoerung: (root: string) => Promise<unknown>): Promise<Array<{ message: string; partial: boolean | null; vorher: Record<string, string>; nachher: Record<string, string> }>> {
  const wege = [
    (root: string, proposal: WikiProposal) => callWikiAgentTool(root, "knowledge_wiki_apply", { proposal }, { rights }),
    (root: string, proposal: WikiProposal) => applyWikiProposal(root, proposal),
  ];
  return Promise.all(wege.map(async (weg) => {
    const root = await bundle();
    const proposal = await freigegeben(root, paths);
    await stoerung(root);
    const vorher = await platte(root);
    const error = await weg(root, proposal).then(() => null, (e: Error) => e);
    return { message: error?.message ?? "", partial: error instanceof WikiApplyError ? error.partial : null, vorher, nachher: await platte(root) };
  }));
}

describe("Schreibfehler bei der ersten Seite: nichts geschrieben", () => {
  const faelle: Array<[string, string, (root: string) => Promise<unknown>]> = [
    // "neu" is a file, so the folder of the page cannot be created.
    ["Ordner nicht anlegbar", "neu/seite.md", (root) => writeFile(join(root, "neu"), "Datei", "utf8")],
    // A folder sits where the page belongs, so the finished temporary file cannot be moved there.
    ["Umbenennen scheitert", "ziel.md", (root) => mkdir(join(root, "ziel.md"))],
  ];
  for (const [fall, path, stoerung] of faelle) {
    test(`${fall}: partial=false, Meldung und Plattenzustand passen`, async () => {
      const [agent, person] = await scheitern([path, "offen/seite.md"], stoerung);
      expect(agent!.message).toBe(UNVERAENDERT);
      expect(agent!.nachher).toEqual(agent!.vorher);
      expect(person!.partial).toBe(false);
      expect(person!.nachher).toEqual(person!.vorher);
    });
  }
});

describe("gemischte Fehler nach der ersten geschriebenen Seite", () => {
  test("Seite 2 scheitert, das Log wäre auch nicht schreibbar: Seite 1 steht, Index und Log unberührt", async () => {
    const [agent, person] = await scheitern(["offen/seite.md", "neu/zwei.md"], async (root) => {
      await writeFile(join(root, "neu"), "Datei", "utf8");
      await rm(join(root, "log.md"));
      await mkdir(join(root, "log.md"));
    });
    expect(agent!.message).toBe(TEILZUSTAND);
    expect(person!.partial).toBe(true);
    for (const { vorher, nachher } of [agent!, person!]) {
      expect(nachher["offen/seite.md"]).toContain("Neu.");
      const ohneSeite1: Record<string, string> = { ...nachher, "offen/seite.md": vorher["offen/seite.md"]! };
      expect(ohneSeite1).toEqual(vorher);
    }
  });

  test("alle Seiten geschrieben, dann scheitert das Log: Teilzustand", async () => {
    const [agent, person] = await scheitern(["offen/seite.md", "offen/zwei.md"], async (root) => {
      await rm(join(root, "log.md"));
      await mkdir(join(root, "log.md"));
    });
    expect(agent!.message).toBe(TEILZUSTAND);
    expect(person!.partial).toBe(true);
    for (const { vorher, nachher } of [agent!, person!]) {
      expect(nachher["offen/seite.md"]).toContain("Neu.");
      expect(nachher["offen/zwei.md"]).toContain("Neu.");
      expect(nachher["index.md"]).not.toBe(vorher["index.md"]);
    }
  });
});

test("Scheitert auch das Aufräumen, bleibt der Schreibfehler die Ursache", async () => {
  const root = await bundle();
  // 230 characters fit as a page name; the temporary name next to it does not, so writing and removing both fail.
  const proposal = await freigegeben(root, [`${"a".repeat(230)}.md`]);
  const error = await applyWikiProposal(root, proposal).then(() => null, (e: Error) => e);
  expect(error).toBeInstanceOf(WikiApplyError);
  expect((error as WikiApplyError).partial).toBe(false);
  expect(error!.message).toContain("ENAMETOOLONG");
  expect(error!.message).not.toMatch(/\brm\b/);
});
