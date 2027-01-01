import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initWikiBundle, regenerateWikiIndex } from "@bloommd/core/wiki";
import { GET } from "./route";

const ENV_KEYS = ["BLOOMMD_WIKI_DIR", "BLOOMMD_WIKI_PUBLIC", "BLOOMMD_WIKI_PUBLIC_AREAS", "BLOOMMD_WIKI_SOURCE_HASHES"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const AREAS = ["offen", "intern", "team"] as const;
const marker = (area: string): string => `CANARY<${area}>`;
let bundle = "";

interface Body {
  enabled: boolean;
  error?: string;
  index: string | null;
  log: string | null;
  pages: Array<{ path: string; supersededBy: string | null; previews: Array<{ reference: { target: string }; availability: string; byteSize: number | null }> }>;
  status: { pageCount: number };
}
const read = async (): Promise<Body> => (await GET()).json() as Promise<Body>;

beforeEach(async () => {
  bundle = await mkdtemp(join(tmpdir(), "bloommd-marketing-wiki-"));
  await initWikiBundle(bundle, "Wiki");
  for (const area of AREAS) {
    await mkdir(join(bundle, area), { recursive: true });
    await writeFile(join(bundle, area, "seite.md"), `---\ntype: concept\ntitle: Titel ${marker(area)}\nsources:\n  - id: s\n    resource: q.md\n---\n# Titel ${marker(area)}\n\nText ${marker(area)} ![Bild](${area}/bild.png) ![Bild](./${area}/bild.png)\n`);
    await writeFile(join(bundle, area, "bild.png"), `PNG-${area}`);
  }
  await regenerateWikiIndex(bundle);
  process.env.BLOOMMD_WIKI_DIR = bundle;
  process.env.BLOOMMD_WIKI_PUBLIC = "1";
  delete process.env.BLOOMMD_WIKI_PUBLIC_AREAS;
  delete process.env.BLOOMMD_WIKI_SOURCE_HASHES;
});

afterEach(async () => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  await rm(bundle, { recursive: true, force: true });
});

/** Whole answer as text: a trace of a withheld area must not appear anywhere (pages, index, log, graph, status, previews). */
const leaked = async (released: string[]): Promise<string[]> => {
  const text = JSON.stringify(await read());
  return AREAS.filter((area) => !released.includes(area)).flatMap((area) => [marker(area), `${area}/seite.md`, `${area}/bild.png`].filter((trace) => text.includes(trace)));
};

describe("marketing /api/wiki: the anonymous reader sees only released areas (#950)", () => {
  test("off without BLOOMMD_WIKI_PUBLIC", async () => {
    delete process.env.BLOOMMD_WIKI_PUBLIC;
    expect((await GET()).status).toBe(404);
  });

  test("unset list: nothing is released (default `kein`)", async () => {
    const body = await read();
    expect(body.pages).toEqual([]);
    expect(body.status.pageCount).toBe(0);
    expect(body.index).toBeNull();
    expect(body.log).toBeNull();
    expect(await leaked([])).toEqual([]);
  });

  test("a list releases exactly those areas, in every part of the answer, index and log are withheld", async () => {
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "offen, team";
    const body = await read();
    expect(body.pages.map((page) => page.path).sort()).toEqual(["offen/seite.md", "team/seite.md"]);
    expect(body.index).toBeNull();
    expect(body.log).toBeNull();
    expect(await leaked(["offen", "team"])).toEqual([]);
  });

  test("`*` releases the whole bundle", async () => {
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "*";
    const body = await read();
    expect(body.pages).toHaveLength(AREAS.length);
    expect(body.index).not.toBeNull();
    expect(await leaked([...AREAS])).toEqual([]);
  });

  test("the replacement page is named only when the reader sees it; a missing one looks the same (#1464)", async () => {
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "offen, team";
    for (const [target, shown] of [["/team/seite.md", "team/seite.md"], ["/intern/seite.md", null], ["/team/fehlt.md", null], ["https://example.org/neu", "https://example.org/neu"]] as const) {
      await writeFile(join(bundle, "offen", "alt.md"), `---\ntype: concept\ntitle: Alt\nstatus: deprecated\nsuperseded_by: "${target}"\n---\n# Alt\n`);
      const body = await read();
      expect([target, body.pages.find((page) => page.path === "offen/alt.md")?.supersededBy]).toEqual([target, shown]);
      expect(await leaked(["offen", "team"])).toEqual([]);
    }
  });

  test("a file of an area that is not released looks missing, also with `./`", async () => {
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "offen";
    const page = (await read()).pages.find((entry) => entry.path === "offen/seite.md")!;
    expect(page.previews).toHaveLength(2);
    expect(page.previews.every((preview) => preview.availability === "available")).toBe(true);
    await writeFile(join(bundle, "offen", "seite.md"), `---\ntype: concept\ntitle: Offen\n---\n# Offen\n\n![a](intern/bild.png) ![b](./intern/bild.png) ![c](intern/./bild.png)\n`);
    const changed = (await read()).pages.find((entry) => entry.path === "offen/seite.md")!;
    expect(changed.previews.map((preview) => [preview.availability, preview.byteSize])).toEqual([["missing", null], ["missing", null], ["missing", null]]);
  });

  test("a broken page of an area that is not released does not stop the answer; in a released area the body is general", async () => {
    process.env.BLOOMMD_WIKI_PUBLIC_AREAS = "offen";
    const broken = `---\ntype: concept\ntitle: [GEHEIM-55\nsources: : :\n---\n# Kaputt\n`;
    await writeFile(join(bundle, "intern", "kaputt.md"), broken);
    const ok = await GET();
    expect(ok.status).toBe(200);
    expect(JSON.stringify(await ok.json())).not.toContain("GEHEIM-55");
    await writeFile(join(bundle, "offen", "kaputt.md"), broken);
    const failed = await GET();
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ enabled: true, error: "Unable to read Wiki bundle." });
  });
});
