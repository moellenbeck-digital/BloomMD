/**
 * Ticket #666 — Z2 (Gültigkeit der Karte) einheitlich: Kennzeichnung im Zitat der Knotentreffer von
 * `KnowledgeService.search`, ein Stichtag für Grenze und Gültigkeit, Lesegrenze vor Z2, CLI-Marke.
 */
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore } from "./knowledge-store";
import { resolveVaultIdentity, setAgentRights } from "./vault-agents";
import { staleMarkText } from "./stale-mark";

const map = (title: string, front = "") => `${front}# ${title} <!-- bloommd:id=root -->\n\n## ${title} <!-- bloommd:id=n1 -->\n\nGemeinwort ${title}\n`;
const NOW = new Date("2026-12-06T10:00:00Z");

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t666-"));
  await mkdir(join(root, "Offen"), { recursive: true });
  await mkdir(join(root, "Privat"), { recursive: true });
  await writeFile(join(root, "Offen/G-2.md"), map("G-2", "---\nstatus: bestätigt\nstale_after: 2099-01-01\n---\n"), "utf8");
  await writeFile(join(root, "Offen/G-3.md"), map("G-3", "---\nstatus: veraltet\nstale_after: 2020-01-01\nreplaced_by: Offen/G-2.md\n---\n"), "utf8");
  await writeFile(join(root, "Privat/G-4.md"), map("G-4", "---\nstatus: veraltet\nstale_after: 2020-01-01\n---\n"), "utf8");
  return root;
}

const person = (root: string) => new KnowledgeService(new VaultKnowledgeStore(root), "Person");

describe("Z2 im Zitat von KnowledgeService.search (#666)", () => {

  test("K4: das Zitat eines Knotentreffers aus G-3 trägt die Kennzeichnung, das aus G-2 nicht", async () => {
    const root = await vault();
    const { hits } = await person(root).search("Gemeinwort", { includeStale: true, now: NOW });
    const g3 = hits.filter((hit) => hit.path === "Offen/G-3.md" && hit.kind === "node");
    expect(g3.length).toBeGreaterThan(0);
    for (const hit of g3) {
      expect(hit.citation?.stale).toEqual({ status: "veraltet", stale_after: "2020-01-01", review_by: "2020-01-01", expired: true, replaced_by: "Offen/G-2.md" });
      expect(hit).toMatchObject({ status: "veraltet", expired: true });
    }
    for (const hit of hits.filter((entry) => entry.path === "Offen/G-2.md" && entry.kind === "node")) {
      expect(hit.citation).toBeDefined();
      expect("stale" in hit.citation!).toBe(false);
    }
  });

  test("ohne includeStale kommt G-3 nicht; mit Statusfilter kommt es gekennzeichnet", async () => {
    const root = await vault();
    const service = person(root);
    expect([...new Set((await service.search("Gemeinwort", { now: NOW })).hits.map((hit) => hit.path))]).toEqual(["Offen/G-2.md"]);
    const byStatus = await service.search("Gemeinwort", { status: "veraltet", now: NOW });
    expect(byStatus.hits.filter((hit) => hit.kind === "node").every((hit) => hit.citation?.stale?.status === "veraltet")).toBe(true);
  });

  test("ein Stichtag: der Stichtag der Gültigkeit ist der der Grenze (options.now)", async () => {
    const root = await vault();
    await writeFile(join(root, "Offen/Heute.md"), map("Heute", "---\nreview_by: 2026-12-06\n---\n"), "utf8");
    const paths = async (now: Date) => [...new Set((await person(root).search("Gemeinwort", { now })).hits.map((hit) => hit.path))];
    expect(await paths(new Date("2026-12-06T23:59:00Z"))).toContain("Offen/Heute.md");
    expect(await paths(new Date("2026-12-07T00:00:00Z"))).not.toContain("Offen/Heute.md");
    // Zitat und Treffer urteilen am selben Tag wie die Filterung.
    const late = await person(root).search("Heute", { includeStale: true, now: new Date("2026-12-07T00:00:00Z") });
    expect(late.hits.every((hit) => hit.expired === true && (hit.kind !== "node" || hit.citation?.stale?.expired === true))).toBe(true);
  });

  test("K5: Z2-Karte in einem Bereich mit kein erscheint auch mit includeStale nicht, auch nicht im Zitat", async () => {
    const root = await vault();
    const set = await setAgentRights(join(root, ".bloommd"), "B", { access: "read", areas: { Privat: "kein" } });
    const inner = new VaultKnowledgeStore(root);
    const service = new KnowledgeService(inner, "B", { identity: () => resolveVaultIdentity(inner.stateDir, set.key!, "B") });
    const answer = JSON.stringify(await service.search("Gemeinwort", { includeStale: true, now: NOW }));
    expect(answer).toContain("Offen/G-3.md");
    for (const leak of ["Privat", "G-4"]) expect(answer).not.toContain(leak);
  });
});

describe("staleMarkText", () => {
  test("abgelaufen und veraltet", () => {
    expect(staleMarkText({ status: "veraltet", review_by: "2020-01-01", stale_after: "2020-01-01", expired: true })).toBe(" [veraltet · abgelaufen seit 2020-01-01]");
  });
  test("nur abgelaufen ohne Status nennt es veraltet; ersetzt nennt den Nachfolger", () => {
    expect(staleMarkText({ review_by: "2025-05-01", expired: true })).toBe(" [veraltet · abgelaufen seit 2025-05-01]");
    expect(staleMarkText({ status: "ersetzt", replaced_by: "Neu.md" })).toBe(" [ersetzt · ersetzt durch Neu.md]");
  });
  test("eine gültige Datei hat keine Marke", () => {
    expect(staleMarkText(undefined)).toBe("");
    expect(staleMarkText({})).toBe("");
    expect(staleMarkText({ status: "bestätigt" })).toBe("");
  });
});
