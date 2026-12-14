import resetOfflineWorkspace from "./playwright-offline-setup";
import { OFFLINE_CLOUD_ROUTE_WARMUP_PATHS, warmNextDevRoutes } from "./playwright-server";

/**
 * Global setup of the offline conflict E2E in cloud mode (#492): the same reset as the folder mode, then it
 * compiles every route the spec uses before the first browser opens (Playwright starts the web servers first).
 */
export default async function globalSetup(): Promise<void> {
  await resetOfflineWorkspace();
  const port = Number(process.env.PLAYWRIGHT_OFFLINE_CLOUD_PORT ?? 3614);
  await warmNextDevRoutes(`http://localhost:${port}`, OFFLINE_CLOUD_ROUTE_WARMUP_PATHS);
}
