/**
 * Ticket #636 (W9-8) — Freigabestatus für Wissens-Maps im Vault: Gate start liefert nur freigegebene Maps, Gate finish stellt neue
 * Learnings auf `zur-freigabe`, nur Prüfer der `reviewers`-Liste geben frei (nie der Autor), eine Textänderung nimmt die Freigabe zurück.
 * Alle Fälle tragen @t636. Die Oberfläche (Liste „wartet auf Freigabe“) prüft `freigabe-app-t636.spec.ts`.
 *
 * Kriterien des Tickets (Vault, CLI und MCP):
 *  K1 Bestandsmap ohne `freigabe` mit `status: bestätigt` und gültigem `verified` (Hash passt) erscheint in `gate start`; mit geändertem Text
 *     oder ohne `bestätigt` nicht.
 *  K2 `freigabe: entwurf`, `zur-freigabe` und `abgelehnt` erscheinen nicht in `gate start`.
 *  K3 Nach `gate finish` trägt ein neues Learning `freigabe: zur-freigabe` und steht in der Liste seines Bereichs.
 *  K4 Ein Agent auf der `reviewers`-Liste gibt die Map eines anderen Autors frei: `freigegeben` mit `freigegeben_von`/`freigegeben_am`, danach in `gate start`.
 *  K5 Der Autor will seine eigene Map freigeben: `selbstfreigabe`, die Map bleibt unverändert.
 *  K6 Ein Agent außerhalb der Liste: `kein_pruefer`; ohne Liste jeder Agent: `nur_menschen`.
 *  K7 Eine Liste im `index.md` des Oberbereichs gilt im Unterbereich.
 *  K9 Ablehnen setzt `abgelehnt`.
 *  K10 Eine Textänderung setzt `freigegeben` auf `zur-freigabe` zurück (und raus aus `gate start`); eine reine Frontmatter-Änderung nicht.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const FUTURE = "2099-01-01";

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

/** Ein MCP-Aufruf an `agent mcp --vault <v>` mit dem Schlüssel des Agenten. */
function mcp(v: string, key: string, name: string, args: Record<string, unknown>): { isError: boolean; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t636", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "egal"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

/** Eine bestehende Map (vor #636) mit an den Text gebundener Bestätigung. */
function existing(title: string, fields: { status?: string; freigabe?: string; changeText?: boolean } = {}): string {
  const body = [`# ${title} <!-- bloommd:id=root01 -->`, "", `## Regel <!-- bloommd:id=n01 -->`, "", `Text ${title}`, ""].join("\n");
  const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;
  const lines = ["---", `title: ${title}`, `status: ${fields.status ?? "bestätigt"}`, "owner: team", `review_by: ${FUTURE}`, "source: Test"];
  if (fields.freigabe) lines.push(`freigabe: ${fields.freigabe}`);
  lines.push("verified:", "  - by: Max", "    at: \"2026-12-01\"", `    content_hash: ${JSON.stringify(hash)}`, "---", fields.changeText ? body.replace(`Text ${title}`, "Anderer Text") : body);
  return lines.join("\n");
}

const index = (reviewers: string[] | null) => ["---", "title: Index", ...(reviewers ? [`reviewers: [${reviewers.join(", ")}]`] : []), "---", "# Index", ""].join("\n");

function vault(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t636-"));
  const v = path.join(dir, "vault");
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(v, file)), { recursive: true });
    writeFileSync(path.join(v, file), content);
  }
  return { dir, v };
}

/** Legt einen Agenten an und gibt seinen Schlüssel zurück. */
function agent(v: string, name: string, access = "write"): string {
  const created = JSON.parse(ok(cli(["agent", "setup", v, "--agent", name, "--access", "kein", "--area", `Learnings=${access}`])).stdout) as { schluessel: string };
  return created.schluessel;
}

const start = (v: string, key: string, area = "Learnings/dev-team") => (JSON.parse(ok(cli(["agent", "gate", "start", v, "--task", "T1", "--area", area, "--limit", "50"], key)).stdout) as { maps: Array<{ path: string }> }).maps.map((map) => map.path);
const release = (v: string, key: string, action: string, file: string) => cli(["agent", "freigabe", action, v, file], key);
const frontmatter = (v: string, file: string): string => readFileSync(path.join(v, file), "utf8").split("---")[1] ?? "";

/** Der Agent legt ein Learning an (MCP `bloommd_create_map`): Autor der Map ist er. */
function create(v: string, key: string, area: string, title: string, text: string): void {
  const created = mcp(v, key, "bloommd_create_map", { area, title, template: "learning", owner: "coder", review_by: FUTURE, source: "Ticket 636", nodes: [{ title: "Regel", content: text }] });
  expect(created.isError, created.text).toBe(false);
}

/** Vault mit Prüfer `reviewer` im `index.md` von Learnings/dev-team; `coder` legt `Neu` an und beantragt die Freigabe. */
function authored() {
  const { dir, v } = vault({ "Learnings/dev-team/index.md": index(["reviewer"]), "Learnings/andere/index.md": index(null) });
  const coder = agent(v, "coder");
  const reviewer = agent(v, "reviewer");
  const fremd = agent(v, "fremd");
  create(v, coder, "Learnings/dev-team", "Neu", "Text");
  return { dir, v, coder, reviewer, fremd, file: "Learnings/dev-team/Neu.md" };
}

test.describe("Freigabestatus im Vault", () => {
  test("@t636 K1/K2 Bestandsmaps: nur bestätigt mit gültigem verified zählt; entwurf, zur-freigabe und abgelehnt nicht", () => {
    const { dir, v } = vault({
      "Learnings/dev-team/Gueltig.md": existing("Gueltig"),
      "Learnings/dev-team/Text geaendert.md": existing("Text geaendert", { changeText: true }),
      "Learnings/dev-team/Nicht bestaetigt.md": existing("Nicht bestaetigt", { status: "neu" }),
      "Learnings/dev-team/Frei.md": existing("Frei", { freigabe: "freigegeben" }),
      "Learnings/dev-team/Entwurf.md": existing("Entwurf", { freigabe: "entwurf" }),
      "Learnings/dev-team/Wartet.md": existing("Wartet", { freigabe: "zur-freigabe" }),
      "Learnings/dev-team/Abgelehnt.md": existing("Abgelehnt", { freigabe: "abgelehnt" }),
    });
    try {
      const key = agent(v, "coder", "read");
      expect(start(v, key).sort()).toEqual(["Learnings/dev-team/Frei.md", "Learnings/dev-team/Gueltig.md"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t636 K3 gate finish stellt ein neues Learning auf zur-freigabe; es steht in der Liste seines Bereichs", () => {
    const { dir, v, coder } = authored();
    try {
      ok(cli(["agent", "gate", "start", v, "--task", "T1", "--area", "Learnings/dev-team"], coder));
      create(v, coder, "Learnings/dev-team", "Zwei", "Mehr");
      const finish = JSON.parse(ok(cli(["agent", "gate", "finish", v, "--task", "T1"], coder)).stdout) as { ok: boolean; zur_freigabe: string[] };
      expect(finish).toMatchObject({ ok: true, zur_freigabe: ["Learnings/dev-team/Zwei.md"] });
      expect(frontmatter(v, "Learnings/dev-team/Zwei.md")).toContain("freigabe: \"zur-freigabe\"");
      const queue = JSON.parse(ok(cli(["agent", "freigabe", "liste", v, "--area", "Learnings/dev-team"], coder)).stdout) as { maps: Array<{ path: string }> };
      expect(queue.maps.map((map) => map.path)).toContain("Learnings/dev-team/Zwei.md");
      expect(start(v, coder)).not.toContain("Learnings/dev-team/Zwei.md");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t636 K4 ein Prüfer gibt die Map eines anderen Autors frei; danach steht sie in gate start (CLI und MCP)", () => {
    const { dir, v, coder, reviewer, file } = authored();
    try {
      ok(cli(["agent", "freigabe", "beantragen", v, file], coder));
      expect(start(v, coder)).not.toContain(file);
      const run = JSON.parse(ok(release(v, reviewer, "freigeben", file)).stdout) as { ok: boolean; freigabe: string; freigegeben_von: string; freigegeben_am: string };
      expect(run).toMatchObject({ ok: true, freigabe: "freigegeben", freigegeben_von: "reviewer" });
      expect(run.freigegeben_am).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const written = frontmatter(v, file);
      expect(written).toContain("freigabe: \"freigegeben\"");
      expect(written).toContain("freigegeben_von: \"reviewer\"");
      expect(written).toMatch(/freigegeben_am: "\d{4}-\d{2}-\d{2}"/);
      expect(start(v, coder)).toContain(file);
      const viaMcp = mcp(v, reviewer, "bloommd_release_list", { area: "Learnings/dev-team" });
      expect(viaMcp.isError, viaMcp.text).toBe(false);
      expect((JSON.parse(viaMcp.text) as { maps: unknown[] }).maps).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t636 K5 der Autor gibt seine eigene Map nicht frei, auch wenn er auf der Liste steht; die Map bleibt unverändert", () => {
    const { dir, v, coder, file } = authored();
    try {
      writeFileSync(path.join(v, "Learnings/dev-team/index.md"), index(["reviewer", "coder"]));
      const before = readFileSync(path.join(v, file), "utf8");
      const run = release(v, coder, "freigeben", file);
      expect(run.code).toBe(1);
      expect(JSON.parse(run.stdout)).toMatchObject({ ok: false, code: "selbstfreigabe" });
      expect(readFileSync(path.join(v, file), "utf8")).toBe(before);
      const viaMcp = mcp(v, coder, "bloommd_release_grant", { path: file });
      expect(JSON.parse(viaMcp.text)).toMatchObject({ ok: false, code: "selbstfreigabe" });
      expect(readFileSync(path.join(v, file), "utf8")).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t636 K6 ein Agent außerhalb der Liste: kein_pruefer; ohne Liste jeder Agent: nur_menschen", () => {
    const { dir, v, coder, reviewer, fremd, file } = authored();
    try {
      const before = readFileSync(path.join(v, file), "utf8");
      const refused = release(v, fremd, "freigeben", file);
      expect(refused.code).toBe(1);
      expect(JSON.parse(refused.stdout)).toMatchObject({ ok: false, code: "kein_pruefer" });
      expect(readFileSync(path.join(v, file), "utf8")).toBe(before);
      create(v, coder, "Learnings/andere", "Eins", "Text");
      const noList = release(v, reviewer, "freigeben", "Learnings/andere/Eins.md");
      expect(noList.code).toBe(1);
      expect(JSON.parse(noList.stdout)).toMatchObject({ ok: false, code: "nur_menschen" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t636 K7 eine Liste im index.md des Oberbereichs gilt im Unterbereich", () => {
    const { dir, v } = vault({ "Learnings/index.md": index(["oben"]), "Learnings/dev-team/unter/Tief.md": existing("Tief", { freigabe: "zur-freigabe" }) });
    try {
      const oben = agent(v, "oben");
      const anna = agent(v, "anna");
      expect(JSON.parse(release(v, anna, "freigeben", "Learnings/dev-team/unter/Tief.md").stdout)).toMatchObject({ ok: false, code: "kein_pruefer" });
      expect(JSON.parse(ok(release(v, oben, "freigeben", "Learnings/dev-team/unter/Tief.md")).stdout)).toMatchObject({ ok: true, freigabe: "freigegeben" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t636 K9 ablehnen setzt abgelehnt; die Map bleibt aus gate start", () => {
    const { dir, v, coder, reviewer, file } = authored();
    try {
      expect(JSON.parse(ok(release(v, reviewer, "ablehnen", file)).stdout)).toMatchObject({ ok: true, freigabe: "abgelehnt" });
      expect(frontmatter(v, file)).toContain("freigabe: \"abgelehnt\"");
      expect(start(v, coder)).not.toContain(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t636 K10 eine Textänderung setzt freigegeben auf zur-freigabe zurück; eine reine Frontmatter-Änderung nicht", () => {
    const { dir, v, coder, reviewer, file } = authored();
    try {
      ok(release(v, reviewer, "freigeben", file));
      expect(mcp(v, coder, "bloommd_update_map", { path: file, scope: "dev-team" }).isError).toBe(false);
      expect(frontmatter(v, file)).toContain("freigabe: \"freigegeben\"");
      expect(start(v, coder)).toContain(file);
      expect(mcp(v, coder, "bloommd_update_map", { path: file, nodes: [{ title: "Neue Regel", content: "Anderer Inhalt" }] }).isError).toBe(false);
      const written = frontmatter(v, file);
      expect(written).toContain("freigabe: \"zur-freigabe\"");
      expect(written).not.toContain("freigegeben_von");
      expect(written).not.toContain("freigegeben_am");
      expect(start(v, coder)).not.toContain(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
