/**
 * Ticket #743, Punkt 2 (aus #666): `bloommd_search` nennt `replaced_by` auch bei Frontmatter- und Karten-Treffern,
 * nicht nur im Zitat eines Knotentreffers.
 */
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore } from "./knowledge-store";
import { staleMarkText } from "./stale-mark";

const map = (title: string, front = "") => `${front}# ${title} <!-- bloommd:id=root -->\n\n## ${title} <!-- bloommd:id=n1 -->\n\nGemeinwort ${title}\n`;
const NOW = new Date("2026-12-06T10:00:00Z");

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t743-"));
  await mkdir(join(root, "Offen"), { recursive: true });
  await writeFile(join(root, "Offen/Neu.md"), map("Neu", "---\nstatus: bestätigt\nreview_by: 2099-01-01\n---\n"), "utf8");
  await writeFile(join(root, "Offen/Alt.md"), map("Alt", "---\nstatus: ersetzt\nreview_by: 2020-01-01\nreplaced_by: Offen/Neu.md\ntags: [altwort]\n---\n"), "utf8");
  return root;
}

const person = (root: string) => new KnowledgeService(new VaultKnowledgeStore(root), "Person");

describe("replaced_by auf jedem Treffer (#743, Punkt 2)", () => {
  test("Frontmatter-Treffer der ersetzten Karte nennt den Nachfolger", async () => {
    const root = await vault();
    const { hits } = await person(root).search("altwort", { includeStale: true, now: NOW });
    const hit = hits.find((entry) => entry.path === "Offen/Alt.md" && entry.kind === "frontmatter");
    expect(hit).toBeDefined();
    expect(hit).toMatchObject({ status: "ersetzt", expired: true, replaced_by: "Offen/Neu.md" });
    expect(staleMarkText(hit)).toContain("ersetzt durch Offen/Neu.md");
  });

  test("Karten-Treffer (leere Anfrage mit Statusfilter) nennt den Nachfolger", async () => {
    const root = await vault();
    const { hits } = await person(root).search("", { status: "ersetzt", now: NOW });
    expect(hits.map((hit) => hit.kind)).toEqual(["map"]);
    expect(hits[0]).toMatchObject({ path: "Offen/Alt.md", replaced_by: "Offen/Neu.md" });
  });

  test("Knotentreffer trägt es jetzt auch auf dem Treffer, nicht nur im Zitat", async () => {
    const root = await vault();
    const { hits } = await person(root).search("Gemeinwort", { includeStale: true, now: NOW });
    const node = hits.find((entry) => entry.path === "Offen/Alt.md" && entry.kind === "node");
    expect(node?.replaced_by).toBe("Offen/Neu.md");
    expect(node?.citation?.stale?.replaced_by).toBe("Offen/Neu.md");
  });

  test("ein Agent ohne Leserecht im Bereich der ersetzten Karte bekommt keinen Treffer und keinen Nachfolger-Pfad (kein Leck)", async () => {
    const root = await vault();
    const blind = new KnowledgeService(new VaultKnowledgeStore(root), "B", { identity: async () => ({ agent: "B", rights: { access: "read", areas: { Offen: "kein" } } }) });
    for (const query of ["altwort", "Gemeinwort", ""]) {
      const { hits } = await blind.search(query, { includeStale: true, status: query === "" ? "ersetzt" : undefined, now: NOW });
      expect(JSON.stringify(hits), `Anfrage "${query}"`).not.toContain("Offen/Neu.md");
      expect(hits.some((hit) => hit.path === "Offen/Alt.md"), `Anfrage "${query}"`).toBe(false);
    }
  });

  test("eine Karte ohne Nachfolger bekommt kein replaced_by", async () => {
    const root = await vault();
    const { hits } = await person(root).search("Gemeinwort", { includeStale: true, now: NOW });
    for (const hit of hits.filter((entry) => entry.path === "Offen/Neu.md")) expect("replaced_by" in hit).toBe(false);
  });
});
