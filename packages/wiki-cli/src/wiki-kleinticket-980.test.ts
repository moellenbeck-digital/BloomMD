/**
 * #980: Ein Bundle ohne `reviewers`-Liste. `approve` nennt die fehlende Liste ohne Pfade, `lint` weist mit einem
 * Hinweis darauf hin (kein Befund: Exit-Code und `ok` bleiben unverändert).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = new URL("./cli.ts", import.meta.url).pathname;
const PAGE = "---\ntype: concept\nid: review\nsources:\n  - id: docs:review\n---\n# Review\n\nText.\n";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "run", CLI, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, stdout, stderr };
}

async function bundle(reviewers: string | null): Promise<{ dir: string; wiki: string }> {
  const dir = await mkdtemp(join(tmpdir(), "bloommd-wiki-980-"));
  roots.push(dir);
  const wiki = join(dir, "wiki");
  await mkdir(wiki, { recursive: true });
  const line = reviewers === null ? "" : `reviewers: ${reviewers}\n`;
  await writeFile(join(wiki, "index.md"), `---\ntype: index\nokf_version: "0.2"\n${line}---\n# Index\n`, "utf8");
  await writeFile(join(wiki, "log.md"), "# Log\n", "utf8");
  return { dir, wiki };
}

describe("Bundle ohne reviewers-Liste", () => {
  test("approve --wiki nennt die fehlende Liste, ohne den Bundle-Pfad", async () => {
    const { dir, wiki } = await bundle(null);
    const changes = join(dir, "changes.json");
    const proposal = join(dir, "proposal.json");
    await writeFile(changes, JSON.stringify([{ path: "review.md", content: PAGE, reason: "test" }]), "utf8");
    expect((await run(["propose", wiki, changes, proposal])).code).toBe(0);
    const approved = await run(["approve", proposal, "ada", "--wiki", wiki]);
    expect(approved.code).toBe(0);
    const { hinweis } = JSON.parse(approved.stdout) as { hinweis: string };
    expect(hinweis).toContain("reviewers");
    expect(hinweis).not.toContain(dir);
  });

  test("lint weist auf die fehlende Liste hin, ohne daraus einen Befund zu machen", async () => {
    const { wiki } = await bundle(null);
    const text = await run(["wiki", "lint", wiki]);
    expect(text.code).toBe(0);
    expect(text.stderr).toContain("Hinweis: index.md hat keine Prüferliste (reviewers)");
    expect(text.stderr).toContain("reviewers: [name]");
    // The JSON on stdout keeps its shape.
    const json = await run(["wiki", "lint", wiki, "--format", "json"]);
    expect(json.stderr).toContain("Hinweis:");
    expect(JSON.parse(json.stdout)).toEqual({ ok: true, issues: [] });
  });

  test("mit Liste gibt lint keinen Hinweis", async () => {
    const { wiki } = await bundle("[ada]");
    const text = await run(["wiki", "lint", wiki]);
    expect(text.code).toBe(0);
    expect(text.stderr).not.toContain("Hinweis");
  });

  test("eine unlesbare Liste ergibt einen Hinweis statt eines Abbruchs", async () => {
    const { wiki } = await bundle("{ a: 1 }");
    const text = await run(["wiki", "lint", wiki]);
    expect(text.code).toBe(0);
    expect(text.stderr).toContain("Hinweis: `reviewers` in index.md ist nicht lesbar");
  });
});
