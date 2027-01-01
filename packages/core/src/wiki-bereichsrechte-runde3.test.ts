/**
 * Bereichsrechte, Korrekturrunde 3 (#950):
 *  A) `knowledge_wiki_apply` nennt einem Akteur mit Rechte-Kontext die Reviewerliste nicht, auch nicht bei defektem `index.md`.
 *     `knowledge_wiki_approve` ersetzt dort jeden Fehler der Reviewerprüfung durch die allgemeine Meldung.
 *  B) Mit Rechte-Kontext braucht ein Vorschlag mindestens eine Seite (`changes` ist ein nicht leeres Array), sonst ist die
 *     Rechteprüfung leer erfüllt und `approve`/`apply` würden die Reviewerliste preisgeben.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callWikiAgentTool, type WikiAgentRights } from "./wiki-agent";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const page = (title: string): string => `---\ntype: concept\nid: ${title.toLowerCase()}\nsources:\n  - id: docs:${title.toLowerCase()}\n---\n# ${title}\n\nText ${title}.\n`;
const rechte = (actor: string, access: WikiAgentRights["access"], areas: Record<string, WikiAgentRights["access"]> = {}): WikiAgentRights => ({ actor, access, areas });

async function bundle(index = "---\ntype: index\nreviewers:\n  - geheime-prueferin\n---\n# Index\n"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-r3-"));
  roots.push(root);
  await mkdir(join(root, "offen"), { recursive: true });
  await writeFile(join(root, "offen", "seite.md"), page("Offen"), "utf8");
  await writeFile(join(root, "index.md"), index, "utf8");
  return root;
}

async function proposalFor(root: string): Promise<unknown> {
  return (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: "offen/seite.md", content: page("Offen").replace("Text Offen.", "Neu."), reason: "t" }] })).value;
}
const fail = (run: Promise<unknown>): Promise<Error | null> => run.then(() => null, (e: Error) => e);
const spuren = ["geheime-prueferin", "Allowed", "reviewers", "index.md"];

describe("A: apply und approve nennen die Reviewerliste einem Akteur nicht", () => {
  test("apply mit Schreibrecht, aber nicht gelistetem Reviewer: Ablehnung ohne Liste", async () => {
    const root = await bundle();
    const proposal = (await proposalFor(root)) as Record<string, unknown>;
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "irgendwer", approvedAt: new Date().toISOString() } }, { rights: rechte("schreiber", "kein", { offen: "write" }) }));
    expect(error).not.toBeNull();
    expect(error!.message).toContain("irgendwer");
    for (const spur of spuren) expect(error!.message).not.toContain(spur);
  });

  test("apply: eine Person (ohne Rechte-Kontext) bekommt die Liste wie bisher", async () => {
    const root = await bundle();
    const proposal = (await proposalFor(root)) as Record<string, unknown>;
    await expect(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "irgendwer", approvedAt: new Date().toISOString() } })).rejects.toThrow("geheime-prueferin");
  });

  test("apply mit Schreibrecht und gelisteter Reviewerin: wird angewendet", async () => {
    const root = await bundle();
    const proposal = (await proposalFor(root)) as Record<string, unknown>;
    const result = await callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "geheime-prueferin", approvedAt: new Date().toISOString() } }, { rights: rechte("schreiber", "kein", { offen: "write" }) });
    expect(JSON.stringify(result.value)).toContain("offen/seite.md");
  });

  test("approve und apply bei defektem index.md: kein YAML-Ausschnitt in der Antwort", async () => {
    const root = await bundle("---\ntype: index\nreviewers: [unterminated\n  - : : geheim-snippet\n---\n# Index\n");
    const proposal = (await proposalFor(root)) as Record<string, unknown>;
    const schreiber = rechte("schreiber", "kein", { offen: "write" });
    const approve = await fail(callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "irgendwer" }, { rights: schreiber }));
    const apply = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "irgendwer", approvedAt: new Date().toISOString() } }, { rights: schreiber }));
    for (const error of [approve, apply]) {
      expect(error).not.toBeNull();
      for (const spur of [...spuren, "geheim-snippet", "unterminated"]) expect(error!.message).not.toContain(spur);
    }
  });
});

describe("B: Vorschlag ohne Seiten wird mit Rechte-Kontext abgelehnt", () => {
  const leer: Array<[string, unknown]> = [["leere Liste", []], ["fehlend", undefined], ["keine Liste", "x"]];
  for (const [name, changes] of leer) {
    test(`approve und apply lehnen ab (${name}), ohne die Liste zu nennen`, async () => {
      const root = await bundle();
      const proposal = { version: 1, id: "p", ...(changes === undefined ? {} : { changes }) };
      const kein = rechte("leer", "kein");
      const approve = await fail(callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "geheime-prueferin" }, { rights: kein }));
      const apply = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "irgendwer", approvedAt: new Date().toISOString() } }, { rights: kein }));
      for (const error of [approve, apply]) {
        expect(error).not.toBeNull();
        for (const spur of spuren) expect(error!.message).not.toContain(spur);
      }
      // Kein Orakel: Ein gelisteter Name darf nicht anders antworten als ein ungelisteter.
      const gelistet = await fail(callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "irgendwer" }, { rights: kein }));
      expect(approve!.message.replace("geheime-prueferin", "X")).toBe(gelistet!.message.replace("irgendwer", "X"));
    });
  }

  test("eine Person (ohne Rechte-Kontext) behält das bisherige Verhalten", async () => {
    const root = await bundle();
    const ok = await callWikiAgentTool(root, "knowledge_wiki_approve", { proposal: { version: 1, id: "p", changes: [] }, reviewer: "geheime-prueferin" });
    expect(ok.value).toMatchObject({ reviewerChecked: true });
  });
});
