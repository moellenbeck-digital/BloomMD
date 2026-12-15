/** A throwaway vault with two maps an agent wrote through BloomMD (so the change log exists). */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { KnowledgeService } from "../../../packages/wiki-cli/src/knowledge-service";
import { VaultKnowledgeStore } from "../../../packages/wiki-cli/src/knowledge-store";

export async function seedVault(root: string): Promise<void> {
  await mkdir(join(root, ".bloommd"), { recursive: true });
  const rights = (access: "read" | "write") => writeFile(join(root, ".bloommd/agent.json"), `${JSON.stringify({ access, areas: {} })}\n`, "utf8");
  await rights("write");
  const service = new KnowledgeService(new VaultKnowledgeStore(root), "Seed-Agent");
  await service.createMap({ area: "Projekte", title: "Gartenhaus", nodes: [{ title: "Fundament", content: "Punktfundament ist geplant." }] });
  await service.createMap({ area: "Projekte", title: "Agentennotiz", nodes: [{ title: "Zusammenfassung", content: "Vom Agenten geschrieben." }] });
  // Whoever reads the vault afterwards (the scribe) may only read.
  await rights("read");
}

if (import.meta.main) {
  const root = process.argv[2];
  if (!root) throw new Error("Usage: seed-vault.ts <empty folder>");
  await seedVault(root);
  console.log(`Test-Vault angelegt: ${root}`);
}
