import { warmNextDevRoutes } from "./playwright-server";

/**
 * Routes the account-abuse spec (#277) touches. `next dev` compiles a route on its first request; a cold compile in the
 * middle of K1 (signup, confirmation, login, /app, /account) used up the whole test timeout and, because Playwright then
 * starts a new worker with a new run id, also failed K2 and K4. Route handlers are warmed with a GET (answered 405 or a
 * redirect, which still compiles the module); nothing is created.
 */
export const ACCOUNT_ABUSE_WARMUP_PATHS = [
  "/signup",
  "/login",
  "/app",
  "/account",
  "/forgot-password",
  "/reset-password",
  "/datenschutz",
  "/api/auth/signup",
  "/api/auth/login",
  "/api/auth/verify-email",
  "/api/auth/resend-verification",
  "/api/auth/request-password-reset",
  "/api/auth/reset-password",
  "/api/account/delete",
] as const;

export default async function globalSetup(): Promise<void> {
  const port = Number(process.env.PLAYWRIGHT_ACCOUNT_ABUSE_PORT ?? 3513);
  const baseUrl = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${port}`;
  await warmNextDevRoutes(baseUrl, ACCOUNT_ABUSE_WARMUP_PATHS);
  const marketingUrl = process.env.PLAYWRIGHT_MARKETING_URL;
  if (marketingUrl) await warmNextDevRoutes(marketingUrl, ["/datenschutz", "/datenschutz?lang=en"]);
}
