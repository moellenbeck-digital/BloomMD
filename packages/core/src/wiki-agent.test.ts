import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callWikiAgentTool, WIKI_AGENT_TOOLS } from "./wiki-agent";
import { hashWikiContent, initWikiBundle, regenerateWikiIndex } from "./wiki";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("Wiki agent tools preserve the propose, approve, apply boundary", async () => {
  const root = await mkdtemp(join(tmpdir(), "bloommd-agent-"));
  roots.push(root);
  await initWikiBundle(root, "Agent Wiki");
  const initial = "---\ntype: concept\nid: launch\nsources:\n  - id: docs:launch\n---\n# Launch\n\nInitial.\n";
  await writeFile(join(root, "concepts/launch.md"), initial, "utf8");
  await regenerateWikiIndex(root);

  const page = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "concepts/launch.md" });
  expect((page.value as { content: string }).content).toContain("Initial.");

  const proposed = await callWikiAgentTool(root, "knowledge_wiki_propose", {
    changes: [{ path: "concepts/launch.md", content: initial.replace("Initial.", "Approved."), reason: "test" }],
  });
  const proposal = proposed.value as { approvedBy?: string };
  expect(proposal.approvedBy).toBeUndefined();
  expect(await readFile(join(root, "concepts/launch.md"), "utf8")).toContain("Initial.");

  const approved = await callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "test" });
  const applied = await callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: approved.value });
  expect((applied.value as { diffs: unknown[] }).diffs.length).toBe(1);
  expect(await readFile(join(root, "concepts/launch.md"), "utf8")).toContain("Approved.");
});

describe("knowledge_wiki_approve and the reviewers list (#531)", () => {
  async function bundle(reviewers: string | null): Promise<{ root: string; proposal: unknown }> {
    const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-agent-531-"));
    roots.push(root);
    await initWikiBundle(root, "Agent Wiki");
    const initial = "---\ntype: concept\nid: launch\nsources:\n  - id: docs:launch\n---\n# Launch\n\nInitial.\n";
    await writeFile(join(root, "concepts/launch.md"), initial, "utf8");
    await regenerateWikiIndex(root);
    if (reviewers !== null) {
      const index = await readFile(join(root, "index.md"), "utf8");
      await writeFile(join(root, "index.md"), index.replace(/^---\n/, `---\nreviewers: ${reviewers}\n`), "utf8");
    }
    const proposed = await callWikiAgentTool(root, "knowledge_wiki_propose", {
      changes: [{ path: "concepts/launch.md", content: initial.replace("Initial.", "Approved."), reason: "test" }],
    });
    return { root, proposal: proposed.value };
  }

  test("a name that is not on the list is rejected before an approval is returned", async () => {
    const { root, proposal } = await bundle("[ada]");
    await expect(callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "nobody" })).rejects.toThrow("index.md");
  });

  test("a listed name is approved with reviewerChecked true and apply goes through", async () => {
    const { root, proposal } = await bundle("[ada]");
    const approved = await callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "ada" });
    expect((approved.value as { reviewerChecked: boolean }).reviewerChecked).toBe(true);
    await callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: approved.value });
    expect(await readFile(join(root, "concepts/launch.md"), "utf8")).toContain("Approved.");
  });

  test("without a list the approval says that the name was not checked", async () => {
    const { root, proposal } = await bundle(null);
    const approved = await callWikiAgentTool(root, "knowledge_wiki_approve", { proposal, reviewer: "nobody" });
    expect(approved.value).toMatchObject({ reviewerChecked: false, approvedBy: "nobody" });
    expect((approved.value as { note: string }).note).toContain("not checked");
  });

  test("an approval made elsewhere under a foreign name is still rejected by apply", async () => {
    const { root, proposal } = await bundle("[ada]");
    const forged = { ...(proposal as object), approvedBy: "nobody", approvedAt: new Date().toISOString() };
    await expect(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: forged })).rejects.toThrow("index.md");
    expect(await readFile(join(root, "concepts/launch.md"), "utf8")).toContain("Initial.");
  });
});

describe("source rule for knowledge_wiki_propose and knowledge_wiki_apply (#533)", () => {
  async function bundle(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "bloommd-wiki-agent-533-"));
    roots.push(root);
    await initWikiBundle(root, "Agent Wiki");
    return root;
  }
  const page = (frontmatter: string) => `---\ntype: concept\nid: epsilon\n${frontmatter}---\n# Epsilon\n\nBody.\n`;

  test("the tool descriptions name the source rule", () => {
    for (const name of ["knowledge_wiki_propose", "knowledge_wiki_apply"]) {
      const description = WIKI_AGENT_TOOLS.find((tool) => tool.name === name)?.description ?? "";
      expect(description).toContain("sources:");
      expect(description).toContain("source:");
    }
  });

  test("propose without a source fails with the path and creates nothing", async () => {
    const root = await bundle();
    await expect(callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: "epsilon.md", content: page(""), reason: "r" }] }))
      .rejects.toThrow("No source cited for epsilon.md");
  });

  test("propose rejects a sourceId that is not a source of the page", async () => {
    const root = await bundle();
    await expect(callWikiAgentTool(root, "knowledge_wiki_propose", {
      changes: [{ path: "epsilon.md", content: page("sources:\n  - id: docs:epsilon\n"), reason: "r", sourceIds: ["x"] }],
    })).rejects.toThrow('Unknown source id "x" cited for epsilon.md');
  });

  test("propose with `sources:` works and a learning with `source:` counts as cited", async () => {
    const root = await bundle();
    const proposed = await callWikiAgentTool(root, "knowledge_wiki_propose", {
      changes: [
        { path: "epsilon.md", content: page("sources:\n  - id: docs:epsilon\n"), reason: "r", sourceIds: ["docs:epsilon"] },
        { path: "learnings/l.md", content: "---\ntype: learning\nsource: Ticket #533\n---\n# L\n", reason: "r" },
      ],
    });
    expect((proposed.value as { changes: unknown[] }).changes).toHaveLength(2);
  });

  test("apply refuses an approved proposal without a source (made by hand) and writes nothing", async () => {
    const root = await bundle();
    const content = page("");
    const proposal = {
      version: 1, id: "11111111-1111-4111-8111-111111111111", createdAt: "2026-12-03T10:00:00.000Z",
      changes: [{ path: "epsilon.md", content, reason: "r", beforeHash: null, afterHash: hashWikiContent(content) }],
      approvedBy: "test", approvedAt: "2026-12-03T10:05:00.000Z",
    };
    await expect(callWikiAgentTool(root, "knowledge_wiki_apply", { proposal })).rejects.toThrow("No source cited for epsilon.md");
    await expect(readFile(join(root, "epsilon.md"), "utf8")).rejects.toThrow();
  });
});

describe("knowledge_wiki_get_page with an unreadable file", () => {
  const BROKEN = "---\ntitle: [open\n---\n# Broken\n";
  const rights = { actor: "reader", access: "kein" as const, areas: { open: "read" as const } };

  async function bundle(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "bloommd-agent-"));
    roots.push(root);
    await initWikiBundle(root, "Agent Wiki");
    await mkdir(join(root, "open"), { recursive: true });
    await mkdir(join(root, "secret"), { recursive: true });
    await writeFile(join(root, "open/good.md"), "---\ntype: concept\n---\n# Good\n\nInvented text.\n", "utf8");
    await writeFile(join(root, "open/broken.md"), BROKEN, "utf8");
    await writeFile(join(root, "secret/broken.md"), BROKEN, "utf8");
    return root;
  }

  const get = (root: string, path: string, options = {}) => callWikiAgentTool(root, "knowledge_wiki_get_page", { path }, options);

  test("a broken neighbour does not take the page away", async () => {
    const root = await bundle();
    for (const options of [{}, { rights }]) {
      expect(((await get(root, "open/good.md", options)).value as { content: string }).content).toContain("Invented text.");
    }
  });

  test("the broken page itself is named as not readable", async () => {
    const root = await bundle();
    await expect(get(root, "open/broken.md", { rights })).rejects.toThrow("Wiki page not readable: open/broken.md.");
  });

  test("outside the rights a broken page answers like a missing one", async () => {
    const root = await bundle();
    for (const path of ["secret/broken.md", "secret/missing.md"]) {
      const error = await get(root, path, { rights }).then(() => null, (reason: Error) => reason.message);
      expect(error).toBe(`Wiki page not found: ${path}`);
    }
  });
});
