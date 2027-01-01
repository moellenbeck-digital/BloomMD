/**
 * The read-only schema status (#1095): the evaluation of the rows and the report, without a database.
 * The queries themselves run against Postgres in `schema-status-db.integration.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  PRECONDITIONS_024,
  SCHEMA_CHECKS,
  evaluateChecks,
  evaluatePreconditions,
  formatReport,
} from "../../apps/app/scripts/schema-status-core";

const applied = new Map<string, Record<string, unknown> | undefined>([
  ["018", { ok: true, n: 2 }],
  ["019", { ok: true }],
  ["020", { ok: true }],
  ["021", { ok: true, n: 2 }],
  ["022", { value: "'kein'::text" }],
  ["023", { n: 2 }],
  ["024", { ok: true, n: 8 }],
]);

describe("schema status evaluation", () => {
  test("every migration of the rollout plan has one check, in order", () => {
    expect(SCHEMA_CHECKS.map((check) => check.id)).toEqual(["018", "019", "020", "021", "022", "023", "024"]);
  });

  test("all rows as after the migration: everything is nachher", () => {
    expect(evaluateChecks(applied).map((line) => line.status)).toEqual(Array(7).fill("nachher"));
  });

  test("rows as before the migration (table of the rollout plan): everything is vorher", () => {
    const before = new Map<string, Record<string, unknown> | undefined>([
      ["018", { ok: false, n: 2 }],
      ["019", { ok: false }],
      ["020", { ok: false }],
      ["021", { ok: false, n: 0 }],
      ["022", { value: "'propose'::text" }],
      ["023", { n: 0 }],
      ["024", { ok: false, n: 0 }],
    ]);
    expect(evaluateChecks(before).map((line) => line.status)).toEqual(Array(7).fill("vorher"));
  });

  test("the string form of booleans counts like the boolean", () => {
    const rows = new Map(applied);
    rows.set("019", { ok: "t" });
    rows.set("024", { ok: "f", n: "8" });
    const lines = evaluateChecks(rows);
    expect(lines.find((line) => line.id === "019")!.status).toBe("nachher");
    expect(lines.find((line) => line.id === "024")!.status).toBe("vorher");
  });

  test("a missing row is unklar, never nachher (022: the column does not exist)", () => {
    const rows = new Map(applied);
    rows.set("022", undefined);
    expect(evaluateChecks(rows).find((line) => line.id === "022")!.status).toBe("unklar");
  });

  test("a table with the wrong number of columns is not 024", () => {
    const rows = new Map(applied);
    rows.set("024", { ok: true, n: 7 });
    expect(evaluateChecks(rows).find((line) => line.id === "024")!.status).toBe("vorher");
  });

  test("preconditions: a missing row or a false value fails, with a hint", () => {
    const lines = evaluatePreconditions([{ ok: true }, undefined]);
    expect(lines.map((line) => line.ok)).toEqual([true, false]);
    expect(lines).toHaveLength(PRECONDITIONS_024.length);
    expect(lines[1]!.hint.length).toBeGreaterThan(0);
  });

  test("the report names what is open and carries no row data", () => {
    const rows = new Map(applied);
    rows.set("024", { ok: false, n: 0 });
    const report = formatReport(evaluateChecks(rows), evaluatePreconditions([{ ok: true }, { ok: false }]));
    expect(report).toContain("024  vorher");
    expect(report).toContain("ERGEBNIS: offen oder unklar: 024.");
    expect(report).toContain("FEHLT");
    expect(formatReport(evaluateChecks(applied), evaluatePreconditions([{ ok: true }, { ok: true }]))).toContain(
      "ERGEBNIS: 018 bis 024 sind angewendet.",
    );
  });

  test("the queries only read", () => {
    for (const statement of [...SCHEMA_CHECKS.map((check) => check.sql), ...PRECONDITIONS_024.map((precondition) => precondition.sql)]) {
      expect(statement.trimStart().toLowerCase().startsWith("select")).toBe(true);
      expect(statement.toLowerCase()).not.toMatch(/\b(insert|update|delete|drop|alter|create|truncate)\b/);
    }
  });
});
