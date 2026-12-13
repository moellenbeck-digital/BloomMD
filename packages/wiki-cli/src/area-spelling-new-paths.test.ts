/**
 * Rule "Finanzen › Spesen" (stored with `›`) and the later ways into a map: the change query
 * (`bloommd_changed_maps`), the task list with resolved relations (`bloommd_tasks`) and relations
 * into other maps (`<path>#<nodeId>`). They ask the same rights as every read: `›` and `/` are one sub-area.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentVaultService } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { AGENT_KEY_ENV, setAgentRights } from "./vault-agents";

const SECRET_TITLE = "Quarkstrudel";
const HIDDEN = "Finanzen/Spesen/Beleg.md";
const OPEN = "Finanzen/Plan.md";

const meta = (json: string) => `<!-- bloommd:meta=${json} -->`;
const hiddenMap = `# Beleg <!-- bloommd:id=root -->\n\n## ${SECRET_TITLE} <!-- bloommd:id=n1 --> ${meta('{"kind":"task","status":"in_progress"}')}\n`;

async function vault(areas: Record<string, string>, planNodeRelation?: string) {
  const root = await mkdtemp(join(tmpdir(), "bloommd-area-new-paths-"));
  await mkdir(join(root, "Finanzen", "Spesen"), { recursive: true });
  await writeFile(join(root, HIDDEN), hiddenMap, "utf8");
  await writeFile(join(root, OPEN), `# Plan <!-- bloommd:id=root -->\n\n## Aufgabe <!-- bloommd:id=a1 --> ${meta(JSON.stringify({ kind: "task", status: "open", ...(planNodeRelation ? { relations: [{ target: planNodeRelation }] } : {}) }))}\n`, "utf8");
  const key = (await setAgentRights(join(root, ".bloommd"), "B", { access: "write", areas: {} as never })).key!;
  // The rules are on disk exactly as an older version stored them.
  const file = join(root, ".bloommd", "agents.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  data.agents[0].areas = areas;
  await writeFile(file, JSON.stringify(data), "utf8");
  const service = await agentVaultService(root, "B", key);
  const call = knowledgeServerOptions({ vault: service }, "test").call;
  return { root, service, call };
}

const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

const AREAS = [
  ["written with ›", { Finanzen: "write", "Finanzen › Spesen": "kein" }],
  ["written with /", { Finanzen: "write", "Finanzen/Spesen": "kein" }],
] as const;

for (const [spelling, areas] of AREAS) {
  describe(`kein for the sub-area, ${spelling}`, () => {
    test("bloommd_changed_maps does not list the map", async () => {
      const { call } = await vault(areas);
      const answer = JSON.stringify(await call("bloommd_changed_maps", { since: "2000-01-01" }));
      expect(answer).toContain("Finanzen/Plan.md");
      expect(answer).not.toContain("Beleg");
    });

    test("bloommd_changes drops what the agent wrote there before the rule", async () => {
      const { root, service, call } = await vault({ Finanzen: "write" });
      await call("bloommd_update_map", { path: HIDDEN, nodes: [{ title: "Notiz" }] });
      expect(JSON.stringify(await call("bloommd_changes", {}))).toContain("Beleg");
      const file = join(root, ".bloommd", "agents.json");
      const data = JSON.parse(await readFile(file, "utf8"));
      data.agents[0].areas = areas;
      await writeFile(file, JSON.stringify(data), "utf8");
      expect(JSON.stringify(await call("bloommd_changes", {}))).not.toContain("Beleg");
      expect(JSON.stringify(await service.changes(20))).not.toContain("Beleg");
    });

    test("a relation into the map is refused like one into a map that does not exist", async () => {
      const { root, call } = await vault(areas);
      const hidden = await call("bloommd_update_node", { path: OPEN, nodeId: "a1", relations: [{ target: `${HIDDEN}#n1` }] }).then(() => "written", (error: Error) => error.message);
      const missing = await call("bloommd_update_node", { path: OPEN, nodeId: "a1", relations: [{ target: "Finanzen/Spesen/Nichts.md#n1" }] }).then(() => "written", (error: Error) => error.message);
      expect(hidden).toContain("does not exist");
      expect(hidden.split(HIDDEN).join("X")).toBe(missing.split("Finanzen/Spesen/Nichts.md").join("X"));
      expect(await readFile(join(root, OPEN), "utf8")).not.toContain("Beleg");
    });

    test("an existing relation into the map stays unresolved in bloommd_get_node and bloommd_tasks", async () => {
      const { call } = await vault(areas, `${HIDDEN}#n1`);
      const node = JSON.stringify(await call("bloommd_get_node", { path: OPEN, nodeId: "a1" }));
      const tasks = JSON.stringify(await call("bloommd_tasks", {}));
      for (const answer of [node, tasks]) {
        expect(answer).toContain("unavailable");
        expect(answer).not.toContain(SECRET_TITLE);
        expect(answer).not.toContain("in_progress");
      }
    });
  });
}

describe("read for the sub-area", () => {
  test("a relation into a readable map is resolved, with the status of a task", async () => {
    const { call } = await vault({ Finanzen: "write", "Finanzen › Spesen": "read" }, `${HIDDEN}#n1`);
    const tasks = JSON.stringify(await call("bloommd_tasks", {}));
    expect(tasks).toContain(SECRET_TITLE);
    expect(tasks).toContain("in_progress");
  });
});
