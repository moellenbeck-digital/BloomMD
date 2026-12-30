/** Reading OKF v0.3 bundles (https://github.com/open-knowledge-format/open-knowledge-format, SPEC.md). */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getWikiStatus, isWikiPageExpired, lintWikiBundle, mergeWikiIndex, parseWikiPage } from "./wiki";
import { callWikiAgentTool } from "./wiki-agent";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

const page = (frontmatter: string, path = "metrics/a.md") => parseWikiPage(path, `---\ntype: Metric\n${frontmatter}\n---\n\nText.\n`);

async function bundle(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "bloommd-okf-03-"));
  dirs.push(root);
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text);
  return root;
}

describe("stale_after (§5.5)", () => {
  const expired = (value: string, now: string) => isWikiPageExpired(page(`stale_after: ${value}`), new Date(now));

  test("a value with a time counts from that instant, quoted or not, with any offset", () => {
    for (const value of ['"2026-06-15T10:00:00Z"', "2026-06-15T10:00:00Z", '"2026-06-15T12:00:00+02:00"']) {
      expect(expired(value, "2026-06-15T09:59:59Z")).toBe(false);
      expect(expired(value, "2026-06-15T10:00:00Z")).toBe(true);
    }
  });

  test("a plain date still holds until the end of that day", () => {
    expect(expired("2026-06-15", "2026-06-15T23:00:00Z")).toBe(false);
    expect(expired("2026-06-15", "2026-06-16T00:00:00Z")).toBe(true);
  });

  test("a value that is no date is never fresh, and lint names it", async () => {
    expect(expired("bald", "2026-06-15T00:00:00Z")).toBe(true);
    const issues = await lintWikiBundle(await bundle({ "a.md": "---\ntype: Metric\nstale_after: bald\n---\n\nText.\n" }));
    expect(issues.find((issue) => issue.code === "expired-page")?.message).toBe('stale_after "bald" is not a date; the page is treated as expired.');
  });

  test("an absent or empty value never expires", () => {
    expect(isWikiPageExpired(page("title: A"))).toBe(false);
    expect(isWikiPageExpired(page('stale_after: ""'))).toBe(false);
  });
});

describe("status and superseded_by (§5.4)", () => {
  test("an unknown status is not stable; the raw word stays", () => {
    const unknown = page("status: retired-maybe");
    expect(unknown.status).toBe("draft");
    expect(unknown.rawStatus).toBe("retired-maybe");
    expect(page("title: A").status).toBe("stable");
  });

  test("BloomMD's own card words keep counting as stable outside learnings; an OKF word on a learning means what it says", () => {
    for (const word of ["neu", "bestätigt", "Bestätigt"]) expect(page(`status: ${word}`).status).toBe("stable");
    const learning = (status: string) => parseWikiPage("l.md", `---\ntype: learning\nstatus: ${status}\n---\n\nText.\n`).status;
    expect([learning("neu"), learning("stable"), learning("deprecated"), learning("pending")]).toEqual(["draft", "stable", "deprecated", "draft"]);
  });

  test("superseded_by resolves from the bundle root or from the page, never out of the bundle", () => {
    const target = (value: string) => page(`status: deprecated\nsuperseded_by: ${value}`).supersededBy;
    expect(target("/metrics/b.md")).toBe("metrics/b.md");
    expect(target("b.md")).toBe("metrics/b.md");
    expect(target("../tables/b.md")).toBe("tables/b.md");
    expect(target("https://example.com/b")).toBe("https://example.com/b");
    expect(target("../../b.md")).toBeNull();
    expect(target("/../b.md")).toBeNull();
    expect(page("title: A").supersededBy).toBeNull();
  });

  test("an agent that opens a retired page is told the replacement", async () => {
    const root = await bundle({ "alt.md": "---\ntype: Metric\nstatus: deprecated\nsuperseded_by: neu.md\n---\n\nText.\n" });
    const { value } = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "alt.md" });
    expect(value).toMatchObject({ status: "deprecated", supersededBy: "neu.md" });
  });
});

describe("trust tier (§5.3)", () => {
  const tier = (verified: string, extra = "") => page(`generated: { by: bot, at: "2026-06-20T14:00:00Z" }\nverified: { by: "human:x", at: "${verified}" }${extra}`).trustTier;

  test("a sign-off older than generated.at no longer counts", () => {
    expect(tier("2026-06-19T09:00:00Z")).toBe("outdated");
    expect(tier("2026-06-20T14:00:00Z")).toBe("verified");
    expect(tier("2026-06-20")).toBe("verified");
  });

  test("the later of generated.at and updated decides", () => {
    expect(tier("2026-06-21T09:00:00Z", "\nupdated: 2026-06-22T00:00:00Z")).toBe("outdated");
    expect(tier("2026-06-19T09:00:00Z", "\nupdated: 2026-06-01T00:00:00Z")).toBe("outdated");
  });
});

describe("bundle", () => {
  const index = '---\nokf_version: "0.3"\ntitle: Acme\ndescription: Kennzahlen\nlicense: MIT\n---\n\n# Kennzahlen\n';

  test("a v0.3 bundle is read without a version warning", async () => {
    const root = await bundle({ "index.md": index, "log.md": "# Log\n" });
    expect(await lintWikiBundle(root)).toEqual([]);
    expect((await getWikiStatus(root)).okfVersion).toBe("0.3");
  });

  test("regenerating index.md keeps the declared version and the bundle metadata (§8.1)", () => {
    const next = mergeWikiIndex(index, ["- [A](./a.md)"], { updated: "2026-06-15T00:00:00Z" });
    for (const line of ['okf_version: "0.3"', "title: Acme", "description: Kennzahlen", "license: MIT"]) expect(next).toContain(line);
  });
});
