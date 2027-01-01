import type { FullConfig } from "@playwright/test";
import { WIKI_ROUTE_WARMUP_PATHS, warmNextDevRoutes } from "./playwright-server";

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseUrl = config.projects[0]?.use.baseURL;
  if (!baseUrl) throw new Error("The Wiki suite needs a baseURL to warm its routes.");
  await warmNextDevRoutes(baseUrl, WIKI_ROUTE_WARMUP_PATHS);
}
