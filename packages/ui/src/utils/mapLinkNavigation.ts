import { resolveMapLinkInDocument, type MapLinkResource } from "./links";

/**
 * Event a map-link click raises when the target is another map. The host that owns the open tabs
 * and the document connection (the web app) cancels it and does the switch itself; without a host
 * the editor loads the map on its own.
 */
export const OPEN_MAP_LINK_EVENT = "bloommd:open-map-link";

export interface OpenMapLinkRequest {
  /** File name of the target map, as written in the link. */
  file: string;
  link: MapLinkResource;
}

/** True when a host took over opening the map; the caller must then not open it a second time. */
export function requestHostMapLink(link: MapLinkResource, file: string): boolean {
  if (typeof window === "undefined") return false;
  const event = new window.CustomEvent<OpenMapLinkRequest>(OPEN_MAP_LINK_EVENT, {
    cancelable: true,
    detail: { file, link },
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

interface SelectableDocument {
  rootId: string;
  nodes: Map<string, { id: string; title: string; metadata?: { kind?: string } }>;
}

/**
 * Node to select once the linked map is the active document: the anchor's node, or the root when
 * the link has no anchor or the anchor does not resolve in the opened map.
 */
export function mapLinkSelection(link: MapLinkResource, filename: string, doc: SelectableDocument): string {
  if (!link.targetNodeId) return doc.rootId;
  const resolved = resolveMapLinkInDocument(link, filename, doc.nodes.values());
  return resolved.status === "resolved" ? resolved.nodeId : doc.rootId;
}
