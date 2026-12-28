/** A keyword search without a hit names similar maps, only from what the agent may read, and never as a hit. */
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore } from "./knowledge-store";
import { resolveVaultIdentity, setAgentRights } from "./vault-agents";

async function service() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-similar-"));
  const { key } = await setAgentRights(join(root, ".bloommd"), "support", { access: "kein", areas: { Support: "read" } });
  const card = async (path: string, text: string) => {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text, "utf8");
  };
  await card("Support/Anmeldung.md", "# Anmeldung und Bestätigungs-E-Mail\n\nSpam-Ordner prüfen.\n");
  await card("Support/Alt.md", "---\nstatus: veraltet\n---\n# Bestätigungs-E-Mail früher\n\nAlter Ablauf.\n");
  await card("Vertrieb/Geheim.md", "# Bestätigungs-E-Mail an Interessenten\n\nNur Vertrieb.\n");
  const store = new VaultKnowledgeStore(root);
  return new KnowledgeService(store, "support", { identity: () => resolveVaultIdentity(store.stateDir, key ?? undefined, "support") });
}

describe("search without a hit", () => {
  test("names the similar map and leaves out unreadable and retired ones", async () => {
    const answer = await (await service()).search("Bestätigungsmail");
    expect(answer.hits).toEqual([]);
    expect(answer.similar?.map((map) => map.path)).toEqual(["Support/Anmeldung.md"]);
    expect(JSON.stringify(answer)).not.toContain("Vertrieb");
  });

  test("a search with hits has no similar key, nor has one that knows no word", async () => {
    const search = await service();
    expect("similar" in (await search.search("Spam-Ordner"))).toBe(false);
    expect("similar" in (await search.search("xyzqwv"))).toBe(false);
  });
});

describe("search with more hits than fit", () => {
  test("the best fitting map comes first instead of the first files", async () => {
    const root = await mkdtemp(join(tmpdir(), "bloommd-viele-"));
    for (let i = 0; i < 40; i++) await writeFile(join(root, `Bericht ${String(i).padStart(2, "0")}.md`), `# Bericht ${i}\n\n## A\n\nPasswort\n\n## B\n\nPasswort\n`, "utf8");
    await writeFile(join(root, "Passwort vergessen.md"), "# Passwort vergessen\n\nLink anfordern.\n", "utf8");
    const { hits } = await new KnowledgeService(new VaultKnowledgeStore(root), "owner").search("Passwort", { limit: 10 });
    expect(hits).toHaveLength(10);
    expect(hits[0]!.path).toBe("Passwort vergessen.md");
    expect(new Set(hits.map((hit) => hit.path)).size).toBe(10);
  });
});
