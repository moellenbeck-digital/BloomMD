/**
 * Said to the owner in the output of `agent setup` when the rights allow no reading (#838). Search
 * answers stay as they are: without read rights they look like a search without hits.
 */
export const NO_ACCESS_NOTE =
  "Dieser Agent hat keine Leserechte: seine Suche liefert keine Treffer. · " +
  "This agent has no read access: its search returns no hits.";

export function noAccessNote(rights: { access: string; areas?: Record<string, string> }): { leserechte?: string } {
  const none = rights.access === "kein" && Object.values(rights.areas ?? {}).every((access) => access === "kein");
  return none ? { leserechte: NO_ACCESS_NOTE } : {};
}
