import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkspace } from "./workspace";
import { formatFindings, formatGithub, plural } from "./report";
import { WIKI_VERSION, runWikiCli } from "./index";
import type { LintResult } from "@bloommd/core";
import { hashWikiContent } from "@bloommd/core/wiki";
import packageJson from "../package.json";

const CLI = new URL("./cli.ts", import.meta.url).pathname;

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-cli-"));
  await mkdir(join(root, "notes"), { recursive: true });
  await mkdir(join(root, "node_modules"), { recursive: true });
  await mkdir(join(root, ".obsidian"), { recursive: true });

  await writeFile(join(root, "index.md"), "# Index\n\n[[notes/one]] and [[nowhere]]\n");
  await writeFile(join(root, "notes", "one.md"), "# One\n\nBody.\n");
  await writeFile(join(root, "notes", "image.png"), "not markdown");
  // These must never be read: a linter that wanders into node_modules reports on files nobody wrote.
  await writeFile(join(root, "node_modules", "ignored.md"), "# Ignored\n\n[[also-nowhere]]\n");
  await writeFile(join(root, ".obsidian", "config.md"), "# Config\n\n[[also-nowhere]]\n");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Runs the CLI the way a user or CI would, and returns what they would see. */
async function run(
  args: string[],
  env: Record<string, string> = {},
  cwd?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const workspaceCommands = new Set(["open", "lint", "check", "search", "backlinks", "index"]);
  const effectiveArgs = workspaceCommands.has(args[0] ?? "")
    ? ["workspace", ...args]
    : args;
  const proc = Bun.spawn(["bun", "run", CLI, ...effectiveArgs], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
    ...(cwd ? { cwd } : {}),
  });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, stdout, stderr };
}

describe("reading a workspace", () => {
  test("exposes a side-effect-free library API separately from the binary entry point", () => {
    expect(WIKI_VERSION).toBe(packageJson.version);
    expect(WIKI_VERSION).not.toBe("0.4.4");
    expect(typeof runWikiCli).toBe("function");
  });

  test("finds Markdown recursively and ignores everything else", async () => {
    const workspace = await readWorkspace(root);
    expect(workspace.files.map((file) => file.path)).toEqual(["index.md", "notes/one.md"]);
  });

  test("skips node_modules and dot-directories", async () => {
    const workspace = await readWorkspace(root);
    expect(workspace.files.some((file) => file.path.includes("node_modules"))).toBe(false);
    expect(workspace.files.some((file) => file.path.includes(".obsidian"))).toBe(false);
  });

  test("accepts a single file", async () => {
    const workspace = await readWorkspace(join(root, "notes", "one.md"));
    expect(workspace.files).toHaveLength(1);
    expect(workspace.files[0]!.path).toBe("one.md");
  });

  test("refuses a non-Markdown file", async () => {
    await expect(readWorkspace(join(root, "notes", "image.png"))).rejects.toThrow(/Markdown/);
  });

  test("refuses a path that does not exist", async () => {
    await expect(readWorkspace(join(root, "nope"))).rejects.toThrow(/existiert nicht/);
  });

  test("does not follow a symlink pointing outside the workspace", async () => {
    // Otherwise `bloommd lint ./docs` can report on files from anywhere on the machine.
    const outside = await mkdtemp(join(tmpdir(), "bloommd-outside-"));
    await writeFile(join(outside, "secret.md"), "# Secret\n");
    await symlink(outside, join(root, "escape"));
    try {
      const workspace = await readWorkspace(root);
      expect(workspace.files.some((file) => file.path.includes("escape"))).toBe(false);
    } finally {
      await rm(join(root, "escape"), { force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("exit codes", () => {
  test("a broken link exits 1", async () => {
    const result = await run(["lint", root]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("[[nowhere]]");
  });

  test("a clean workspace exits 0", async () => {
    const result = await run(["lint", join(root, "notes")]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("nichts gefunden");
  });

  test("an unknown command exits 2 and prints the usage", async () => {
    const result = await run(["nonsense"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Unbekannter Befehl");
    expect(result.stderr).toContain("Befehle:");
  });

  test("an unknown option exits 2", async () => {
    expect((await run(["lint", root, "--nope"])).code).toBe(2);
  });

  test("an unknown format exits 2", async () => {
    expect((await run(["lint", root, "--format", "xml"])).code).toBe(2);
  });

  test("a missing path exits 2", async () => {
    expect((await run(["lint", join(root, "does-not-exist")])).code).toBe(2);
  });

  test("`wiki` without a subcommand explains what was meant", async () => {
    const result = await run(["wiki"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("bloommd-wiki status");
  });

  test("--strict turns warnings into a failure", async () => {
    const warningsOnly = await mkdtemp(join(tmpdir(), "bloommd-warn-"));
    await mkdir(join(warningsOnly, "a"), { recursive: true });
    await mkdir(join(warningsOnly, "b"), { recursive: true });
    await writeFile(join(warningsOnly, "start.md"), "# Start\n\n[[dup]]\n");
    await writeFile(join(warningsOnly, "a", "dup.md"), "# A\n");
    await writeFile(join(warningsOnly, "b", "dup.md"), "# B\n");
    try {
      expect((await run(["lint", warningsOnly])).code).toBe(0);
      expect((await run(["lint", warningsOnly, "--strict"])).code).toBe(1);
    } finally {
      await rm(warningsOnly, { recursive: true, force: true });
    }
  });

  test("help and version exit 0", async () => {
    expect((await run(["--help"])).code).toBe(0);
    expect((await run([])).code).toBe(0);
    const version = await run(["--version"]);
    expect(version.code).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  });

  test("agent learning commands print their own help through the binary", async () => {
    for (const command of ["search", "read", "create", "append", "stale"]) {
      const help = await run(["agent", command, "--help"]);
      expect(help.code).toBe(0);
      expect(help.stdout).toStartWith(`bloommd-wiki agent ${command}`);
    }
    // Other agent commands and the bare help keep the general usage.
    expect((await run(["agent", "--help"])).stdout).toContain("Agent-Befehle");
    expect((await run(["agent", "rights", "--help"])).stdout).toContain("Agent-Befehle");
  });
});

describe("desktop handoff", () => {
  test("open emits the desktop URL for a folder without launching during tests", async () => {
    const result = await run(["open", root], { BLOOMMD_OPEN_DRY_RUN: "1" });
    expect(result.code).toBe(0);
    const body = JSON.parse(result.stdout) as { command: string; target: string; url: string };
    expect(body.command).toBe("open");
    expect(body.target).toBe(root);
    expect(body.url).toBe(`bloommd://open?path=${encodeURIComponent(root)}`);
  });

  test("open resolves dot against the user's current workspace directory", async () => {
    const result = await run(["open", "."], { BLOOMMD_OPEN_DRY_RUN: "1" }, root);
    expect(result.code).toBe(0);
    const body = JSON.parse(result.stdout) as { command: string; target: string; url: string };
    const expectedTarget = await realpath(root);
    expect(body.command).toBe("open");
    expect(body.target).toBe(expectedTarget);
    expect(body.url).toBe(`bloommd://open?path=${encodeURIComponent(expectedTarget)}`);
  });

  test("open exposes the macOS app override for deterministic desktop QA", async () => {
    const result = await run(["open", root], {
      BLOOMMD_OPEN_DRY_RUN: "1",
      BLOOMMD_OPEN_APP: "/Applications/BloomMD.app",
    });
    expect(result.code).toBe(0);
    const body = JSON.parse(result.stdout) as { command: string; target: string; url: string; app?: string };
    expect(body.app).toBe(process.platform === "darwin" ? "/Applications/BloomMD.app" : undefined);
  });

  test("open accepts Markdown files and rejects other files", async () => {
    expect((await run(["open", join(root, "index.md")], { BLOOMMD_OPEN_DRY_RUN: "1" })).code).toBe(0);
    const rejected = await run(["open", join(root, "notes", "image.png")], { BLOOMMD_OPEN_DRY_RUN: "1" });
    expect(rejected.code).toBe(2);
    expect(rejected.stderr).toContain("Markdown-Dateien oder Ordner");
  });
});

describe("output formats", () => {
  test("json is parseable and carries the summary", async () => {
    const result = await run(["lint", root, "--format", "json"]);
    const parsed = JSON.parse(result.stdout) as LintResult;
    expect(parsed.summary.errors).toBe(1);
    expect(parsed.findings[0]!.code).toBe("broken-link");
  });

  test("github emits annotations a workflow can render", async () => {
    const result = await run(["lint", root, "--format", "github"]);
    expect(result.stdout).toMatch(/^::error file=index\.md,line=\d+::/m);
  });

  test("quiet prints only the summary", async () => {
    const result = await run(["lint", root, "--quiet"]);
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
    expect(result.stdout).toContain("Fehler");
  });

  test("check runs the round-trip inspection as well", async () => {
    const setext = await mkdtemp(join(tmpdir(), "bloommd-setext-"));
    await writeFile(join(setext, "one.md"), "Titel\n=====\n\nBody.\n");
    try {
      const lint = await run(["lint", setext, "--format", "json"]);
      const check = await run(["check", setext, "--format", "json"]);
      expect((JSON.parse(lint.stdout) as LintResult).findings).toHaveLength(0);
      expect((JSON.parse(check.stdout) as LintResult).findings[0]!.code).toBe("roundtrip-normalizes");
    } finally {
      await rm(setext, { recursive: true, force: true });
    }
  });
});

describe("search and backlinks", () => {
  test("search finds a file and prints where", async () => {
    const result = await run(["search", "Body", root]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("notes/one.md");
  });

  test("search finding nothing still exits 0", async () => {
    // Finding nothing is a valid answer to a question, not a failure.
    const result = await run(["search", "zzz-not-present", root]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("0 Treffer");
  });

  test("search can be restricted to a folder", async () => {
    const inside = await run(["search", "Body", root, "--in", "notes"]);
    const outside = await run(["search", "Body", root, "--in", "does-not-exist"]);
    expect(inside.stdout).toContain("notes/one.md");
    expect(outside.stdout).toContain("0 Treffer");
  });

  test("search leaves out Z2 files, --include-stale shows them marked in title line and citation line (#666)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bloommd-cli-z2-"));
    try {
      await writeFile(join(dir, "g2.md"), "---\nstatus: bestätigt\n---\n# G-2\n\nZeitwort gültig\n");
      await writeFile(join(dir, "g3.md"), "---\nstatus: veraltet\nstale_after: 2020-01-01\n---\n# G-3\n\nZeitwort alt\n");
      await writeFile(join(dir, "plain.md"), "# Plain\n\nZeitwort ohne Frontmatter\n");
      const standard = await run(["search", "Zeitwort", dir]);
      expect(standard.stdout).toContain("g2.md");
      expect(standard.stdout).toContain("plain.md");
      expect(standard.stdout).not.toContain("g3.md");
      expect(standard.stdout).toContain("2 Treffer");
      expect(standard.stdout).not.toContain("[veraltet");
      const withStale = await run(["search", "Zeitwort", dir, "--include-stale"]);
      expect(withStale.code).toBe(0);
      expect(withStale.stdout).toContain("3 Treffer");
      const lines = withStale.stdout.split("\n");
      const title = lines.find((line) => line.startsWith("g3.md"))!;
      expect(title).toContain("[veraltet · abgelaufen seit 2020-01-01]");
      const citation = lines[lines.indexOf(title) + 2]!;
      expect(citation).toContain("Zitat: g3.md");
      expect(citation).toContain("[veraltet · abgelaufen seit 2020-01-01]");
      expect(lines.find((line) => line.startsWith("g2.md"))).not.toContain("[");
      const json = JSON.parse((await run(["search", "Zeitwort", dir, "--include-stale", "--format", "json"])).stdout) as Array<{ path: string; status?: string; expired?: boolean; stale_after?: string; review_by?: string; citation: { stale?: { status?: string; expired?: boolean } } }>;
      const g3 = json.find((hit) => hit.path === "g3.md")!;
      expect(g3).toMatchObject({ status: "veraltet", expired: true, stale_after: "2020-01-01", review_by: "2020-01-01" });
      expect(g3.citation.stale).toMatchObject({ status: "veraltet", expired: true });
      expect(json.find((hit) => hit.path === "g2.md")!.citation.stale).toBeUndefined();
      expect(JSON.parse((await run(["search", "Zeitwort", dir, "--format", "json"])).stdout).map((hit: { path: string }) => hit.path).sort()).toEqual(["g2.md", "plain.md"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("search without a term is a usage error", async () => {
    expect((await run(["search"])).code).toBe(2);
  });

  test("backlinks lists the linking file with its line", async () => {
    const result = await run(["backlinks", "notes/one.md", root]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/index\.md:\d+/);
  });

  test("backlinks emits json when asked", async () => {
    const result = await run(["backlinks", "notes/one.md", root, "--format", "json"]);
    const parsed = JSON.parse(result.stdout) as Array<{ path: string; raw: string }>;
    expect(parsed[0]!.path).toBe("index.md");
    expect(parsed[0]!.raw).toContain("[[notes/one]]");
  });
});

describe("index", () => {
  async function indexWorkspace(files: Record<string, string>, body: (dir: string) => Promise<void>) {
    const dir = await mkdtemp(join(tmpdir(), "bloommd-cli-index-"));
    try {
      for (const [path, markdown] of Object.entries(files)) {
        await mkdir(join(dir, path, ".."), { recursive: true });
        await writeFile(join(dir, path), markdown);
      }
      await body(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  const files = {
    "ziel.md": "---\nstatus: veraltet\nreplaced_by: neu.md\n---\n# Ziel <!-- bloommd:id=dup -->\n\n## Abschnitt <!-- bloommd:id=dup -->\n",
    "quelle.md": "# Quelle\n\nSiehe [[ziel#Abschnitt]] und [[ziel#Fehlt]] und [[ziel]].\n",
  };

  test("json carries nodes, backlinks and the three findings", async () => {
    await indexWorkspace(files, async (dir) => {
      const result = await run(["index", dir, "--format", "json"]);
      expect(result.code).toBe(0);
      const index = JSON.parse(result.stdout) as import("@bloommd/core").WorkspaceIndex;
      expect(index.documents.map((entry) => entry.path)).toEqual(["quelle.md", "ziel.md"]);
      expect(index.headings.find((entry) => entry.title === "Abschnitt")!.backlinks.count).toBe(1);
      expect(index.findings.map((finding) => finding.code).sort()).toEqual(["duplicate-node-id", "stale-anchor", "stale-document", "stale-document", "stale-document"]);
    });
  });

  test("text lists backlinks under the document and its heading, then the findings", async () => {
    await indexWorkspace(files, async (dir) => {
      const result = await run(["index", dir]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("ziel.md  Ziel  (2 Rückverweise)");
      expect(result.stdout).toMatch(/← quelle\.md:3  \[\[ziel#Abschnitt\]\]  \(unter „Quelle"\)/);
      expect(result.stdout).toContain("## Abschnitt  (Zeile 7, 1 Rückverweis)");
      expect(result.stdout).toContain("Nachfolger: neu.md");
      expect(result.stdout).toContain("ziel.md:5, ziel.md:7");
    });
  });

  test("warnings alone exit 0, with --strict they exit 1", async () => {
    await indexWorkspace(files, async (dir) => {
      expect((await run(["index", dir, "--quiet"])).code).toBe(0);
      expect((await run(["index", dir, "--quiet", "--strict"])).code).toBe(1);
    });
  });

  test("a broken link is an error", async () => {
    await indexWorkspace({ "a.md": "# A\n\n[[nirgends]]\n" }, async (dir) => {
      const result = await run(["index", dir, "--format", "github"]);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("::error file=a.md,line=3::");
    });
  });

  test("a clean workspace exits 0", async () => {
    await indexWorkspace({ "a.md": "# A\n\n[[b#B]]\n", "b.md": "# B\n" }, async (dir) => {
      const result = await run(["index", dir]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("nichts gefunden");
    });
  });
});

describe("wiki commands", () => {
  test("runs the local proposal lifecycle through the standalone Wiki CLI", async () => {
    const wiki = await mkdtemp(join(tmpdir(), "bloommd-wiki-cli-"));
    const changes = join(wiki, "changes.json");
    const proposal = join(wiki, "proposal.json");
    await writeFile(changes, JSON.stringify([{
      path: "concepts/cli.md",
      content: "---\ntype: concept\nsources:\n  - id: docs:cli\n---\n# CLI\n\nWorks through the product command.\n",
      reason: "test",
    }]));

    try {
      expect((await run(["init", wiki, "CLI Wiki"])).code).toBe(0);
      expect((await run(["status", wiki])).code).toBe(0);
      expect((await run(["propose", wiki, changes, proposal])).code).toBe(0);
      expect((await run(["approve", proposal, "max"])).code).toBe(0);
      const applied = await run(["apply", wiki, proposal]);
      expect(applied.code).toBe(0);
      expect(applied.stdout).toContain("Works through the product command.");
      expect(await readFile(join(wiki, "concepts", "cli.md"), "utf8")).toContain("# CLI");
    } finally {
      await rm(wiki, { recursive: true, force: true });
    }
  });

  test("exports a vault with agent state as an offline static wiki and replaces it only on request", async () => {
    const vault = await mkdtemp(join(tmpdir(), "bloommd-wiki-export-"));
    const out = join(vault, "..", `${vault.split("/").pop()}-export`);
    try {
      await mkdir(join(vault, "Learnings", "coder"), { recursive: true });
      await mkdir(join(vault, ".bloommd"), { recursive: true });
      // An ext4 volume used as the vault root carries a root-only lost+found.
      await mkdir(join(vault, "lost+found"));
      await chmod(join(vault, "lost+found"), 0o000);
      await writeFile(join(vault, ".bloommd", "agent.json"), JSON.stringify({ access: "read", areas: {} }));
      await writeFile(join(vault, "Learnings", "coder", "pipefail.md"), "---\ntitle: Pipefail nutzen\nscope: coder\n---\n# Pipefail nutzen\n\n## Befund\n\nOhne pipefail ist tail immer grün.\n");

      const first = await run(["export", vault, out]);
      expect(first.code).toBe(0);
      expect(JSON.parse(first.stdout)).toMatchObject({ ok: true, command: "wiki export", pageCount: 1 });
      const data = JSON.parse(await readFile(join(out, "wiki.json"), "utf8"));
      expect(JSON.stringify(data)).toContain("Ohne pipefail ist tail immer grün.");
      expect(await readFile(join(out, "index.html"), "utf8")).toContain("<html");
      expect(await readFile(join(out, "Learnings", "coder", "pipefail.md"), "utf8")).toContain("Pipefail nutzen");
      // Agent state never ships.
      expect(JSON.stringify(data)).not.toContain("agent.json");

      // A second run replaces the earlier export only with --overwrite.
      expect((await run(["export", vault, out])).code).not.toBe(0);
      expect((await run(["export", vault, out, "--overwrite"])).code).toBe(0);
      // The target may not sit inside the vault.
      expect((await run(["export", vault, join(vault, "export")])).code).not.toBe(0);
      expect((await run(["export", vault])).code).toBe(2);
    } finally {
      await chmod(join(vault, "lost+found"), 0o700).catch(() => undefined);
      await rm(vault, { recursive: true, force: true });
      await rm(out, { recursive: true, force: true });
    }
  });
});

describe("report rendering", () => {
  const result: LintResult = {
    findings: [
      { code: "broken-link", severity: "error", path: "a.md", line: 3, message: "Verweis ohne Ziel: [[x]]", detail: null },
      { code: "duplicate-name", severity: "info", path: "b.md", line: null, message: "Doppelt", detail: "b.md, c.md" },
    ],
    summary: { errors: 1, warnings: 0, infos: 1, filesChecked: 2 },
  };

  test("groups findings under their file", () => {
    const text = formatFindings(result);
    expect(text).toContain("a.md");
    expect(text).toContain("Verweis ohne Ziel");
  });

  test("says so plainly when there is nothing to report", () => {
    const clean = formatFindings({ findings: [], summary: { errors: 0, warnings: 0, infos: 0, filesChecked: 5 } });
    expect(clean).toContain("5 Dateien");
    expect(clean).toContain("nichts gefunden");
  });

  test("escapes newlines in GitHub annotations", () => {
    const multiline: LintResult = {
      findings: [{ code: "roundtrip-unsafe", severity: "error", path: "a.md", line: 1, message: "Weg", detail: "vorher\nnachher" }],
      summary: { errors: 1, warnings: 0, infos: 0, filesChecked: 1 },
    };
    // A raw newline would end the annotation early and lose the rest of the message.
    expect(formatGithub(multiline)).not.toContain("vorher\nnachher");
    expect(formatGithub(multiline)).toContain("%0A");
  });

  test("uses the German singular for a count of one", () => {
    expect(plural(1, "Warnung", "Warnungen")).toBe("1 Warnung");
    expect(plural(2, "Warnung", "Warnungen")).toBe("2 Warnungen");
    expect(plural(0, "Warnung", "Warnungen")).toBe("0 Warnungen");
  });
});

describe("PDF links in a workspace", () => {
  let pdfRoot = "";

  beforeAll(async () => {
    pdfRoot = await mkdtemp(join(tmpdir(), "bloommd-cli-pdf-"));
    await mkdir(join(pdfRoot, "papers"), { recursive: true });
    await writeFile(join(pdfRoot, "papers", "smith.pdf"), "%PDF-1.4");
    await writeFile(join(pdfRoot, "review.md"), "# Review\n\n[[papers/smith.pdf#page=3]]\n\n> Zitat\n\n[[gone.pdf#page=2]]\n");
  });

  afterAll(async () => {
    await rm(pdfRoot, { recursive: true, force: true });
  });

  test("the reader lists the PDFs of a folder, but not for a single file", async () => {
    expect((await readWorkspace(pdfRoot)).pdfFiles).toEqual(["papers/smith.pdf"]);
    expect((await readWorkspace(join(pdfRoot, "review.md"))).pdfFiles).toBeUndefined();
  });

  test("lint reports only the PDF that is not in the workspace, as a warning", async () => {
    const result = await run(["lint", pdfRoot, "--format", "json"]);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout) as LintResult;
    expect(parsed.findings.map((finding) => [finding.code, finding.severity, finding.line])).toEqual([["missing-resource", "warning", 7]]);
  });

  test("a single file is not checked against a folder it was not given", async () => {
    const result = await run(["lint", join(pdfRoot, "review.md"), "--format", "json"]);
    expect((JSON.parse(result.stdout) as LintResult).findings).toEqual([]);
  });
});

describe("wiki: a verification is bound to the reviewed text (#532)", () => {
  const page = (body: string) => `---\ntype: concept\nid: delta\nverified:\n  - by: reviewer-a\n    at: "2026-01-01T10:00:00Z"\n---\n${body}`;
  // A proposed page has to cite a source (#533); the page already in the bundle stays as it is.
  const cited = (raw: string) => raw.replace("id: delta\n", "id: delta\nsources:\n  - id: docs:delta\n");

  test("propose, approve and apply on a verified page: status and lint say 'Prüfung überholt', the old entry stays", async () => {
    const bundle = await mkdtemp(join(tmpdir(), "bloommd-t532-"));
    try {
      expect((await run(["wiki", "init", bundle, "T532"])).code).toBe(0);
      await writeFile(join(bundle, "delta.md"), page("# Delta\n\nThe limit is 10.\n"));
      await run(["wiki", "index", bundle]);
      const before = await run(["wiki", "status", bundle]);
      expect(before.stdout).toContain("Vertrauen: 1 geprüft · 0 Prüfung überholt · 0 ungeprüft · 0 ohne Herkunftsangabe");
      expect((await run(["wiki", "lint", bundle])).code).toBe(0);

      const changes = join(bundle, "..", `t532-changes-${Date.now()}.json`);
      const proposal = join(bundle, "..", `t532-proposal-${Date.now()}.json`);
      await writeFile(changes, JSON.stringify([{ path: "delta.md", content: cited(page("# Delta\n\nThe limit is 9999.\n")), reason: "limit" }]));
      expect((await run(["wiki", "propose", bundle, changes, proposal])).code).toBe(0);
      expect((await run(["wiki", "approve", proposal, "martin"])).code).toBe(0);
      expect((await run(["wiki", "apply", bundle, proposal])).code).toBe(0);
      await rm(changes, { force: true });
      await rm(proposal, { force: true });

      const status = await run(["wiki", "status", bundle]);
      expect(status.stdout).toContain("Vertrauen: 0 geprüft · 1 Prüfung überholt · 0 ungeprüft · 0 ohne Herkunftsangabe");
      expect(status.stdout).toContain("outdated-verification");
      const lint = await run(["wiki", "lint", bundle]);
      expect(lint.code).toBe(1);
      expect(lint.stdout).toMatch(/outdated-verification\s+delta\.md — Prüfung überholt.*reviewer-a.*2026-01-01T10:00:00Z/);
      const written = await readFile(join(bundle, "delta.md"), "utf8");
      expect(written).toContain("reviewer-a");
      expect(written).toContain("2026-01-01T10:00:00Z");
      expect(written).toMatch(/^updated: "/m);
    } finally {
      await rm(bundle, { recursive: true, force: true });
    }
  });
});

describe("wiki: index and apply only manage their own block (#530)", () => {
  const START = "<!-- bloommd:index:start -->";
  const END = "<!-- bloommd:index:end -->";

  test("index keeps hand text and foreign blocks; broken markers exit non-zero and leave the file as is", async () => {
    const bundle = await mkdtemp(join(tmpdir(), "bloommd-t530-"));
    try {
      await mkdir(join(bundle, "concepts"), { recursive: true });
      await writeFile(join(bundle, "log.md"), "---\ntype: log\n---\n# Wiki log\n");
      await writeFile(join(bundle, "concepts", "a.md"), "---\ntype: concept\nid: a\ntitle: Alpha\n---\n# Alpha\n");
      const index = `---\nowner: x\n---\n# Team handbook\n\nHand-written.\n\n<!-- other-tool:start -->\nforeign\n<!-- other-tool:end -->\n`;
      await writeFile(join(bundle, "index.md"), index);

      expect((await run(["wiki", "index", bundle])).code).toBe(0);
      const text = await readFile(join(bundle, "index.md"), "utf8");
      expect(text).toContain("owner: x\n");
      expect(text).toContain("title: Team handbook\n");
      expect(text).toContain("Hand-written.\n\n<!-- other-tool:start -->\nforeign\n<!-- other-tool:end -->\n\n" + START + "\n- [Alpha](./concepts/a.md)\n" + END + "\n");
      expect((await run(["wiki", "lint", bundle])).code).toBe(0);

      const broken = `# Team handbook\n\n${START}\n- [Alpha](./concepts/a.md)\n`;
      await writeFile(join(bundle, "index.md"), broken);
      const failed = await run(["wiki", "index", bundle]);
      expect(failed.code).not.toBe(0);
      expect(failed.stdout + failed.stderr).toContain("ohne Endmarkierung");
      expect(await readFile(join(bundle, "index.md"), "utf8")).toBe(broken);
    } finally {
      await rm(bundle, { recursive: true, force: true });
    }
  });
});

describe("wiki: reviewers list in index.md (#531)", () => {
  const PAGE = "---\ntype: concept\nsources:\n  - id: docs:review\n---\n# Review\n\nChecked by a listed reviewer.\n";

  /** A bundle with a pending proposal; `reviewers` is the raw YAML value for index.md or null for no list. */
  async function setup(reviewers: string | null): Promise<{ dir: string; wiki: string; proposal: string }> {
    const dir = await mkdtemp(join(tmpdir(), "bloommd-t531-"));
    const wiki = join(dir, "wiki");
    const proposal = join(dir, "proposal.json");
    const changes = join(dir, "changes.json");
    expect((await run(["init", wiki, "Review Wiki"])).code).toBe(0);
    if (reviewers !== null) {
      const index = await readFile(join(wiki, "index.md"), "utf8");
      await writeFile(join(wiki, "index.md"), index.replace(/^---\n/, `---\nreviewers: ${reviewers}\n`));
    }
    await writeFile(changes, JSON.stringify([{ path: "concepts/review.md", content: PAGE, reason: "test" }]));
    expect((await run(["propose", wiki, changes, proposal])).code).toBe(0);
    return { dir, wiki, proposal };
  }

  test("--wiki with a name that is not listed: exit non-zero, message, proposal file unchanged", async () => {
    const { dir, wiki, proposal } = await setup("[ada]");
    try {
      const before = await readFile(proposal, "utf8");
      const result = await run(["approve", proposal, "nobody", "--wiki", wiki]);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("nobody");
      expect(result.stderr).toContain("index.md");
      expect(await readFile(proposal, "utf8")).toBe(before);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("--wiki with a listed name: ok, reviewerChecked true, apply writes the page and the log says actor: ada", async () => {
    const { dir, wiki, proposal } = await setup("[ada]");
    try {
      const approved = await run(["approve", proposal, "ada", "--wiki", wiki]);
      expect(approved.code).toBe(0);
      expect(JSON.parse(approved.stdout)).toMatchObject({ ok: true, approvedBy: "ada", reviewerChecked: true });
      expect(JSON.parse(approved.stdout).hinweis).toBeUndefined();
      expect((await run(["apply", wiki, proposal])).code).toBe(0);
      expect(await readFile(join(wiki, "concepts", "review.md"), "utf8")).toContain("Checked by a listed reviewer.");
      expect(await readFile(join(wiki, "log.md"), "utf8")).toContain("actor: ada");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the single-string form works", async () => {
    const { dir, wiki, proposal } = await setup("ada");
    try {
      expect((await run(["approve", proposal, "nobody", "--wiki", wiki])).code).not.toBe(0);
      expect(JSON.parse((await run(["approve", proposal, "ada", "--wiki", wiki])).stdout).reviewerChecked).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("approved without --wiki as a foreign name: apply exits non-zero, no page, log unchanged", async () => {
    const { dir, wiki, proposal } = await setup("[ada]");
    try {
      const approved = await run(["approve", proposal, "nobody"]);
      expect(approved.code).toBe(0);
      expect(JSON.parse(approved.stdout)).toMatchObject({ ok: true, reviewerChecked: false });
      const logBefore = await readFile(join(wiki, "log.md"), "utf8");
      const applied = await run(["apply", wiki, proposal]);
      expect(applied.code).not.toBe(0);
      expect(applied.stderr).toContain("nobody");
      expect(await Bun.file(join(wiki, "concepts", "review.md")).exists()).toBe(false);
      expect(await readFile(join(wiki, "log.md"), "utf8")).toBe(logBefore);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("no list: reviewerChecked false with a hint, with and without --wiki, and apply works as before", async () => {
    const { dir, wiki, proposal } = await setup(null);
    try {
      const withWiki = JSON.parse((await run(["approve", proposal, "max", "--wiki", wiki])).stdout);
      expect(withWiki).toMatchObject({ ok: true, reviewerChecked: false });
      expect(withWiki.hinweis).toContain("keine Prüferliste");
      const without = JSON.parse((await run(["approve", proposal, "max"])).stdout);
      expect(without).toMatchObject({ ok: true, reviewerChecked: false });
      expect(without.hinweis).toContain("--wiki");
      expect((await run(["apply", wiki, proposal])).code).toBe(0);
      expect(await readFile(join(wiki, "log.md"), "utf8")).toContain("actor: max");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("--wiki needs a folder and only belongs to approve; help shows it with the reviewers hint", async () => {
    const missing = await run(["approve", "p.json", "ada", "--wiki"]);
    expect(missing.code).not.toBe(0);
    expect(missing.stderr).toContain("--wiki braucht einen Ordner");
    const wrong = await run(["status", root, "--wiki", root]);
    expect(wrong.code).not.toBe(0);
    expect(wrong.stderr).toContain("--wiki gilt nur für approve");
    const help = await run(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("approve <proposal.json> <reviewer> [--wiki <pfad>]");
    expect(help.stdout).toContain("reviewers");
    expect(help.stdout).toContain("nicht geprüft");
  });
});

describe("wiki: source rule for proposals (#533)", () => {
  const withSources = "---\ntype: concept\nid: epsilon\nsources:\n  - id: docs:epsilon\n    resource: docs/epsilon.md\n---\n# Epsilon\n\nBody.\n";
  const without = "---\ntype: concept\nid: epsilon\n---\n# Epsilon\n\nBody.\n";
  const learning = "---\ntype: learning\nsource: \"BloomMD, Ticket #533\"\n---\n# Learning\n";

  async function setup(): Promise<{ dir: string; wiki: string; changes: string; proposal: string }> {
    const dir = await mkdtemp(join(tmpdir(), "bloommd-t533-"));
    const wiki = join(dir, "wiki");
    expect((await run(["init", wiki, "T533"])).code).toBe(0);
    return { dir, wiki, changes: join(dir, "changes.json"), proposal: join(dir, "proposal.json") };
  }

  test("propose without a source: exit non-zero, message names the page path, no proposal.json", async () => {
    const { dir, wiki, changes, proposal } = await setup();
    try {
      await writeFile(changes, JSON.stringify([{ path: "epsilon.md", content: without, reason: "r" }]));
      const result = await run(["propose", wiki, changes, proposal]);
      expect(result.code).not.toBe(0);
      expect(result.stdout + result.stderr).toContain("No source cited for epsilon.md");
      await expect(readFile(proposal, "utf8")).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose with `sources:` runs through propose, approve and apply; a learning with `source:` counts as cited", async () => {
    const { dir, wiki, changes, proposal } = await setup();
    try {
      await writeFile(changes, JSON.stringify([
        { path: "epsilon.md", content: withSources, reason: "r", sourceIds: ["docs:epsilon"] },
        { path: "learnings/l.md", content: learning, reason: "r", sourceIds: ["BloomMD, Ticket #533"] },
      ]));
      expect((await run(["propose", wiki, changes, proposal])).code).toBe(0);
      expect((await run(["approve", proposal, "max"])).code).toBe(0);
      expect((await run(["apply", wiki, proposal])).code).toBe(0);
      expect(await readFile(join(wiki, "epsilon.md"), "utf8")).toBe(withSources);
      expect(await readFile(join(wiki, "learnings/l.md"), "utf8")).toBe(learning);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose with a sourceId that is not a source of the page: exit non-zero with the path, no proposal.json", async () => {
    const { dir, wiki, changes, proposal } = await setup();
    try {
      await writeFile(changes, JSON.stringify([{ path: "epsilon.md", content: withSources, reason: "r", sourceIds: ["nope"] }]));
      const result = await run(["propose", wiki, changes, proposal]);
      expect(result.code).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('Unknown source id "nope" cited for epsilon.md');
      await expect(readFile(proposal, "utf8")).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("apply of an approved proposal without a source (made by hand): refused with the path, page not written", async () => {
    const { dir, wiki, proposal } = await setup();
    try {
      const forged = {
        version: 1, id: "11111111-1111-4111-8111-111111111111", createdAt: "2026-12-03T10:00:00.000Z",
        changes: [{ path: "epsilon.md", content: without, reason: "r", beforeHash: null, afterHash: hashWikiContent(without) }],
      };
      await writeFile(proposal, JSON.stringify(forged));
      expect((await run(["approve", proposal, "max"])).code).toBe(0);
      const result = await run(["apply", wiki, proposal]);
      expect(result.code).not.toBe(0);
      expect(result.stdout + result.stderr).toContain("No source cited for epsilon.md");
      await expect(readFile(join(wiki, "epsilon.md"), "utf8")).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("wiki: sources refresh (#534)", () => {
  const PLACEHOLDER = "sha256:0000";
  const withPlaceholder = `---\ntype: concept\ntitle: Alt\nsources:\n  - id: a\n    resource: a.md\n    contentHash: ${PLACEHOLDER}\ntags: [x]\n---\n# Alt\n\nText.\n`;
  const withoutHash = `---\ntype: concept\ntitle: Neu\nsources:\n  - id: a\n    resource: a.md\n---\n# Neu\n`;

  async function setup() {
    const dir = await mkdtemp(join(tmpdir(), "bloommd-refresh-"));
    const wiki = join(dir, "wiki");
    const sources = join(dir, "sources");
    await mkdir(join(wiki, "concepts"), { recursive: true });
    await mkdir(sources, { recursive: true });
    await writeFile(join(wiki, "index.md"), "---\nokf_version: \"0.2\"\n---\n# Wiki\n");
    await writeFile(join(wiki, "concepts", "alt.md"), withPlaceholder);
    await writeFile(join(wiki, "concepts", "neu.md"), withoutHash);
    await writeFile(join(sources, "a.md"), "Quelle A\n");
    return { dir, wiki, sources, hash: hashWikiContent("Quelle A\n") };
  }
  const pages = (wiki: string) => Promise.all(["alt", "neu"].map((name) => readFile(join(wiki, "concepts", `${name}.md`), "utf8")));

  test("--help lists the command, --version shows the package version", async () => {
    const help = await run(["--help"]);
    expect(help.stdout).toContain("sources refresh <pfad> --sources <ordner> [--write] [--hashes-out <datei>]");
    expect(help.stdout).toContain(`bloommd-wiki ${packageJson.version} `);
    expect((await run(["--version"])).stdout.trim()).toBe(packageJson.version);
  });

  test("without --write: lists changed and added, writes nothing, points to --write", async () => {
    const { dir, wiki, sources, hash } = await setup();
    try {
      const before = await pages(wiki);
      const result = await run(["sources", "refresh", wiki, "--sources", sources]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(`geändert      concepts/alt.md · a (a.md): ${PLACEHOLDER} → ${hash}`);
      expect(result.stdout).toContain(`hinzugefügt   concepts/neu.md · a (a.md): ${hash}`);
      expect(result.stdout).toContain("1 hinzugefügt · 1 geändert · 0 übersprungen · 0 unverändert");
      expect(result.stdout).toContain("mit --write übernehmen");
      expect(result.stdout).not.toContain("geschrieben");
      expect(await pages(wiki)).toEqual(before);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("--write sets the hashes; lint --sources is then clean of missing-source-hash and stale-source; a second run changes nothing", async () => {
    const { dir, wiki, sources, hash } = await setup();
    try {
      const lintBefore = await run(["wiki", "lint", wiki, "--sources", sources, "--format", "json"]);
      expect(lintBefore.stdout).toContain("stale-source");

      const result = await run(["sources", "refresh", wiki, "--sources", sources, "--write"]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("(geschrieben)");
      expect(result.stdout).toContain("2 Seiten geschrieben.");
      const [alt, neu] = await pages(wiki);
      expect(alt).toBe(withPlaceholder.replace(PLACEHOLDER, hash));
      expect(neu).toBe(withoutHash.replace("    resource: a.md\n", `    resource: a.md\n    contentHash: ${hash}\n`));

      const lint = await run(["wiki", "lint", wiki, "--sources", sources, "--format", "json"]);
      expect(lint.stdout).not.toContain("missing-source-hash");
      expect(lint.stdout).not.toContain("stale-source");

      const again = await run(["sources", "refresh", wiki, "--sources", sources, "--write"]);
      expect(again.code).toBe(0);
      expect(again.stdout).toContain("Nichts zu ändern.");
      expect(again.stdout).not.toContain("geschrieben");
      expect(await pages(wiki)).toEqual([alt!, neu!]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a changed source file shows the page as changed again", async () => {
    const { dir, wiki, sources, hash } = await setup();
    try {
      await run(["sources", "refresh", wiki, "--sources", sources, "--write"]);
      await writeFile(join(sources, "a.md"), "Quelle A, überarbeitet\n");
      const result = await run(["sources", "refresh", wiki, "--sources", sources]);
      expect(result.stdout).toContain(`geändert      concepts/alt.md · a (a.md): ${hash} → ${hashWikiContent("Quelle A, überarbeitet\n")}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a missing source is reported as skipped with the reason; its hash stays", async () => {
    const { dir, wiki, sources } = await setup();
    try {
      await rm(join(sources, "a.md"));
      const result = await run(["sources", "refresh", wiki, "--sources", sources, "--write"]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("übersprungen   concepts/alt.md · a (a.md): Quelldatei fehlt im Quellordner".replace("übersprungen  ", "übersprungen "));
      expect(result.stdout).toContain("2 übersprungen");
      expect(await pages(wiki)).toEqual([withPlaceholder, withoutHash]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("--hashes-out writes a file that lint reads without --sources", async () => {
    const { dir, wiki, sources, hash } = await setup();
    try {
      await run(["sources", "refresh", wiki, "--sources", sources, "--write"]);
      const out = join(dir, "h.json");
      const result = await run(["sources", "refresh", wiki, "--sources", sources, "--hashes-out", out]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(`Hashes geschrieben: ${out} (1 Quelle)`);
      expect(JSON.parse(await readFile(out, "utf8"))).toEqual({ "a.md": hash });
      const lint = await run(["wiki", "lint", wiki, out, "--format", "json"]);
      expect(lint.stdout).not.toContain("missing-source-hash");
      expect(lint.stdout).not.toContain("stale-source");
      // Without the file the same pages do have the finding: that is what the file is for.
      expect((await run(["wiki", "lint", wiki, "--format", "json"])).stdout).toContain("missing-source-hash");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("--json output lists the entries and counters", async () => {
    const { dir, wiki, sources } = await setup();
    try {
      const result = await run(["sources", "refresh", wiki, "--sources", sources, "--format", "json"]);
      const parsed = JSON.parse(result.stdout);
      expect(parsed.write).toBe(false);
      expect(parsed.summary).toEqual({ added: 1, changed: 1, skipped: 0, unchanged: 0, pages: 2, written: 0 });
      expect(parsed.entries.map((entry: { action: string }) => entry.action)).toEqual(["changed", "added"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("usage errors: no --sources, --write elsewhere, hash file inside the bundle or the source folder", async () => {
    const { dir, wiki, sources } = await setup();
    try {
      const missing = await run(["sources", "refresh", wiki]);
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain("--sources");
      expect((await run(["wiki", "lint", wiki, "--write"])).code).toBe(2);
      expect((await run(["sources", "refresh", wiki, "--sources", sources, "--hashes-out", join(wiki, "h.json")])).code).toBe(2);
      expect((await run(["sources", "refresh", wiki, "--sources", sources, "--hashes-out", join(sources, "h.json")])).code).toBe(2);
      expect((await run(["sources", "add", wiki, "--sources", sources])).code).toBe(2);
      expect(await pages(wiki)).toEqual([withPlaceholder, withoutHash]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("wiki: status says \"ohne Herkunftsangabe\", not \"ohne Quelle\" (#535)", () => {
  // A cited page without `generated`/`verified` has no provenance entry but does have a source.
  const withSource = "---\ntype: concept\nsources: https://example.com/spec\n---\n# With source\n\nCites a source.\n";
  // The reverse: `generated`, but no source at all.
  const noSource = "---\ntype: concept\ngenerated:\n  by: demo-agent\n  at: 2026-08-01T10:00:00Z\n---\n# No source\n\nCites nothing.\n";

  async function statusOf(file: string, raw: string, extra: string[] = []): Promise<{ code: number; stdout: string }> {
    const bundle = await mkdtemp(join(tmpdir(), "bloommd-t535-"));
    try {
      expect((await run(["wiki", "init", bundle, "T535"])).code).toBe(0);
      await writeFile(join(bundle, file), raw);
      await run(["wiki", "index", bundle]);
      return await run(["wiki", "status", bundle, ...extra]);
    } finally {
      await rm(bundle, { recursive: true, force: true });
    }
  }

  test("a page with a source and no generated/verified counts as 1 ohne Herkunftsangabe, and the line never says \"ohne Quelle\"", async () => {
    const { stdout } = await statusOf("with-source.md", withSource);
    expect(stdout).toContain("Vertrauen: 0 geprüft · 0 Prüfung überholt · 0 ungeprüft · 1 ohne Herkunftsangabe");
    const line = stdout.split("\n").find((entry) => entry.startsWith("Vertrauen:"))!;
    expect(line).not.toContain("ohne Quelle");
  });

  test("a generated page without a source counts as 1 ungeprüft and 0 ohne Herkunftsangabe", async () => {
    const { stdout } = await statusOf("no-source.md", noSource);
    expect(stdout).toContain("1 ungeprüft · 0 ohne Herkunftsangabe");
  });

  test("--format json keeps the trustCounts keys and the numbers", async () => {
    const { stdout } = await statusOf("with-source.md", withSource, ["--format", "json"]);
    expect(JSON.parse(stdout).status.trustCounts).toEqual({ verified: 0, outdated: 0, generated: 0, unattributed: 1 });
  });
});
