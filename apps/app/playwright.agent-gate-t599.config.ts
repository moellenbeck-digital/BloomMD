import { defineConfig, devices } from "@playwright/test";
import { MAIL_OUTBOX_PATH } from "./e2e/fixtures/mail-outbox";
import { firstFailureTrace, nextServerCommand } from "./playwright-server";

/**
 * `agent gate start` and `agent gate finish` in the cloud (#599 K6, #600 K7), local stage: real database, real auth (no auth bypass), a real agent token.
 * Only `agent-gate-start-cloud-t599.spec.ts`, `agent-gate-finish-cloud-t600.spec.ts` `team-init-cloud-t743.spec.ts` (`agent team init` in the cloud, #743) `palette-inhaltssuche-cloud-t835.spec.ts` (read boundary of the command palette, #835) `knoten-kommentare-t469.spec.ts` (comments on nodes, #469) and `cross-map-save-target-t882.spec.ts` (save target after switching maps, #882; also in the default suite) `freigabe-verifiziert-cloud-t1596.spec.ts` (release by the owner signs the card off, #1596) and `remote-mcp-t1301.spec.ts` (remote MCP at `/mcp`, #1301) run here. It reads the app from `PLAYWRIGHT_BASE_URL`, which this config
 * sets to its own local server.
 *
 * Needs a migrated throwaway Postgres: `PLAYWRIGHT_AGENT_GATE_DATABASE_URL` (or `DATABASE_URL`), after `bun run db:migrate`
 * (migrations `019_agent_gate_start.sql` and `020_agent_gate_finish.sql` included), e.g. the local stack from `deploy/local/docker-compose.yml`. The app also
 * needs the sync server of the same database (`bun run --cwd packages/sync start`, allowed origin = this app): its port is
 * `PLAYWRIGHT_AGENT_GATE_SYNC_PORT` (default 4599), its secret `PLAYWRIGHT_AGENT_GATE_SYNC_SECRET`.
 *
 * CI runs it against the production build (`PLAYWRIGHT_SERVER_MODE=production`, #1341); locally `next dev` is allowed.
 */

if (process.env.CI && process.env.PLAYWRIGHT_SERVER_MODE !== "production") {
  throw new Error("The agent-gate E2E suite needs the production build in CI: run `bun run build`, then set PLAYWRIGHT_SERVER_MODE=production.");
}

const PORT = Number(process.env.PLAYWRIGHT_AGENT_GATE_PORT ?? 3599);
const baseURL = process.env.PLAYWRIGHT_AGENT_GATE_BASE_URL ?? `http://localhost:${PORT}`;
const syncPort = Number(process.env.PLAYWRIGHT_AGENT_GATE_SYNC_PORT ?? 4599);
const syncSecret = process.env.PLAYWRIGHT_AGENT_GATE_SYNC_SECRET ?? process.env.BLOOMMD_SYNC_SECRET ?? "";
const databaseUrl = process.env.PLAYWRIGHT_AGENT_GATE_DATABASE_URL ?? process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("The agent-gate E2E suite needs PLAYWRIGHT_AGENT_GATE_DATABASE_URL (or DATABASE_URL) pointing at a migrated Postgres.");
}

process.env.PLAYWRIGHT_BASE_URL = baseURL;
process.env.PLAYWRIGHT_MAIL_OUTBOX = MAIL_OUTBOX_PATH;
// Remote MCP (#1301): low limits so the 429 and the "answer too large" cases are reachable; the spec reads both limits from here.
const mcpRateLimit = "12";
const mcpMaxResponseBytes = "8000";
process.env.BLOOMMD_MCP_RATE_LIMIT = mcpRateLimit;
process.env.BLOOMMD_MCP_MAX_RESPONSE_BYTES = mcpMaxResponseBytes;
// More heap than the default 6144 MB: the suite compiles many routes, `/mcp` with the knowledge tools among them (#1301); see `nextDevCommand`.
process.env.PLAYWRIGHT_NODE_HEAP_MB = process.env.PLAYWRIGHT_NODE_HEAP_MB ?? "9216";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /(agent-gate-(start-cloud-t599|finish-cloud-t600)|agent-bereich-unbekannt-t1297|agent-vorschlaege-sichtbar-t1298|agent-karte-doppelt-409-t1310|team-init-cloud-t743|palette-inhaltssuche-cloud-t835|knoten-kommentare-t469|cross-map-save-target-t882|remote-mcp-t1301|freigabe-verifiziert-cloud-t1596)\.spec\.ts/,
  // Generous waits: they were set for `next dev`, which compiles a route on its first request (CI run of #662).
  timeout: 300_000,
  expect: { timeout: 60_000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL,
    actionTimeout: 30_000,
    trace: firstFailureTrace,
    screenshot: "only-on-failure",
  },
  webServer: {
    command: nextServerCommand(PORT),
    url: `${baseURL}/signup`,
    // Never adopt an already running server: one with the auth bypass would pass for the wrong reason.
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NEXT_PUBLIC_SITE_URL: baseURL,
      NEXT_PUBLIC_APP_URL: baseURL,
      NEXT_PUBLIC_MARKETING_URL: "http://127.0.0.1:3212",
      BLOOMMD_REQUIRE_AUTH: "1",
      BLOOMMD_AUTH_SECRET: "ci-only-auth-secret-that-is-long-and-random",
      BLOOMMD_LOCAL_DEPLOYMENT: "1",
      BLOOMMD_BETA_ACCESS: "0",
      BLOOMMD_E2E_TEST_MODE: "1",
      // The test marker only enables the mail outbox (confirmation mail of the signup); the bypass flag stays unset on purpose.
      BLOOMMD_E2E_MAIL_OUTBOX: MAIL_OUTBOX_PATH,
      BLOOMMD_E2E_AUTH_BYPASS: "",
      BLOOMMD_MAIL_HOURLY_LIMIT: "50",
      DATABASE_URL: databaseUrl,
      NEXT_PUBLIC_SYNC_URL: `ws://localhost:${syncPort}`,
      BLOOMMD_SYNC_INTERNAL_URL: `ws://127.0.0.1:${syncPort}`,
      BLOOMMD_SYNC_SECRET: syncSecret,
      BLOOMMD_MCP_RATE_LIMIT: mcpRateLimit,
      BLOOMMD_MCP_MAX_RESPONSE_BYTES: mcpMaxResponseBytes,
      BLOOMMD_MCP_SELF_URL: baseURL,
    },
  },
  projects: [{ name: "chromium-agent-gate", use: { ...devices["Desktop Chrome"] } }],
});
