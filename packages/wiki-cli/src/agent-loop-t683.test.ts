/**
 * Ticket #683 — the `loop` parameter of the reading MCP tools (vault). One server (one `call`) stays up for a whole case,
 * the rights change from outside (`setAgentRights`, as `agent setup` does it).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentVaultService } from "./agent-cli";
import { KNOWLEDGE_TOOLS, knowledgeServerOptions, LOOP_TOOLS } from "./knowledge-mcp";
import { nodeStateFiles } from "./knowledge-store";
import { readAccessLog, setAgentRights } from "./vault-agents";

const SECRET = "Quarkstrudel";
const map = (title: string, body: string) => `# ${title} <!-- bloommd:id=root -->\n\n## ${body} <!-- bloommd:id=n1 -->\n\nText ${body}\n`;

/** Every temp vault of a case; `afterEach` removes them, whatever the case did. */
const created: string[] = [];
afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t683-"));
  created.push(root);
  await mkdir(join(root, "Offen"), { recursive: true });
  await mkdir(join(root, "Privat"), { recursive: true });
  await writeFile(join(root, "Offen/Eins.md"), map("Eins", "Gemeinwort eins"), "utf8");
  await writeFile(join(root, "Offen/Zwei.md"), map("Zwei", "Gemeinwort zwei"), "utf8");
  await writeFile(join(root, "Privat/Geheim.md"), map("Geheim", `Gemeinwort ${SECRET}`), "utf8");
  return root;
}

const rights = (root: string, privat: "read" | "kein", newKey = false) => setAgentRights(join(root, ".bloommd"), "Alfa", { access: "read", areas: { Privat: privat } }, { newKey });

async function server(maxSteps?: number) {
  const root = await vault();
  const key = (await rights(root, "read")).key!;
  const call = knowledgeServerOptions({ vault: await agentVaultService(root, "Alfa", key) }, "test", undefined, { loopMaxSteps: maxSteps }).call;
  const run = async (tool: string, args: Record<string, unknown>) => {
    try {
      return { isError: false, text: JSON.stringify(await call(tool, { target: "vault", ...args })) };
    } catch (error) {
      return { isError: true, text: (error as Error).message };
    }
  };
  return { root, key, run };
}

describe("loop parameter of the reading tools (#683)", () => {
  test("every reading and searching tool has `loop`; the others do not", () => {
    for (const tool of KNOWLEDGE_TOOLS) {
      const properties = (tool.inputSchema as { properties: Record<string, unknown> }).properties;
      expect(Object.hasOwn(properties, "loop"), tool.name).toBe(LOOP_TOOLS.has(tool.name));
    }
    for (const reading of KNOWLEDGE_TOOLS.filter((tool) => tool.annotations?.readOnlyHint && tool.name !== "bloommd_templates")) expect(LOOP_TOOLS.has(reading.name), reading.name).toBe(true);
  });

  test("without `loop` nothing changes: unlimited calls, same answer as before", async () => {
    const { run } = await server();
    const first = await run("bloommd_search", { query: "Gemeinwort" });
    for (let i = 0; i < 8; i++) expect(await run("bloommd_search", { query: "Gemeinwort" })).toEqual(first);
    expect(first.text).toContain(SECRET);
  });

  test("K1 revocation in the middle: step 2 is refused, no hit, no excerpt; restored rights do not reopen loop A, loop B works", async () => {
    const { root, run } = await server();
    const step1 = await run("bloommd_search", { query: "Gemeinwort", loop: "A" });
    expect(step1.isError).toBe(false);
    expect(step1.text).toContain(SECRET);

    await rights(root, "kein");
    const step2 = await run("bloommd_search", { query: "Gemeinwort", loop: "A" });
    expect(step2).toEqual({ isError: true, text: "Schleife abgebrochen: Rechte widerrufen" });
    // Every reading tool of the loop is refused the same way, the open area included.
    for (const [tool, args] of [["bloommd_get_map", { path: "Offen/Eins.md" }], ["bloommd_get_node", { path: "Offen/Eins.md", nodeId: "n1" }], ["bloommd_overview", {}], ["bloommd_backlinks", { path: "Offen/Eins.md" }]] as const) {
      expect(await run(tool, { ...args, loop: "A" })).toEqual({ isError: true, text: "Schleife abgebrochen: Rechte widerrufen" });
    }

    await rights(root, "read");
    expect(await run("bloommd_search", { query: "Gemeinwort", loop: "A" })).toEqual({ isError: true, text: "Schleife abgebrochen: Rechte widerrufen" });
    const loopB = await run("bloommd_search", { query: "Gemeinwort", loop: "B" });
    expect(loopB.isError).toBe(false);
    expect(loopB.text).toContain(SECRET);
    // …and B keeps to the rights of now: withdrawn again, it ends too.
    await rights(root, "kein");
    expect((await run("bloommd_search", { query: "Gemeinwort", loop: "B" })).text).toBe("Schleife abgebrochen: Rechte widerrufen");
    expect((await run("bloommd_search", { query: "Gemeinwort" })).text).not.toContain(SECRET);
  });

  test("K3 the key is replaced while the loop is open: the next step is refused (Z1)", async () => {
    const { root, run } = await server();
    expect((await run("bloommd_search", { query: "Gemeinwort", loop: "A" })).isError).toBe(false);
    await rights(root, "read", true);
    expect(await run("bloommd_search", { query: "Gemeinwort", loop: "A" })).toEqual({ isError: true, text: "Schleife abgebrochen: Rechte widerrufen" });
    // A loop that starts with the old key never starts.
    expect((await run("bloommd_get_map", { path: "Offen/Eins.md", loop: "N" })).text).toBe("Schleife abgebrochen: Rechte widerrufen");
  });

  test("K4 limit: five steps deliver, the sixth is refused without a hit", async () => {
    const { run } = await server();
    for (let i = 1; i <= 5; i++) {
      const step = await run("bloommd_search", { query: "Gemeinwort", loop: "C" });
      expect(step.isError, `step ${i}`).toBe(false);
      expect(step.text).toContain("Offen/Eins.md");
    }
    const sixth = await run("bloommd_search", { query: "Gemeinwort", loop: "C" });
    expect(sixth).toEqual({ isError: true, text: "Schleife abgebrochen: Höchstzahl erreicht" });
    expect(sixth.text).not.toContain("Offen");
    // Other tools count into the same loop; another loop has its own five.
    expect((await run("bloommd_get_map", { path: "Offen/Eins.md", loop: "C" })).text).toBe("Schleife abgebrochen: Höchstzahl erreicht");
    expect((await run("bloommd_get_map", { path: "Offen/Eins.md", loop: "D" })).isError).toBe(false);
  });

  test("the limit is configurable", async () => {
    const { run } = await server(2);
    expect((await run("bloommd_search", { query: "Gemeinwort", loop: "E" })).isError).toBe(false);
    expect((await run("bloommd_search", { query: "Gemeinwort", loop: "E" })).isError).toBe(false);
    expect((await run("bloommd_search", { query: "Gemeinwort", loop: "E" })).text).toBe("Schleife abgebrochen: Höchstzahl erreicht");
  });

  test("a loop belongs to one target: the same id on another target ends it (identity)", async () => {
    const root = await vault();
    const key = (await rights(root, "read")).key!;
    const other = await vault();
    const key2 = (await setAgentRights(join(other, ".bloommd"), "Alfa", { access: "read", areas: {} })).key!;
    const call = knowledgeServerOptions({ vault: await agentVaultService(root, "Alfa", key), cloud: await agentVaultService(other, "Alfa", key2) }, "test").call;
    await call("bloommd_search", { query: "Gemeinwort", loop: "A", target: "vault" });
    await expect(call("bloommd_search", { query: "Gemeinwort", loop: "A", target: "cloud" })).rejects.toThrow("Schleife abgebrochen: Identität gewechselt");
    await expect(call("bloommd_search", { query: "Gemeinwort", loop: "A", target: "vault" })).rejects.toThrow("Schleife abgebrochen: Identität gewechselt");
  });

  test("an invalid loop id is refused with a plain message", async () => {
    const { run } = await server();
    expect((await run("bloommd_search", { query: "x", loop: "a b" })).isError).toBe(true);
    expect((await run("bloommd_tasks", { loop: 5 })).isError).toBe(true);
  });

  test("the access log records the refusal like any refused read: area and decision, no content", async () => {
    const { root, run } = await server();
    await run("bloommd_search", { query: "Gemeinwort", loop: "A" });
    await rights(root, "kein");
    await run("bloommd_search", { query: "Gemeinwort", loop: "A" });
    const log = await readAccessLog(nodeStateFiles(join(root, ".bloommd")), 50);
    const refused = log.filter((entry) => entry.tool === "bloommd_search" && entry.action === "read" && entry.decision === "denied" && entry.area === "Privat");
    expect(refused.length).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toContain(SECRET);
  });
});
