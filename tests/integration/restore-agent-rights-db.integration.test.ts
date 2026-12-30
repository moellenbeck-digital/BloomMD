/**
 * `db:verify-restore` and the rights of agent tokens (#927), against a real Postgres. The scripts run as they do in an
 * incident: `restore-drill-marker.ts seed` writes invented data (token, default right, area right, proposal, change log
 * entry) and the row counts of the agent tables into a source database; the "backup and restore" is a copy of that
 * database (`create database … template …`, a stand-in for pg_dump/pg_restore, which `scripts/restore-drill.sh` runs for
 * real); `verify-restore.ts` then checks the copy. Intact copy: exit 0. Each damaged copy (table gone, row count off,
 * right changed or missing, orphaned right): exit ≠ 0, and the message says what is wrong.
 *
 * Runs only with BLOOMMD_TEST_DATABASE_URL; the database user must be allowed to create databases (every run uses
 * databases of its own and drops them again).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const APP_DIR = join(import.meta.dir, "../../apps/app");

interface Outcome {
  code: number;
  output: string;
}

describe.skipIf(!url)("db:verify-restore checks the agent rights (Postgres)", () => {
  let sqlFactory: typeof import("../../apps/app/node_modules/postgres").default;
  let admin: import("../../apps/app/node_modules/postgres").Sql;
  const run = Date.now().toString(36);
  const sourceName = `bloom_restore_src_${run}`;
  const created: string[] = [];
  let superuser = false;
  let eventId = "";
  let tokenId = "";
  let sequence = 0;

  const urlFor = (database: string) => {
    const next = new URL(url!);
    next.pathname = `/${database}`;
    return next.toString();
  };

  const script = async (file: string, args: string[], env: Record<string, string>): Promise<Outcome> => {
    const child = Bun.spawn(["bun", "run", `scripts/${file}`, ...args], {
      cwd: APP_DIR,
      env: { ...process.env, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, output: `${stdout}\n${stderr}` };
  };

  /** "Back up and restore" the seeded source: a fresh copy per case, so the cases do not touch each other. */
  const restore = async (): Promise<{ name: string; sql: import("../../apps/app/node_modules/postgres").Sql }> => {
    sequence += 1;
    const name = `bloom_restore_dst_${run}_${sequence}`;
    await admin.unsafe(`create database ${name} template ${sourceName}`);
    created.push(name);
    return { name, sql: sqlFactory(urlFor(name), { max: 1 }) };
  };

  const verify = (restoredName: string, withMarker = true) =>
    script("verify-restore.ts", [], {
      DATABASE_URL: urlFor(sourceName),
      RESTORE_DATABASE_URL: urlFor(restoredName),
      RESTORE_EXPECT_EVENT_ID: withMarker ? eventId : "",
    });

  /** A restore that is damaged by `damage`, then checked; the connection is closed before the script runs. */
  const damagedRestore = async (damage: (sql: import("../../apps/app/node_modules/postgres").Sql) => Promise<void>, withMarker = true) => {
    const { name, sql } = await restore();
    try {
      await damage(sql);
    } finally {
      await sql.end();
    }
    return verify(name, withMarker);
  };

  beforeAll(async () => {
    sqlFactory = (await import("../../apps/app/node_modules/postgres")).default;
    admin = sqlFactory(url!, { max: 1 });
    superuser = Boolean(((await admin`select rolsuper from pg_roles where rolname = current_user`)[0] as { rolsuper: boolean } | undefined)?.rolsuper);
    await admin.unsafe(`create database ${sourceName}`);
    created.push(sourceName);

    // migrate.ts leaves its connection open until the client's idle timeout; once it reports the schema, it is done.
    const migrate = Bun.spawn(["bun", "run", "scripts/migrate.ts"], { cwd: APP_DIR, env: { ...process.env, DATABASE_URL: urlFor(sourceName) }, stdout: "pipe", stderr: "pipe" });
    let migrateOutput = "";
    const decoder = new TextDecoder();
    for await (const chunk of migrate.stdout) {
      migrateOutput += decoder.decode(chunk);
      if (migrateOutput.includes("schema is up to date")) break;
    }
    migrate.kill();
    expect(migrateOutput, await new Response(migrate.stderr).text()).toContain("schema is up to date");
    // Invented data: the marker creates the drill token with its rights and records the row counts.
    const seeded = await script("restore-drill-marker.ts", ["seed"], { DATABASE_URL: urlFor(sourceName) });
    expect(seeded.code, seeded.output).toBe(0);
    eventId = (JSON.parse(seeded.output.trim().split("\n").filter((line) => line.startsWith("{"))[0]!) as { eventId: string }).eventId;

    const source = sqlFactory(urlFor(sourceName), { max: 1 });
    try {
      const [marker] = await source`select payload from bloom_stripe_events where id = ${eventId}`;
      let payload = (marker as { payload: unknown }).payload;
      if (typeof payload === "string") payload = JSON.parse(payload); // as verify-restore does for payloads stored as a JSON string
      tokenId = (payload as { restoreDrill: { ids: { accessToken: string } } }).restoreDrill.ids.accessToken;
    } finally {
      await source.end();
    }
  }, 120_000);

  // Every DROP DATABASE forces a checkpoint: with the data of the test files before this one the drops took 3.5 s in CI and now and then
  // more than the default 5 s of a hook (#1297: run with 5.0 s, hook timed out), so the clean-up gets its own limit.
  afterAll(async () => {
    for (const name of created.reverse()) await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  }, 60_000);

  test("the marker records the row counts and the rights of the drill token", async () => {
    const source = sqlFactory(urlFor(sourceName), { max: 1 });
    try {
      const [row] = await source`select payload->'restoreDrill'->'agentRights' as agent from bloom_stripe_events where id = ${eventId}`;
      const agent = (row as { agent: { rowCounts: Record<string, number>; defaultRight: { access: string }; areaRight: { access: string } } }).agent;
      expect(agent.rowCounts).toEqual({
        bloom_access_tokens: 1,
        bloom_agent_token_rights: 1,
        bloom_agent_token_area_rights: 1,
        bloom_agent_token_proposals: 1,
        bloom_agent_token_changes: 1,
      });
      expect(agent.defaultRight.access).toBe("propose");
      expect(agent.areaRight.access).toBe("write");
    } finally {
      await source.end();
    }
  });

  test("intact restore: exit 0, the agent tables are listed as checked", async () => {
    const { name, sql } = await restore();
    await sql.end();
    const result = await verify(name);
    expect(result.code, result.output).toBe(0);
    const report = JSON.parse(result.output.split("\n").find((line) => line.startsWith("{"))!) as Record<string, unknown>;
    expect(report.restore).toBe("ok");
    expect(report.agentRightsTablesChecked).toEqual([
      "bloom_access_tokens",
      "bloom_agent_token_rights",
      "bloom_agent_token_area_rights",
      "bloom_agent_token_proposals",
      "bloom_agent_token_changes",
    ]);
    expect(report.agentRowCountsVerified).toBe(true);
    expect(report.agentRightsVerified).toBe(true);
    expect(report.orphanAgentRights).toBe(0);
    expect(report.markerVerified).toBe(true);
  }, 60_000);

  for (const table of ["bloom_agent_token_rights", "bloom_agent_token_area_rights", "bloom_agent_token_proposals", "bloom_agent_token_changes"]) {
    test(`${table} dropped: exit ≠ 0 and the message names the table`, async () => {
      const result = await damagedRestore(async (sql) => {
        await sql.unsafe(`drop table ${table}`);
      });
      expect(result.code).not.toBe(0);
      expect(result.output).toContain("Restore is missing tables");
      expect(result.output).toContain(table);
    }, 60_000);
  }

  test("a table gone is found without the marker, too", async () => {
    const result = await damagedRestore(async (sql) => {
      await sql`drop table bloom_agent_token_changes`;
    }, false);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("bloom_agent_token_changes");
  }, 60_000);

  test("one row too many: exit ≠ 0 with table, expected and found", async () => {
    const result = await damagedRestore(async (sql) => {
      await sql`
        insert into bloom_agent_token_changes (access_token_id, workspace_id, agent_name, event, origin)
        select access_token_id, workspace_id, agent_name, 'written', 'agent' from bloom_agent_token_changes limit 1
      `;
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(/bloom_agent_token_changes: expected 1, found 2/);
  }, 60_000);

  test("one row missing: exit ≠ 0 with table, expected and found", async () => {
    const result = await damagedRestore(async (sql) => {
      await sql`delete from bloom_agent_token_proposals`;
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(/bloom_agent_token_proposals: expected 1, found 0/);
  }, 60_000);

  test("default right changed: exit ≠ 0", async () => {
    const result = await damagedRestore(async (sql) => {
      await sql`update bloom_agent_token_rights set default_access = 'write' where access_token_id = ${tokenId}`;
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("default right changed (expected propose, found write)");
  }, 60_000);

  test("area right changed: exit ≠ 0", async () => {
    const result = await damagedRestore(async (sql) => {
      await sql`update bloom_agent_token_area_rights set access = 'read' where access_token_id = ${tokenId}`;
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("area right changed");
  }, 60_000);

  test("area right missing: exit ≠ 0 (the row count deviates as well)", async () => {
    const result = await damagedRestore(async (sql) => {
      await sql`delete from bloom_agent_token_area_rights where access_token_id = ${tokenId}`;
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("bloom_agent_token_area_rights: expected 1, found 0");
  }, 60_000);

  test("rights without a token: exit ≠ 0 and the table is named (orphan check)", async () => {
    if (!superuser) return; // Switching off the foreign keys for one session needs a superuser.
    const result = await damagedRestore(async (sql) => {
      await sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`delete from bloom_access_tokens where id = ${tokenId}`;
      });
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("orphaned agent rights");
    expect(result.output).toContain("bloom_agent_token_rights");
  }, 60_000);
});
