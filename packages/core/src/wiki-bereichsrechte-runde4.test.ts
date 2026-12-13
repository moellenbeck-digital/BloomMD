/**
 * Bereichsrechte, Korrekturrunde 4 (#950):
 *  A) Mit Rechte-Kontext verlangt `knowledge_wiki_apply` für `approvedBy` einen nicht leeren String. Jeder andere Wert
 *     (Zahl, Wahrheitswert, Liste, Objekt, leer, fehlend) bekommt dieselbe allgemeine Meldung wie die anderen Reviewerfehler.
 *  B) Fehler aus dem Anwenden werden einem Akteur mit Rechte-Kontext nach Klasse mit fester, neutraler Meldung gezeigt:
 *     Reviewerfehler (allgemeine Reviewer-Meldung), Quelle geändert, Validierung, Schreib-/Indexfehler (Teilzustand), unbekannt.
 *  C) Eine Person (ohne Rechte-Kontext) behält das bisherige Verhalten.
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

async function bundle(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-r4-"));
  roots.push(root);
  await mkdir(join(root, "offen"), { recursive: true });
  await writeFile(join(root, "offen", "seite.md"), page("Offen"), "utf8");
  await writeFile(join(root, "index.md"), "---\ntype: index\nreviewers:\n  - geheime-prueferin\n---\n# Index\n", "utf8");
  return root;
}

async function proposalFor(root: string): Promise<Record<string, unknown>> {
  return (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: "offen/seite.md", content: page("Offen").replace("Text Offen.", "Neu."), reason: "t" }] })).value as Record<string, unknown>;
}
const fail = (run: Promise<unknown>): Promise<Error | null> => run.then(() => null, (e: Error) => e);
const spuren = ["geheime-prueferin", "Allowed", "reviewers", "index.md"];
const jetzt = (): string => new Date().toISOString();

const akteure: Array<[string, WikiAgentRights]> = [
  ["mit Teilrecht", rechte("schreiber", "kein", { offen: "write" })],
  ["mit Schreibrecht überall", rechte("voll", "write")],
];

describe("A: approvedBy muss mit Rechte-Kontext ein nicht leerer String sein", () => {
  const werte: Array<[string, unknown]> = [
    ["Zahl", 5],
    ["Wahrheitswert", true],
    ["Liste", ["x"]],
    ["Objekt", { a: 1 }],
    ["leerer String", ""],
    ["fehlend", undefined],
  ];
  for (const [akteur, rights] of akteure) {
    for (const [name, wert] of werte) {
      test(`apply ${akteur}, approvedBy = ${name}: allgemeine Meldung ohne Liste`, async () => {
        const root = await bundle();
        const proposal = await proposalFor(root);
        const approvedBy = wert === undefined ? {} : { approvedBy: wert };
        const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, ...approvedBy, approvedAt: jetzt() } }, { rights }));
        expect(error).not.toBeNull();
        for (const spur of spuren) expect(error!.message).not.toContain(spur);
        // Dieselbe Meldung wie bei einem nicht gelisteten Namen (bis auf den Namen selbst).
        const ungelistet = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "irgendwer", approvedAt: jetzt() } }, { rights }));
        expect(error!.message.replace(/Reviewer "[^"]*"/, "Reviewer X")).toBe(ungelistet!.message.replace(/Reviewer "[^"]*"/, "Reviewer X"));
      });
    }
  }

  test("apply ohne Recht auf die Seite, approvedBy = Zahl: keine Liste", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: 5, approvedAt: jetzt() } }, { rights: rechte("leer", "kein") }));
    expect(error).not.toBeNull();
    for (const spur of spuren) expect(error!.message).not.toContain(spur);
  });

  test("apply mit gelisteter Reviewerin als String wird weiter angewendet", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    const result = await callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "geheime-prueferin", approvedAt: jetzt() } }, { rights: akteure[0]![1] });
    expect(JSON.stringify(result.value)).toContain("offen/seite.md");
  });
});

describe("B: Fehler beim Anwenden werden mit Rechte-Kontext nach Klasse mit fester, neutraler Meldung gemeldet", () => {
  const NICHT_GUELTIG = "Proposal is not valid for apply.";
  const QUELLE_GEAENDERT = "Source changed since proposal creation.";
  const TEILZUSTAND = "Apply failed; the wiki may be partially updated. Check the wiki state before retrying.";
  const UNVERAENDERT = "Apply failed before any page was written; the wiki was not changed.";
  const ALLGEMEIN = "Apply failed. The proposal could not be applied.";
  // Nichts davon darf in einer Meldung an den Akteur stehen: Pfade, Systemtext, Liste, YAML-Ausschnitt.
  const fremdspuren = [...spuren.filter((eintrag) => eintrag !== "geheime-prueferin"), "offen/", "seite.md", "neu", "NUL", "ENOTDIR", "EEXIST", "ENOENT", "bloommd-wiki-r4", "tmp", "TypeError", "frontmatter", "marker", "Markierung", "hash"];
  const ohneSpuren = (message: string): void => {
    for (const spur of fremdspuren) expect(message).not.toContain(spur);
  };

  test("Reviewerfehler: nicht gelisteter Name bekommt die allgemeine Reviewer-Meldung ohne Liste", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "irgendwer", approvedAt: jetzt() } }, { rights: akteure[0]![1] }));
    expect(error).not.toBeNull();
    expect(error!.message).toBe('Reviewer "irgendwer" is not permitted to approve.');
    ohneSpuren(error!.message);
  });

  test("Quelle seit Vorschlag geändert: feste Meldung ohne Pfad", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    await writeFile(join(root, "offen", "seite.md"), page("Offen").replace("Text Offen.", "Anders."), "utf8");
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "geheime-prueferin", approvedAt: jetzt() } }, { rights: akteure[0]![1] }));
    expect(error).not.toBeNull();
    expect(error!.message).toBe(QUELLE_GEAENDERT);
    ohneSpuren(error!.message);
  });

  test("Hash-/Validierungsfehler (Inhalt verändert, NUL-Byte): feste Meldung, kein Orakel über die Prüfung", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    const changes = (proposal.changes as Array<Record<string, unknown>>).map((change) => ({ ...change, content: "verändert\u0000" }));
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, changes, approvedBy: "geheime-prueferin", approvedAt: jetzt() } }, { rights: akteure[0]![1] }));
    expect(error).not.toBeNull();
    expect(error!.message).toBe(NICHT_GUELTIG);
    ohneSpuren(error!.message);
  });

  test("Seite ohne frontmatter.type: dieselbe feste Validierungsmeldung", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    const inhalt = "# Ohne Typ\n";
    const { createHash } = await import("node:crypto");
    const hash = (text: string): string => createHash("sha256").update(text).digest("hex");
    const changes = (proposal.changes as Array<Record<string, unknown>>).map((change) => ({ ...change, content: inhalt, afterHash: hash(inhalt) }));
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, changes, approvedBy: "geheime-prueferin", approvedAt: jetzt() } }, { rights: akteure[0]![1] }));
    expect(error).not.toBeNull();
    expect(error!.message).toBe(NICHT_GUELTIG);
    ohneSpuren(error!.message);
  });

  test("Fehlende Freigabezeit: feste Validierungsmeldung", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "geheime-prueferin" } }, { rights: akteure[0]![1] }));
    expect(error).not.toBeNull();
    expect(error!.message).toBe(NICHT_GUELTIG);
  });

  test("Schreibfehler mitten im Vorgang: Hinweis auf möglichen Teilzustand, ohne Pfad und Systemtext", async () => {
    const root = await bundle();
    // "neu" ist eine Datei: die zweite Seite kann nicht angelegt werden, die erste ist dann schon geschrieben.
    await writeFile(join(root, "neu"), "Datei", "utf8");
    const proposal = (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [
      { path: "offen/seite.md", content: page("Offen").replace("Text Offen.", "Neu."), reason: "t" },
      { path: "neu/seite2.md", content: page("Zwei"), reason: "t" },
    ] })).value as Record<string, unknown>;
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "geheime-prueferin", approvedAt: jetzt() } }, { rights: akteure[1]![1] }));
    expect(error).not.toBeNull();
    expect(error!.message).toBe(TEILZUSTAND);
    ohneSpuren(error!.message);
    // Der Teilzustand besteht wirklich: die erste Seite ist geschrieben.
    const { readFile } = await import("node:fs/promises");
    expect(await readFile(join(root, "offen", "seite.md"), "utf8")).toContain("Neu.");
  });

  test("Indexfehler vor dem ersten Schreiben: feste Meldung, Wiki unverändert", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    await writeFile(join(root, "index.md"), "---\ntype: index\nreviewers:\n  - geheime-prueferin\n---\n# Index\n\n<!-- bloommd:index:end -->\n", "utf8");
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "geheime-prueferin", approvedAt: jetzt() } }, { rights: akteure[0]![1] }));
    expect(error).not.toBeNull();
    expect(error!.message).toBe(UNVERAENDERT);
    ohneSpuren(error!.message);
    const { readFile } = await import("node:fs/promises");
    expect(await readFile(join(root, "offen", "seite.md"), "utf8")).toContain("Text Offen.");
  });

  test("Unbekannter Fehler: neutrale allgemeine Meldung ohne Systemtext", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    const changes = (proposal.changes as Array<Record<string, unknown>>).map((change) => ({ path: change.path }));
    const error = await fail(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, changes, approvedBy: "geheime-prueferin", approvedAt: jetzt() } }, { rights: akteure[0]![1] }));
    expect(error).not.toBeNull();
    expect(error!.message).toBe(ALLGEMEIN);
    ohneSpuren(error!.message);
  });
});

describe("C: eine Person (ohne Rechte-Kontext) behält das bisherige Verhalten", () => {
  test("apply mit nicht gelistetem Namen nennt die Liste wie bisher", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    await expect(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: "irgendwer", approvedAt: jetzt() } })).rejects.toThrow("geheime-prueferin");
  });

  test("apply mit Zahl als approvedBy nennt die Liste wie bisher", async () => {
    const root = await bundle();
    const proposal = await proposalFor(root);
    await expect(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: { ...proposal, approvedBy: 5, approvedAt: jetzt() } })).rejects.toThrow("geheime-prueferin");
  });
});
