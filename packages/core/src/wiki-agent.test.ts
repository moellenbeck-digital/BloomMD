import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callWikiAgentTool } from "./wiki-agent";
import { initWikiBundle, regenerateWikiIndex } from "./wiki";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("Wiki agent tools preserve the propose, approve, apply boundary", async () => {
  const root = await mkdtemp(join(tmpdir(), "bloommd-agent-"));
  roots.push(root);
  await initWikiBundle(root, "Agent Wiki");
  const initial = "---\ntype: concept\nid: launch\n---\n# Launch\n\nInitial.\n";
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
    const initial = "---\ntype: concept\nid: launch\n---\n# Launch\n\nInitial.\n";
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
