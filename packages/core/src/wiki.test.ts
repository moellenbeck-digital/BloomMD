import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendWikiLog,
  applyWikiProposal,
  approveWikiProposal,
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
  readWikiBundle,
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

describe("Wiki proposals", () => {
  test("requires approval and applies atomically with audit output", async () => {
    const root = await makeBundle();
    const initial = `---\ntype: concept\nid: launch\n---\n# Launch\n\nInitial plan.\n`;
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
    const initial = `---\ntype: concept\nid: conflict\n---\n# Conflict\n`;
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
    // Graceful degradation: an unrecognised status still resolves to stable.
    expect((await readWikiBundle(root)).pages[0]!.status).toBe("stable");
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
    expect(issues[0]!.message).toBe('Unknown status "neu". OKF defines draft, stable, deprecated; the page is treated as stable.');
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

  test("a learning with `source` yields one citation with the value as id and resource", () => {
    const parsed = page('source: "BloomMD, Ticket #304, PR #306, 2026-11-06"\n');
    expect(parsed.sources).toEqual([{ id: "BloomMD, Ticket #304, PR #306, 2026-11-06", resource: "BloomMD, Ticket #304, PR #306, 2026-11-06" }]);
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
    const proposal = await createWikiProposal(root, [{ path: "delta.md", content: current.replace("The limit is 10.", "The limit is 9999."), reason: "change limit" }]);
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
    const [change] = (await createWikiProposal(root, [{ path: "delta.md", content: plain.replace("limit is 10", "limit is 11"), reason: "x" }])).changes;
    expect(change!.content).not.toContain("updated:");

    const verifiedRoot = await bundleWith(page(OLD_ENTRY));
    const raw = await readFile(join(verifiedRoot, "delta.md"), "utf8");
    const [same] = (await createWikiProposal(verifiedRoot, [{ path: "delta.md", content: raw.replace("stale", "stale"), reason: "x" }])).changes;
    expect(same!.content).toBe(raw);
    const [tagOnly] = (await createWikiProposal(verifiedRoot, [{ path: "delta.md", content: raw.replace("id: delta", "id: delta\ntags: [a]"), reason: "x" }])).changes;
    expect(tagOnly!.content).not.toContain("updated:");
  });

  test("propose replaces an existing `updated` in place", async () => {
    const root = await bundleWith(page(`${OLD_ENTRY}updated: "2026-01-02T00:00:00Z"\nscope: keep\n`));
    const raw = await readFile(join(root, "delta.md"), "utf8");
    const [change] = (await createWikiProposal(root, [{ path: "delta.md", content: raw.replace("limit is 10", "limit is 11"), reason: "x" }])).changes;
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
