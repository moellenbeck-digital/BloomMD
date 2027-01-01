/** `[[Titel]]` links between cloud maps named `Area – Title.md`, with a stand-in server that applies read rights the way the API does. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessFor, cloudAreaOf } from "@bloommd/core/agent-ledger";
import { parseFile } from "@bloommd/core/parser";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore } from "./knowledge-store";

interface Server {
  maps: Record<string, string>;
  /** Areas the token may not see: left out of the list, not readable. */
  hidden?: string[];
  /** Maps that are listed but whose read fails. */
  failing?: string[];
  /** Areas the token loses right after the first list: still in that list, no longer readable. */
  revoked?: string[];
  /** Directory of a server with file storage: it answers with the absolute path as `filePath`. */
  root?: string;
}

function cloudService({ maps, hidden = [], failing = [], revoked = [], root }: Server) {
  const lost: string[] = [];
  const rights = () => ({ access: "read" as const, areas: Object.fromEntries([...hidden, ...lost].map((area) => [area, "kein" as const])) });
  const readable = (name: string) => accessFor(rights(), cloudAreaOf(name)) !== "kein";
  const fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === "/api/mindmaps/agent-access/rights") return Response.json({ unrestricted: false, rights: rights(), agent: "Test" });
    if (url.pathname === "/api/mindmaps") {
      const files = Object.keys(maps).filter(readable).map((filename) => ({ filename }));
      lost.push(...revoked);
      return Response.json({ files });
    }
    const requested = decodeURIComponent(url.pathname.slice("/api/mindmaps/".length));
    // Like the API: `.md` may be left out and the case may differ; the answer names the stored file.
    const filename = /\.(md|markdown)$/i.test(requested) ? requested : `${requested}.md`;
    const name = Object.keys(maps).find((entry) => entry.toLowerCase() === filename.toLowerCase());
    if (!name || !readable(name)) return new Response("{}", { status: 404 });
    if (failing.includes(name)) return new Response("{}", { status: 500 });
    const document = parseFile(name, maps[name]!);
    if (root) document.filePath = `${root}${name}`;
    return Response.json({ ...document, nodes: Object.fromEntries(document.nodes), storage: { version: 1 } });
  }) as typeof globalThis.fetch;
  return new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.bloommd.test", token: "t", workspaceId: "w1", stateDir: tmpdir(), fetch }), "Test");
}

const RULE = "Team – Lieferregel.md";
const TEMPLATE = "Team › Vorlagen – Angebot.md";
const base = {
  [RULE]: "# Lieferregel <!-- bloommd:id=bm-regel -->\n\n## Fristen\n",
  [TEMPLATE]: "# Angebot <!-- bloommd:id=bm-angebot -->\n\n## Basis <!-- bloommd:id=bm-basis -->\n\n[[Lieferregel#Fristen|Fristen]]\n",
};

const answers = async (server: Server, path = RULE) => {
  const service = cloudService(server);
  const today = "2026-01-15";
  return {
    backlinks: await service.backlinks(path),
    index: await service.workspaceIndex(undefined, { today }),
    ofRule: await service.workspaceIndex(path, { today }),
    ofTemplate: await service.workspaceIndex(TEMPLATE, { today }),
  };
};

describe("cloud title links", () => {
  test("backlinks name every template that links the rule by title", async () => {
    const { backlinks, index, ofRule } = await answers({ maps: base });
    expect(backlinks.backlinks).toEqual([
      { path: TEMPLATE, area: "Team/Vorlagen", title: "Angebot", nodeId: "bm-basis", nodeTitle: "Basis", line: expect.any(Number), link: "[[Lieferregel#Fristen|Fristen]]" },
    ]);
    expect(index.summary.links).toBe(1);
    expect(index.findings).toEqual([]);
    expect(ofRule.headings?.find((heading) => heading.title === "Fristen")?.backlinks.count).toBe(1);
  });

  test("a different spelling of the requested file name does not make the title ambiguous", async () => {
    const service = cloudService({ maps: base });
    expect((await service.backlinks(RULE.toLowerCase())).backlinks.map((entry) => entry.path)).toEqual([TEMPLATE]);
  });

  test("two readable maps with the same title are ambiguous, not guessed", async () => {
    const { backlinks, index } = await answers({ maps: { ...base, "Archiv – Lieferregel.md": "# Lieferregel\n" } });
    expect(backlinks.backlinks).toEqual([]);
    expect(index.summary.links).toBe(0);
    expect(index.findings.map((finding) => finding.path)).toEqual([TEMPLATE]);
  });

  test("an unreadable map with the same title changes nothing", async () => {
    const without = await answers({ maps: base, hidden: ["Intern"] });
    const withHidden = await answers({
      maps: {
        ...base,
        "Intern – Lieferregel.md": "# Lieferregel\n",
        "Lieferregel.md": "---\nbloommd:\n  status: veraltet\n---\n# Lieferregel\n",
        "Intern – Notiz.md": "# Notiz\n\n[[Lieferregel]]\n[[Team – Lieferregel]]\n",
      },
      hidden: ["Intern", ""],
    });
    expect(withHidden).toEqual(without);
    expect(without.backlinks.backlinks).toHaveLength(1);
    expect(JSON.stringify(withHidden)).not.toContain("Intern");
  });

  test("an unreadable map is neither a target nor a source", async () => {
    const maps = { ...base, "Intern – Preisliste.md": "# Preisliste\n\n[[Lieferregel]]\n", [TEMPLATE]: `${base[TEMPLATE]}\n[[Preisliste]]\n` };
    const { backlinks, index } = await answers({ maps, hidden: ["Intern"] });
    expect(backlinks.backlinks.map((entry) => entry.path)).toEqual([TEMPLATE]);
    expect(index.summary.links).toBe(1);
    expect(JSON.stringify({ backlinks, index })).not.toContain("Intern");
    await expect(cloudService({ maps, hidden: ["Intern"] }).backlinks("Intern – Preisliste.md")).rejects.toThrow();
  });

  test("a failed read does not turn an ambiguous title into a unique one", async () => {
    const maps = { ...base, "Archiv – Lieferregel.md": "# Lieferregel\n" };
    const { backlinks, index } = await answers({ maps, failing: ["Archiv – Lieferregel.md"] });
    expect(backlinks.backlinks).toEqual([]);
    expect(index.summary.links).toBe(0);
    expect(JSON.stringify(index)).not.toContain("Archiv");
  });

  test("a same title whose read right is revoked after the list does not count", async () => {
    const today = "2026-01-15";
    const maps = { ...base, "Archiv – Lieferregel.md": "# Lieferregel\n" };
    const after = () => cloudService({ maps, revoked: ["Archiv"] });
    const backlinks = await after().backlinks(RULE);
    const index = await after().workspaceIndex(undefined, { today });
    expect(backlinks).toEqual(await cloudService({ maps: base }).backlinks(RULE));
    expect(index).toEqual(await cloudService({ maps: base }).workspaceIndex(undefined, { today }));
    expect(index.summary.links).toBe(1);
    expect(JSON.stringify({ backlinks, index })).not.toContain("Archiv");
  });

  test("titles with a dot are found in backlinks", async () => {
    const release = "Team – Release 2.0.md";
    const service = cloudService({ maps: { [release]: "# Release 2.0\n", "Team – Plan.md": "# Plan\n\n[[Release 2.0]]\n![[bild.png]]\n" } });
    expect((await service.backlinks(release)).backlinks.map((entry) => entry.link)).toEqual(["[[Release 2.0]]"]);
    const index = await service.workspaceIndex();
    expect(index.summary.links).toBe(1);
    expect(index.findings).toEqual([]);
  });

  for (const [label, requested] of [["without .md", "Team – Lieferregel"], ["without .md and in lower case", "team – lieferregel"]] as const) {
    test(`a requested path ${label} answers like the stored one`, async () => {
      const today = "2026-01-15";
      const service = cloudService({ maps: base });
      expect(await service.backlinks(requested)).toEqual(await service.backlinks(RULE));
      expect(await service.workspaceIndex(requested, { today })).toEqual(await service.workspaceIndex(RULE, { today }));
    });
  }

  for (const root of ["/srv/data/maps/", "C:\\data\\maps\\"]) {
    test(`an absolute server path (${root}) is not used as the map name`, async () => {
      const plain = await answers({ maps: base });
      const absolute = await answers({ maps: base, root });
      expect(absolute).toEqual(plain);
      expect(JSON.stringify(absolute)).not.toContain("data");
    });
  }

  test("leaving out .md does not open an unreadable map", async () => {
    const service = cloudService({ maps: { ...base, "Intern – Preisliste.md": "# Preisliste\n" }, hidden: ["Intern"] });
    await expect(service.backlinks("Intern – Preisliste")).rejects.toThrow();
    await expect(service.workspaceIndex("Intern – Preisliste")).rejects.toThrow();
  });
});

describe("vault links are unchanged", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = "";
  });

  test("a file name with a dash is not read as area and title", async () => {
    root = await mkdtemp(join(tmpdir(), "bloommd-title-links-"));
    await mkdir(join(root, "Team"), { recursive: true });
    await writeFile(join(root, "Team", RULE), "# Lieferregel\n");
    await writeFile(join(root, "Team", "Angebot.md"), "# Angebot\n\n[[Lieferregel]]\n");
    const service = new KnowledgeService(new VaultKnowledgeStore(root), "Test");
    expect((await service.backlinks(`Team/${RULE}`)).backlinks).toEqual([]);
    expect((await service.workspaceIndex()).summary.links).toBe(0);
  });
});
