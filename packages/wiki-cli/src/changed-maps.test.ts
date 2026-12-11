import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { knowledgeServerOptions, LOOP_TOOLS } from "./knowledge-mcp";
import { VaultKnowledgeStore } from "./knowledge-store";
import { GuardedVaultStore, type VaultIdentity } from "./vault-agents";

let root: string;
let service: KnowledgeService;

/** File times are coarser than the clock: keep a gap on both sides of a measured moment. */
async function moment(): Promise<string> {
  await Bun.sleep(30);
  const now = new Date().toISOString();
  await Bun.sleep(30);
  return now;
}

const person = async (path: string, text: string) => {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), text, "utf8");
};
const personEdits = async (path: string) => appendFile(join(root, path), "\n## Von Hand\n", "utf8");
const agentAdds = (path: string, title: string) => service.updateMap({ path, nodes: [{ title }] });
const origins = async (since: string) => Object.fromEntries((await service.changedMaps({ since })).maps.map((map) => [map.path, map.origin]));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-changed-"));
  await mkdir(join(root, ".bloommd"));
  await writeFile(join(root, ".bloommd/agent.json"), JSON.stringify({ access: "write", areas: {} }), "utf8");
  service = new KnowledgeService(new VaultKnowledgeStore(root), "Testagent");
  for (const name of ["Mensch", "Agent", "Beide", "Ruhig"]) await person(`Projekte/${name}.md`, `# ${name}\n`);
  await agentAdds("Projekte/Ruhig.md", "Start");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("changed maps", () => {
  test("finds changes of people and agents and tells them apart", async () => {
    const since = await moment();
    await personEdits("Projekte/Mensch.md");
    await agentAdds("Projekte/Agent.md", "Vom Agenten");
    await agentAdds("Projekte/Beide.md", "Vom Agenten");
    await personEdits("Projekte/Beide.md");
    await service.createMap({ area: "Projekte", title: "Neu" });

    const answer = await service.changedMaps({ since });
    expect(Object.fromEntries(answer.maps.map((map) => [map.path, map.origin]))).toEqual({
      "Projekte/Mensch.md": "external",
      "Projekte/Agent.md": "agent",
      "Projekte/Beide.md": "mixed",
      "Projekte/Neu.md": "agent",
    });
    // Equal change times are ordered by path, so look the map up instead of relying on its position.
    const human = answer.maps.find((map) => map.path === "Projekte/Mensch.md");
    expect(human).toMatchObject({ title: "Mensch", area: "Projekte" });
    expect(human!.version).toBe((await service.getMap("Projekte/Mensch.md")).version);
    expect(Date.parse(human!.changedAt)).toBeGreaterThanOrEqual(Date.parse(since));
    expect(Date.parse(answer.nextSince!)).toBeLessThanOrEqual(Date.now() - 2_000);
  });

  test("a person's edit before an agent write counts only when it falls into the window", async () => {
    await personEdits("Projekte/Agent.md");
    const later = await moment();
    await agentAdds("Projekte/Agent.md", "Danach");
    expect((await origins(later))["Projekte/Agent.md"]).toBe("agent");

    const since = await moment();
    await personEdits("Projekte/Mensch.md");
    await agentAdds("Projekte/Mensch.md", "Danach");
    expect((await origins(since))["Projekte/Mensch.md"]).toBe("mixed");
  });

  test("an edit between two agent writes is mixed", async () => {
    const since = await moment();
    await agentAdds("Projekte/Agent.md", "Eins");
    await personEdits("Projekte/Agent.md");
    await agentAdds("Projekte/Agent.md", "Zwei");
    expect((await origins(since))["Projekte/Agent.md"]).toBe("mixed");
  });

  test("an agent's undo stays agent, the owner's undo does not, a renamed agent map is unknown", async () => {
    const since = await moment();
    const first = await agentAdds("Projekte/Agent.md", "Eins");
    await service.undo(first.changeId!);
    expect((await origins(since))["Projekte/Agent.md"]).toBe("agent");

    const second = await agentAdds("Projekte/Beide.md", "Eins");
    await service.undo(second.changeId!, { asOwner: true });
    expect((await origins(since))["Projekte/Beide.md"]).toBe("mixed");

    await rename(join(root, "Projekte/Ruhig.md"), join(root, "Projekte/Umbenannt.md"));
    expect((await origins(since))["Projekte/Umbenannt.md"]).toBe("unknown");
  });

  test("equal text proves nothing: a person's copy or restore of agent text is not agent", async () => {
    await agentAdds("Projekte/Agent.md", "Eins");
    const agentText = await readFile(join(root, "Projekte/Agent.md"), "utf8");
    const since = await moment();
    await person("Projekte/Kopie.md", agentText);
    await personEdits("Projekte/Agent.md");
    await writeFile(join(root, "Projekte/Agent.md"), agentText, "utf8");
    expect(await origins(since)).toMatchObject({ "Projekte/Kopie.md": "unknown", "Projekte/Agent.md": "unknown" });

    // The same restore after an agent write inside the window.
    const again = await moment();
    await agentAdds("Projekte/Beide.md", "Eins");
    const written = await readFile(join(root, "Projekte/Beide.md"), "utf8");
    // Immediately: there is no grace period. A few milliseconds pass so the file time can differ at all.
    await Bun.sleep(20);
    await personEdits("Projekte/Beide.md");
    await writeFile(join(root, "Projekte/Beide.md"), written, "utf8");
    expect((await origins(again))["Projekte/Beide.md"]).toBe("unknown");
  });

  test("without a log, with a broken log or an entry without versions nothing is guessed", async () => {
    const since = await moment();
    await agentAdds("Projekte/Agent.md", "Eins");
    await service.createMap({ area: "Projekte", title: "Neu" });
    await personEdits("Projekte/Mensch.md");
    const log = join(root, ".bloommd/agent-log.jsonl");

    // Old entries carry no versions and no file time: nothing proves the file is still the agent's.
    const stripped = (await readFile(log, "utf8")).trim().split("\n").map((line) => {
      const { version: _version, beforeVersion: _before, beforeChangedAt: _at, fileChangedAt: _file, ...entry } = JSON.parse(line) as Record<string, unknown>;
      return JSON.stringify(entry);
    }).join("\n");
    await writeFile(log, `${stripped}\n`, "utf8");
    expect((await origins(since))["Projekte/Agent.md"]).toBe("unknown");
    expect((await origins(since))["Projekte/Neu.md"]).toBe("unknown");
    await rm(join(root, ".bloommd/history"), { recursive: true, force: true });
    expect((await origins(since))["Projekte/Agent.md"]).toBe("unknown");

    await appendFile(log, "{kaputt\n", "utf8");
    expect((await origins(since))["Projekte/Mensch.md"]).toBe("unknown");
    await rm(log);
    expect((await origins(since))["Projekte/Mensch.md"]).toBe("unknown");
  });

  test("pages with a cursor and keeps the window", async () => {
    const since = await moment();
    for (const name of ["Mensch", "Agent", "Beide"]) await personEdits(`Projekte/${name}.md`);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.changedMaps({ since, limit: 1, cursor });
      seen.push(...page.maps.map((map) => map.path));
      cursor = page.cursor;
      expect(page.nextSince === undefined).toBe(cursor !== undefined);
    } while (cursor);
    expect(seen.sort()).toEqual(["Projekte/Agent.md", "Projekte/Beide.md", "Projekte/Mensch.md"]);
    await expect(service.changedMaps({ since, cursor: "quatsch" })).rejects.toThrow(/cursor/);
    await expect(service.changedMaps({ since: "gestern" })).rejects.toThrow(/since must be/);
  });

  test("shows nothing of a locked area, also through the tool", async () => {
    const since = await moment();
    await person("Privat/Geheim.md", "# Geheim\n");
    await personEdits("Projekte/Mensch.md");
    const identity = async (): Promise<VaultIdentity> => ({ agent: "Leser", kind: "agent", rights: { access: "read", areas: { Privat: "kein" } } }) as VaultIdentity;
    const guarded = new KnowledgeService(new GuardedVaultStore(new VaultKnowledgeStore(root), identity, { record: async () => {} } as never), "Leser", { identity });
    const options = knowledgeServerOptions({ vault: guarded }, "vault");
    expect(options.tools.find((tool) => tool.name === "bloommd_changed_maps")?.annotations?.readOnlyHint).toBe(true);
    expect(LOOP_TOOLS.has("bloommd_changed_maps")).toBe(true);
    const answer = await options.call("bloommd_changed_maps", { since });
    expect(JSON.stringify(answer)).toContain("Projekte/Mensch.md");
    expect(JSON.stringify(answer)).not.toContain("Geheim");
    await expect(options.call("bloommd_changed_maps", { since, seit: "x" })).rejects.toThrow();
  });
});
