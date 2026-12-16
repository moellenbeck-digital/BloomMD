/**
 * `db:migrate` widens the CHECK constraints of the agent tables (migrations 018 to 020) against a running database
 * (#943). Drop and add have to be one statement: if adding fails (lock timeout, lost connection, a row the new check
 * refuses), the old check must still be there. A table without its check is not repaired by a second run, because the
 * migrator only replaces checks it finds.
 *
 * The failure is provoked with a row the new check refuses. Runs only with BLOOMMD_TEST_DATABASE_URL; the database user
 * must be allowed to create databases (the file uses a database of its own and drops it again).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const APP_DIR = join(import.meta.dir, "../../apps/app");

const CHECKS = [
  { table: "bloom_agent_token_rights", column: "default_access", name: "bloom_agent_token_rights_default_access_check", old: "read", widened: "kein" },
  { table: "bloom_agent_token_area_rights", column: "access", name: "bloom_agent_token_area_rights_access_check", old: "write", widened: "kein" },
  { table: "bloom_agent_token_changes", column: "event", name: "bloom_agent_token_changes_event_check", old: "proposed", widened: "gate_finish" },
] as const;

describe.skipIf(!url)("db:migrate replaces CHECK constraints atomically (Postgres)", () => {
  let admin: import("../../apps/app/node_modules/postgres").Sql;
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  const database = `bloom_migrate_checks_${Date.now().toString(36)}`;

  const databaseUrl = () => {
    const next = new URL(url!);
    next.pathname = `/${database}`;
    return next.toString();
  };

  /** Runs `scripts/migrate.ts`; the script keeps its connection until the idle timeout, so success ends it early. */
  const migrate = async (): Promise<{ ok: boolean; output: string }> => {
    const child = Bun.spawn(["bun", "run", "scripts/migrate.ts"], { cwd: APP_DIR, env: { ...process.env, DATABASE_URL: databaseUrl() }, stdout: "pipe", stderr: "pipe" });
    const errors = new Response(child.stderr).text();
    let output = "";
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      output += decoder.decode(chunk);
      if (output.includes("schema is up to date")) break;
    }
    const ok = output.includes("schema is up to date");
    child.kill();
    return { ok, output: `${output}\n${await errors}` };
  };

  const definition = async (name: string) => {
    const [row] = await sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = ${name}`;
    return (row as { def: string } | undefined)?.def;
  };

  beforeAll(async () => {
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    admin = postgres(url!, { max: 1 });
    await admin.unsafe(`create database ${database}`);
    const first = await migrate();
    expect(first.ok, first.output).toBe(true);
    sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
    await sql`insert into bloom_users (id, email) values ('11111111-1111-4111-8111-111111111111', 'checks@bloommd.invalid')`;
    await sql`insert into bloom_workspaces (id, owner_user_id, name, slug, kind) values ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'Checks', 'checks', 'team')`;
    await sql`insert into bloom_access_tokens (id, user_id, name, token_hash, agent_name) values ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', 'Checks', 'checks-hash', 'Checks Agent')`;
    await sql`insert into bloom_agent_token_rights (access_token_id, workspace_id, default_access) values ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'read')`;
    await sql`insert into bloom_agent_token_area_rights (access_token_id, workspace_id, area_key, area, access) values ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'checks', 'Checks', 'write')`;
    await sql`insert into bloom_agent_token_changes (access_token_id, workspace_id, agent_name, event) values ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'Checks Agent', 'proposed')`;
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${database} with (force)`);
    await admin?.end();
  });

  for (const check of CHECKS) {
    test(`${check.name}: a failed replacement keeps the old check, the next run replaces it`, async () => {
      // A database from before the migration: an old check (it lacks the new value) and a row the new one refuses.
      await sql.unsafe(`alter table ${check.table} drop constraint ${check.name}`);
      await sql.unsafe(`alter table ${check.table} add constraint ${check.name} check (${check.column} in ('${check.old}', 'refused'))`);
      await sql.unsafe(`update ${check.table} set ${check.column} = 'refused'`);

      const failed = await migrate();
      expect(failed.ok, failed.output).toBe(false);
      expect(failed.output).toContain(check.name);
      expect(await definition(check.name)).toContain("refused");

      await sql.unsafe(`update ${check.table} set ${check.column} = '${check.old}'`);
      const repaired = await migrate();
      expect(repaired.ok, repaired.output).toBe(true);
      expect(await definition(check.name)).toContain(check.widened);
      expect(await definition(check.name)).not.toContain("refused");
    }, 120_000);
  }
});
