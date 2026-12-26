/**
 * Said when an agent finds nothing because it may read nothing (#838). It depends on the configured
 * rights alone, never on which maps or areas exist, so it cannot reveal them (#598).
 */
export const NO_ACCESS_SEARCH_HINT =
  "Dieser Agent hat noch keine Leserechte: leere Ergebnisse sagen nichts über den Inhalt. Der Workspace-Inhaber vergibt Rechte unter „Agent-Zugriff“ oder mit `bloommd-wiki agent setup`. · " +
  "This agent has no read access yet: empty results say nothing about the content. The workspace owner grants access under “Agent access” or with `bloommd-wiki agent setup`.";

export function hasNoAccess(rights: { access: string; areas?: Record<string, string> }): boolean {
  return rights.access === "kein" && Object.values(rights.areas ?? {}).every((access) => access === "kein");
}
