/**
 * Whether the opening started as choice `request` gives way to a later one: a later choice wins,
 * unless its note could not be opened (#1244). `openings` holds, by choice number, whether a note
 * was opened; a choice without an entry took effect at once. Waits for later openings still under way.
 */
export async function givesWay(
  openings: ReadonlyMap<number, Promise<boolean>>,
  request: number,
  latest: () => number,
): Promise<boolean> {
  for (let later = request + 1; later <= latest(); later += 1) {
    const opened = openings.get(later);
    if (!opened || (await opened)) return true;
  }
  return false;
}
