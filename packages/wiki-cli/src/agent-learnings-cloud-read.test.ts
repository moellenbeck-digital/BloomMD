/** `agent read` in cloud mode: the path `Learnings/…` is translated before the area check; an unknown map reads like in the vault (#1313). */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { EXIT, runLearningCommand, type LearningDeps } from "./agent-learnings";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, KnowledgeMapNotFoundError, VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";

const LEARNING = "---\ntitle: Lockfile festhalten\nstatus: neu\nrolle: coder\n---\n# Lockfile festhalten\n## Regel\nVersion festhalten.\n";
const MAPS: Record<string, string> = {
  "Learnings › coder – Lockfile festhalten.md": LEARNING,
  "Schule – Physik.md": "# Physik\n",
};

/** What the server answers for an unknown map: 404 on production (0.8.0-develop.71) and on main alike, only the body may differ. */
const SERVERS: Record<string, (path: string) => Response> = {
  "prod 0.8.0-develop.71": () => Response.json({ error: "Mindmap not found." }, { status: 404 }),
  "main": () => Response.json({ error: "Mindmap not found." }, { status: 404 }),
  "404 without a body": () => new Response(null, { status: 404 }),
};

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

/** Requested file names, in order; the stand-in server answers like `GET /api/mindmaps/:filename`. */
async function cloud(missing: (path: string) => Response, extra: Record<string, () => Response> = {}) {
  const asked: string[] = [];
  const fetcher = (async (input: URL | string) => {
    const name = decodeURIComponent(new URL(String(input)).pathname).replace("/api/mindmaps/", "");
    asked.push(name);
    if (extra[name]) return extra[name]!();
    const markdown = MAPS[name];
    if (!markdown) return missing(name);
    const doc = parseFile(name, markdown);
    return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 3 } });
  }) as typeof fetch;
  const stateDir = await mkdtemp(join(tmpdir(), "bloommd-read-cloud-"));
  dirs.push(stateDir);
  const service = new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fetcher }), "coder");
  return { asked, deps: { open: async () => service } as LearningDeps };
}

async function read(args: string[], deps: LearningDeps) {
  const out: string[] = [];
  let err = "";
  const original = { log: console.log, write: process.stderr.write };
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  process.stderr.write = ((chunk: string | Uint8Array) => ((err += String(chunk)), true)) as typeof process.stderr.write;
  try {
    const code = await runLearningCommand("read", args, deps);
    return { code, err, json: JSON.parse(out[0] ?? "{}") as Record<string, any> };
  } finally {
    console.log = original.log;
    process.stderr.write = original.write;
  }
}

async function vaultRead(path: string) {
  const root = await mkdtemp(join(tmpdir(), "bloommd-read-vault-"));
  dirs.push(root);
  await writeAccessConfig(join(root, ".bloommd"), { access: "read", areas: { Learnings: "write" } });
  const service = new KnowledgeService(new VaultKnowledgeStore(root), "coder");
  return read([path, "--vault", root], { open: async () => service } as LearningDeps);
}

describe("agent read --cloud: an unknown map", () => {
  for (const [stand, answer] of Object.entries(SERVERS)) {
    test(`${stand}: exit 1 like the vault, "not found" message, the path is asked for as the cloud name`, async () => {
      const { asked, deps } = await cloud(answer);
      const run = await read(["Learnings/gibt-es-nicht-000000.md", "--cloud", "https://app.example"], deps);
      const vault = await vaultRead("Learnings/gibt-es-nicht-000000.md");
      expect(asked).toEqual(["Learnings – gibt-es-nicht-000000.md"]);
      expect(run.code).toBe(EXIT.error);
      expect(run.code).toBe(vault.code);
      expect(run.json.fehler).toBe('Map "Learnings – gibt-es-nicht-000000.md" not found.');
      // The wissen adapter turns exit 1 plus one of these words into exit 3 ("lesen <unbekannt>"); the vault says ENOENT, the cloud says not found.
      const ADAPTER = /ENOENT|no such file|nicht gefunden|not found|does not exist|existiert nicht|\(404\)/i;
      expect(vault.json.fehler).toMatch(ADAPTER);
      expect(run.json.fehler).toMatch(ADAPTER);
      expect(run.err).toContain("not found");
    });
  }

  test("an unknown map in a sub-area is looked up as Learnings › coder – …", async () => {
    const { asked, deps } = await cloud(SERVERS["main"]!);
    const run = await read(["Learnings/coder/gibt-es-nicht.md", "--cloud", "https://app.example"], deps);
    expect(asked).toEqual(["Learnings › coder – gibt-es-nicht.md"]);
    expect(run.code).toBe(EXIT.error);
    expect(run.json.fehler).toContain("not found");
  });

  test("only 404 is 'not found': 403, 422 and 500 stay the general failure with their status", async () => {
    for (const status of [403, 422, 500]) {
      const { deps } = await cloud(() => new Response("{}", { status }));
      const run = await read(["Learnings/x.md", "--cloud", "https://app.example"], deps);
      expect(run.code).toBe(EXIT.error);
      expect(run.json.fehler).toContain(`(${status})`);
      expect(run.json.fehler).not.toContain("not found");
    }
  });
});

describe("agent read --cloud: existing maps and areas", () => {
  test("an existing learning reads with the path Learnings/… and with the cloud name", async () => {
    for (const path of ["Learnings/coder/Lockfile festhalten.md", "Learnings › coder – Lockfile festhalten.md"]) {
      const { deps } = await cloud(SERVERS["main"]!);
      const run = await read([path, "--cloud", "https://app.example"], deps);
      expect(run.code).toBe(EXIT.ok);
      expect(run.json.pfad).toBe("Learnings › coder – Lockfile festhalten.md");
      expect(run.json.bereich).toBe("Learnings/coder");
      expect(run.json.inhalt).toContain("Version festhalten.");
    }
  });

  test("a path outside Learnings stays exit 2 and never reaches the server", async () => {
    for (const path of ["Schule/Physik.md", "Schule – Physik.md", "Physik.md", "Learnings/../Schule/Physik.md", "./../x.md"]) {
      const { asked, deps } = await cloud(SERVERS["main"]!);
      const run = await read([path, "--cloud", "https://app.example"], deps);
      expect(run.code).toBe(EXIT.usage);
      expect(run.json.fehler).toBeString();
      expect(run.json.inhalt).toBeUndefined();
      expect(asked).toEqual([]);
    }
    expect((await read(["Schule/Physik.md", "--cloud", "https://app.example"], (await cloud(SERVERS["main"]!)).deps)).json.fehler).toBe('"Schule – Physik.md" liegt nicht im Bereich Learnings.');
  });
});

describe("the vault keeps its behavior", () => {
  test("outside Learnings is exit 2, a missing learning exit 1; the shared error keeps the message form", async () => {
    expect((await vaultRead("Schule/Physik.md")).code).toBe(EXIT.usage);
    expect((await vaultRead("Learnings/coder/gibt-es-nicht.md")).code).toBe(EXIT.error);
    expect(new KnowledgeMapNotFoundError("a.md").message).toBe('Map "a.md" not found.');
  });
});
