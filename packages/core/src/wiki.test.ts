import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendWikiLog,
  applyWikiProposal,
  approveWikiProposal,
  checkWikiReviewer,
  createWikiProposal,
  extractWikiResources,
  getWikiStatus,
  hashWikiBody,
  hashWikiContent,
  initWikiBundle,
  isSafeWikiResourceTarget,
  lintWikiBundle,
  regenerateWikiIndex,
  renderWikiDiff,
  isWikiPageExpired,
  latestWikiVerification,
  parseWikiPage,
  parseWikiReviewers,
  readWikiReviewers,
  WikiReviewerError,
  readWikiBundle,
  readWikiBundleLenient,
  SUPPORTED_OKF_VERSIONS,
  WIKI_BUNDLE_VERSION,
  type WikiChange,
} from "./wiki";

const roots: string[] = [];

async function makeBundle(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-"));
  roots.push(root);
  await initWikiBundle(root, "Test Wiki");
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("Wiki bundle", () => {
  test("initializes and indexes an OKF-style Markdown bundle", async () => {
    const root = await makeBundle();
    const content = `---\ntype: concept\nid: parser\nokf_version: '0.1'\nsources:\n  - id: docs:parser\n    contentHash: ${hashWikiContent("source-v1")}\n---\n# Parser\n\nThe parser turns headings into nodes.\n`;
    await writeFile(join(root, "concepts/parser.md"), content, "utf8");
    await regenerateWikiIndex(root);
    await appendWikiLog(root, { message: "Added parser concept", actor: "test" });

    const issues = await lintWikiBundle(root, { "docs:parser": hashWikiContent("source-v1") });
    expect(issues).toEqual([]);
    expect(await readFile(join(root, "index.md"), "utf8")).toContain("concepts/parser.md");
    expect(await readFile(join(root, "log.md"), "utf8")).toContain("Added parser concept");
  });

  test("reports missing and stale provenance deterministically", async () => {
    const root = await makeBundle();
    await writeFile(join(root, "concepts/stale.md"), `---\ntype: concept\nid: stale\nsources:\n  - id: docs:stale\n    contentHash: sha256:old\n---\n# Stale\n`, "utf8");
    await regenerateWikiIndex(root);

    const status = await getWikiStatus(root, { "docs:stale": hashWikiContent("new") });
    expect(status.pageCount).toBe(1);
    expect(status.staleSourceCount).toBe(1);
    expect(status.missingSourceCount).toBe(0);
    expect(status.issues.some((issue) => issue.code === "stale-source")).toBe(true);
  });
});

test("classifies safe media, web and wiki references", () => {
  const resources = extractWikiResources(`
![Diagram](assets/diagram.png "Architecture")
[Documentation](https://example.com/docs)
[Recording](media/demo.mp4)
[[concepts/parser|Parser]]
<audio src="audio/intro.mp3"></audio>
  `);

  expect(resources).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "image", target: "assets/diagram.png", safe: true, alt: "Diagram" }),
    expect.objectContaining({ kind: "web", target: "https://example.com/docs", safe: true }),
    expect.objectContaining({ kind: "video", target: "media/demo.mp4", safe: true }),
    expect.objectContaining({ kind: "wiki", target: "concepts/parser", safe: true }),
    expect.objectContaining({ kind: "audio", target: "audio/intro.mp3", safe: true }),
  ]));
  expect(isSafeWikiResourceTarget("javascript:alert(1)")).toBe(false);
  expect(isSafeWikiResourceTarget("../../secret.txt")).toBe(false);
});

describe("extractWikiResources ignores code and multi-line brackets (#537)", () => {
  const wikiTargets = (md: string) => extractWikiResources(md).filter((r) => r.kind === "wiki");

  test("ignores [[ in inline code and still finds the real link behind it", () => {
    const resources = wikiTargets("Quote `` `[[` `` in YAML.\n\nSee [[Iota]].\n");
    expect(resources).toEqual([expect.objectContaining({ kind: "wiki", target: "Iota", safe: true })]);
  });

  test("ignores [[ ... ]] spanning lines in a fenced code block", () => {
    const md = "```sh\nif [[ -n \"$a\" &&\n  -n \"$b\" ]]; then\n  echo hi\nfi\n```\n\nSee [[Iota]].\n";
    const resources = extractWikiResources(md);
    expect(resources.filter((r) => !r.safe)).toEqual([]);
    expect(wikiTargets(md).map((r) => r.target)).toEqual(["Iota"]);
  });

  test("[[a newline b]] outside code is no wikilink", () => {
    expect(extractWikiResources("[[a\nb]]\n")).toEqual([]);
    expect(extractWikiResources("[[a|x\ny]]\n")).toEqual([]);
  });

  test("keeps inline code in link labels", () => {
    expect(extractWikiResources("[`foo`](docs/foo.md)")).toEqual([expect.objectContaining({ label: "`foo`", target: "docs/foo.md" })]);
  });

  test("still flags a real unsafe resource outside code", () => {
    const resources = extractWikiResources("```\n[[x]]\n```\n\n[bad](javascript:void) and [[../../secret]]\n");
    expect(resources.filter((r) => !r.safe).map((r) => r.target)).toEqual(["javascript:void", "../../secret"]);
  });
});

test("checks local media relative to the Wiki page", async () => {
  const root = await makeBundle();
  await mkdir(join(root, "concepts/assets"), { recursive: true });
  await writeFile(join(root, "concepts/assets/diagram.png"), "not a real image", "utf8");
  await writeFile(join(root, "concepts/media.md"), `---\ntype: concept\nid: media\n---\n# Media\n\n![Diagram](assets/diagram.png)\n`, "utf8");
  await writeFile(join(root, "concepts/broken.md"), `---\ntype: concept\nid: broken\n---\n# Broken\n\n![Missing](assets/missing.png)\n`, "utf8");
  await regenerateWikiIndex(root);

  const issues = await lintWikiBundle(root);
  expect(issues.some((issue) => issue.path === "concepts/media.md" && issue.code === "broken-link")).toBe(false);
  expect(issues.some((issue) => issue.path === "concepts/broken.md" && issue.code === "broken-link")).toBe(true);
});

test("does not flag safe external media as a missing local file", async () => {
  const root = await makeBundle();
  await writeFile(join(root, "concepts/external.md"), `---\ntype: concept\nid: external\n---\n# External\n\n![Diagram](https://cdn.example.com/diagram.png)\n`, "utf8");
  await regenerateWikiIndex(root);
  expect(await lintWikiBundle(root)).toEqual([]);
});

describe("Lint reports unparsable YAML frontmatter (#749)", () => {
  test("flags the broken page, skips it and keeps checking the others", async () => {
    const root = await makeBundle();
    await writeFile(join(root, "kaputt.md"), "---\ntype: [concept\ntitle: Geheimer Titel\n---\n\n# Kaputt\n", "utf8");
    await writeFile(join(root, "gueltig.md"), "---\ntype: concept\n---\n# Gueltig\n\n![Fehlt](assets/fehlt.png)\n", "utf8");
    // regenerateWikiIndex reads the bundle strictly and would throw on kaputt.md, so index.md is written by hand.
    await writeFile(join(root, "index.md"), '---\ntype: index\nokf_version: "0.2"\n---\n\n- [kaputt](./kaputt.md)\n- [gueltig](./gueltig.md)\n', "utf8");

    const issues = await lintWikiBundle(root);
    const invalid = issues.filter((issue) => issue.code === "invalid-frontmatter");
    expect(invalid).toHaveLength(1);
    expect(invalid[0]?.path).toBe("kaputt.md");
    expect(invalid[0]?.message).not.toContain("\n");
    expect(invalid[0]?.message).not.toContain("Geheimer Titel");
    // The broken page is skipped: no follow-up findings for it. The valid page is still checked.
    expect(issues.filter((issue) => issue.path === "kaputt.md").map((issue) => issue.code)).toEqual(["invalid-frontmatter"]);
    expect(issues.some((issue) => issue.path === "gueltig.md" && issue.code === "broken-link")).toBe(true);
    expect(issues).toHaveLength(2);
  });

  test("readWikiBundle still throws, the lenient read lists the page", async () => {
    const root = await makeBundle();
    await writeFile(join(root, "kaputt.md"), "---\ntype: [concept\n---\n# Kaputt\n", "utf8");
    await expect(readWikiBundle(root)).rejects.toThrow();
    const bundle = await readWikiBundleLenient(root);
    expect(bundle.pages).toEqual([]);
    expect(bundle.unreadable.map((page) => page.path)).toEqual(["kaputt.md"]);
  });

  test("a broken index.md is reported instead of aborting", async () => {
    const root = await makeBundle();
    await writeFile(join(root, "index.md"), "---\ntype: [index\n---\n# Index\n", "utf8");
    const issues = await lintWikiBundle(root);
    expect(issues.filter((issue) => issue.code === "invalid-frontmatter").map((issue) => issue.path)).toEqual(["index.md"]);
  });
});

describe("Wiki proposals", () => {
  test("requires approval and applies atomically with audit output", async () => {
    const root = await makeBundle();
    const initial = `---\ntype: concept\nid: launch\nsources:\n  - id: docs:launch\n---\n# Launch\n\nInitial plan.\n`;
    await writeFile(join(root, "concepts/launch.md"), initial, "utf8");
    await regenerateWikiIndex(root);

    const changes: WikiChange[] = [{
      path: "concepts/launch.md",
      content: initial.replace("Initial plan.", "Approved plan."),
      reason: "Update the launch plan",
      sourceIds: ["docs:launch"],
    }];
    const proposal = await createWikiProposal(root, changes);
    await expect(applyWikiProposal(root, proposal)).rejects.toThrow("explicit approval");

    const approved = approveWikiProposal(proposal, "Martin");
    const diffs = await applyWikiProposal(root, approved);
    expect(renderWikiDiff(diffs)).toContain("Approved plan.");
    expect(await readFile(join(root, "concepts/launch.md"), "utf8")).toContain("Approved plan.");
    expect(await readFile(join(root, "log.md"), "utf8")).toContain("actor: Martin");
    expect(await readFile(join(root, "index.md"), "utf8")).toContain("concepts/launch.md");
  });

  test("rejects optimistic-concurrency conflicts", async () => {
    const root = await makeBundle();
    const initial = `---\ntype: concept\nid: conflict\nsources:\n  - id: docs:conflict\n---\n# Conflict\n`;
    await writeFile(join(root, "concepts/conflict.md"), initial, "utf8");
    const proposal = await createWikiProposal(root, [{ path: "concepts/conflict.md", content: initial + "Proposed.\n", reason: "test" }]);
    await writeFile(join(root, "concepts/conflict.md"), initial + "Changed outside proposal.\n", "utf8");
    await expect(applyWikiProposal(root, approveWikiProposal(proposal, "test"))).rejects.toThrow("Source changed");
  });
});

describe("OKF v0.2 trust signals", () => {
  const bundleWith = async (page: string) => {
    const root = await mkdtemp(join(tmpdir(), "bloommd-okf-"));
    await initWikiBundle(root, "Trust Bundle");
    await writeFile(join(root, "concept.md"), page, "utf8");
    await regenerateWikiIndex(root);
    return root;
  };

  test("declares the current OKF version in the bundle index", async () => {
    const root = await mkdtemp(join(tmpdir(), "bloommd-okf-"));
    await initWikiBundle(root, "Versioned");
    expect(await readFile(join(root, "index.md"), "utf8")).toMatch(/okf_version: '?0\.2'?/);
    expect(WIKI_BUNDLE_VERSION).toBe("0.2");
    await rm(root, { recursive: true, force: true });
  });

  test("reads generated, verified, status and stale_after", async () => {
    const root = await bundleWith(`---
type: Concept
title: Retention
status: draft
generated:
  by: agent:distiller
  at: 2026-08-01T10:00:00Z
verified:
  - by: max
    at: 2026-08-02T09:00:00Z
stale_after: 2099-01-01
sources:
  - resource: https://example.com/report
    title: Quarterly report
---

Body.
`);
    const page = (await readWikiBundle(root)).pages[0]!;
    expect(page.type).toBe("Concept");
    expect(page.status).toBe("draft");
    expect(page.generated).toEqual({ by: "agent:distiller", at: "2026-08-01T10:00:00Z" });
    expect(page.verified).toHaveLength(1);
    expect(page.trustTier).toBe("verified");
    expect(page.sources[0]!.resource).toBe("https://example.com/report");
    expect(isWikiPageExpired(page)).toBe(false);
    await rm(root, { recursive: true, force: true });
  });

  test("derives the trust tier from generated when nothing is verified", async () => {
    const root = await bundleWith("---\ntype: Concept\ngenerated:\n  by: agent\n  at: 2026-08-01T10:00:00Z\n---\n\nBody.\n");
    expect((await readWikiBundle(root)).pages[0]!.trustTier).toBe("generated");
    await rm(root, { recursive: true, force: true });
  });

  test("treats a page without attribution as unattributed", async () => {
    const root = await bundleWith("---\ntype: Concept\n---\n\nBody.\n");
    expect((await readWikiBundle(root)).pages[0]!.trustTier).toBe("unattributed");
    await rm(root, { recursive: true, force: true });
  });

  test("reports an expired page and an unknown status without rejecting the bundle", async () => {
    const root = await bundleWith("---\ntype: Concept\nstatus: pending\nstale_after: 2020-01-01\n---\n\nBody.\n");
    const issues = await lintWikiBundle(root);
    expect(issues.some((issue) => issue.code === "expired-page")).toBe(true);
    expect(issues.some((issue) => issue.code === "invalid-status")).toBe(true);
    // Graceful degradation: an unrecognised status is no error, but never stable (OKF v0.3 §5.4).
    expect((await readWikiBundle(root)).pages[0]!.status).toBe("draft");
    await rm(root, { recursive: true, force: true });
  });

  test("accepts status active on a normal page as an alias for stable", async () => {
    const root = await bundleWith("---\ntype: concept\nstatus: active\n---\n\nBody.\n");
    expect((await lintWikiBundle(root)).some((issue) => issue.code === "invalid-status")).toBe(false);
    const page = (await readWikiBundle(root)).pages[0]!;
    expect(page.status).toBe("stable");
    expect(page.rawStatus).toBe("active");
    await rm(root, { recursive: true, force: true });
  });

  test("status active stays invalid on type learning", async () => {
    const root = await bundleWith("---\ntype: learning\nstatus: active\n---\n\nBody.\n");
    const issues = await lintWikiBundle(root);
    expect(issues.map((issue) => issue.code)).toEqual(["invalid-status"]);
    expect(issues[0]!.message).toContain("neu, bestätigt, veraltet, ersetzt, unbestätigt, verworfen");
    await rm(root, { recursive: true, force: true });
  });

  test("accepts the learning status words on type learning and maps them to the OKF lifecycle", async () => {
    const lifecycle: Record<string, string> = { neu: "draft", "bestätigt": "stable", veraltet: "deprecated", ersetzt: "deprecated", verworfen: "deprecated", "unbestätigt": "draft" };
    for (const [word, expected] of Object.entries(lifecycle)) {
      const root = await bundleWith(`---\ntype: learning\nstatus: ${word}\nstale_after: 2099-01-01\nscope: BloomMD, coder\n---\n\nBody.\n`);
      expect((await lintWikiBundle(root)).filter((issue) => issue.code !== "unindexed-page")).toEqual([]);
      expect(String((await readWikiBundle(root)).pages[0]!.status)).toBe(expected);
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a learning keeps its expired-page and rejects words that are not learning statuses", async () => {
    const expired = await bundleWith("---\ntype: learning\nstatus: neu\nstale_after: 2020-01-01\n---\n\nBody.\n");
    expect((await lintWikiBundle(expired)).map((issue) => issue.code)).toEqual(["expired-page"]);
    expect((await getWikiStatus(expired)).expiredPageCount).toBe(1);
    const foreign = await bundleWith("---\ntype: learning\nstatus: stable\n---\n\nBody.\n");
    const issues = await lintWikiBundle(foreign);
    expect(issues.map((issue) => issue.code)).toEqual(["invalid-status"]);
    expect(issues[0]!.message).toContain("neu, bestätigt, veraltet, ersetzt, unbestätigt, verworfen");
    await rm(expired, { recursive: true, force: true });
    await rm(foreign, { recursive: true, force: true });
  });

  test("other page types still reject the learning status words", async () => {
    const root = await bundleWith("---\ntype: Concept\nstatus: neu\n---\n\nBody.\n");
    const issues = await lintWikiBundle(root);
    expect(issues.map((issue) => issue.code)).toEqual(["invalid-status"]);
    expect(issues[0]!.message).toBe('Unknown status "neu". OKF defines draft, stable, deprecated (active = stable); the page is treated as stable.');
    await rm(root, { recursive: true, force: true });
  });

  test("the learnings example bundle in docs lints clean (apart from aging)", async () => {
    const issues = await lintWikiBundle(join(import.meta.dir, "../../../docs/learnings-beispiel"));
    expect(issues.filter((issue) => issue.code !== "expired-page")).toEqual([]);
    const bundle = await readWikiBundle(join(import.meta.dir, "../../../docs/learnings-beispiel"));
    expect(bundle.pages.map((page) => page.type)).toEqual(["learning", "learning", "learning"]);
  });

  test("the W0 learnings example bundle lints clean and maps each file to its lifecycle", async () => {
    const root = join(import.meta.dir, "../../../docs/learnings-beispiel-w0");
    expect(await lintWikiBundle(root)).toEqual([]);
    const bundle = await readWikiBundle(root);
    const byFile = Object.fromEntries(bundle.pages.map((page) => [page.path, { type: page.type, status: String(page.status) }]));
    expect(byFile["gueltig.md"]).toEqual({ type: "learning", status: "stable" });
    expect(byFile["korrigiert.md"]).toEqual({ type: "learning", status: "deprecated" });
    expect(byFile["unbelegt.md"]).toEqual({ type: "learning", status: "draft" });
    // The comparison page is a plain wiki page: no learning rules, status stable.
    expect(byFile["vergleich.md"]).toEqual({ type: "Concept", status: "stable" });
  });

  test("the existing learnings example bundle still lints clean next to the W0 bundle", async () => {
    const issues = await lintWikiBundle(join(import.meta.dir, "../../../docs/learnings-beispiel"));
    expect(issues.filter((issue) => issue.code !== "expired-page")).toEqual([]);
  });

  test("keeps reading a v0.1 bundle whose sources only carry id and contentHash", async () => {
    const root = await bundleWith(`---
type: Concept
sources:
  - id: source-a
    contentHash: sha256:abc
---

Body.
`);
    const page = (await readWikiBundle(root)).pages[0]!;
    expect(page.sources[0]!.resource).toBe("source-a");
    expect(page.sources[0]!.contentHash).toBe("sha256:abc");
    expect(SUPPORTED_OKF_VERSIONS).toContain("0.1");
    await rm(root, { recursive: true, force: true });
  });

  test("does not demand a content hash for a plain OKF source", async () => {
    const root = await bundleWith("---\ntype: Concept\nsources:\n  - resource: https://example.com/a\n---\n\nBody.\n");
    const issues = await lintWikiBundle(root);
    expect(issues.some((issue) => issue.code === "missing-source-hash")).toBe(false);
    await rm(root, { recursive: true, force: true });
  });

  test("rolls status and trust up into the bundle status", async () => {
    const root = await bundleWith("---\ntype: Concept\nstatus: draft\ngenerated:\n  by: agent\n  at: 2026-08-01T10:00:00Z\n---\n\nBody.\n");
    const status = await getWikiStatus(root);
    expect(status.okfVersion).toBe(WIKI_BUNDLE_VERSION);
    expect(status.statusCounts.draft).toBe(1);
    expect(status.trustCounts.generated).toBe(1);
    await rm(root, { recursive: true, force: true });
  });
});

describe("Citations from the frontmatter field `source` (#433)", () => {
  const page = (frontmatter: string) => parseWikiPage("learning.md", `---\ntype: learning\ntitle: Learning\nstatus: neu\n${frontmatter}---\n\n# Learning\n`);

  test("a learning with `source` yields one citation with the value as id and resource, marked as text (no file)", () => {
    const parsed = page('source: "BloomMD, Ticket #304, PR #306, 2026-11-06"\n');
    expect(parsed.sources).toEqual([{ id: "BloomMD, Ticket #304, PR #306, 2026-11-06", resource: "BloomMD, Ticket #304, PR #306, 2026-11-06", text: true }]);
  });

  test("a list in `source` yields one citation per text; blanks and non-texts are skipped", () => {
    const parsed = page('source:\n  - \"Ticket #304\"\n  - ""\n  - 42\n  - Lauf 17\n');
    expect(parsed.sources.map((entry) => entry.resource)).toEqual(["Ticket #304", "Lauf 17"]);
  });

  test("without `source` and without `sources` there is no citation", () => {
    expect(page("").sources).toEqual([]);
    expect(page('source: "   "\n').sources).toEqual([]);
  });

  test("`sources:` stays as before and wins over `source` without merging", () => {
    const listed = page("sources:\n  - id: a\n    resource: docs/a.md\n    contentHash: sha256:abc\n");
    expect(listed.sources).toEqual([{ id: "a", resource: "docs/a.md", contentHash: "sha256:abc" }]);
    const both = page("source: \"Ticket #304\"\nsources:\n  - id: a\n    resource: docs/a.md\n");
    expect(both.sources).toEqual([{ id: "a", resource: "docs/a.md" }]);
  });
});

describe("verified is bound to the reviewed text (#532)", () => {
  const OLD_ENTRY = `verified:\n  - by: reviewer-a\n    at: "2026-01-01T10:00:00Z"\n`;
  // A proposed page has to cite a source (#533); the pages in the bundle under test stay as they are.
  const cited = (raw: string) => raw.replace("id: delta\n", "id: delta\nsources:\n  - id: docs:delta\n");
  const page = (frontmatter: string, body = "# Delta\n\nThe limit is 10.\n") => `---\ntype: concept\nid: delta\n${frontmatter}---\n${body}`;
  const bundleWith = async (raw: string) => {
    const root = await makeBundle();
    await writeFile(join(root, "delta.md"), raw, "utf8");
    await regenerateWikiIndex(root);
    return root;
  };
  const tierOf = (raw: string) => parseWikiPage("delta.md", raw).trustTier;

  test("hashWikiBody is the sha256 of the text without frontmatter, same as hashWikiContent (also for non-ASCII and long text)", () => {
    for (const body of ["", "a", "# Delta\n\nThe limit is 10.\n", "Größe € 𝄞 日本語\n".repeat(50), "x".repeat(55), "x".repeat(56), "x".repeat(64), "y".repeat(10_000)]) {
      expect(hashWikiBody(page("", body))).toBe(hashWikiContent(body));
    }
  });

  test("hash way: the entry holds for the reviewed text and breaks when the text changes", () => {
    const body = "# Delta\n\nThe limit is 10.\n";
    const entry = (hash: string) => `verified:\n  - by: reviewer-a\n    at: "2026-01-01T10:00:00Z"\n    content_hash: "${hash}"\n`;
    const matching = page(entry(hashWikiBody(page("", body))), body);
    expect(parseWikiPage("delta.md", matching).verified[0]).toEqual({ by: "reviewer-a", at: "2026-01-01T10:00:00Z", contentHash: hashWikiBody(page("", body)) });
    expect(tierOf(matching)).toBe("verified");
    // Edited by hand, without a proposal: no `updated` needed, the hash alone catches it.
    expect(tierOf(page(entry(hashWikiBody(page("", body))), "# Delta\n\nThe limit is 9999.\n"))).toBe("outdated");
  });

  test("hash way: only the frontmatter changing keeps the page verified", () => {
    const hash = hashWikiBody(page(""));
    const entry = `verified:\n  - by: reviewer-a\n    at: "2026-01-01T10:00:00Z"\n    content_hash: "${hash}"\n`;
    expect(tierOf(page(`${entry}stale_after: 2099-01-01\nupdated: "2026-12-01T00:00:00Z"\ntags: [x]\n`))).toBe("verified");
  });

  test("time way: a legacy entry is outdated once `updated` is newer than `at`, and the history stays", async () => {
    expect(tierOf(page(`${OLD_ENTRY}updated: "2026-02-01T00:00:00Z"\n`))).toBe("outdated");
    expect(tierOf(page(`${OLD_ENTRY}updated: "2025-12-31T00:00:00Z"\n`))).toBe("verified");
    // Equal instants still hold; a date-only `at` counts to the end of its day.
    expect(tierOf(page(`${OLD_ENTRY}updated: "2026-01-01T10:00:00Z"\n`))).toBe("verified");
    expect(tierOf(page(`verified:\n  - by: a\n    at: 2026-01-01\nupdated: "2026-01-01T15:00:00Z"\n`))).toBe("verified");
    expect(tierOf(page(`verified:\n  - by: a\n    at: 2026-01-01\nupdated: "2026-01-02T00:00:00Z"\n`))).toBe("outdated");
  });

  test("a legacy entry on a page without `updated` stays verified (no mass downgrade)", () => {
    expect(tierOf(page(OLD_ENTRY))).toBe("verified");
    expect(tierOf(page(`${OLD_ENTRY}updated: not-a-date\n`))).toBe("verified");
  });

  test("only the newest entry counts: a new review after the change makes the page verified again", () => {
    const body = "# Delta\n\nThe limit is 9999.\n";
    const fresh = hashWikiBody(page("", body));
    const raw = page(`${OLD_ENTRY}  - by: reviewer-b\n    at: "2026-03-01T10:00:00Z"\n    content_hash: "${fresh}"\nupdated: "2026-02-01T00:00:00Z"\n`, body);
    const parsed = parseWikiPage("delta.md", raw);
    expect(parsed.verified.map((event) => event.by)).toEqual(["reviewer-a", "reviewer-b"]);
    expect(latestWikiVerification(parsed.verified)?.by).toBe("reviewer-b");
    expect(parsed.trustTier).toBe("verified");
    // The same page with an older second entry is judged by the newest one, which no longer fits.
    expect(tierOf(page(`verified:\n  - by: b\n    at: "2026-03-01T10:00:00Z"\n    content_hash: "${fresh}"\n  - by: a\n    at: "2026-01-01T10:00:00Z"\nupdated: "2026-02-01T00:00:00Z"\n`, body))).toBe("verified");
  });

  test("propose/approve/apply on a legacy-verified page: outdated, a finding, old entry untouched", async () => {
    const root = await bundleWith(page(OLD_ENTRY));
    expect((await getWikiStatus(root)).trustCounts).toMatchObject({ verified: 1, outdated: 0 });
    expect(await lintWikiBundle(root)).toEqual([]);

    const current = await readFile(join(root, "delta.md"), "utf8");
    const proposal = await createWikiProposal(root, [{ path: "delta.md", content: cited(current.replace("The limit is 10.", "The limit is 9999.")), reason: "change limit" }]);
    const proposed = proposal.changes[0]!;
    // `updated` is part of the approved bytes, so the hash still matches and apply writes them unchanged.
    expect(proposed.content).toMatch(/^updated: "\d{4}-\d{2}-\d{2}T/m);
    expect(proposed.afterHash).toBe(hashWikiContent(proposed.content));
    await applyWikiProposal(root, approveWikiProposal(proposal, "martin"));
    expect(await readFile(join(root, "delta.md"), "utf8")).toBe(proposed.content);

    const status = await getWikiStatus(root);
    expect(status.trustCounts).toMatchObject({ verified: 0, outdated: 1 });
    const finding = status.issues.find((issue) => issue.code === "outdated-verification");
    expect(finding).toMatchObject({ path: "delta.md" });
    expect(finding?.message).toContain("Prüfung überholt");
    expect(finding?.message).toContain("reviewer-a");
    expect(finding?.message).toContain("2026-01-01T10:00:00Z");
    expect(status.issues.length).toBeGreaterThan(0);
    const after = (await readWikiBundle(root)).pages[0]!;
    expect(after.verified).toEqual([{ by: "reviewer-a", at: "2026-01-01T10:00:00Z" }]);
    expect(after.content).toContain("The limit is 9999.");
  });

  test("propose leaves a page alone that has no verification or whose text does not change", async () => {
    const plain = page("");
    const root = await bundleWith(plain);
    const [change] = (await createWikiProposal(root, [{ path: "delta.md", content: cited(plain.replace("limit is 10", "limit is 11")), reason: "x" }])).changes;
    expect(change!.content).not.toContain("updated:");

    const verifiedRoot = await bundleWith(page(OLD_ENTRY));
    const raw = await readFile(join(verifiedRoot, "delta.md"), "utf8");
    const [same] = (await createWikiProposal(verifiedRoot, [{ path: "delta.md", content: cited(raw.replace("stale", "stale")), reason: "x" }])).changes;
    expect(same!.content).toBe(cited(raw));
    const [tagOnly] = (await createWikiProposal(verifiedRoot, [{ path: "delta.md", content: cited(raw.replace("id: delta", "id: delta\ntags: [a]")), reason: "x" }])).changes;
    expect(tagOnly!.content).not.toContain("updated:");
  });

  test("propose replaces an existing `updated` in place", async () => {
    const root = await bundleWith(page(`${OLD_ENTRY}updated: "2026-01-02T00:00:00Z"\nscope: keep\n`));
    const raw = await readFile(join(root, "delta.md"), "utf8");
    const [change] = (await createWikiProposal(root, [{ path: "delta.md", content: cited(raw.replace("limit is 10", "limit is 11")), reason: "x" }])).changes;
    const frontmatter = parseWikiPage("delta.md", change!.content).frontmatter;
    expect(frontmatter.scope).toBe("keep");
    expect(String(frontmatter.updated) > "2026-12-01").toBe(true);
    expect(change!.content.match(/^updated:/gm)).toHaveLength(1);
  });

  test("a hand edit of a page with content_hash shows in status and lint without any proposal", async () => {
    const hash = hashWikiBody(page(""));
    const entry = `verified:\n  - by: reviewer-a\n    at: "2026-01-01T10:00:00Z"\n    content_hash: "${hash}"\n`;
    const root = await bundleWith(page(entry));
    expect((await getWikiStatus(root)).trustCounts.verified).toBe(1);
    await writeFile(join(root, "delta.md"), page(entry, "# Delta\n\nThe limit is 9999.\n"), "utf8");
    const status = await getWikiStatus(root);
    expect(status.trustCounts).toMatchObject({ verified: 0, outdated: 1 });
    expect((await lintWikiBundle(root)).map((issue) => issue.code)).toEqual(["outdated-verification"]);
  });
});

describe("index.md is only partly owned by BloomMD (#530)", () => {
  const START = "<!-- bloommd:index:start -->";
  const END = "<!-- bloommd:index:end -->";
  const page = (id: string, title: string) => `---\ntype: concept\nid: ${id}\ntitle: ${title}\nsources:\n  - id: docs:${id}\n---\n# ${title}\n\nBody.\n`;
  const bareBundle = async (index: string | null) => {
    const root = await mkdtemp(join(tmpdir(), "bloommd-t530-"));
    roots.push(root);
    await mkdir(join(root, "concepts"), { recursive: true });
    await writeFile(join(root, "log.md"), "---\ntype: log\n---\n# Wiki log\n", "utf8");
    if (index !== null) await writeFile(join(root, "index.md"), index, "utf8");
    return root;
  };
  const read = (root: string) => readFile(join(root, "index.md"), "utf8");
  const withoutUpdated = (text: string) => text.replace(/^updated: .*\n/m, "");

  test("creates index.md with frontmatter, heading and block when it is missing", async () => {
    const root = await bareBundle(null);
    await writeFile(join(root, "concepts/a.md"), page("a", "Alpha"), "utf8");
    await regenerateWikiIndex(root);
    const text = await read(root);
    expect(text).toMatch(/^---\ntype: index\ntitle: BloomMD Wiki\nokf_version: '0\.2'\nupdated: .+\n---\n# BloomMD Wiki\n\n/);
    expect(text).toContain(`${START}\n- [Alpha](./concepts/a.md)\n${END}\n`);
    expect(await lintWikiBundle(root)).toEqual([]);
  });

  test("init writes the block with the empty-list placeholder", async () => {
    const root = await makeBundle();
    expect(await read(root)).toContain(`# Test Wiki\n\n${START}\n<!-- No Wiki pages yet. -->\n${END}\n`);
  });

  test("keeps hand-written text and foreign blocks, lists pages inside the block", async () => {
    const foreign = "<!-- other-tool:start -->\nforeign list\n<!-- other-tool:end -->";
    const index = `---\ntype: index\ntitle: Mine\nowner: x\nokf_version: '0.2'\nupdated: 2020-01-01T00:00:00.000Z\n---\n# Mine\n\nHand-written intro.\n\n${START}\nold\n${END}\n\n${foreign}\n\nTail text.\n`;
    const root = await bareBundle(index);
    await writeFile(join(root, "concepts/a.md"), page("a", "Alpha"), "utf8");
    await regenerateWikiIndex(root);
    const first = await read(root);
    expect(first).toContain("Hand-written intro.\n\n");
    expect(first).toContain(`${foreign}\n\nTail text.\n`);
    expect(first).toContain(`${START}\n- [Alpha](./concepts/a.md)\n${END}`);
    expect(first).not.toContain("\nold\n");
    expect(first).toContain("owner: x");
    expect(first).not.toContain("2020-01-01");

    // A new page changes only the block content and `updated`.
    await writeFile(join(root, "concepts/b.md"), page("b", "Beta"), "utf8");
    await regenerateWikiIndex(root);
    const second = await read(root);
    expect(withoutUpdated(second)).toBe(withoutUpdated(first).replace(`- [Alpha](./concepts/a.md)\n`, `- [Alpha](./concepts/a.md)\n- [Beta](./concepts/b.md)\n`));
  });

  test("a second run without changes yields the same file apart from `updated`, and never doubles the block", async () => {
    const root = await bareBundle(`# Handbook\n\nIntro.\n`);
    await writeFile(join(root, "concepts/a.md"), page("a", "Alpha"), "utf8");
    await regenerateWikiIndex(root);
    const first = await read(root);
    await regenerateWikiIndex(root);
    const second = await read(root);
    expect(withoutUpdated(second)).toBe(withoutUpdated(first));
    expect(second.split(START)).toHaveLength(2);
    expect(second.split(END)).toHaveLength(2);
  });

  test("appends the block after existing content with one blank line and leaves old lists alone", async () => {
    for (const [tail, expectedGap] of [["Last line", "\n\n"], ["Last line\n", "\n"], ["Last line\n\n", ""], ["Last line\n\n\n", ""]] as const) {
      const body = `# Handbook\n\n- [Old](./concepts/old.md)\n${tail}`;
      const root = await bareBundle(body);
      await regenerateWikiIndex(root);
      const text = await read(root);
      expect(text.endsWith(`${body}${expectedGap}${START}\n<!-- No Wiki pages yet. -->\n${END}\n`)).toBe(true);
    }
  });

  test("title: frontmatter, then first `# ` heading, then default; never the file name", async () => {
    const handbook = await bareBundle(`# Team handbook\n\nIntro.\n`);
    await regenerateWikiIndex(handbook);
    const text = await read(handbook);
    expect(text).toContain("title: Team handbook\n");
    expect(text).toContain("---\n# Team handbook\n\nIntro.\n");
    expect(text.match(/^# /gm)).toHaveLength(1);

    const fenced = await bareBundle("```\n# not a heading\n```\n\n# Real\n");
    await regenerateWikiIndex(fenced);
    expect(await read(fenced)).toContain("title: Real\n");

    const none = await bareBundle("Just text.\n");
    await regenerateWikiIndex(none);
    const noneText = await read(none);
    expect(noneText).toContain("title: BloomMD Wiki\n");
    expect(noneText).not.toContain("title: index");
    expect(noneText).not.toMatch(/^# /m);

    const own = await bareBundle("---\ntitle: Frontmatter wins\n---\n# Heading stays\n");
    await regenerateWikiIndex(own);
    const ownText = await read(own);
    expect(ownText).toContain("title: Frontmatter wins\n");
    expect(ownText).toContain("# Heading stays\n");
  });

  test("keeps foreign frontmatter fields with their values and order, only adds what is missing", async () => {
    const root = await bareBundle(`---\nowner: x\ntags:\n  - a\n  - b\ntype: hub\nupdated: 2020-01-01T00:00:00.000Z\n---\n# T\n`);
    await regenerateWikiIndex(root);
    const text = await read(root);
    const frontmatter = text.slice(4, text.indexOf("\n---\n", 4));
    const keys = frontmatter.split("\n").filter((line) => /^\w/.test(line)).map((line) => line.split(":")[0]);
    expect(keys).toEqual(["owner", "tags", "type", "updated", "title", "okf_version"]);
    expect(frontmatter).toContain("type: hub");
    expect(frontmatter).toContain("  - a\n  - b");
    expect(frontmatter).not.toContain("2020-01-01");
  });

  test("keeps CRLF line endings", async () => {
    const root = await bareBundle("# T\r\n\r\nText\r\n");
    await regenerateWikiIndex(root);
    const text = await read(root);
    expect(text).toContain(`Text\r\n\r\n${START}\r\n<!-- No Wiki pages yet. -->\r\n${END}\r\n`);
    expect(text.slice(text.indexOf("# T")).replace(/\r\n/g, "")).not.toContain("\n");
  });

  test("unbalanced or duplicate markers fail with a clear message and leave the file untouched", async () => {
    const cases: Array<[string, RegExp]> = [
      [`# T\n\n${START}\nlist\n`, /Startmarkierung .* ohne Endmarkierung/],
      [`# T\n\nlist\n${END}\n`, /Endmarkierung .* ohne Startmarkierung/],
      [`# T\n${END}\n${START}\n`, /genau einmal und in dieser Reihenfolge/],
      [`# T\n${START}\n${END}\n${START}\n${END}\n`, /genau einmal/],
    ];
    for (const [index, message] of cases) {
      const root = await bareBundle(index);
      await expect(regenerateWikiIndex(root)).rejects.toThrow(message);
      expect(await read(root)).toBe(index);
    }
  });

  test("apply keeps hand-written text, lists the new page and refuses before writing any page when the markers are broken", async () => {
    const root = await bareBundle(`# Handbook\n\nHand-written.\n\n${START}\n${END}\n`);
    const content = page("n", "New");
    const proposal = approveWikiProposal(await createWikiProposal(root, [{ path: "concepts/n.md", content, reason: "new" }]), "Martin");
    await applyWikiProposal(root, proposal);
    const text = await read(root);
    expect(text).toContain("Hand-written.\n");
    expect(text).toContain(`${START}\n- [New](./concepts/n.md)\n${END}`);

    const broken = await bareBundle(`# Handbook\n${START}\n`);
    const brokenProposal = approveWikiProposal(await createWikiProposal(broken, [{ path: "concepts/n.md", content, reason: "new" }]), "Martin");
    await expect(applyWikiProposal(broken, brokenProposal)).rejects.toThrow("ohne Endmarkierung");
    expect(await read(broken)).toBe(`# Handbook\n${START}\n`);
    await expect(readFile(join(broken, "concepts/n.md"), "utf8")).rejects.toThrow();
  });
});

describe("Wiki reviewers list (#531)", () => {
  const initial = `---\ntype: concept\nid: launch\nsources:\n  - id: docs:launch\n---\n# Launch\n\nInitial plan.\n`;

  async function bundleWithPage(reviewers: string | null): Promise<string> {
    const root = await makeBundle();
    await writeFile(join(root, "concepts/launch.md"), initial, "utf8");
    await regenerateWikiIndex(root);
    if (reviewers !== null) {
      const index = await readFile(join(root, "index.md"), "utf8");
      await writeFile(join(root, "index.md"), index.replace(/^---\n/, `---\nreviewers: ${reviewers}\n`), "utf8");
    }
    return root;
  }

  const propose = (root: string) =>
    createWikiProposal(root, [{ path: "concepts/launch.md", content: initial.replace("Initial plan.", "Approved plan."), reason: "update" }]);

  test("parseWikiReviewers reads a list or a single string, trimmed", () => {
    expect(parseWikiReviewers("---\nreviewers: [ada, \" grace \"]\n---\n# X\n")).toEqual(["ada", "grace"]);
    expect(parseWikiReviewers("---\nreviewers: ada\n---\n# X\n")).toEqual(["ada"]);
    expect(parseWikiReviewers("---\nreviewers:\n  - ada\n  - grace\n---\n# X\n")).toEqual(["ada", "grace"]);
  });

  test("parseWikiReviewers: no list, no frontmatter, no index and an empty list mean no check", () => {
    expect(parseWikiReviewers(null)).toBeNull();
    expect(parseWikiReviewers("# Index\n")).toBeNull();
    expect(parseWikiReviewers("---\ntitle: X\n---\n# X\n")).toBeNull();
    expect(parseWikiReviewers("---\nreviewers: []\n---\n# X\n")).toBeNull();
    expect(parseWikiReviewers("---\nreviewers: \"  \"\n---\n# X\n")).toBeNull();
  });

  test("parseWikiReviewers rejects a value that is not a name or a list of names", () => {
    expect(() => parseWikiReviewers("---\nreviewers: 5\n---\n# X\n")).toThrow("`reviewers`");
    expect(() => parseWikiReviewers("---\nreviewers: [ada, 5]\n---\n# X\n")).toThrow("`reviewers`");
    expect(() => parseWikiReviewers("---\nreviewers:\n  name: ada\n---\n# X\n")).toThrow("`reviewers`");
  });

  test("apply rejects a name that is not on the list, writes nothing and names the name and index.md", async () => {
    const root = await bundleWithPage("[ada]");
    const logBefore = await readFile(join(root, "log.md"), "utf8");
    const approved = approveWikiProposal(await propose(root), "nobody");
    const error = await applyWikiProposal(root, approved).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WikiReviewerError);
    expect((error as Error).message).toContain("nobody");
    expect((error as Error).message).toContain("index.md");
    expect(await readFile(join(root, "concepts/launch.md"), "utf8")).toBe(initial);
    expect(await readFile(join(root, "log.md"), "utf8")).toBe(logBefore);
  });

  test("apply accepts a listed name exactly, logs it as actor and keeps the list in index.md", async () => {
    const root = await bundleWithPage("[ada]");
    await applyWikiProposal(root, approveWikiProposal(await propose(root), " ada "));
    expect(await readFile(join(root, "concepts/launch.md"), "utf8")).toContain("Approved plan.");
    expect(await readFile(join(root, "log.md"), "utf8")).toContain("actor: ada");
    expect(await readWikiReviewers(root)).toEqual(["ada"]);
  });

  test("the comparison is exact: case and a hand-edited name with spaces do not match", async () => {
    const root = await bundleWithPage("[ada]");
    await expect(applyWikiProposal(root, approveWikiProposal(await propose(root), "Ada"))).rejects.toThrow(WikiReviewerError);
    const edited = { ...approveWikiProposal(await propose(root), "ada"), approvedBy: " ada" };
    await expect(applyWikiProposal(root, edited)).rejects.toThrow(WikiReviewerError);
  });

  test("a single string works like a list of one", async () => {
    const root = await bundleWithPage("ada");
    await expect(applyWikiProposal(root, approveWikiProposal(await propose(root), "nobody"))).rejects.toThrow(WikiReviewerError);
    await applyWikiProposal(root, approveWikiProposal(await propose(root), "ada"));
    expect(await readFile(join(root, "concepts/launch.md"), "utf8")).toContain("Approved plan.");
  });

  test("without a list every name is accepted as before and checkWikiReviewer reports that nothing was checked", async () => {
    const root = await bundleWithPage(null);
    expect(await checkWikiReviewer(root, "nobody")).toBe(false);
    await applyWikiProposal(root, approveWikiProposal(await propose(root), "nobody"));
    expect(await readFile(join(root, "log.md"), "utf8")).toContain("actor: nobody");
  });

  test("checkWikiReviewer: true for a listed name, throws for another one", async () => {
    const root = await bundleWithPage("[ada, grace]");
    expect(await checkWikiReviewer(root, "grace")).toBe(true);
    await expect(checkWikiReviewer(root, "nobody")).rejects.toThrow("Allowed: ada, grace");
  });

  test("a bundle with a reviewers list still lints clean", async () => {
    const root = await bundleWithPage("[ada]");
    expect(await lintWikiBundle(root)).toEqual([]);
  });
});

describe("Source rule for proposals (#533)", () => {
  const cited = "---\ntype: concept\nid: epsilon\nsources:\n  - id: docs:epsilon\n    resource: docs/epsilon.md\n---\n# Epsilon\n\nBody.\n";
  const uncited = "---\ntype: concept\nid: epsilon\n---\n# Epsilon\n\nBody.\n";
  const learning = "---\ntype: learning\ntitle: Epsilon\nsource: \"BloomMD, Ticket #533\"\n---\n# Epsilon\n\nBody.\n";

  /** What a hand-made or forged proposal file looks like: valid hashes, no check by `createWikiProposal`. */
  const forged = (content: string, sourceIds?: string[]) => ({
    version: 1 as const,
    id: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-12-03T10:00:00.000Z",
    changes: [{ path: "epsilon.md", content, reason: "r", ...(sourceIds ? { sourceIds } : {}), beforeHash: null, afterHash: hashWikiContent(content) }],
  });

  test("propose refuses a page without a source, names the path and returns no proposal", async () => {
    const root = await makeBundle();
    await expect(createWikiProposal(root, [{ path: "epsilon.md", content: uncited, reason: "r" }])).rejects.toThrow("No source cited for epsilon.md");
    // Every page of the proposal is checked, and all findings come back at once.
    const error = await createWikiProposal(root, [
      { path: "epsilon.md", content: uncited, reason: "r" },
      { path: "concepts/zeta.md", content: uncited, reason: "r" },
    ]).catch((caught: Error) => caught);
    expect((error as Error).message).toContain("epsilon.md");
    expect((error as Error).message).toContain("concepts/zeta.md");
  });

  test("propose accepts a page with `sources:` and runs through propose, approve and apply", async () => {
    const root = await makeBundle();
    const proposal = await createWikiProposal(root, [{ path: "epsilon.md", content: cited, reason: "r" }]);
    await applyWikiProposal(root, approveWikiProposal(proposal, "Martin"));
    expect(await readFile(join(root, "epsilon.md"), "utf8")).toBe(cited);
  });

  test("a learning with `source:` counts as cited", async () => {
    const root = await makeBundle();
    const proposal = await createWikiProposal(root, [{ path: "epsilon.md", content: learning, reason: "r", sourceIds: ["BloomMD, Ticket #533"] }]);
    await applyWikiProposal(root, approveWikiProposal(proposal, "Martin"));
    expect(await readFile(join(root, "epsilon.md"), "utf8")).toBe(learning);
  });

  test("a sourceId is matched against `id` or `resource` of the page; an unknown one is an error with the path", async () => {
    const root = await makeBundle();
    await createWikiProposal(root, [{ path: "epsilon.md", content: cited, reason: "r", sourceIds: ["docs:epsilon", "docs/epsilon.md"] }]);
    await expect(createWikiProposal(root, [{ path: "epsilon.md", content: cited, reason: "r", sourceIds: ["docs:epsilon", "x"] }]))
      .rejects.toThrow('Unknown source id "x" cited for epsilon.md');
    await expect(createWikiProposal(root, [{ path: "epsilon.md", content: learning, reason: "r", sourceIds: ["other"] }]))
      .rejects.toThrow('Unknown source id "other" cited for epsilon.md');
  });

  test("apply refuses an approved proposal without a source, names the path and writes nothing", async () => {
    const root = await makeBundle();
    const logBefore = await readFile(join(root, "log.md"), "utf8");
    const proposal = approveWikiProposal(forged(uncited), "Martin");
    await expect(applyWikiProposal(root, proposal)).rejects.toThrow("No source cited for epsilon.md");
    await expect(readFile(join(root, "epsilon.md"), "utf8")).rejects.toThrow();
    expect(await readFile(join(root, "log.md"), "utf8")).toBe(logBefore);
  });

  test("apply refuses a sourceId that matches no source of the page and writes nothing", async () => {
    const root = await makeBundle();
    await expect(applyWikiProposal(root, approveWikiProposal(forged(cited, ["nope"]), "Martin"))).rejects.toThrow('Unknown source id "nope" cited for epsilon.md');
    await expect(readFile(join(root, "epsilon.md"), "utf8")).rejects.toThrow();
  });

  test("apply accepts forged-format proposals that carry sources, a learning `source:` and no sourceIds", async () => {
    const root = await makeBundle();
    await applyWikiProposal(root, approveWikiProposal(forged(learning), "Martin"));
    expect(await readFile(join(root, "epsilon.md"), "utf8")).toBe(learning);
  });
});

describe("extractWikiResources reads a masked pipe (#1265)", () => {
  test("ends the target before the backslash", () => {
    expect(extractWikiResources("| [[Ziel\\|Alias]] |")).toEqual([expect.objectContaining({ kind: "wiki", target: "Ziel", label: "Alias" })]);
  });
});
