import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashWikiContent, initWikiBundle, regenerateWikiIndex } from "@bloommd/core/wiki";
import { GET } from "./route";

const ENV_KEYS = ["BLOOMMD_WIKI_DIR", "BLOOMMD_WIKI_PUBLIC", "BLOOMMD_WIKI_SOURCES_DIR", "BLOOMMD_WIKI_SOURCE_HASHES", "BLOOMMD_WIKI_PUBLIC_AREAS"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const roots: string[] = [];
let bundle = "";
let sources = "";

interface Citation { resource: string; drifted: boolean; unknown: boolean; sourceState?: string }
interface Body {
  sourceVerification: string;
  sourceMode: string;
  status: { staleSourceCount: number; missingSourceFileCount: number; unmonitoredSourceCount: number; issueCount: number };
  pages: Array<{ path: string; issues: string[]; citations: Citation[]; citationSummary: { changed?: number; missing?: number } }>;
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

const cite = (resource: string, content: string) => `  - id: ${JSON.stringify(`id:${resource}`)}\n    resource: ${JSON.stringify(resource)}\n    contentHash: ${JSON.stringify(hashWikiContent(content))}`;

beforeEach(async () => {
  bundle = await tempDir("bloommd-wiki-");
  sources = await tempDir("bloommd-sources-");
  await initWikiBundle(bundle, "Wiki");
  await writeFile(join(sources, "same.md"), "same");
  await writeFile(join(sources, "edited.md"), "edited now");
  await writeFile(join(bundle, "concepts", "p.md"), `---\ntype: concept\nsources:\n${cite("same.md", "same")}\n${cite("edited.md", "edited")}\n${cite("gone.md", "gone")}\n${cite("https://example.com/x", "web")}\n---\n# P\n`);
  await writeFile(join(bundle, "concepts", "q.md"), `---\ntype: concept\nsources:\n${cite("same.md", "same")}\n---\n# Q\n`);
  await regenerateWikiIndex(bundle);
  process.env.BLOOMMD_WIKI_DIR = bundle;
  process.env.BLOOMMD_WIKI_PUBLIC = "1";
  // The tests below read the whole bundle; the area rights have their own tests at the end of this file.
  process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "*";
  delete process.env.BLOOMMD_WIKI_SOURCES_DIR;
  delete process.env.BLOOMMD_WIKI_SOURCE_HASHES;
});

afterEach(async () => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const read = async (): Promise<Body> => (await GET()).json() as Promise<Body>;

describe("BLOOMMD_WIKI_SOURCES_DIR", () => {
  test("shows changed and missing sources per page and citation, and leaves untouched pages alone", async () => {
    process.env.BLOOMMD_WIKI_SOURCES_DIR = sources;
    const body = await read();
    expect(body.sourceMode).toBe("live");
    expect(body.sourceVerification).toBe("verified");
    expect(body.status).toMatchObject({ staleSourceCount: 1, missingSourceFileCount: 1, unmonitoredSourceCount: 1 });

    const p = body.pages.find((page) => page.path === "concepts/p.md")!;
    expect(p.citations.map((citation) => [citation.resource, citation.sourceState])).toEqual([
      ["same.md", "ok"],
      ["edited.md", "changed"],
      ["gone.md", "missing"],
      ["https://example.com/x", "unmonitored"],
    ]);
    expect(p.citationSummary).toMatchObject({ changed: 1, missing: 1 });
    expect(p.issues).toEqual(["stale-source", "missing-source"]);

    const q = body.pages.find((page) => page.path === "concepts/q.md")!;
    expect(q.issues).toEqual([]);
    expect(q.citationSummary).toMatchObject({ changed: 0, missing: 0 });
  });

  test("picks up a change on the next request and does not reread an unchanged file", async () => {
    process.env.BLOOMMD_WIKI_SOURCES_DIR = sources;
    expect((await read()).status.staleSourceCount).toBe(1);

    // Same size and modification time: the cached hash stands, which proves the file was not read again.
    const file = join(sources, "same.md");
    const before = new Date("2026-01-01T00:00:00Z");
    await utimes(file, before, before);
    await read();
    await writeFile(file, "SAME");
    await utimes(file, before, before);
    expect((await read()).status.staleSourceCount).toBe(1);

    await writeFile(file, "same but longer");
    // `same.md` is cited by two pages, so its drift counts once per page.
    expect((await read()).status.staleSourceCount).toBe(3);

    await writeFile(join(sources, "gone.md"), "gone");
    expect((await read()).status.missingSourceFileCount).toBe(0);
  });

  test("wins over the hash file when both are set", async () => {
    const hashFile = join(await tempDir("bloommd-hashes-"), "hashes.json");
    await writeFile(hashFile, JSON.stringify({ "id:edited.md": hashWikiContent("edited"), "id:gone.md": hashWikiContent("gone") }));
    process.env.BLOOMMD_WIKI_SOURCE_HASHES = hashFile;
    process.env.BLOOMMD_WIKI_SOURCES_DIR = sources;
    const body = await read();
    expect(body.sourceMode).toBe("live");
    expect(body.status.staleSourceCount).toBe(1);
  });

  test("a configured path that is not a folder falls back to 'unavailable' instead of reporting every source missing", async () => {
    process.env.BLOOMMD_WIKI_SOURCES_DIR = join(sources, "nope");
    const body = await read();
    expect(body.sourceMode).toBe("none");
    expect(body.sourceVerification).toBe("unavailable");
    expect(body.status.missingSourceFileCount).toBe(0);
  });
});

describe("without BLOOMMD_WIKI_SOURCES_DIR", () => {
  test("the hash file works as before and no citation carries a live state", async () => {
    const hashFile = join(await tempDir("bloommd-hashes-"), "hashes.json");
    await writeFile(hashFile, JSON.stringify({ "id:edited.md": hashWikiContent("edited now") }));
    process.env.BLOOMMD_WIKI_SOURCE_HASHES = hashFile;
    const body = await read();
    expect(body.sourceMode).toBe("hash-file");
    expect(body.status.missingSourceFileCount).toBe(0);
    expect(body.pages.flatMap((page) => page.citations).every((citation) => citation.sourceState === undefined)).toBe(true);
    expect(body.pages.find((page) => page.path === "concepts/p.md")!.citations.find((citation) => citation.resource === "edited.md")!.drifted).toBe(true);
  });

  test("no configuration reports no verification, as today", async () => {
    const body = await read();
    expect(body.sourceMode).toBe("none");
    expect(body.sourceVerification).toBe("unavailable");
  });
});

test("stays off unless the public Wiki is enabled", async () => {
  delete process.env.BLOOMMD_WIKI_PUBLIC;
  process.env.BLOOMMD_WIKI_SOURCES_DIR = sources;
  expect((await GET()).status).toBe(404);
});

describe("BLOOMMD_WIKI_PUBLIC_AREAS: the anonymous reader sees only released areas (#950)", () => {
  const AREAS = ["offen", "intern", "team"] as const;
  const marker = (area: string): string => `CANARY<${area}>`;

  beforeEach(async () => {
    for (const area of AREAS) {
      await mkdir(join(bundle, area), { recursive: true });
      await writeFile(join(sources, `${area}.md`), `Quelle ${marker(area)}`);
      await writeFile(join(bundle, area, "seite.md"), `---\ntype: concept\ntitle: Titel ${marker(area)}\nsources:\n${cite(`${area}.md`, `Quelle ${marker(area)}`)}\n---\n# Titel ${marker(area)}\n\nText ${marker(area)} mit ![Bild](${area}/bild.png).\n`);
      await writeFile(join(bundle, area, "bild.png"), `PNG-${area}`);
    }
    await regenerateWikiIndex(bundle);
    process.env.BLOOMMD_WIKI_SOURCES_DIR = sources;
  });

  /** Whole response as text: a canary of a withheld area must not appear anywhere (pages, index, log, graph, status, citations, previews). */
  const leaked = async (released: string[]): Promise<string[]> => {
    const text = JSON.stringify(await read());
    return AREAS.filter((area) => !released.includes(area)).flatMap((area) => [marker(area), `${area}/seite.md`, `${area}/bild.png`, `${area}.md`].filter((trace) => text.includes(trace)));
  };

  test("unset: nothing is released, the bundle is empty and nothing of the pages shows", async () => {
    delete process.env.BLOOMMD_WIKI_PUBLIC_AREAS;
    const body = await read();
    expect(body.pages).toEqual([]);
    expect(body.status).toMatchObject({ pageCount: 0, sourceCount: 0 });
    expect(await leaked([])).toEqual([]);
  });

  test("a list releases exactly those areas, in every part of the answer", async () => {
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "offen, team";
    const body = await read();
    expect(body.pages.map((page) => page.path).sort()).toEqual(["offen/seite.md", "team/seite.md"]);
    expect(await leaked(["offen", "team"])).toEqual([]);
  });

  test("the replacement page is named only when the reader sees it; a missing one looks the same (#1464)", async () => {
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "offen, team";
    for (const [target, shown] of [["/team/seite.md", "team/seite.md"], ["/intern/seite.md", null], ["/team/fehlt.md", null], ["https://example.org/neu", "https://example.org/neu"]] as const) {
      await writeFile(join(bundle, "offen", "alt.md"), `---\ntype: concept\ntitle: Alt\nstatus: deprecated\nsuperseded_by: "${target}"\n---\n# Alt\n`);
      const page = (await read()).pages.find((entry) => entry.path === "offen/alt.md") as unknown as { supersededBy: string | null };
      expect([target, page.supersededBy]).toEqual([target, shown]);
      expect(await leaked(["offen", "team"])).toEqual([]);
    }
  });

  test("`*` releases the whole bundle (the earlier behavior, now stated by the operator)", async () => {
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "*";
    expect((await read()).pages.length).toBeGreaterThanOrEqual(AREAS.length);
    expect(await leaked([...AREAS])).toEqual([]);
  });

  test("counter-check: with `*` the leak finder does find a canary of an area that is withheld for another reader", async () => {
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "*";
    expect((await leaked(["offen"])).length).toBeGreaterThan(0);
  });
});

describe("public Wiki: broken pages and path spellings (#950)", () => {
  const SECRET = "GEHEIM-TEXT-77";
  const BROKEN = `---\ntype: concept\ntitle: [${SECRET}\nsources: : :\n---\n# Kaputt ${SECRET}\n`;

  beforeEach(async () => {
    for (const area of ["offen", "intern"]) {
      await mkdir(join(bundle, area), { recursive: true });
      await writeFile(join(bundle, area, "bild.png"), `PNG-${area}`);
    }
    await writeFile(join(bundle, "offen", "seite.md"), `---\ntype: concept\ntitle: Offen\nsources:\n${cite("same.md", "same")}\n---\n# Offen\n\n![A](offen/bild.png) ![B](intern/bild.png) ![C](./intern/bild.png) ![D](intern/./bild.png) ![E](intern//bild.png)\n`);
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "offen";
  });

  test("a broken page in an area that is not released does not stop the answer and is not named", async () => {
    await writeFile(join(bundle, "intern", "kaputt.md"), BROKEN);
    const response = await GET();
    expect(response.status).toBe(200);
    const text = JSON.stringify(await response.json());
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("kaputt");
  });

  test("a broken page in a released area fails with the same general text, without cause", async () => {
    await writeFile(join(bundle, "offen", "kaputt.md"), BROKEN);
    const response = await GET();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ enabled: true, error: "Unable to read Wiki bundle." });
  });

  test("a file of an area that is not released looks missing in every path spelling", async () => {
    const page = (await read()).pages.find((entry) => entry.path === "offen/seite.md") as unknown as { previews: Array<{ reference: { target: string }; availability: string; byteSize: number | null }> };
    const byTarget = new Map(page.previews.map((preview) => [preview.reference.target, preview]));
    expect(byTarget.get("offen/bild.png")?.availability).toBe("available");
    for (const target of ["intern/bild.png", "./intern/bild.png", "intern/./bild.png", "intern//bild.png"]) {
      expect(byTarget.get(target)).toMatchObject({ availability: "missing", byteSize: null });
    }
  });
});

// #1374: with 1,000 pages the disk reads are most of the answer time, so a request reads each page once.
describe("GET /api/wiki reads", () => {
  test("reads every page file once per request", async () => {
    const reads = spyOn(fsPromises, "readFile");
    try {
      expect((await GET()).status).toBe(200);
      const count = (name: string) => reads.mock.calls.filter(([path]) => String(path).endsWith(join("concepts", name))).length;
      expect({ p: count("p.md"), q: count("q.md") }).toEqual({ p: 1, q: 1 });
    } finally {
      reads.mockRestore();
    }
  });
});
