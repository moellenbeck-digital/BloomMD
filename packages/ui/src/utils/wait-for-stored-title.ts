/**
 * Waits until the title of a note shows in what the server stores, read through `read`.
 *
 * After a client left a sync room with edits that were sent but not yet answered, the room saves the
 * title on its own time. Writing the note a second time would collide with the room's save (a version
 * conflict that makes the rename fail), so the rename waits for the room's write (#1249). A failing
 * read counts as "not there yet". Resolves false when the title did not show within `timeoutMs`.
 */
export async function waitForStoredTitle(
  read: () => Promise<string | undefined>,
  title: string,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<boolean> {
  const { timeoutMs = 10_000, intervalMs = 250 } = options;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await read()) === title) return true;
    } catch {
      // The server may still be busy with the room: ask again.
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
