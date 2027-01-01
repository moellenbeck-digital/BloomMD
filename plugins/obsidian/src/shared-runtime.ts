/**
 * Optional collaboration runtime for the Obsidian plugin.
 *
 * Bundled into main.js, with initialization deferred until sharing is requested. Community
 * installations download only main.js, manifest.json and styles.css, so this must not be external.
 */
import "./structured-clone-fallback";

export { ObsidianSharedDocumentSession } from "./shared-document";
export { WorkspaceSyncClient } from "./shared-dependencies";
