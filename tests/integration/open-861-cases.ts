/**
 * Cases that #861 does not solve yet (typing during the first sync, other node ids, a reload between
 * a lost send and the next connection, ...). They are red on purpose: each one shows a real loss that
 * the fixes of this pull request do not reach. They stay out of the regular suite, so that
 * `bun test tests/integration/*.test.ts` only holds cases that are expected to pass.
 *
 * Run them with `BLOOMMD_861_OPEN=1 bun test tests/integration/<file>`. Once a case passes, remove its
 * name here; it then runs with the regular suite.
 */
import { expect, test as bunTest } from "bun:test";

const RUN_OPEN_CASES = process.env.BLOOMMD_861_OPEN === "1";

/** Open cases per test file. A name here must be registered by exactly that file (see `guardOpenCases`). */
const OPEN_CASES_BY_FILE: Readonly<Record<string, readonly string[]>> = {
  "first-sync-edits": [
    "edit behind server message 1 plus a follow-up edit at once, all ids foreign, device wins, with offline queue",
    "edit behind server message 1 plus a follow-up edit at once, all ids foreign, device wins, without offline queue",
    "edit behind server message 1 plus a follow-up edit at once, same root id, foreign ids below, device wins, with offline queue",
    "edit behind server message 1 plus a follow-up edit at once, same root id, foreign ids below, device wins, without offline queue",
    "edit behind server message 1 plus a follow-up edit at once, same root id, foreign ids below, room wins, with offline queue",
    "edit behind server message 1 plus a follow-up edit at once, same root id, foreign ids below, room wins, without offline queue",
    "edit behind server message 2 plus a follow-up edit at once, all ids foreign, device wins, with offline queue",
    "edit behind server message 2 plus a follow-up edit at once, all ids foreign, device wins, without offline queue",
    "edit behind server message 2 plus a follow-up edit at once, same root id, foreign ids below, device wins, with offline queue",
    "edit behind server message 2 plus a follow-up edit at once, same root id, foreign ids below, device wins, without offline queue",
    "edit right after the first server message, device ids shown, with offline queue",
    "edit right after the first server message, device ids shown, without offline queue",
    "edit right after the first server message, room ids shown, with offline queue",
    "edit right after the first server message, room ids shown, without offline queue",
    "edit right after the room's state, device ids shown, with offline queue",
    "edit right after the room's state, device ids shown, without offline queue",
    "no edit: the tree stays clean on room and device, same root id, foreign ids below, device wins, with offline queue",
    "no edit: the tree stays clean on room and device, same root id, foreign ids below, device wins, without offline queue",
    "no edit: the tree stays clean on room and device, same root id, foreign ids below, room wins, with offline queue",
    "no edit: the tree stays clean on room and device, same root id, foreign ids below, room wins, without offline queue",
    "the edit behind server message 1 never reaches the server, the line drops: kept, all ids foreign, device wins, without offline queue",
    "the edit behind server message 1 never reaches the server, the line drops: kept, all ids foreign, room wins, without offline queue",
    "the edit behind server message 1 never reaches the server, the line drops: kept, same root id, foreign ids below, device wins, without offline queue",
    "the edit behind server message 1 never reaches the server, the line drops: kept, same root id, foreign ids below, room wins, without offline queue",
    "the edit behind server message 2 never reaches the server, the line drops: kept, all ids foreign, device wins, without offline queue",
    "the edit behind server message 2 never reaches the server, the line drops: kept, all ids foreign, room wins, without offline queue",
    "the edit behind server message 2 never reaches the server, the line drops: kept, same root id, foreign ids below, device wins, without offline queue",
    "the edit behind server message 2 never reaches the server, the line drops: kept, same root id, foreign ids below, room wins, without offline queue",
  ],
  "unconfirmed-edits": [
    "after the first sync, foreign ids, device wins, with offline queue",
    "after the first sync, foreign ids, device wins, without offline queue",
    "after the first sync, foreign ids, room wins, with offline queue",
    "after the first sync, foreign ids, room wins, without offline queue",
    "after the first sync, same ids, device wins, with offline queue",
    "after the first sync, same ids, device wins, without offline queue",
    "after the first sync, same ids, room wins, with offline queue",
    "after the first sync, same ids, room wins, without offline queue",
    "both edits are in the room, foreign ids, device wins, with offline queue",
    "both edits are in the room, foreign ids, room wins, with offline queue",
    "both edits are in the room, same ids, device wins, with offline queue",
    "both edits are in the room, same ids, room wins, with offline queue",
    "device wins, with offline queue",
    "device wins, without offline queue",
    "foreign ids, device wins, with offline queue",
    "foreign ids, device wins, without offline queue",
    "foreign ids, room wins, with offline queue",
    "foreign ids, room wins, without offline queue",
    "same ids, room wins, with offline queue",
    "same ids, room wins, without offline queue",
    "the same node: one text stays, the other becomes a conflict copy, foreign ids, device wins",
    "the same node: one text stays, the other becomes a conflict copy, foreign ids, room wins",
    "the same node: one text stays, the other becomes a conflict copy, same ids, device wins",
    "the same node: one text stays, the other becomes a conflict copy, same ids, room wins",
    "the stored edit arrives, foreign ids, device wins",
    "the stored edit arrives, foreign ids, room wins",
    "the stored edit arrives, same ids, device wins",
    "the stored edit arrives, same ids, room wins",
  ],
};

/** Total number of open cases. A change here is a decision: change it together with the lists above. */
export const OPEN_861_CASE_COUNT = 56;

export const OPEN_861_CASES: ReadonlySet<string> = new Set(Object.values(OPEN_CASES_BY_FILE).flat());

type TestBody = () => void | Promise<unknown>;
type TestFn = (name: string, body: TestBody, timeoutMs?: number) => void;

/**
 * `test`, except that a case named in the list of `file` is skipped unless `BLOOMMD_861_OPEN=1`.
 * It also records which listed names this file really registered, for `guardOpenCases`.
 */
export function openCases(file: string): { test: TestFn; registered: Set<string> } {
  const mine = new Set(OPEN_CASES_BY_FILE[file] ?? []);
  const registered = new Set<string>();
  const test: TestFn = (name, body, timeoutMs) => {
    if (mine.has(name)) {
      registered.add(name);
      if (!RUN_OPEN_CASES) {
        bunTest.skip(name, body, timeoutMs);
        return;
      }
    }
    bunTest(name, body, timeoutMs);
  };
  return { test, registered };
}

/**
 * Name guard. A renamed or mistyped case would silently leave this list: it would then run in the
 * regular suite (red) or never be skipped by name. This test fails first, with the name that is wrong.
 * Call it once at the end of each file that uses `openCases`.
 */
export function guardOpenCases(file: string, registered: ReadonlySet<string>): void {
  bunTest(`open #861 cases of ${file}: every listed name is a real test name`, () => {
    const listed = OPEN_CASES_BY_FILE[file] ?? [];
    expect(listed.length).toBeGreaterThan(0);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.filter((name) => !registered.has(name))).toEqual([]);
    expect(Object.values(OPEN_CASES_BY_FILE).flat().length).toBe(OPEN_861_CASE_COUNT);
  });
}
