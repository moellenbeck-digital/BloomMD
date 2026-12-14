import { warmNextDevRoutes } from "./playwright-server";

/**
 * `next dev` compiles a route on its first request. The warm-up request carries no `X-Forwarded-For`, so it is counted
 * under a shared fallback address that no test uses. It sends no `url`, so nothing is fetched.
 */
export default async function globalSetup(): Promise<void> {
  const port = Number(process.env.PLAYWRIGHT_LINK_PREVIEW_RATE_LIMIT_PORT ?? 3515);
  await warmNextDevRoutes(`http://localhost:${port}`, ["/login", "/api/link-preview"]);
}
