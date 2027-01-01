import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyWikiProposal, approveWikiProposal, createWikiProposal, initWikiBundle, mergeWikiIndex, regenerateWikiIndex, WIKI_INDEX_BLOCK_END, WIKI_INDEX_BLOCK_START } from "./wiki";

// #751: Apply patches the frontmatter of index.md line by line instead of re-serializing it (K4d, #698).
const OLD = "2020-01-01T00:00:00.000Z";
const NEW = "2026-12-08T10:00:00.000Z";
const LINKS = ["- [Alpha](./concepts/a.md)"];

function index(eol: string, frontmatter: string[], block = "old"): string {
  return [
    "---",
    ...frontmatter,
    "---",
    "# Mine",
    "",
    "Hand-written intro.",
    "",
    WIKI_INDEX_BLOCK_START,
    block,
    WIKI_INDEX_BLOCK_END,
    "",
    "Tail text.",
    "",
  ].join(eol);
}

describe("mergeWikiIndex keeps the frontmatter of index.md byte-for-byte (#751)", () => {
  for (const [name, eol] of [["LF", "\n"], ["CRLF", "\r\n"]] as const) {
    test(`${name}: comment, quoted okf_version and quoted updated stay, only the value of updated changes`, () => {
      const fm = ["# Kommentar vor den Feldern", "type: index", "title: Mine  # Titel", 'okf_version: "0.2"', `updated: "${OLD}"`, "owner: x # Besitzer"];
      const before = index(eol, fm);
      const after = mergeWikiIndex(before, LINKS, { updated: NEW });
      expect(after).toBe(index(eol, fm.map((line) => line.replace(OLD, NEW)), LINKS[0]!));
      expect(after).toContain('okf_version: "0.2"');
      expect(after).toContain(`updated: "${NEW}"`);
    });
  }

  test("updated keeps its spelling: single quotes, unquoted, trailing comment, odd spacing", () => {
    const cases: Array<[string, string]> = [
      [`updated: '${OLD}'`, `updated: '${NEW}'`],
      [`updated: ${OLD}`, `updated: ${NEW}`],
      [`updated: "${OLD}" # zuletzt`, `updated: "${NEW}" # zuletzt`],
      [`updated:   ${OLD}  # zuletzt`, `updated:   ${NEW}  # zuletzt`],
    ];
    for (const [line, expected] of cases) {
      const fm = ["type: index", "title: Mine", "okf_version: '0.2'"];
      expect(mergeWikiIndex(index("\n", [...fm, line]), LINKS, { updated: NEW })).toBe(index("\n", [...fm, expected], LINKS[0]!));
    }
  });

  test("a missing title is appended as a new line; existing lines are not reformatted", () => {
    for (const eol of ["\n", "\r\n"]) {
      const fm = ["# Kommentar", "type: index", 'okf_version: "0.2"', `updated: "${OLD}"`];
      const after = mergeWikiIndex(index(eol, fm), LINKS, { updated: NEW });
      expect(after).toBe(index(eol, [fm[0]!, fm[1]!, fm[2]!, fm[3]!.replace(OLD, NEW), "title: Mine"], LINKS[0]!));
    }
  });

  test("missing required fields are appended in the order type, title, okf_version, updated", () => {
    const before = "---\nowner: x\n---\n# Handbook\n\nIntro.\n";
    expect(mergeWikiIndex(before, [], { updated: NEW })).toBe(
      `---\nowner: x\ntype: index\ntitle: Handbook\nokf_version: '0.2'\nupdated: ${NEW}\n---\n# Handbook\n\nIntro.\n\n${WIKI_INDEX_BLOCK_START}\n<!-- No Wiki pages yet. -->\n${WIKI_INDEX_BLOCK_END}\n`,
    );
  });

  test("without options.updated the frontmatter is not touched at all", () => {
    const fm = ["# c", "type: index", "title: Mine", 'okf_version: "0.2"', `updated: "${OLD}"`];
    const before = index("\n", fm);
    expect(mergeWikiIndex(before, LINKS)).toBe(index("\n", fm, LINKS[0]!));
  });

  test("an empty required field is filled in place, not duplicated", () => {
    const fm = ["type: index", "title:  # leer", 'okf_version: "0.2"', `updated: "${OLD}"`];
    const after = mergeWikiIndex(index("\n", fm), LINKS, { updated: NEW });
    expect(after).toBe(index("\n", ["type: index", "title: Mine # leer", 'okf_version: "0.2"', `updated: "${NEW}"`], LINKS[0]!));
  });

  test("a frontmatter that cannot be patched by line (flow mapping) is rewritten but stays valid", () => {
    const before = `---\n{type: index, title: Mine, okf_version: "0.2", updated: "${OLD}"}\n---\n# Mine\n`;
    const after = mergeWikiIndex(before, LINKS, { updated: NEW });
    expect(after).toMatch(/^---\ntype: index\ntitle: Mine\nokf_version: '0\.2'\nupdated: 2026-12-08T10:00:00\.000Z\n---\n# Mine\n/);
  });

  test("a new index.md (existing === null) is created as before", () => {
    expect(mergeWikiIndex(null, LINKS, { title: "T", updated: NEW })).toBe(
      `---\ntype: index\ntitle: T\nokf_version: '0.2'\nupdated: ${NEW}\n---\n# T\n\n${WIKI_INDEX_BLOCK_START}\n${LINKS[0]}\n${WIKI_INDEX_BLOCK_END}\n`,
    );
  });
});

// #751 (Nacharbeit): `updated` only changes when an apply really changes index.md.
describe("apply changes `updated` only when index.md changes (#751)", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  const page = (id: string, title: string, body = "Plan.") => `---\ntype: concept\nid: ${id}\ntitle: ${title}\nsources:\n  - id: docs:${id}\n---\n# ${title}\n\n${body}\n`;
  const frontmatter = ["# Kommentar", "type: index", "title: Mine  # Titel", 'okf_version: "0.2"', `updated: "${OLD}"`, "owner: x # Besitzer"];

  async function bundle(eol: string): Promise<{ root: string; before: string }> {
    const root = await mkdtemp(join(tmpdir(), "bloommd-t751-"));
    roots.push(root);
    await initWikiBundle(root, "Mine");
    await mkdir(join(root, "concepts"), { recursive: true });
    await writeFile(join(root, "concepts/launch.md"), page("launch", "Launch"), "utf8");
    const before = index(eol, frontmatter, "- [Launch](./concepts/launch.md)");
    await writeFile(join(root, "index.md"), before, "utf8");
    return { root, before };
  }

  const apply = async (root: string, path: string, content: string) => {
    const proposal = await createWikiProposal(root, [{ path, content, reason: "test", sourceIds: ["docs:" + (path.includes("launch") ? "launch" : "beta")] }]);
    await applyWikiProposal(root, approveWikiProposal(proposal, "test"));
  };

  for (const [name, eol] of [["LF", "\n"], ["CRLF", "\r\n"]] as const) {
    test(`${name}: an apply that does not change the index block leaves index.md byte-equal, including updated`, async () => {
      const { root, before } = await bundle(eol);
      await apply(root, "concepts/launch.md", page("launch", "Launch", "Changed text, same title and links."));
      expect(await readFile(join(root, "index.md"), "utf8")).toBe(before);
      await regenerateWikiIndex(root);
      expect(await readFile(join(root, "index.md"), "utf8")).toBe(before);
    });

    test(`${name}: an apply with a new page sets updated and keeps comments, quotes and line endings`, async () => {
      const { root, before } = await bundle(eol);
      await apply(root, "concepts/beta.md", page("beta", "Beta"));
      const after = await readFile(join(root, "index.md"), "utf8");
      const updated = /^updated: "(.+)"\r?$/m.exec(after)?.[1];
      expect(updated).toBeDefined();
      expect(updated).not.toBe(OLD);
      expect(Number.isNaN(Date.parse(updated!))).toBe(false);
      expect(after).toBe(index(eol, frontmatter.map((line) => line.replace(OLD, updated!)), `- [Beta](./concepts/beta.md)${eol}- [Launch](./concepts/launch.md)`));
      expect(after).not.toBe(before);
    });
  }
});
