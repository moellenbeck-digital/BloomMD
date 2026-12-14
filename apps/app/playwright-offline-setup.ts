import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import type { FullConfig } from "@playwright/test";
import { warmUpDevServer } from "./e2e/offline-helpers";
import { OFFLINE_CLOUD_ROUTE_WARMUP_PATHS, warmNextDevRoutes } from "./playwright-server";

/**
 * Reset for the offline conflict E2E (#261, #346): deletes the local test workspace together with its
 * pre-merge snapshots (`.snapshots`), the backups (`.bloommd/backups`) and the sync server's history files
 * (`.bloommd/sync-lineage`). The starting files are not prepared here: the spec creates them
 * itself through the app API (unique names per run), the same way it does against a test system.
 * Afterwards one real browser run warms the dev server up (#1010), so that no build and hot reload lands in a test.
 */
export default async function globalSetup(config?: FullConfig): Promise<void> {
  const workspace = resolve(process.cwd(), "../../.qa/playwright-offline-workspace");
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  // The sync and web servers are already up here (webServer starts before globalSetup). The cloud setup calls
  // this reset without a config and has no local dev server to warm up.
  const baseURL = config?.projects[0]?.use.baseURL;
  if (!baseURL) return;
  // Routes first (as in cloud mode), then the browser: a route that compiles while a page is open reloads it.
  await warmNextDevRoutes(baseURL, OFFLINE_CLOUD_ROUTE_WARMUP_PATHS);
  await warmUpDevServer(baseURL);
}
