/**
 * Ticket #779 — `agent team init` legt `Team/<team>/index.md` mit der Prüferliste `reviewers` an. Alle Fälle tragen @t779.
 *
 * Fälle (Kriterien des Tickets):
 *  K1 `agent team init <vault> ops` legt `Team/ops/index.md` mit `reviewers: []` im Frontmatter an; die Ausgabe meldet sie als
 *     `angelegt`.
 *  K2 Mit `--reviewer ops-reviewer --reviewer max` steht `reviewers: [ops-reviewer, max]` in der Datei.
 *  K3 Ein zweiter Lauf (mit und ohne `--reviewer`) ändert eine vorhandene `index.md` byteweise nicht und meldet sie als
 *     `übersprungen`; auch eine von Hand geschriebene `index.md` bleibt, wie sie ist.
 *  K4 Ein per `--reviewer` eingetragener Prüfer gibt ein Learning des Bereichs frei (`agent freigabe freigeben`); ein nicht
 *     genannter Agent wird mit `kein_pruefer` abgelehnt, der Autor mit `selbstfreigabe`.
 *  K5 Der Leitfaden „Team umziehen“ nennt in Deutsch und Englisch `--reviewer` bei `agent team init` (Quellstand).
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über die Agenten-CLI gegen einen Temp-Vault (Muster
 * `team-umziehen-t601.spec.ts`); jeder Fall legt seine Daten selbst an und räumt sie weg. Die Schlüssel der Agenten kommen wie
 * im Betrieb aus `BLOOMMD_AGENT_KEY`. Lauf: `--grep @t779`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const REPO_ROOT = path.resolve(path.dirname(WIKI_CLI), "../../..");
const INDEX = "Team/ops/index.md";

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(args: string[], key?: string): Run {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  delete env.BLOOMMD_TOKEN;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const ok = (run: Run): Run => {
  expect(run.code, run.stdout + run.stderr).toBe(0);
  return run;
};

const read = (v: string, rel: string) => readFileSync(path.join(v, rel), "utf8");

interface InitResult {
  ok: boolean;
  reviewers: string[];
  maps: Array<{ path: string; status: string }>;
  angelegt: string[];
  uebersprungen: string[];
}
const init = (run: Run) => JSON.parse(ok(run).stdout) as InitResult;
const statusOfIndex = (result: InitResult) => result.maps.find((map) => map.path === INDEX)?.status;

/** Temp-Vault mit Vollrecht für den Eigentümer; räumt nach dem Fall auf. */
function withVault(body: (v: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t779-"));
  try {
    const v = path.join(dir, "vault");
    mkdirSync(v, { recursive: true });
    ok(cli(["agent", "setup", v, "--access", "write"]));
    body(v);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Legt einen Agenten mit Schreibrecht im Bereich `Team` an und gibt seinen Schlüssel zurück. */
function agent(v: string, name: string): string {
  return (JSON.parse(ok(cli(["agent", "setup", v, "--agent", name, "--access", "kein", "--area", "Team=write"])).stdout) as { schluessel: string }).schluessel;
}

/** Ein MCP-Aufruf `tools/call` an `agent mcp --vault <v>` mit dem Schlüssel des Agenten. */
function mcp(v: string, key: string, name: string, args: Record<string, unknown>): { isError: boolean; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  delete env.BLOOMMD_TOKEN;
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t779", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "egal"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

test.describe("team init legt index.md mit Prüferliste an", () => {
  test("@t779 K1 ohne --reviewer: index.md mit reviewers: [], als angelegt gemeldet", () => {
    withVault((v) => {
      const result = init(cli(["agent", "team", "init", v, "ops"]));
      expect(result.reviewers).toEqual([]);
      expect(result.angelegt).toContain(INDEX);
      expect(statusOfIndex(result)).toBe("angelegt");
      expect(read(v, INDEX)).toMatch(/^reviewers: \[\]$/m);
    });
  });

  test("@t779 K2 --reviewer, mehrfach: reviewers: [ops-reviewer, max]", () => {
    withVault((v) => {
      const result = init(cli(["agent", "team", "init", v, "ops", "--reviewer", "ops-reviewer", "--reviewer", "max"]));
      expect(result.reviewers).toEqual(["ops-reviewer", "max"]);
      const markdown = read(v, INDEX);
      expect(markdown).toMatch(/^reviewers: \[ops-reviewer, max\]$/m);
      expect(markdown).toContain("ops-reviewer");
      expect(markdown).toContain("max");
    });
  });

  test("@t779 K3 zweiter Lauf ändert die vorhandene index.md nicht und meldet übersprungen; auch eine handgeschriebene bleibt", () => {
    withVault((v) => {
      ok(cli(["agent", "team", "init", v, "ops", "--reviewer", "ops-reviewer"]));
      const before = read(v, INDEX);
      for (const extra of [[], ["--reviewer", "max"]]) {
        const again = init(cli(["agent", "team", "init", v, "ops", ...extra]));
        expect(statusOfIndex(again)).toBe("übersprungen");
        expect(again.uebersprungen).toContain(INDEX);
        expect(again.angelegt).toEqual([]);
        expect(read(v, INDEX)).toBe(before);
      }
    });
    withVault((v) => {
      const handwritten = "---\ntitle: Index\nreviewers: [alt]\n---\n# Index\n\nEigener Text.\n";
      mkdirSync(path.join(v, "Team/ops"), { recursive: true });
      writeFileSync(path.join(v, INDEX), handwritten, "utf8");
      const result = init(cli(["agent", "team", "init", v, "ops", "--reviewer", "neu"]));
      expect(statusOfIndex(result)).toBe("übersprungen");
      expect(read(v, INDEX)).toBe(handwritten);
    });
  });

  test("@t779 K4 eingetragener Prüfer gibt frei, nicht genannter Agent: kein_pruefer, Autor: selbstfreigabe", () => {
    withVault((v) => {
      ok(cli(["agent", "team", "init", v, "ops", "--reviewer", "ops-reviewer", "--reviewer", "max"]));
      const author = agent(v, "autor");
      const reviewer = agent(v, "ops-reviewer");
      const fremd = agent(v, "fremd");
      const file = "Team/ops/Backup zuerst.md";
      const created = mcp(v, author, "bloommd_create_map", { area: "Team/ops", title: "Backup zuerst", template: "learning", source: "Ticket 779", nodes: [{ title: "Regel", content: "Vor jedem Eingriff sichern." }] });
      expect(created.isError, created.text).toBe(false);
      ok(cli(["agent", "freigabe", "beantragen", v, file], author));

      const own = cli(["agent", "freigabe", "freigeben", v, file], author);
      expect(JSON.parse(own.stdout)).toMatchObject({ ok: false, code: "selbstfreigabe" });
      const refused = cli(["agent", "freigabe", "freigeben", v, file], fremd);
      expect(refused.code).toBe(1);
      expect(JSON.parse(refused.stdout)).toMatchObject({ ok: false, code: "kein_pruefer" });
      expect(read(v, file)).toMatch(/^freigabe: "?zur-freigabe"?$/m);

      const granted = JSON.parse(ok(cli(["agent", "freigabe", "freigeben", v, file], reviewer)).stdout) as { ok: boolean; freigegeben_von: string };
      expect(granted).toMatchObject({ ok: true, freigegeben_von: "ops-reviewer" });
      expect(read(v, file)).toMatch(/^freigabe: "?freigegeben"?$/m);
    });
  });

  test("@t779 K5 Leitfaden „Team umziehen“ nennt --reviewer bei agent team init in Deutsch und Englisch", () => {
    for (const file of ["apps/marketing/content/docs/team-umziehen.md", "apps/marketing/content/docs/team-umziehen-en.md"]) {
      const markdown = readFileSync(path.join(REPO_ROOT, file), "utf8");
      expect(markdown, file).toMatch(/agent team init[^\n]*--reviewer/);
    }
  });
});
