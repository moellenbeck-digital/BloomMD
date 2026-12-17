/**
 * #979: Ein Änderungseintrag ohne Pfad (`null`, Zahl, String, Objekt) ergibt eine lesbare Meldung statt eines
 * TypeError-Texts, bei `propose`, `approve` und `apply`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callWikiAgentTool, type WikiAgentRights } from "./wiki-agent";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const rights: WikiAgentRights = { actor: "schreiber", access: "write", areas: {} };
const fail = (run: Promise<unknown>): Promise<Error | null> => run.then(() => null, (error: Error) => error);

async function bundle(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-979-"));
  roots.push(root);
  await writeFile(join(root, "index.md"), "---\ntype: index\n---\n# Index\n", "utf8");
  return root;
}

const entries: Array<[string, unknown]> = [
  ["null", null],
  ["Zahl", 5],
  ["String", "seite.md"],
  ["Objekt ohne Pfad", { content: "x", reason: "t" }],
];

describe("Änderungseintrag ohne Pfad", () => {
  for (const [name, entry] of entries) {
    test(`propose mit Rechte-Kontext, Eintrag ${name}`, async () => {
      const root = await bundle();
      const error = await fail(callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [entry] }, { rights }));
      expect(error?.message).toBe("Wiki change needs a path.");
    });

    test(`propose ohne Rechte-Kontext, Eintrag ${name}`, async () => {
      const root = await bundle();
      const error = await fail(callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [entry] }));
      expect(error?.message).toBe("Wiki change needs a path.");
    });

    test(`approve mit Rechte-Kontext, Eintrag ${name}`, async () => {
      const root = await bundle();
      const proposal = { id: "p1", createdAt: new Date().toISOString(), changes: [entry], diff: "" };
      const error = await fail(callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "ada" }, { rights }));
      expect(error?.message).toBe("Wiki change needs a path.");
    });

    test(`approve und apply ohne Rechte-Kontext, Eintrag ${name}`, async () => {
      const root = await bundle();
      const proposal = { version: 1, id: "p1", createdAt: new Date().toISOString(), changes: [entry] };
      const approve = await fail(callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "ada" }));
      expect(approve?.message).toBe("Wiki change needs a path.");
      const approved = { ...proposal, approvedBy: "ada", approvedAt: new Date().toISOString() };
      const apply = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: approved }));
      expect(apply?.message).toBe("Wiki change needs a path.");
    });
  }
});
