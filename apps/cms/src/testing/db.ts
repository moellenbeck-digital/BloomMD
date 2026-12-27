import { randomBytes } from "node:crypto";
import { Client } from "pg";

/**
 * URL of the throwaway Postgres for `*.db.test.ts`. Locally an unset variable means "skip"
 * (`describe.skipIf`); in CI an unset or empty variable throws, so a missing database service turns the
 * run red instead of silently skipping the tests (same rule as tests/integration/db-test-url.ts).
 * The user needs the right to create databases: every run uses a fresh database of its own.
 */
export function testDatabaseUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  const url = env.BLOOMMD_TEST_DATABASE_URL;
  if (!url && env.CI === "true") throw new Error("BLOOMMD_TEST_DATABASE_URL fehlt in der CI, DB-Tests dürfen nicht übersprungen werden");
  return url || undefined;
}

export interface TestDatabase {
  url: string;
  name: string;
  drop(): Promise<void>;
}

export async function createTestDatabase(adminUrl: string): Promise<TestDatabase> {
  const name = `cms_test_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    name,
    async drop() {
      const client = new Client({ connectionString: adminUrl });
      await client.connect();
      try {
        await client.query(`drop database if exists ${name} with (force)`);
      } finally {
        await client.end();
      }
    },
  };
}

/** The part of a `pg` pool that closing needs; `_clients` holds every connection, checked out or idle. */
export interface ClosablePool {
  on(event: "error", listener: (error: Error) => void): unknown;
  end(): Promise<void>;
  _clients?: { on(event: "error", listener: (error: Error) => void): unknown; end(): Promise<void> }[];
}

/** What a connection reports when the server ends it, as `drop database ... with (force)` does (#1277). */
function isTermination(error: Error & { code?: string }): boolean {
  return error.code === "57P01" || error.message === "Connection terminated unexpectedly";
}

/**
 * Closes every connection of a pool, to be called before its database is dropped (#1277). `pool.end()` alone
 * leaves checked out connections open (Payload keeps one for good) and then never resolves, so each
 * connection is ended on its own. A termination that still arrives meanwhile is expected; other errors throw.
 */
export async function closePool(pool: ClosablePool): Promise<void> {
  const onError = (error: Error) => {
    if (!isTermination(error)) throw error;
  };
  const connections = [...(pool._clients ?? [])];
  pool.on("error", onError);
  for (const connection of connections) connection.on("error", onError);
  // Not awaited: it only resolves once every checked out connection has been released.
  void pool.end().catch(() => {});
  await Promise.all(connections.map((connection) => connection.end()));
}
