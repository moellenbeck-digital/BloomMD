/**
 * Ticket #837 — `agent search --alle-bereiche` finds maps in every area the agent may read, and every hit of a search text has the
 * citation `bloommd_search` shows. Without the option the search stays in `Learnings` (adapter wissen/bloommd, `agent read`).
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentVaultService, learningDeps } from "./agent-cli";
import { runLearningCommand } from "./agent-learnings";
import { AGENT_KEY_ENV, setAgentRights } from "./vault-agents";

const SECRET = "Quarkstrudel";
const map = (title: string, body: string) => `# ${title} <!-- bloommd:id=root -->\n\n## ${title} Regel <!-- bloommd:id=n1 -->\n\n${body}\n`;

/** `Aaa-Gesperrt` sorts first in the listing: if it took part, it would show up first. */
async function vault(withLocked: boolean) {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t837-"));
  vaults.push(root);
  const put = async (area: string, name: string, body: string) => {
    await mkdir(join(root, area), { recursive: true });
    await writeFile(join(root, area, `${name}.md`), map(name, body), "utf8");
  };
  await put("Finanzen/2026", "Reisekosten", "Fahrkarten für Dienstreisen zahlt die Firma.");
  await put("Learnings/coder", "Bahn", "Fahrkarten für Dienstreisen früh buchen.");
  if (withLocked) await put("Aaa-Gesperrt", "Geheim", `Fahrkarten für Dienstreisen ${SECRET}.`);
  const key = (await setAgentRights(join(root, ".bloommd"), "pilot", { access: "kein", areas: { Finanzen: "read", Learnings: "read" } })).key!;
  return { root, key };
}

const vaults: string[] = [];
const savedKey = process.env[AGENT_KEY_ENV];
afterEach(async () => {
  await Promise.all(vaults.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

async function run(args: string[]) {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const code = await runLearningCommand("search", args, learningDeps);
    const text = String(log.mock.calls.at(-1)?.[0]);
    return { code, text, out: JSON.parse(text) as { treffer: Array<Record<string, any>>; anzahl: number; gesamt: number } };
  } finally {
    log.mockRestore();
  }
}

async function searchIn(withLocked: boolean, text: string, ...more: string[]) {
  const { root, key } = await vault(withLocked);
  process.env[AGENT_KEY_ENV] = key;
  return { root, key, ...(await run([text, "--vault", root, ...more])) };
}

describe("agent search --alle-bereiche (#837)", () => {
  test("finds the maps of every readable area, each with the citation of bloommd_search", async () => {
    const { code, out, root, key } = await searchIn(true, "Fahrkarten Dienstreisen", "--alle-bereiche");
    expect(code).toBe(0);
    expect(out.treffer.map((hit) => hit.pfad).sort()).toEqual(["Finanzen/2026/Reisekosten.md", "Learnings/coder/Bahn.md"]);
    // The same service `bloommd_search` uses: the citation is one of its citations, unchanged.
    const mcp = (await (await agentVaultService(root, "pilot", key)).search("Fahrkarten Dienstreisen")).hits;
    for (const hit of out.treffer) {
      expect(hit.citation.source).toBe(hit.pfad);
      expect(hit.citation.excerpt).toContain("Fahrkarten");
      expect(mcp.filter((entry) => entry.path === hit.pfad).map((entry) => entry.citation)).toContainEqual(hit.citation);
    }
    // A folder below another area is no role.
    expect(out.treffer.find((hit) => hit.pfad.startsWith("Finanzen/"))!.rolle).toBeNull();
    expect(out.treffer.find((hit) => hit.pfad.startsWith("Learnings/"))!.rolle).toBe("coder");
  });

  test("a locked area gives nothing: same output as in a vault without it", async () => {
    for (const text of [SECRET, "Fahrkarten Dienstreisen", "Geheim"]) {
      const locked = await searchIn(true, text, "--alle-bereiche", "--include-stale");
      const without = await searchIn(false, text, "--alle-bereiche", "--include-stale");
      // The version in a citation is a hash of the content, so identical maps give identical text.
      expect(locked.text).toBe(without.text);
      expect(locked.text).not.toContain("Gesperrt");
      if (text !== "Fahrkarten Dienstreisen") expect(locked.out.treffer).toEqual([]);
    }
  });

  test("without the option only Learnings is searched, now with a citation", async () => {
    const { out } = await searchIn(true, "Fahrkarten Dienstreisen");
    expect(out.treffer.map((hit) => hit.pfad)).toEqual(["Learnings/coder/Bahn.md"]);
    expect(out.treffer[0]!.citation.source).toBe("Learnings/coder/Bahn.md");
    expect(out.gesamt).toBe(1);
  });

  test("hybrid without a semantic side loses no map either", async () => {
    const { root, key } = await vault(false);
    const nodes = Array.from({ length: 8 }, (_, index) => `## Sammelwort ${index} <!-- bloommd:id=n${index} -->\n`).join("\n");
    await writeFile(join(root, "Finanzen/2026/Aaa-Gross.md"), `# Gross <!-- bloommd:id=root -->\n\n${nodes}`, "utf8");
    await writeFile(join(root, "Learnings/coder/Zuletzt.md"), map("Zuletzt", "Sammelwort am Ende."), "utf8");
    process.env[AGENT_KEY_ENV] = key;
    const { out } = await run(["Sammelwort", "--vault", root, "--alle-bereiche", "--mode", "hybrid"]);
    expect(out.treffer.map((hit) => hit.pfad).sort()).toEqual(["Finanzen/2026/Aaa-Gross.md", "Learnings/coder/Zuletzt.md"]);
    expect(out.gesamt).toBe(2);
  });

  test("maps beyond 500 node hits are not lost", async () => {
    const { root, key } = await vault(false);
    const nodes = Array.from({ length: 520 }, (_, index) => `## Sammelwort ${index} <!-- bloommd:id=n${index} -->\n`).join("\n");
    await writeFile(join(root, "Finanzen/2026/Aaa-Gross.md"), `# Gross <!-- bloommd:id=root -->\n\n${nodes}`, "utf8");
    await writeFile(join(root, "Learnings/coder/Zuletzt.md"), map("Zuletzt", "Sammelwort am Ende."), "utf8");
    process.env[AGENT_KEY_ENV] = key;
    const { out } = await run(["Sammelwort", "--vault", root, "--alle-bereiche"]);
    expect(out.treffer.map((hit) => hit.pfad).sort()).toEqual(["Finanzen/2026/Aaa-Gross.md", "Learnings/coder/Zuletzt.md"]);
  });
});
