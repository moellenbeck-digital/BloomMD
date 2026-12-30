/** #1291: a sub-folder iCloud does not deliver must be reported, not silently missing from list, search and tasks. */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { VAULT_FILE_ACCESS, VaultKnowledgeStore } from "./knowledge-store";
import { GuardedVaultStore, NarrowedVaultStore, type VaultIdentity } from "./vault-agents";

let root: string;
const warn = spyOn(console, "warn").mockImplementation(() => {});

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-folder-"));
  for (const folder of ["Arbeit/Fern", "Privat/Fern"]) await mkdir(join(root, folder), { recursive: true });
  await writeFile(join(root, "Arbeit", "Karte.md"), "# Karte <!-- bloommd:id=root -->\n\nZuluwort\n");
});

afterAll(async () => {
  warn.mockRestore();
  await rm(root, { recursive: true, force: true });
});

/** A store whose folders named "Fern" behave like folders iCloud has not downloaded. */
function store() {
  return new VaultKnowledgeStore(root, 1_000, {
    ...VAULT_FILE_ACCESS,
    retryDelaysMs: [1],
    download: async () => {},
    readDir: async (dir) => {
      if (dir.endsWith("Fern")) throw Object.assign(new Error("EDEADLK: unknown error, scandir"), { code: "EDEADLK" });
      return readdir(dir, { withFileTypes: true });
    },
  });
}

const all = ["Arbeit/Fern", "Privat/Fern"];

test("list, search, tasks and decisions name the folders that did not load", async () => {
  const service = new KnowledgeService(store(), "Test");

  for (const answer of [await service.overview(), await service.search("Zuluwort"), await service.search("Zuluwort", { mode: "hybrid" }), await service.tasks(), await service.decisions()]) {
    expect(answer).toMatchObject({ unavailableFolders: all });
    expect((answer as { hint?: string }).hint).toContain("2 folder(s) could not be loaded (probably only in iCloud): Arbeit/Fern, Privat/Fern.");
  }
});

test("an area filter names only the folders that belong to it", async () => {
  const service = new KnowledgeService(store(), "Test");

  expect(await service.tasks({ area: "Arbeit" })).toMatchObject({ unavailableFolders: ["Arbeit/Fern"] });
  expect(await service.search("Zuluwort", { area: "Arbeit/Fern/Tief" })).toMatchObject({ hits: [], unavailableFolders: ["Arbeit/Fern"] });
  expect(await service.decisions("Sonstiges")).toEqual({ decisions: [] });
});

test("an agent without access to an area does not learn the name of its folder", async () => {
  const rights = { access: "read" as const, areas: { Privat: "kein" as const } };
  const identity = async () => ({ agent: "Test", kind: "agent", rights }) as VaultIdentity;
  const guarded = new GuardedVaultStore(store(), identity, { record: async () => {} } as never);

  for (const inner of [guarded, new NarrowedVaultStore(store(), async () => rights)]) {
    const answer = await new KnowledgeService(inner, "Test", { identity }).tasks();
    expect(answer).toMatchObject({ unavailableFolders: ["Arbeit/Fern"] });
    expect(JSON.stringify(answer)).not.toContain("Privat");
  }
});
