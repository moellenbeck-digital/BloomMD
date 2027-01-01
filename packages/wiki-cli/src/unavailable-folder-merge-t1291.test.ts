/**
 * #1291 next to what came later: maps with an unreadable review date, the search for released maps only and a
 * process bound to a person. A folder that did not load is reported together with them, never instead of them.
 */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { staleSummary } from "./agent-cli";
import { runLearningCommand } from "./agent-learnings";
import { McpTextResult } from "./mcp";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { VAULT_FILE_ACCESS, VaultKnowledgeStore } from "./knowledge-store";
import { GuardedVaultStore, ON_BEHALF_ENV, resolveVaultIdentity, setAgentRights } from "./vault-agents";

let root: string;
const warn = spyOn(console, "warn").mockImplementation(() => {});

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-folder-merge-"));
  for (const folder of ["Learnings/Fern", "Privat/Fern"]) await mkdir(join(root, folder), { recursive: true });
  await writeFile(join(root, "Learnings", "Karte.md"), "---\nreview_by: bald\n---\n# Karte <!-- bloommd:id=root -->\n");
});

afterAll(async () => {
  warn.mockRestore();
  await rm(root, { recursive: true, force: true });
});

/** A store whose folders named "Fern" behave like folders iCloud has not downloaded. */
function store(missing = true) {
  return new VaultKnowledgeStore(root, 1_000, {
    ...VAULT_FILE_ACCESS,
    retryDelaysMs: [1],
    download: async () => {},
    readDir: async (dir) => {
      if (missing && dir.endsWith("Fern")) throw Object.assign(new Error("EDEADLK: unknown error, scandir"), { code: "EDEADLK" });
      return readdir(dir, { withFileTypes: true });
    },
  });
}

const all = ["Learnings/Fern", "Privat/Fern"];

test("the stale list names unreadable maps and missing folders together", async () => {
  const message = await staleSummary(new KnowledgeService(store(), "Test"), 0);
  expect(message).toContain("Nicht lesbar (1):");
  expect(message).toContain("Karten daraus fehlen (2):");

  const printed: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => void printed.push(line));
  try {
    await runLearningCommand("stale", ["--json", "--vault", root], { open: async () => new KnowledgeService(store(), "Test") });
  } finally {
    log.mockRestore();
  }
  expect(JSON.parse(printed[0]!)).toMatchObject({ unlesbar: [{ pfad: "Learnings/Karte.md" }], nicht_geladene_ordner: ["Learnings/Fern"] });

  // Unreadable maps alone still break the silence.
  expect(await staleSummary(new KnowledgeService(store(false), "Test"), 0)).toContain("Nicht lesbar (1):");
});

test("bloommd_stale is not NO_REPLY for a missing folder or for an unreadable map", async () => {
  const call = (service: KnowledgeService, args: Record<string, unknown>) => knowledgeServerOptions({ vault: service }, "test").call("bloommd_stale", args);

  // Only the missing folder: nothing under Privat can be due or unreadable.
  const folderOnly = await call(new KnowledgeService(store(), "Test"), { area: "Privat" });
  expect(folderOnly).not.toBeInstanceOf(McpTextResult);
  expect(folderOnly).toMatchObject({ stale: [], unavailableFolders: ["Privat/Fern"] });

  const unreadableOnly = await call(new KnowledgeService(store(false), "Test"), {});
  expect(unreadableOnly).not.toBeInstanceOf(McpTextResult);
  expect(unreadableOnly).toMatchObject({ stale: [], unreadable: [{ path: "Learnings/Karte.md" }] });
});

test("the search for released maps only names the missing folders", async () => {
  const service = new KnowledgeService(store(), "Test");
  expect(await service.search("Karte", { onlyReleased: true })).toMatchObject({ hits: [], unavailableFolders: all });
});

test("a process bound to a person names only folders the person may read too", async () => {
  const state = join(root, ".bloommd");
  const key = (await setAgentRights(state, "Abteilung", { access: "read" })).key!;
  await setAgentRights(state, "Mira", { access: "read", areas: { Privat: "kein" } });
  const before = process.env[ON_BEHALF_ENV];
  process.env[ON_BEHALF_ENV] = "Mira";
  try {
    const identity = () => resolveVaultIdentity(state, key, "Test");
    const service = new KnowledgeService(new GuardedVaultStore(store(), identity, { record: async () => {} } as never), "Test", { identity });
    expect(await service.tasks()).toMatchObject({ unavailableFolders: ["Learnings/Fern"] });
  } finally {
    if (before === undefined) delete process.env[ON_BEHALF_ENV];
    else process.env[ON_BEHALF_ENV] = before;
    await rm(state, { recursive: true, force: true });
  }
});
