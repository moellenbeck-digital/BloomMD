/**
 * Bereichsrechte, Korrekturrunde 2 (#950):
 *  A) `knowledge_wiki_approve` prüft das Recht auf die Seiten des Vorschlags, bevor die Reviewerliste gelesen wird;
 *     die Fehlermeldung nennt für Akteure ohne Recht weder Reviewerliste noch Seiteninhalte.
 *  B) Ein Lesefehler des Betriebssystems auf einer Seite in einem gesperrten Bereich ändert die Antwort für erlaubte
 *     Seiten nicht, und kein Fehlertext nennt den gesperrten Pfad.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callWikiAgentTool, type WikiAgentRights } from "./wiki-agent";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await chmod(join(root, "gesperrt", "kaputt.md"), 0o644).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

const page = (title: string, extra = ""): string => `---\ntype: concept\nid: ${title.toLowerCase()}\nsources:\n  - id: docs:${title.toLowerCase()}\n${extra}---\n# ${title}\n\nText ${title}.\n`;

async function bundle(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-r2-"));
  roots.push(root);
  await mkdir(join(root, "offen"), { recursive: true });
  await mkdir(join(root, "gesperrt"), { recursive: true });
  await writeFile(join(root, "offen", "seite.md"), page("Offen"), "utf8");
  await writeFile(join(root, "gesperrt", "seite.md"), page("Gesperrt"), "utf8");
  await writeFile(join(root, "gesperrt", "kaputt.md"), page("Kaputt"), "utf8");
  await writeFile(join(root, "index.md"), "---\ntype: index\nreviewers:\n  - geheime-prueferin\n---\n# Index\n", "utf8");
  return root;
}

const rechte = (actor: string, access: WikiAgentRights["access"], areas: Record<string, WikiAgentRights["access"]> = {}): WikiAgentRights => ({ actor, access, areas });

describe("A: approve prüft das Bereichsrecht vor der Reviewerliste", () => {
  test("ohne Recht auf die Seite: Ablehnung ohne Reviewerliste, ohne Inhalt, und ohne Reviewerprüfung", async () => {
    const root = await bundle();
    const proposed = await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: "gesperrt/seite.md", content: page("Gesperrt", "").replace("Text Gesperrt.", "Neu."), reason: "t" }] });
    const proposal = proposed.value;
    const leser = rechte("leser", "kein", { offen: "write" });
    const error = await callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "irgendwer" }, { rights: leser }).then(() => null, (e: Error) => e);
    expect(error).not.toBeNull();
    expect(error!.message).toContain("No right");
    for (const spur of ["geheime-prueferin", "Allowed", "reviewers", "index.md", "Text Gesperrt", "Neu."]) expect(error!.message).not.toContain(spur);
  });

  test("mit Recht, aber nicht auf der Reviewerliste: Ablehnung ohne die Liste", async () => {
    const root = await bundle();
    const proposal = (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: "offen/seite.md", content: page("Offen").replace("Text Offen.", "Neu."), reason: "t" }] })).value;
    const schreiber = rechte("schreiber", "kein", { offen: "write" });
    const error = await callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "irgendwer" }, { rights: schreiber }).then(() => null, (e: Error) => e);
    expect(error).not.toBeNull();
    expect(error!.message).toContain("irgendwer");
    expect(error!.message).not.toContain("geheime-prueferin");
  });

  test("eine Person (ohne Rechte im Aufruf) bekommt weiter die Liste und die Freigabe wie bisher", async () => {
    const root = await bundle();
    const proposal = (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: "offen/seite.md", content: page("Offen").replace("Text Offen.", "Neu."), reason: "t" }] })).value;
    await expect(callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "irgendwer" })).rejects.toThrow("geheime-prueferin");
    const ok = await callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "geheime-prueferin" });
    expect(ok.value).toMatchObject({ reviewerChecked: true });
  });

  test("mit Schreibrecht und gelisteter Reviewerin: Freigabe geht durch", async () => {
    const root = await bundle();
    const proposal = (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: "offen/seite.md", content: page("Offen").replace("Text Offen.", "Neu."), reason: "t" }] })).value;
    const ok = await callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "geheime-prueferin" }, { rights: rechte("schreiber", "kein", { offen: "write" }) });
    expect(ok.value).toMatchObject({ reviewerChecked: true });
  });
});

describe("B: ein Lesefehler im gesperrten Bereich ändert die Antwort für erlaubte Seiten nicht", () => {
  test.skipIf(process.getuid?.() === 0)("get_page: erlaubte Seite kommt zurück; Fehlertexte nennen den gesperrten Pfad nicht", async () => {
    const root = await bundle();
    await chmod(join(root, "gesperrt", "kaputt.md"), 0o000);
    const leser = rechte("leser", "kein", { offen: "read" });

    const erlaubt = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "offen/seite.md" }, { rights: leser });
    expect((erlaubt.value as { content: string }).content).toContain("Text Offen.");

    const gesperrt = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "gesperrt/kaputt.md" }, { rights: leser }).then(() => null, (e: Error) => e);
    expect(gesperrt).not.toBeNull();
    // Antwortet wie auf eine Seite, die es nicht gibt; nichts vom Betriebssystem, kein Wurzelpfad.
    const fehlt = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "gesperrt/gibtsnicht.md" }, { rights: leser }).then(() => null, (e: Error) => e);
    expect(gesperrt!.message.replace("kaputt", "X")).toBe(fehlt!.message.replace("gibtsnicht", "X"));
    for (const spur of [root, "EACCES", "permission", "could not be read"]) expect(gesperrt!.message).not.toContain(spur);

    const status = await callWikiAgentTool(root, "knowledge_wiki_status", {}, { rights: leser });
    expect(JSON.stringify(status.value)).not.toContain("kaputt");
  });

  test.skipIf(process.getuid?.() === 0)("ein nicht lesbarer Ordner im gesperrten Bereich bricht die Antwort ebenfalls nicht ab", async () => {
    const root = await bundle();
    await mkdir(join(root, "gesperrt", "tief"), { recursive: true });
    await writeFile(join(root, "gesperrt", "tief", "x.md"), page("Tief"), "utf8");
    await chmod(join(root, "gesperrt", "tief"), 0o000);
    try {
      const erlaubt = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "offen/seite.md" }, { rights: rechte("leser", "kein", { offen: "read" }) });
      expect((erlaubt.value as { content: string }).content).toContain("Text Offen.");
    } finally {
      await chmod(join(root, "gesperrt", "tief"), 0o755);
    }
  });

  test.skipIf(process.getuid?.() === 0)("ein Lesefehler auf einer erlaubten Nachbarseite lässt get_page nicht scheitern; die Seite selbst ist ein Fehler ohne Betriebssystem-Pfad", async () => {
    const root = await bundle();
    await chmod(join(root, "gesperrt", "kaputt.md"), 0o000);
    const rights = rechte("leser", "read");
    const nachbar = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "offen/seite.md" }, { rights });
    expect((nachbar.value as { content: string }).content).toContain("Text Offen.");
    const error = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "gesperrt/kaputt.md" }, { rights }).then(() => null, (e: Error) => e);
    expect(error).not.toBeNull();
    expect(error!.message).toContain("gesperrt/kaputt.md");
    expect(error!.message).not.toContain(root);
  });
});
