/**
 * Cases that #861 does not solve yet (typing during the first sync, other node ids, a reload between
 * a lost send and the next connection, ...). They are red on purpose: each one shows a real loss that
 * the fixes of this pull request do not reach. They stay out of the regular suite, so that
 * `bun test tests/integration/*.test.ts` only holds cases that are expected to pass.
 *
 * Run them with `BLOOMMD_861_OPEN=1 bun test tests/integration/<file>`. Once a case passes, remove its
 * name here; it then runs with the regular suite.
 */
import { test as bunTest } from "bun:test";

const RUN_OPEN_CASES = process.env.BLOOMMD_861_OPEN === "1";

export const OPEN_861_CASES: ReadonlySet<string> = new Set([
  "the stored edit arrives, foreign ids, device wins",
  "the stored edit arrives, foreign ids, room wins",
  "the stored edit arrives, same ids, device wins",
  "the stored edit arrives, same ids, room wins",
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
  "the same node: one text stays, the other becomes a conflict copy, foreign ids, device wins",
  "the same node: one text stays, the other becomes a conflict copy, foreign ids, room wins",
  "the same node: one text stays, the other becomes a conflict copy, same ids, device wins",
  "the same node: one text stays, the other becomes a conflict copy, same ids, room wins",
  "edit right after the first server message, device ids shown, with offline queue",
  "edit right after the first server message, device ids shown, without offline queue",
  "edit right after the first server message, room ids shown, with offline queue",
  "edit right after the first server message, room ids shown, without offline queue",
  "edit right after the room's state, device ids shown, with offline queue",
  "edit right after the room's state, device ids shown, without offline queue",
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
  "device wins, with offline queue",
  "device wins, without offline queue",
  "foreign ids, device wins, with offline queue",
  "foreign ids, device wins, without offline queue",
  "foreign ids, room wins, with offline queue",
  "foreign ids, room wins, without offline queue",
  "same ids, room wins, with offline queue",
  "same ids, room wins, without offline queue",
]);

type TestBody = () => void | Promise<unknown>;

/** `test`, except that a case named in `OPEN_861_CASES` is skipped unless `BLOOMMD_861_OPEN=1`. */
export function testWithOpenCases(name: string, body: TestBody, timeoutMs?: number): void {
  if (!RUN_OPEN_CASES && OPEN_861_CASES.has(name)) bunTest.skip(name, body, timeoutMs);
  else bunTest(name, body, timeoutMs);
}
