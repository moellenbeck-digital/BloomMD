/** #838 — an agent without rights gets told why nothing is found, and a refused token says what to do. */
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_ACCESS_SEARCH_HINT } from "./access-hint";
import { CloudAgentApi, TOKEN_REFUSED_MESSAGE } from "./cloud-agent";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore } from "./knowledge-store";
import { resolveVaultIdentity, setAgentRights, vaultKeyHasNoAccess } from "./vault-agents";

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t838-"));
  await mkdir(join(root, "Offen"), { recursive: true });
  await writeFile(join(root, "Offen/Eins.md"), "# Eins\n\n## Gemeinwort\n", "utf8");
  return root;
}

async function search(root: string, access: "kein" | "read", query: string) {
  const key = (await setAgentRights(join(root, ".bloommd"), "A", { access, areas: {} })).key!;
  const store = new VaultKnowledgeStore(root);
  const service = new KnowledgeService(store, "A", { identity: () => resolveVaultIdentity(store.stateDir, key, "A") });
  return { key, answer: await service.search(query) };
}

describe("search of an agent without rights (#838)", () => {
  test("says that there are no rights, the same for a word that exists and one that does not", async () => {
    const root = await vault();
    const existing = await search(root, "kein", "Gemeinwort");
    expect(existing.answer.hits).toEqual([]);
    expect(existing.answer.hint).toBe(NO_ACCESS_SEARCH_HINT);
    expect(await vaultKeyHasNoAccess(root, existing.key)).toBe(true);

    const other = await vault();
    expect((await search(other, "kein", "Nirgendwo")).answer.hint).toBe(NO_ACCESS_SEARCH_HINT);
  });

  test("stays quiet for an agent that may read", async () => {
    const root = await vault();
    const { key, answer } = await search(root, "read", "Nirgendwo");
    expect(answer.hits).toEqual([]);
    expect(answer.hint ?? "").not.toContain("Leserechte");
    expect(await vaultKeyHasNoAccess(root, key)).toBe(false);
  });
});

describe("refused access token (#838)", () => {
  const refused = (async () => Response.json({ error: "Unauthorized" }, { status: 401 })) as unknown as typeof fetch;
  const options = { url: "https://app.bloommd.test", token: "secret-token-value", fetch: refused, stateDir: join(tmpdir(), "bloommd-t838-unused") };

  test("MCP/CLI reads and owner commands name the cause without the token", async () => {
    for (const call of [() => new CloudKnowledgeStore(options).list(), () => new CloudAgentApi(options).selfRights()]) {
      const error = await call().then(() => null, (reason: unknown) => reason as Error);
      expect(error?.message).toBe(TOKEN_REFUSED_MESSAGE);
      expect(error?.message).not.toContain("secret-token-value");
    }
  });
});
