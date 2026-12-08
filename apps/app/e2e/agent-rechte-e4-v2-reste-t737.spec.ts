/**
 * Ticket #737 — E4 = V2 Reste: kein statt propose/read (Doku, agent-gate ohne Workspace, Standard in db.ts). Alle Fälle tragen @t737.
 *
 * Kriterien des Tickets:
 *  K1 Doku `agent-wissen.md` / `agent-wissen-en.md` (Website `/docs/agent-wissen`): `propose` steht nirgends mehr als Standard oder
 *     Rückfall ohne Eintrag; dort steht `kein`.
 *  K2 Die Rechte-Tabelle und die Rechte-Aufzählung der Doku nennen `kein`; `propose` bleibt als Recht beschrieben.
 *  K3 Ein Agent-Token ohne Workspace sieht eine Map nicht: `agentGate` liefert `kein`, jeder Aufrufer antwortet wie bei einer
 *     nicht existierenden Map (404, kein Lese-Inhalt).
 *
 * Keine Klickoberfläche, kein Server: K1 und K2 lesen die Markdown-Quellen der Doku (Muster `updated-at-folgebefunde-t528.spec.ts`),
 * K3 prüft den Gate und seine Aufrufer im Quelltext und führt den Gate in einem Bun-Skript aus. Die Spec läuft ohne `PLAYWRIGHT_BASE_URL`.
 *
 * Nicht geprüft: die gerenderte Doku-Seite (die Marketing-App liefert sie aus; hier gelten die Quellen), die HTTP-Antwort einer
 * laufenden App (ein Agent-Token ohne Workspace ist über die Routen nicht erreichbar; die Aufrufer-Fälle decken die Route-Tests ab)
 * und der Standard einer neuen Datenbank (`db.test.ts`, Integrationstest `agent-token-rights-db`).
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const REPO_ROOT = path.resolve(path.dirname(WIKI_CLI), "../../..");
const DOCS = path.join(REPO_ROOT, "apps/marketing/content/docs");
const APP_SRC = path.join(REPO_ROOT, "apps/app/src");
const flat = (text: string) => text.replace(/\s+/g, " ");
const read = (...parts: string[]) => readFileSync(path.join(...parts), "utf8");

test.describe("@t737 E4 = V2 Reste", () => {
  test("@t737 K1 Doku agent-wissen (de/en): ohne Eintrag gilt kein, propose steht nirgends als Standard oder Rückfall", () => {
    const de = flat(read(DOCS, "agent-wissen.md"));
    const en = flat(read(DOCS, "agent-wissen-en.md"));
    // Neu: Standard und Rückfall sind `kein`.
    expect(de).toContain("ohne Einstellung hat der Agent **keinen Zugriff** (`kein`)");
    expect(de).toContain("Ohne Eintrag hat der Agent keinen Zugriff (`kein`).");
    expect(de).toContain("(ohne Eintrag: `kein`)");
    expect(en).toContain("without a setting it has **no access** (`kein`)");
    expect(en).toContain("Without an entry the agent has no access (`kein`).");
    expect(en).toContain("(without an entry: `kein`)");
    // Alt: `propose` als Standard oder Rückfall.
    for (const old of ["ohne Einstellung darf der Agent nur **vorschlagen**", "Ohne Eintrag darf der Agent nur vorschlagen", "(ohne Eintrag: `propose`)"]) {
      expect(de).not.toContain(old);
    }
    for (const old of ["without a setting it may only **propose**", "Without an entry the agent may only propose", "(without an entry: `propose`)"]) {
      expect(en).not.toContain(old);
    }
    expect(de).not.toMatch(/[Oo]hne (Eintrag|Einstellung)(?:(?!kein|keinen Zugriff)[^.|])*(nur )?(\*\*)?(vorschlagen|`propose`)/);
    expect(en).not.toMatch(/[Ww]ithout an? (entry|setting)(?:(?!kein|no access)[^.|])*(only )?(\*\*)?(propose|`propose`)/);
  });

  test("@t737 K2 Rechte-Tabelle und Rechte-Aufzählung nennen kein; propose bleibt als Recht beschrieben", () => {
    const de = read(DOCS, "agent-wissen.md");
    const en = read(DOCS, "agent-wissen-en.md");
    expect(de).toMatch(/\| `kein` \| keinerlei Zugriff: die Map existiert für den Agenten nicht/);
    expect(en).toMatch(/\| `kein` \| no access at all: the map does not exist for the agent/);
    expect(flat(de)).toContain("`kein`, `read`, `propose` oder `write`");
    expect(flat(en)).toContain("`kein`, `read`, `propose` or `write`");
    expect(de).toContain("| `propose` | Änderungen landen als Vorschlag; erst du übernimmst sie |");
    expect(en).toContain("| `propose` | changes become proposals; you apply them |");
  });

  test("@t737 K3 agentGate ohne Workspace liefert kein; alle Aufrufer behandeln kein wie eine nicht existierende Map", () => {
    const script = `
      import { agentGate } from ${JSON.stringify(path.join(APP_SRC, "lib/agent-gate.ts"))};
      const agent = { authKind: "access-token", userId: "11111111-1111-4111-8111-111111111111", tokenId: "22222222-2222-4222-8222-222222222222", agentName: "Bot" };
      const gate = await agentGate(agent, undefined, "Learnings › dev-team – Idee.md");
      console.log(JSON.stringify(gate));
    `;
    const result = spawnSync("bun", ["-e", script], { encoding: "utf8", cwd: path.join(REPO_ROOT, "apps/app"), timeout: 60_000 });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim().split("\n").pop() ?? "null")).toMatchObject({ access: "kein", workspaceId: "", area: "Learnings/dev-team" });
    // Jeder Aufrufer des Gates prüft `kein` vor jeder anderen Entscheidung.
    const callers: Array<[string, RegExp]> = [
      ["app/api/mindmaps/[filename]/route.ts", /gate\?\.access === "kein"\) throw new Error\("Document not found\."\)/],
      ["lib/knowledge-nodes-api.ts", /gate\?\.access === "kein"\) throw new Error\("Document not found\."\)/],
      ["app/api/mindmaps/[filename]/share-links/route.ts", /gate\?\.access === "kein"\) throw new Error\("Document not found\."\)/],
      ["app/api/sync-ticket/route.ts", /gate\?\.access === "kein"\) return NextResponse\.json\(\{ error: "Document not found\." \}, \{ status: 404 \}\)/],
      ["app/api/mindmaps/route.ts", /gate\?\.access === "kein"\) return agentNoAccessResponse\(gate\)/],
    ];
    for (const [file, pattern] of callers) expect(read(APP_SRC, file), file).toMatch(pattern);
  });
});
