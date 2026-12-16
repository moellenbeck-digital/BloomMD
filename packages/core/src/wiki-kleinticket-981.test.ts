/**
 * #981: Mit Rechte-Kontext antwortet `knowledge_wiki_approve` für Aufrufer mit und ohne Eintrag in der Prüferliste
 * gleich (Text, Fehlerklasse, Antwortzeit). Die Prüfreihenfolge ist: Schreibrecht, Name, Prüferliste.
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

const GELISTET = "gelistete-person";
const UNGELISTET = "fremde-person";
const PAGE = "---\ntype: concept\nid: seite\nsources:\n  - id: docs:seite\n---\n# Seite\n\nText.\n";
const aufrufer = (actor: string, access: WikiAgentRights["access"]): WikiAgentRights => ({ actor, access, areas: {} });

async function bundle(reviewers: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-981-"));
  roots.push(root);
  await mkdir(join(root, "offen"), { recursive: true });
  await writeFile(join(root, "offen", "seite.md"), PAGE, "utf8");
  await writeFile(join(root, "index.md"), `---\ntype: index\nreviewers: ${reviewers}\n---\n# Index\n`, "utf8");
  return root;
}

async function vorschlag(root: string): Promise<Record<string, unknown>> {
  const changes = [{ path: "offen/seite.md", content: PAGE.replace("Text.", "Neu."), reason: "t" }];
  return (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes })).value as Record<string, unknown>;
}

async function antwort(root: string, proposal: unknown, reviewer: string, rights: WikiAgentRights): Promise<string> {
  try {
    await callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer }, { rights });
    return "angenommen";
  } catch (error) {
    return `${(error as Error).name}: ${(error as Error).message}`;
  }
}

const abgelehnt = (name: string): string => `WikiReviewerError: Reviewer "${name}" is not permitted to approve.`;

describe("approve: Aufrufer mit und ohne Eintrag in der Prüferliste", () => {
  const listen: Array<[string, string]> = [["Liste vorhanden", `[${GELISTET}]`], ["Liste beschädigt", "{ a: 1 }"]];
  for (const [fall, liste] of listen) {
    for (const access of ["write", "propose", "read", "kein"] as const) {
      test(`${fall}, Recht ${access}: gleiche Antwort an beide`, async () => {
        const root = await bundle(liste);
        const gueltig = await vorschlag(root);
        const proposals = [gueltig, { ...gueltig, changes: [] }, { ...gueltig, changes: [null] }];
        for (const proposal of proposals) {
          for (const reviewer of [GELISTET, UNGELISTET, "  "]) {
            expect(await antwort(root, proposal, reviewer, aufrufer(GELISTET, access))).toBe(await antwort(root, proposal, reviewer, aufrufer(UNGELISTET, access)));
          }
        }
      });
    }
  }

  test("Reihenfolge: ohne Schreibrecht wird die Liste nicht befragt", async () => {
    const root = await bundle("{ a: 1 }");
    const proposal = await vorschlag(root);
    for (const name of [GELISTET, UNGELISTET]) {
      expect(await antwort(root, proposal, name, aufrufer(name, "read"))).toBe("Error: No right to write at offen/seite.md.");
    }
  });

  test("Reihenfolge: ein leerer Name wird vor der Liste abgelehnt", async () => {
    const root = await bundle("{ a: 1 }");
    expect(await antwort(root, await vorschlag(root), "  ", aufrufer("a", "write"))).toBe("Error: A reviewer is required to approve a Wiki proposal.");
  });

  test("ein abgelehnter Name bekommt die allgemeine Meldung, bei jeder Fehlerursache", async () => {
    for (const liste of [`[${GELISTET}]`, "{ a: 1 }"]) {
      const root = await bundle(liste);
      expect(await antwort(root, await vorschlag(root), UNGELISTET, aufrufer(UNGELISTET, "write"))).toBe(abgelehnt(UNGELISTET));
    }
  });

  // Loose bound on purpose: it catches an added wait or extra I/O on one side, not scheduler noise.
  test("Antwortzeit: Median gelistet und ungelistet im selben Rahmen", async () => {
    const root = await bundle(`[${GELISTET}]`);
    const proposal = await vorschlag(root);
    const faelle: Array<[string, WikiAgentRights]> = [
      [UNGELISTET, aufrufer(GELISTET, "write")],
      [UNGELISTET, aufrufer(UNGELISTET, "write")],
      [GELISTET, aufrufer(UNGELISTET, "write")],
    ];
    const zeiten = faelle.map(() => [] as number[]);
    for (let runde = 0; runde < 101; runde += 1) {
      for (let k = 0; k < faelle.length; k += 1) {
        const i = (runde + k) % faelle.length;
        const [reviewer, rights] = faelle[i]!;
        const start = performance.now();
        await antwort(root, proposal, reviewer, rights);
        zeiten[i]!.push(performance.now() - start);
      }
    }
    const mediane = zeiten.map((werte) => werte.sort((a, b) => a - b)[50]!);
    expect(Math.max(...mediane) - Math.min(...mediane)).toBeLessThan(5);
  });
});
