/**
 * Edits before the first sync in file mode (#861): the real sync server as its own process, the real
 * `SyncProvider`, a note on disk without node id comments (how file mode saves it).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { documentToYDoc, parseFile, yAddNode, yDocToDocument, yRenameNode } from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";

const FILE = "erster-abgleich.md";
const MARKDOWN = `---
title: Erster Abgleich
id: erster-abgleich-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel

## Alpha

## Beta
`;
const EDITED = "Alpha umbenannt|Beta|Neuer Knoten|Wurzel";
const RUNS = 3;

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function waitFor(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

async function startSyncProcess() {
  const dir = mkdtempSync(join(tmpdir(), "bloommd-first-sync-"));
  writeFileSync(join(dir, FILE), MARKDOWN);
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", BLOOMMD_DIR: dir, SYNC_PORT: String(port), SYNC_PERSIST_DEBOUNCE: "20" };
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, "../../packages/sync/src/index.ts")], {
    env,
    cwd: dir,
    stdout: "ignore",
    stderr: "ignore",
  });
  cleanups.push(async () => {
    child.kill("SIGKILL");
    await child.exited;
    rmSync(dir, { recursive: true, force: true });
  });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      await fetch(`http://127.0.0.1:${port}/`);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("Sync server did not start");
      await Bun.sleep(25);
    }
  }
  return { url: `ws://127.0.0.1:${port}/ws/${FILE}`, saved: () => readFileSync(join(dir, FILE), "utf8") };
}

const titlesOf = (doc: Parameters<typeof yDocToDocument>[0]) =>
  [...yDocToDocument(doc).nodes.values()].map((node) => node.title).sort().join("|");

describe("edits before the first sync (file mode, sync server as its own process)", () => {
  for (const when of ["before connect", "before the first server answer"] as const) {
    for (const withOfflineQueue of [false, true]) {
      test(`rename and new node reach the saved file, typed ${when}, ${withOfflineQueue ? "with" : "without"} offline queue (${RUNS} runs)`, async () => {
        for (let run = 1; run <= RUNS; run += 1) {
          const server = await startSyncProcess();
          const doc = documentToYDoc(parseFile(FILE, MARKDOWN));
          const nodes = [...yDocToDocument(doc).nodes.values()];
          const id = (title: string) => nodes.find((node) => node.title === title)!.id;
          const edit = () => {
            yRenameNode(doc, id("Alpha"), "Alpha umbenannt");
            yAddNode(doc, id("Wurzel"), "Neuer Knoten");
          };
          let edited = false;
          const provider = new SyncProvider({
            url: server.url,
            doc,
            resyncIntervalMs: 150,
            connectionTimeoutMs: 10_000,
            maxReconnectAttempts: 0,
            ...(withOfflineQueue ? { offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Laptop", base: null } } : {}),
            onStatusChange: (status) => {
              if (status !== "connected" || edited || when === "before connect") return;
              edited = true;
              edit();
            },
          });
          cleanups.push(() => provider.destroy());
          if (when === "before connect") edit();
          provider.connect();
          await waitFor(
            () => /## Alpha umbenannt/.test(server.saved()) && /## Neuer Knoten/.test(server.saved()),
            `the edits in the file (run ${run})`,
          );
          await waitFor(() => titlesOf(doc) === EDITED, `the edits on the device (run ${run})`);
          expect(server.saved()).not.toContain("Konflikt");
          while (cleanups.length > 0) await cleanups.pop()!();
        }
      }, 60_000);
    }
  }
});

/**
 * The room keeps the node ids of its session; a device that loads the saved file derives new ones
 * from the titles. After a rename in a live room both show the same note under other ids.
 */
describe("other node ids on the device than in the room (file mode, sync server as its own process)", () => {
  // Renaming the root gives the device another root id as well.
  const renames = [["Alpha", "Alpha neu"], ["Wurzel", "Wurzel neu"]] as const;
  for (const [withOfflineQueue, when, [from, to]] of [false, true].flatMap((queue) =>
    (["before connect", "before the first server answer"] as const).flatMap((when) => renames.map((pair) => [queue, when, pair] as const)))) {
      test(`${from} renamed in the room: an edit typed ${when} reaches the file, ${withOfflineQueue ? "with" : "without"} offline queue`, async () => {
        const server = await startSyncProcess();
        const open = (markdown: string, device: string, edit?: (doc: ReturnType<typeof documentToYDoc>) => void) => {
          const doc = documentToYDoc(parseFile(FILE, markdown));
          const failures: string[] = [];
          let edited = false;
          const provider = new SyncProvider({
            url: server.url,
            doc,
            resyncIntervalMs: 150,
            connectionTimeoutMs: 10_000,
            reconnectBaseDelayMs: 20,
            maxReconnectAttempts: 6,
            ...(withOfflineQueue ? { offline: { key: device, storage: createMemoryOfflineStorage(), device, base: null } } : {}),
            onFailure: (failure) => failures.push(failure.kind),
            onStatusChange: (status) => {
              if (status !== "connected" || edited || when === "before connect") return;
              edited = true;
              edit?.(doc);
            },
          });
          cleanups.push(() => provider.destroy());
          if (when === "before connect") edit?.(doc);
          provider.connect();
          return { doc, failures };
        };
        const rename = (title: string, to: string) => (doc: ReturnType<typeof documentToYDoc>) =>
          yRenameNode(doc, [...yDocToDocument(doc).nodes.values()].find((node) => node.title === title)!.id, to);

        const first = open(MARKDOWN, "Gerät A");
        await Bun.sleep(100);
        rename(from, to)(first.doc);
        await waitFor(() => server.saved().includes(`# ${to}`), "the first rename in the file");
        const second = open(server.saved(), "Gerät B", rename("Beta", "Beta umbenannt"));
        const expected = ["Alpha", "Beta umbenannt", "Wurzel"].map((title) => (title === from ? to : title)).sort().join("|");
        await waitFor(() => server.saved().includes("## Beta umbenannt") || second.failures.length > 0, "the second rename");
        await waitFor(() => titlesOf(second.doc) === expected && titlesOf(first.doc) === expected, "both devices on the same note");
        expect(second.failures).toEqual([]);
        expect(server.saved().match(/^## /gm)).toHaveLength(2);
        expect(server.saved()).not.toContain("Konflikt");
        // The device goes on working on the room's nodes.
        rename("Beta umbenannt", "Beta zuletzt")(second.doc);
        await waitFor(() => server.saved().includes("## Beta zuletzt") && titlesOf(first.doc).includes("Beta zuletzt"), "a later edit");
        expect(server.saved().match(/^# /gm)).toHaveLength(1);
        expect(server.saved().match(/^## /gm)).toHaveLength(2);
      }, 30_000);
  }
});
