/**
 * Whether "open history" is offered for the current view.
 *
 * Kept apart from page.tsx so the rule is unit-testable without rendering the app.
 */

export interface HistoryAccessInput {
  /** The map view currently shown: the open note ("document") or the workspace graph ("workspace"). */
  mapView: "document" | "workspace";
  hasDocument: boolean;
  isWorkspaceMindMap: boolean;
  localWorkspaceActive: boolean;
}

/** History belongs to the open note: only the document view offers it, never the graph view. */
export function isHistoryAvailable(input: HistoryAccessInput): boolean {
  return (
    input.mapView === "document" &&
    input.hasDocument &&
    !input.isWorkspaceMindMap &&
    !input.localWorkspaceActive
  );
}
