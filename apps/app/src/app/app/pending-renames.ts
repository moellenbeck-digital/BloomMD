/** Cloud maps whose rename is under way, by old file name; each resolves to the name the map has afterwards. */
export type PendingRenames = Map<string, Promise<string>>;

export function trackRename(
  pending: PendingRenames,
  oldFilename: string,
  result: Promise<{ success: true; filename: string } | { success: false }>,
): void {
  // A second rename of the same note that fails leaves whatever the first one made of it.
  const fallback = pending.get(oldFilename) ?? oldFilename;
  const settled: Promise<string> = result
    .then((rename) => (rename.success ? rename.filename : fallback), () => fallback)
    .finally(() => {
      if (pending.get(oldFilename) === settled) pending.delete(oldFilename);
    });
  pending.set(oldFilename, settled);
}

/** The name to open: follows renames started meanwhile, also of the new name. */
export async function nameAfterRenames(pending: PendingRenames, requested: string): Promise<string> {
  let filename = requested;
  // A settled rename has left the map, so whatever is found here is still under way.
  for (let renaming = pending.get(filename); renaming; renaming = pending.get(filename)) filename = await renaming;
  return filename;
}
