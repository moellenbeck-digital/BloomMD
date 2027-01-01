/** #1524: listings an agent asks for (overview, tasks, decisions) must not stop at 5,000 files without saying so. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentVaultService } from "./agent-cli";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore } from "./knowledge-store";

let root: string;
const FOLDERS = ["Eins", "Zwei"];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-list-all-"));
  await mkdir(join(root, ".bloommd"));
  await writeFile(join(root, ".bloommd", "agent.json"), JSON.stringify({ access: "read", areas: {} }));
  // Two folders, so the limit is crossed whichever of them the walk enters first.
  for (const folder of FOLDERS) {
    await mkdir(join(root, folder));
    const names = Array.from({ length: 5_001 }, (_, index) => `n${index}.md`);
    for (let start = 0; start < names.length; start += 500) {
      await Promise.all(names.slice(start, start + 500).map((name) => writeFile(join(root, folder, name), "# Notiz\n")));
    }
    await writeFile(join(root, folder, "Nadel.md"), [
      "# Nadel <!-- bloommd:id=root -->",
      "",
      `## Aufgabe ${folder} <!-- bloommd:id=a --> <!-- bloommd:meta={"kind":"task","status":"open"} -->`,
      "",
      `## Entscheidung ${folder} <!-- bloommd:id=e --> <!-- bloommd:meta={"kind":"decision","decision":"accepted"} -->`,
      "",
      `Zuluwort${folder}`,
      "",
    ].join("\n"));
  }
}, 60_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

test("overview, tasks and decisions include the maps beyond 5000 files", async () => {
  const service = new KnowledgeService(new VaultKnowledgeStore(root), "Test");

  expect((await service.overview()).areas.map(({ area, maps }) => ({ area, maps }))).toEqual(FOLDERS.map((area) => ({ area, maps: 5_002 })));
  expect((await service.tasks()).tasks.map((task) => task.title)).toEqual(["Aufgabe Eins", "Aufgabe Zwei"]);
  expect((await service.decisions()).decisions.map((decision) => decision.title)).toEqual(["Entscheidung Eins", "Entscheidung Zwei"]);
}, 60_000);

test("an agent with rights per area searches and lists beyond 5000 files too", async () => {
  const service = await agentVaultService(root, "Test", "");

  for (const folder of FOLDERS) {
    expect((await service.search(`Zuluwort${folder}`)).hits.map((hit) => hit.path)).toEqual([`${folder}/Nadel.md`]);
  }
  expect((await service.tasks()).tasks.map((task) => task.title)).toEqual(["Aufgabe Eins", "Aufgabe Zwei"]);
}, 60_000);
