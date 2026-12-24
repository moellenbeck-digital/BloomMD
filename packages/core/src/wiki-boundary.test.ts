/**
 * Area rights in the Wiki bundle (#950, K9c): a bundle holds only the pages and sources the asking actor may read
 * under the area model (E4 = V2, fallback `kein`). One canary page per area; every channel answer is searched for
 * the canaries of the areas the actor may not read.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VaultAccess } from "./agent-ledger";
import { readBoundaryFromRights, unrestrictedReadBoundary } from "./read-boundary";
import { lintWikiBundle, readWikiBundle, regenerateWikiIndex, getWikiStatus } from "./wiki";
import { callWikiAgentTool, type WikiAgentRights } from "./wiki-agent";
import { publicWikiRights, restrictWikiBundle, wikiPageArea } from "./wiki-boundary";
import { describePageResources } from "./wiki-preview";
import { buildKnowledgeGraph, searchWikiBundle } from "./wiki-search";
import { readLiveWikiSources, wikiSourceCheckOf } from "./wiki-sources";

const AREAS = ["alpha", "beta", "gamma", "gamma/sub"] as const;
type Area = (typeof AREAS)[number];

const marker = (area: Area): string => `CANARY<${area.replace("/", "_")}>`;
const pagePath = (area: Area): string => `${area}/seite.md`;
const sourceFile = (area: Area): string => `quelle-${area.replace("/", "-")}.md`;

let root = "";
let sources = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-wiki-boundary-"));
  sources = await mkdtemp(join(tmpdir(), "bloommd-wiki-boundary-src-"));
  await mkdir(root, { recursive: true });
  for (const area of AREAS) {
    await mkdir(join(root, area), { recursive: true });
    await writeFile(join(sources, sourceFile(area)), `Quelle ${marker(area)}\n`);
    await writeFile(
      join(root, pagePath(area)),
      `---\ntype: concept\ntitle: Titel ${marker(area)}\nsources:\n  - id: ${marker(area)}-id\n    resource: ${sourceFile(area)}\n---\n# Titel ${marker(area)}\n\nText ${marker(area)}. Siehe [[beta/seite]].\n`,
    );
  }
  await writeFile(join(root, "index.md"), "---\ntype: index\nokf_version: \"0.2\"\n---\n# Index\n");
  await writeFile(join(root, "log.md"), "# Log\n");
  await regenerateWikiIndex(root);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(sources, { recursive: true, force: true });
});

const actor = (name: string, access: VaultAccess, areas: Record<string, VaultAccess> = {}): WikiAgentRights => ({ actor: name, access, areas });

// Leak matrix actors, like W12-8/W12-9: readers per area, one with a sub-area rule, RF falls back to `kein`, OE has no entry at all.
const ACTORS: Array<{ rights: WikiAgentRights; readable: Area[] }> = [
  { rights: actor("A", "kein", { alpha: "read" }), readable: ["alpha"] },
  { rights: actor("B", "kein", { beta: "read" }), readable: ["beta"] },
  { rights: actor("G", "kein", { gamma: "propose" }), readable: ["gamma", "gamma/sub"] },
  { rights: actor("RF", "kein", { "gamma/sub": "read" }), readable: ["gamma/sub"] },
  { rights: actor("OE", "kein"), readable: [] },
  { rights: actor("sub-kein", "read", { "gamma/sub": "kein" }), readable: ["alpha", "beta", "gamma"] },
  { rights: actor("alle", "read"), readable: [...AREAS] },
];

/** Every string that identifies an area in an answer: the page, its title, its source and the text of both. */
const traces = (area: Area, withPath: boolean): string[] => [marker(area), sourceFile(area), ...(withPath ? [pagePath(area)] : [])];

/** `withPath: false` for a refusal that repeats the path the actor itself asked for: that path is no news to the actor. */
function leaks(answer: unknown, readable: Area[], withPath = true): string[] {
  const text = JSON.stringify(answer);
  return AREAS.filter((area) => !readable.includes(area)).flatMap((area) => traces(area, withPath).filter((trace) => text.includes(trace)).map((trace) => `${area}: ${trace}`));
}

describe("wikiPageArea", () => {
  test("is the folder of the page, the way a vault names areas", () => {
    expect(wikiPageArea("alpha/seite.md")).toBe("alpha");
    expect(wikiPageArea("./gamma/sub/seite.md")).toBe("gamma/sub");
    expect(wikiPageArea("start.md")).toBe("");
  });
});

describe("restrictWikiBundle", () => {
  test("keeps exactly the readable pages and withholds index and log when something is hidden", async () => {
    const bundle = await readWikiBundle(root);
    const view = restrictWikiBundle(bundle, readBoundaryFromRights("A", { access: "kein", areas: { alpha: "read" } }, wikiPageArea));
    expect(view.bundle.pages.map((page) => page.path)).toEqual([pagePath("alpha")]);
    expect(view.hidden).toBe(true);
    expect(view.bundle.index).toBeNull();
    expect(view.bundle.log).toBeNull();
  });

  test("a boundary without limits changes nothing", async () => {
    const bundle = await readWikiBundle(root);
    const view = restrictWikiBundle(bundle, unrestrictedReadBoundary("person"));
    expect(view.hidden).toBe(false);
    expect(view.bundle.pages).toHaveLength(AREAS.length);
    expect(view.bundle.index).toBe(bundle.index);
  });
});

describe("K9c: every channel answers only with readable areas (per actor × area)", () => {
  for (const { rights, readable } of ACTORS) {
    describe(`actor ${rights.actor}`, () => {
      test("get_page: readable pages come back, every other page looks like a missing one", async () => {
        for (const area of AREAS) {
          const answer = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: pagePath(area) }, { rights }).catch((error: Error) => ({ error: error.message }));
          if (readable.includes(area)) expect(JSON.stringify(answer)).toContain(marker(area));
          else expect(answer).toEqual({ error: `Wiki page not found: ${pagePath(area)}` });
        }
      });

      test("status (with live sources): counts, issues and sources cover readable areas only", async () => {
        const answer = await callWikiAgentTool(root, "knowledge_wiki_status", {}, { rights, sourcesDir: sources });
        expect(leaks(answer, readable)).toEqual([]);
        expect((answer.value as { pageCount: number }).pageCount).toBe(readable.length);
        expect((answer.value as { sourceCount: number }).sourceCount).toBe(readable.length);
      });

      test("lint, search and Knowledge Map over the restricted bundle", async () => {
        const boundary = readBoundaryFromRights(rights.actor, rights, wikiPageArea);
        const { bundle } = restrictWikiBundle(await readWikiBundle(root), boundary);
        const live = await readLiveWikiSources(sources, bundle.pages);
        const issues = await lintWikiBundle(root, live.sourceHashes, wikiSourceCheckOf(live), { readBoundary: boundary });
        const status = await getWikiStatus(root, live.sourceHashes, wikiSourceCheckOf(live), { readBoundary: boundary });
        expect(leaks(issues, readable)).toEqual([]);
        expect(leaks(status, readable)).toEqual([]);
        for (const area of AREAS) expect(leaks(searchWikiBundle(bundle, { text: marker(area) }), readable)).toEqual([]);
        expect(leaks(buildKnowledgeGraph(bundle), readable)).toEqual([]);
        expect(leaks(live, readable)).toEqual([]);
      });

      test("propose: refused where the actor lacks the right, and the refusal names nothing of the page", async () => {
        for (const area of AREAS) {
          const content = `---\ntype: concept\nsources:\n  - id: s\n    resource: x.md\n---\n# Neu\n`;
          const answer = await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: pagePath(area), content, reason: "Test" }] }, { rights }).catch((error: Error) => ({ error: error.message }));
          const mayPropose = rights.actor === "G" && (area === "gamma" || area === "gamma/sub");
          if (mayPropose) expect(JSON.stringify(answer)).not.toContain("error");
          else expect(answer).toHaveProperty("error");
          expect(leaks(answer, [...readable, ...(mayPropose ? [area] : [])], false)).toEqual([]);
        }
      });
    });
  }

  test("the sub-area rule beats the parent: `gamma/sub = kein` hides only the sub-area", async () => {
    const rights = actor("sub-kein", "read", { "gamma/sub": "kein" });
    const status = await callWikiAgentTool(root, "knowledge_wiki_status", {}, { rights });
    expect((status.value as { pageCount: number }).pageCount).toBe(3);
  });

  test("a call without rights in the options is the person's call and sees everything", async () => {
    const status = await callWikiAgentTool(root, "knowledge_wiki_status", {});
    expect((status.value as { pageCount: number }).pageCount).toBe(AREAS.length);
  });
});

describe("K9c counter-check: a deliberate leak turns the matrix red", () => {
  test("the leak finder flags a canary of a foreign area", async () => {
    // The unrestricted answer carries the canary: for an actor with only `alpha` that is a leak.
    const page = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: pagePath("beta") });
    expect(leaks(page, ["alpha"])).toContain(`beta: ${marker("beta")}`);
  });
});

describe("a `..` segment is closed by the boundary itself (#960)", () => {
  test("whatever the rights say", () => {
    const boundary = readBoundaryFromRights("A", { access: "read", areas: { alpha: "write" } }, wikiPageArea);
    for (const path of ["..", "../seite.md", "alpha/../beta/seite.md", "alpha\\..\\seite.md", "alpha/.."]) expect(boundary.canRead(path)).toBe(false);
    for (const path of ["alpha/seite.md", "alpha/..seite.md", "alpha/a..b/seite.md"]) expect(boundary.canRead(path)).toBe(true);
  });
});

describe("files below a dot segment are not shown (#961)", () => {
  const page = { content: "![A](.bloommd/agents.json) ![B](alpha/.intern/x.png) ![C](./.bloommd) ![D](beta/gibt-es-nicht.png)" };

  test("they look like files that do not exist, with and without a boundary", async () => {
    await mkdir(join(root, ".bloommd"), { recursive: true });
    await mkdir(join(root, "alpha", ".intern"), { recursive: true });
    await writeFile(join(root, ".bloommd", "agents.json"), "{}");
    await writeFile(join(root, "alpha", ".intern", "x.png"), "PNG");
    const rights = publicWikiRights("*");
    for (const options of [{ readBoundary: readBoundaryFromRights(rights.actor, rights, wikiPageArea) }, {}]) {
      const previews = await describePageResources(root, page, options);
      expect(previews).toHaveLength(4);
      const absent = { ...previews[3]!, reference: null };
      for (const preview of previews) expect({ ...preview, reference: null }).toEqual(absent);
    }
  });
});

describe("the lint does not tell whether a file below a dot segment exists (#961)", () => {
  test("existing and absent targets are both reported as broken links, with and without a boundary", async () => {
    const own = await mkdtemp(join(tmpdir(), "bloommd-wiki-dot-"));
    try {
      await mkdir(join(own, ".bloommd"), { recursive: true });
      await mkdir(join(own, "alpha", ".intern"), { recursive: true });
      await writeFile(join(own, ".bloommd", "agents.pdf"), "PDF");
      await writeFile(join(own, "alpha", ".intern", "x.png"), "PNG");
      await writeFile(join(own, "alpha", "offen.png"), "PNG");
      // Lint targets are relative to the page: start.md points into the root, alpha/seite.md below alpha/.
      const targets = [".intern/x.png", ".intern/fehlt.png", "./.intern/x.png"];
      await writeFile(join(own, "start.md"), "---\ntype: concept\n---\n![A](.bloommd/agents.pdf) ![B](.bloommd/fehlt.pdf)\n");
      await writeFile(join(own, "alpha", "seite.md"), `---\ntype: concept\n---\n${targets.map((target) => `![x](${target})`).join(" ")} ![O](offen.png)\n`);
      const rights = publicWikiRights("*");
      // A target that is also a source with a current hash must not count as present either.
      const hashed = Object.fromEntries([".bloommd/agents.pdf", ".intern/x.png", "./.intern/x.png"].map((target) => [target, "sha256:abc"]));
      for (const options of [{ readBoundary: readBoundaryFromRights(rights.actor, rights, wikiPageArea) }, {}]) {
        for (const sourceHashes of [{}, hashed]) {
          const broken = (await lintWikiBundle(own, sourceHashes, {}, options)).filter((issue) => issue.code === "broken-link");
          expect(broken.map((issue) => `${issue.path} ${issue.relatedPath}`).sort()).toEqual(
            ["start.md .bloommd/agents.pdf", "start.md .bloommd/fehlt.pdf", ...targets.map((target) => `alpha/seite.md ${target}`)].sort(),
          );
        }
      }
    } finally {
      await rm(own, { recursive: true, force: true });
    }
  });
});

describe("references from a readable page to files of another area", () => {
  const page = { content: "![Bild](beta/bild.png) und ![Offen](alpha/bild.png) und ![Nichts](beta/gibt-es-nicht.png)" };

  test("a file of a hidden area is reported like a file that does not exist: no size, no path", async () => {
    await writeFile(join(root, "beta", "bild.png"), "PNG-BETA");
    await writeFile(join(root, "alpha", "bild.png"), "PNG-ALPHA");
    const boundary = readBoundaryFromRights("A", { access: "kein", areas: { alpha: "read" } }, wikiPageArea);
    const previews = await describePageResources(root, page, { readBoundary: boundary });
    const [hidden, open, absent] = previews;
    expect(hidden).toMatchObject({ availability: "missing", resolvedPath: null, byteSize: null });
    expect({ ...hidden, reference: null }).toEqual({ ...absent, reference: null });
    expect(open).toMatchObject({ availability: "available", resolvedPath: "alpha/bild.png" });
  });

  test("a person (no boundary) still sees the file", async () => {
    expect((await describePageResources(root, page))[0]).toMatchObject({ availability: "available", byteSize: 8 });
  });
});

describe("publicWikiRights: the anonymous reader gets nothing unless released", () => {
  test("unset and empty release nothing", () => {
    expect(publicWikiRights(undefined)).toMatchObject({ access: "kein", areas: {} });
    expect(publicWikiRights(" , ")).toMatchObject({ access: "kein", areas: {} });
  });
  test("an entry without a folder name does not release the top level (#962)", () => {
    for (const spec of ["/", "//", "/.", "\\", ".", "./", "/ /"]) {
      const rights = publicWikiRights(spec);
      expect(rights).toMatchObject({ access: "kein", areas: {} });
      expect(readBoundaryFromRights(rights.actor, rights, wikiPageArea).canRead("start.md")).toBe(false);
    }
    expect(publicWikiRights("/, alpha").areas).toEqual({ alpha: "read" });
  });
  test("a list releases those areas for reading, `*` the whole bundle", () => {
    expect(publicWikiRights("alpha, gamma/sub/")).toMatchObject({ access: "kein", areas: { alpha: "read", "gamma/sub": "read" } });
    expect(publicWikiRights("*")).toMatchObject({ access: "read" });
  });
  test("through the filter: a listed area is the whole bundle the reader gets", async () => {
    const rights = publicWikiRights("alpha");
    const view = restrictWikiBundle(await readWikiBundle(root), readBoundaryFromRights(rights.actor, rights, wikiPageArea));
    expect(view.bundle.pages.map((entry) => entry.path)).toEqual([pagePath("alpha")]);
  });
});
