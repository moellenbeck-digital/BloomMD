import { createSqlClient } from "../src/lib/sql-client";
import {
  PRECONDITIONS_024,
  SCHEMA_CHECKS,
  evaluateChecks,
  evaluatePreconditions,
  formatReport,
} from "./schema-status-core";

/**
 * Prints which of the migrations 018 to 024 the database already has (#1095). Reads only: one read-only transaction,
 * `select` statements on the catalog, no data of the application tables. Safe for production.
 *
 * Exit code: 0 = the report was written; 1 = with `--erwarte-nachher` something is open or a precondition is missing;
 * 2 = the database could not be read.
 *
 *   DATABASE_URL=... bun run --cwd apps/app db:schema-status [--erwarte-nachher]
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required.");
  process.exit(2);
}
const expectApplied = process.argv.includes("--erwarte-nachher");
const sql = createSqlClient(databaseUrl);

try {
  const { checkRows, preconditionRows } = await sql.begin("read only", async (tx) => {
    const checkRows = new Map<string, Record<string, unknown> | undefined>();
    for (const check of SCHEMA_CHECKS) checkRows.set(check.id, (await tx.unsafe(check.sql))[0]);
    const preconditionRows: (Record<string, unknown> | undefined)[] = [];
    for (const precondition of PRECONDITIONS_024) preconditionRows.push((await tx.unsafe(precondition.sql))[0]);
    return { checkRows, preconditionRows };
  });
  const lines = evaluateChecks(checkRows);
  const preconditions = evaluatePreconditions(preconditionRows);
  console.log(formatReport(lines, preconditions));
  const open = lines.some((line) => line.status !== "nachher") || preconditions.some((precondition) => !precondition.ok);
  await sql.end({ timeout: 5 });
  process.exit(expectApplied && open ? 1 : 0);
} catch (error) {
  // Only the error class: the message of a driver error can carry parts of the connection string.
  console.error(`Schema status could not be read (${error instanceof Error ? error.name : "unknown"}).`);
  await sql.end({ timeout: 1 }).catch(() => undefined);
  process.exit(2);
}
