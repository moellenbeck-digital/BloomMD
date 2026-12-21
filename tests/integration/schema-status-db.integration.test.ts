/**
 * `db:schema-status` against a running Postgres (#1095): after `db:migrate` all of 018 to 024 are applied; a database from
 * before 024 shows 024 as vorher; a database without the uniqueness of migration 005 fails the precondition; the exit code
 * with `--erwarte-nachher` follows; and the script writes nothing. Runs only with BLOOMMD_TEST_DATABASE_URL; the database
 * user must be allowed to create databases (the file uses a database of its own and drops it again).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const APP_DIR = join(import.meta.dir, "../../apps/app");

describe.skipIf(!url)("db:schema-status (Postgres)", () => {
  let admin: import("../../apps/app/node_modules/postgres").Sql;
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  const database = `bloom_schema_status_${Date.now().toString(36)}`;

  const databaseUrl = () => {
    const next = new URL(url!);
    next.pathname = `/${database}`;
    return next.toString();
  };

  const run = async (script: string, args: string[] = []) => {
    const child = Bun.spawn(["bun", "run", script, ...args], { cwd: APP_DIR, env: { ...process.env, DATABASE_URL: databaseUrl() }, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const code = await child.exited;
    return { code, output: `${stdout}\n${stderr}` };
  };

  /** `migrate.ts` keeps its connection until the idle timeout, so success ends it early. */
  const migrate = async (): Promise<boolean> => {
    const child = Bun.spawn(["bun", "run", "scripts/migrate.ts"], { cwd: APP_DIR, env: { ...process.env, DATABASE_URL: databaseUrl() }, stdout: "pipe", stderr: "pipe" });
    let output = "";
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      output += decoder.decode(chunk);
      if (output.includes("schema is up to date")) break;
    }
    child.kill();
    return output.includes("schema is up to date");
  };

  beforeAll(async () => {
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    admin = postgres(url!, { max: 1 });
    await admin.unsafe(`create database ${database}`);
    expect(await migrate()).toBe(true);
    sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${database} with (force)`);
    await admin?.end();
  });

  test("after db:migrate: 018 to 024 are nachher, the preconditions are ok, exit 0 with --erwarte-nachher", async () => {
    const result = await run("scripts/schema-status.ts", ["--erwarte-nachher"]);
    expect(result.code, result.output).toBe(0);
    for (const id of ["018", "019", "020", "021", "022", "023", "024"]) expect(result.output).toContain(`${id}  nachher`);
    expect(result.output).toContain("ERGEBNIS: 018 bis 024 sind angewendet.");
    expect(result.output).not.toContain("FEHLT");
  }, 60_000);

  test("without 024: 024 is vorher, exit 0 without the flag, exit 1 with it; the other migrations stay nachher", async () => {
    await sql`drop table bloom_document_lineage`;
    try {
      const plain = await run("scripts/schema-status.ts");
      expect(plain.code, plain.output).toBe(0);
      expect(plain.output).toContain("024  vorher");
      expect(plain.output).toContain("023  nachher");
      expect(plain.output).toContain("ERGEBNIS: offen oder unklar: 024.");
      const strict = await run("scripts/schema-status.ts", ["--erwarte-nachher"]);
      expect(strict.code, strict.output).toBe(1);
    } finally {
      expect(await migrate()).toBe(true);
    }
  }, 120_000);

  test("a database without the uniqueness of migration 005 fails the precondition and says so; nothing else is claimed applied", async () => {
    const bare = `${database}_leer`;
    await admin.unsafe(`create database ${bare}`);
    try {
      const bareUrl = new URL(url!);
      bareUrl.pathname = `/${bare}`;
      const postgres = (await import("../../apps/app/node_modules/postgres")).default;
      const bareSql = postgres(bareUrl.toString(), { max: 1, onnotice: () => {} });
      await bareSql`create table bloom_documents (id uuid primary key, workspace_id uuid not null, deleted_at timestamptz)`;
      await bareSql.end();
      const child = Bun.spawn(["bun", "run", "scripts/schema-status.ts", "--erwarte-nachher"], {
        cwd: APP_DIR,
        env: { ...process.env, DATABASE_URL: bareUrl.toString() },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
      const output = `${stdout}\n${stderr}`;
      expect(await child.exited, output).toBe(1);
      expect(output).toContain("FEHLT");
      expect(output).toContain("Migration 005");
      expect(output).toContain("024  vorher");
      expect(output).not.toContain("nachher  ");
    } finally {
      await admin.unsafe(`drop database if exists ${bare} with (force)`);
    }
  }, 60_000);

  test("the script writes nothing: the catalog and the row counts are the same before and after", async () => {
    const snapshot = async () => {
      const tables = await sql`select relname, n_tup_ins, n_tup_upd, n_tup_del from pg_stat_user_tables order by relname`;
      const [{ count }] = await sql`select count(*)::int as count from pg_class where relnamespace = 'public'::regnamespace`;
      return JSON.stringify({ tables, count });
    };
    await Bun.sleep(600);
    const before = await snapshot();
    const result = await run("scripts/schema-status.ts");
    expect(result.code, result.output).toBe(0);
    await Bun.sleep(600);
    expect(await snapshot()).toBe(before);
  }, 60_000);

  test("an unreachable database: exit 2 and no connection string in the output", async () => {
    const child = Bun.spawn(["bun", "run", "scripts/schema-status.ts"], {
      cwd: APP_DIR,
      env: { ...process.env, DATABASE_URL: "postgres://nobody:geheim-wert@127.0.0.1:1/none" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(await child.exited).toBe(2);
    expect(`${stdout}${stderr}`).not.toContain("geheim-wert");
    expect(`${stdout}${stderr}`).toContain("could not be read");
  }, 60_000);
});
