import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLearningCommand, type LearningDeps } from "./agent-learnings";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore, type KnowledgeStore } from "./knowledge-store";

const roots: string[] = [];
async function folder(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}
afterAll(async () => { await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))); });

// The same map, named the way each mode names files.
const IN_VAULT = "Learnings/Gibt-es-nicht.md";
const IN_CLOUD = "Learnings – Gibt-es-nicht.md";
const notFound = (path: string) => JSON.stringify({ fehler: `Map "${path}" not found.` });

/** A stand-in server: it answers every map read the way the named server version does. No network. */
async function cloud(status: number, body: unknown) {
  const fetch = (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof globalThis.fetch;
  return new CloudKnowledgeStore({ url: "https://app.example", token: "t", stateDir: await folder("bloommd-notfound-state-"), fetch });
}

async function readCommand(store: KnowledgeStore, path: string) {
  const service = new KnowledgeService(store, "tester");
  const deps: LearningDeps = { open: async () => service };
  const original = { log: console.log, write: process.stderr.write };
  const out: string[] = [];
  console.log = (line: unknown) => { out.push(String(line)); };
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    const code = await runLearningCommand("read", [path, "--vault", "unused"], deps);
    return { code, printed: out.join("\n") };
  } finally {
    console.log = original.log;
    process.stderr.write = original.write;
  }
}

describe("an unknown map looks the same in vault and cloud mode (#1313)", () => {
  const servers: Array<[string, unknown]> = [
    ["the current and the older server", { error: "Mindmap not found." }],
    ["a server that hides an unknown area", { error: "The area does not exist for you.", code: "AREA_UNKNOWN", allowedAreas: [] }],
    ["a 404 without a JSON body", "Not Found"],
  ];

  test("agent read in vault mode names the map, not the file system", async () => {
    const vault = await readCommand(new VaultKnowledgeStore(await folder("bloommd-notfound-vault-")), IN_VAULT);
    expect(vault).toEqual({ code: 1, printed: notFound(IN_VAULT) });
  });

  for (const [name, body] of servers) {
    test(`agent read: same exit code and message against ${name}`, async () => {
      expect(await readCommand(await cloud(404, body), IN_CLOUD)).toEqual({ code: 1, printed: notFound(IN_CLOUD) });
    });
  }

  test("other refusals stay what they are", async () => {
    await expect((await cloud(403, { code: "AGENT_NO_ACCESS" })).read(IN_CLOUD)).rejects.toThrow("(403)");
    await expect((await cloud(500, {})).read(IN_CLOUD)).rejects.toThrow("(500)");
  });
});
