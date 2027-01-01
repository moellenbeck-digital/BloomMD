/**
 * Version history of a cloud note (#562): what `listCloudRevisions` lists can be read and restored
 * with `readCloudRevisionMarkdown`, and a restore is a save like any other. It stores the version it
 * replaces and, once the note has `NOTE_HISTORY_LIMIT` versions, removes the oldest one. A list that
 * was read before a restore therefore may name a version that is gone afterwards (404 "Version not
 * found." in `POST /api/mindmaps/:file/history`). The e2e step "restore every version" (@t261) has to
 * go from the oldest to the newest entry for that reason.
 * Real Postgres and the real sync persistence (the SQL that writes and prunes the revisions). Runs only
 * with BLOOMMD_TEST_DATABASE_URL (a throwaway database; migrate it first with `db:migrate`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NOTE_HISTORY_LIMIT, parseFile, serializeToMarkdown } from "../../packages/core/src/index";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();

describe.skipIf(!url)("restoring versions from the history of a cloud note (Postgres, sync persistence)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let persistence: import("../../packages/sync/src/persistence").DocumentPersistence;
  let userId: string;
  let workspaceId: string;
  const run = Date.now().toString(36);
  let counter = 0;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = await import("../../apps/app/src/lib/db");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    persistence = createDatabasePersistence(url!);
    userId = (await db.upsertMarketUser({ provider: "password", email: `history-${run}@bloommd.test`, name: "History" }))!.id;
    workspaceId = (await db.createTeamWorkspace({ userId, name: `History ${run}` })).id;
  });

  afterAll(async () => {
    // The connection pools of db.ts and of the persistence end with the process.
  });

  /** A note with `saves` saves through the sync persistence: its title is "Titel <i>" after save i. */
  const noteWithSaves = async (saves: number) => {
    const filename = `Verlauf ${run}-${++counter}.md`;
    const created = await db.writeCloudDocument({ userId, workspaceId, filename, markdown: "# Karte\n\n## Titel 0\n", frontmatter: {} });
    const descriptor = { key: `history-${run}-${counter}`, filename, workspaceId, documentId: created.id, userId, permission: "write" as const };
    let current = await persistence.load(descriptor);
    const save = async (title: string) => {
      const next = parseFile(filename, serializeToMarkdown(current).replace(/## Titel .*/, `## ${title}`));
      next.storage = current.storage;
      current = await persistence.save(descriptor, next);
    };
    for (let i = 1; i <= saves; i += 1) await save(`Titel ${i}`);
    /** What the sync server does for `POST …/history`: write the revision's Markdown as the next version. */
    const restore = async (revisionId: string) => {
      const markdown = await db.readCloudRevisionMarkdown(userId, filename, revisionId, workspaceId);
      if (markdown === null) return null;
      const next = parseFile(filename, markdown);
      next.storage = current.storage;
      current = await persistence.save(descriptor, next);
      return markdown;
    };
    const list = () => db.listCloudRevisions(userId, filename, workspaceId);
    const currentMarkdown = async () => (await db.readCloudDocument(userId, filename, workspaceId))!.markdown;
    return { filename, restore, list, currentMarkdown };
  };

  test("every listed version can be read and restores exactly that version", async () => {
    const note = await noteWithSaves(5);
    const listed = await note.list();
    expect(listed.map((revision) => revision.version)).toEqual([5, 4, 3, 2, 1]);
    for (const revision of listed) {
      const markdown = await db.readCloudRevisionMarkdown(userId, note.filename, revision.id, workspaceId);
      expect(markdown).toContain(`## Titel ${revision.version - 1}`);
      // A fresh list before each restore: whatever it names is restorable.
      const fresh = (await note.list()).find((entry) => entry.id === revision.id);
      if (!fresh) continue;
      expect(await note.restore(revision.id)).toBe(markdown);
      expect(await note.currentMarkdown()).toContain(`## Titel ${revision.version - 1}`);
    }
  });

  test("a version that does not exist is still not found", async () => {
    const note = await noteWithSaves(2);
    expect(await db.readCloudRevisionMarkdown(userId, note.filename, "00000000-0000-4000-8000-000000000000", workspaceId)).toBeNull();
    expect(await db.readCloudRevisionMarkdown(userId, note.filename, "not-a-uuid", workspaceId)).toBeNull();
  });

  test("restoring from one list, oldest entry first, restores every listed version even at the limit", async () => {
    const note = await noteWithSaves(NOTE_HISTORY_LIMIT + 3);
    const listed = await note.list();
    expect(listed).toHaveLength(NOTE_HISTORY_LIMIT);
    for (const revision of [...listed].reverse()) {
      const markdown = await note.restore(revision.id);
      expect(markdown, `version ${revision.version}`).not.toBeNull();
      expect(markdown).toContain(`## Titel ${revision.version - 1}`);
    }
    expect(await note.list()).toHaveLength(NOTE_HISTORY_LIMIT);
  });

  test("restoring is a save: with a full history the oldest version is gone afterwards (404 for a stale list)", async () => {
    const note = await noteWithSaves(NOTE_HISTORY_LIMIT);
    const stale = await note.list();
    expect(stale).toHaveLength(NOTE_HISTORY_LIMIT);
    const oldest = stale[stale.length - 1]!;
    expect(await note.restore(stale[0]!.id)).not.toBeNull();
    // The restore stored the version it replaced and pushed the oldest one out of the history.
    const after = await note.list();
    expect(after).toHaveLength(NOTE_HISTORY_LIMIT);
    expect(after.some((revision) => revision.id === oldest.id)).toBe(false);
    expect(await db.readCloudRevisionMarkdown(userId, note.filename, oldest.id, workspaceId)).toBeNull();
  });
});
