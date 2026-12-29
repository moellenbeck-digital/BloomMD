/**
 * Ticket #1365, test marker @t1365 — supplement of the tester: `hybrid` WITH a semantic side that answers real hits
 * (the cases in hybrid-search-t695.test.ts use a semantic side without hits).
 *
 * There is no surface: the change is only visible in the answer of `bloommd_search` / `agent search` with `mode: "hybrid"`, so the
 * check is on the service, like the @t695 cases. The semantic side is a stub (fixed answer), the cards are temporary files.
 *
 * Data: "Aaa-Nebenbei.md" is first in file order and has the word only in the text; "Zzz Kaffeemaschine.md" is last and has it in
 * the card title. The semantic side names the node Zzz#n1. On the keyword side the better card (Zzz) must be rank 1 — so the
 * keyword-only hit Zzz#root comes before the keyword-only hit Aaa#n1 (with file order on the keyword side it was the other way round).
 */
import { chunkContentHash, chunkMap } from "@bloommd/core/chunking";
import type { SemanticBackend } from "@bloommd/core/hybrid-ranking";
import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore } from "./knowledge-store";

const MODEL = "test-model:1024";
const WORD = "Kaffeemaschine";

describe("hybrid with real semantic hits: keyword side ordered by fit (@t1365)", () => {
  test("the best fitting card is rank 1 on the keyword side, also when the semantic side answers a hit; keyword stays in file order", async () => {
    const root = await mkdtemp(join(tmpdir(), "bloommd-t1365-sem-"));
    await writeFile(join(root, "Aaa-Nebenbei.md"), `# Büroalltag <!-- bloommd:id=root -->\n\n## Küche <!-- bloommd:id=n1 -->\n\nAuch die ${WORD} wird erwähnt.\n`, "utf8");
    await writeFile(join(root, "Zzz Kaffeemaschine.md"), `# ${WORD} entkalken <!-- bloommd:id=root -->\n\n## Anleitung <!-- bloommd:id=n1 -->\n\nDie ${WORD} braucht Entkalker.\n`, "utf8");
    const store = new VaultKnowledgeStore(root);
    const document = await store.read("Zzz Kaffeemaschine.md");
    const chunk = chunkMap({ path: "Zzz Kaffeemaschine.md", version: document.version, markdown: document.markdown }).find((entry) => entry.nodeId === "n1" && entry.chunkNo === 0)!;
    const semantic: SemanticBackend = {
      async search() {
        return { available: true, modelId: MODEL, hits: [{ path: "Zzz Kaffeemaschine.md", nodeId: "n1", chunkNo: 0, contentHash: chunkContentHash(chunk, MODEL) }] };
      },
    };
    const service = new KnowledgeService(store, "Owner (CLI)", { semantic });

    const answer = await service.search(WORD, { mode: "hybrid", limit: 10 });
    expect(answer.hint).toBeUndefined();
    const keys = answer.hits.map((hit) => `${hit.path}#${hit.nodeId}`);
    expect(keys).toEqual(["Zzz Kaffeemaschine.md#n1", "Zzz Kaffeemaschine.md#root", "Aaa-Nebenbei.md#n1"]);
    expect(answer.hits.map((hit) => hit.rank)).toEqual([1, 2, 3]);
    expect(answer.hits.map((hit) => hit.foundBy)).toEqual(["beides", "lexikalisch", "lexikalisch"]);

    // Mode keyword with the same data: file order, the weaker card first.
    const keyword = await service.search(WORD, { mode: "keyword" });
    expect([...new Set(keyword.hits.map((hit) => hit.path))]).toEqual(["Aaa-Nebenbei.md", "Zzz Kaffeemaschine.md"]);
  });
});
