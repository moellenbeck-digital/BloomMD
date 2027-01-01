/**
 * Bereichsrechte im Wiki-Bundle (#950): jede Schreibweise eines Pfads wird vor der Rechteprüfung gleich eingeordnet,
 * und eine defekte Seite in einem gesperrten Bereich hat keine Wirkung auf den Akteur.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWikiBundleFor } from "./wiki";
import { callWikiAgentTool, type WikiAgentRights } from "./wiki-agent";
import { normalizeWikiPath, publicWikiBoundary, wikiPageArea } from "./wiki-boundary";
import { describePageResources } from "./wiki-preview";
import { readBoundaryFromRights } from "./read-boundary";

const MARK = "GEHEIMTEXT-9d41";
const OPEN_PAGE = "offen/seite.md";
const LOCKED_PAGE = "offen/gesperrt/seite.md";
const NFD_PAGE = "offen/tie\u0301f/seite.md"; // "tief" with a combining accent, spelled decomposed
const NFC_AREA = "offen/ti\u00e9f";

const page = (text: string): string => `---\ntype: concept\ntitle: ${text}\nsources:\n  - id: s\n    resource: q.md\n---\n# ${text}\n\n${text}\n`;

// The actor reads everything below `offen`, except `offen/gesperrt` and the accented sub-area.
const rights: WikiAgentRights = { actor: "t", access: "kein", areas: { offen: "write", "offen/gesperrt": "kein", [NFC_AREA]: "kein" } };

const VARIANTS = [
  "offen/gesperrt/seite.md",
  "offen/./gesperrt/seite.md",
  "./offen/gesperrt/seite.md",
  "offen//gesperrt/seite.md",
  "offen/gesperrt//seite.md",
  "offen/gesperrt/./seite.md",
  "offen/./gesperrt/./seite.md",
  "offen\\gesperrt\\seite.md",
  "offen\\.\\gesperrt\\seite.md",
  "OFFEN/Gesperrt/seite.md",
  "Offen/./GESPERRT/seite.md",
];

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-wiki-pfade-"));
  for (const dir of ["offen", "offen/gesperrt", "offen/defekt"]) await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, OPEN_PAGE), page("Offene Seite"));
  await writeFile(join(root, LOCKED_PAGE), page(MARK));
  await writeFile(join(root, "index.md"), "---\ntype: index\nokf_version: \"0.2\"\n---\n# Index\n");
  await writeFile(join(root, "log.md"), "# Log\n");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const body = (text: string): string => `---\ntype: concept\ntitle: Neu\nsources:\n  - id: s\n    resource: q.md\n---\n# Neu\n\n${text}\n`;

describe("normalizeWikiPath / wikiPageArea", () => {
  test("every spelling gives the same area", () => {
    for (const variant of VARIANTS.filter((entry) => !/[A-Z]/.test(entry))) {
      expect(normalizeWikiPath(variant)).toBe(LOCKED_PAGE);
      expect(wikiPageArea(variant)).toBe("offen/gesperrt");
    }
    expect(normalizeWikiPath("a/b/")).toBe("a/b");
    expect(normalizeWikiPath("/a//b")).toBe("/a/b");
    expect(normalizeWikiPath("../a")).toBe("../a");
  });
});

describe("path spellings meet the same right", () => {
  for (const variant of VARIANTS) {
    test(`get_page ${JSON.stringify(variant)} looks like a missing page`, async () => {
      const answer = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: variant }, { rights }).catch((error: Error) => ({ error: error.message }));
      expect(JSON.stringify(answer)).not.toContain(MARK);
      expect(answer).toEqual({ error: `Wiki page not found: ${variant}` });
    });

    test(`propose ${JSON.stringify(variant)} is refused without a trace of the page`, async () => {
      const answer = await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: variant, content: body("Änderung"), reason: "Test" }] }, { rights }).catch((error: Error) => ({ error: error.message }));
      expect(answer).toHaveProperty("error");
      expect(JSON.stringify(answer)).not.toContain(MARK);
      expect(JSON.stringify(answer)).not.toContain("sha256");
    });

    test(`apply ${JSON.stringify(variant)} is refused and the page stays as it was`, async () => {
      // A person (no rights) makes the proposal; the actor tries to apply it.
      const proposal = (await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: "offen/gesperrt/seite.md", content: body("Fremd"), reason: "Test" }] })).value as { changes: Array<{ path: string }> };
      const changed = { ...proposal, changes: proposal.changes.map((change) => ({ ...change, path: variant })) };
      const answer = await callWikiAgentTool(root, "knowledge_wiki_apply", { proposal: changed }, { rights }).catch((error: Error) => ({ error: error.message }));
      expect(answer).toHaveProperty("error");
      expect((answer as { error: string }).error).toContain("No right to write");
      expect(await readFile(join(root, LOCKED_PAGE), "utf8")).toContain(MARK);
    });
  }

  test("a readable page is still readable in another spelling", async () => {
    for (const variant of ["offen/seite.md", "./offen/seite.md", "offen/./seite.md", "offen//seite.md"]) {
      const answer = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: variant }, { rights });
      expect(JSON.stringify(answer)).toContain("Offene Seite");
    }
  });

  test("a path with `..` or an absolute path stays refused", async () => {
    for (const path of ["offen/../offen/gesperrt/seite.md", "../x.md", "/offen/seite.md", "C:/offen/seite.md"]) {
      const answer = await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path, content: body("x"), reason: "Test" }] }, { rights }).catch((error: Error) => ({ error: error.message }));
      expect(answer).toHaveProperty("error");
    }
  });

  test("a decomposed Unicode spelling of a locked area meets the same right", async () => {
    await mkdir(join(root, NFC_AREA), { recursive: true });
    await writeFile(join(root, NFC_AREA, "seite.md"), page(MARK));
    for (const path of [NFD_PAGE, `${NFC_AREA}/seite.md`, `offen/./${NFC_AREA.slice(6)}/seite.md`]) {
      const proposed = await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path, content: body("x"), reason: "Test" }] }, { rights }).catch((error: Error) => ({ error: error.message }));
      expect(proposed).toHaveProperty("error");
      expect(JSON.stringify(proposed)).not.toContain(MARK);
    }
  });

  test("the same change in the allowed area works (the check is not simply closed)", async () => {
    const answer = await callWikiAgentTool(root, "knowledge_wiki_propose", { changes: [{ path: "offen/./neu.md", content: body("ok"), reason: "Test" }] }, { rights });
    expect(JSON.stringify(answer)).toContain("offen/neu.md");
  });
});

describe("a broken page in a locked area has no effect on the actor", () => {
  const BROKEN = `---\ntype: concept\ntitle: [${MARK}\nsources: : :\n---\n# Kaputt ${MARK}\n`;

  test("status and get_page work, and no answer names the page or its text", async () => {
    await writeFile(join(root, "offen/gesperrt/kaputt.md"), BROKEN);
    try {
      const status = await callWikiAgentTool(root, "knowledge_wiki_status", {}, { rights });
      const got = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: OPEN_PAGE }, { rights });
      const missing = await callWikiAgentTool(root, "knowledge_wiki_get_page", { path: "offen/gesperrt/kaputt.md" }, { rights }).catch((error: Error) => ({ error: error.message }));
      for (const answer of [status, got, missing]) {
        expect(JSON.stringify(answer)).not.toContain(MARK);
      }
      // The refusal repeats the path the actor asked for itself; the other answers must not name the page at all.
      expect(JSON.stringify([status, got])).not.toContain("kaputt");
      expect(missing).toEqual({ error: "Wiki page not found: offen/gesperrt/kaputt.md" });
      expect((status.value as { pageCount: number }).pageCount).toBeGreaterThan(0);
    } finally {
      await rm(join(root, "offen/gesperrt/kaputt.md"), { force: true });
    }
  });

  test("an oversize page in a locked area does not stop the actor either", async () => {
    await writeFile(join(root, "offen/gesperrt/gross.md"), page(MARK) + "x".repeat(2 * 1024 * 1024));
    try {
      const status = await callWikiAgentTool(root, "knowledge_wiki_status", {}, { rights });
      expect(JSON.stringify(status)).not.toContain("gross");
    } finally {
      await rm(join(root, "offen/gesperrt/gross.md"), { force: true });
    }
  });

  test("a broken page in a readable area still fails the call (the actor may know about it)", async () => {
    await writeFile(join(root, "offen/defekt/kaputt.md"), BROKEN);
    try {
      await expect(readWikiBundleFor(root, readBoundaryFromRights("t", rights, wikiPageArea))).rejects.toThrow("offen/defekt/kaputt.md");
    } finally {
      await rm(join(root, "offen/defekt/kaputt.md"), { force: true });
    }
  });
});

describe("preview and public list use the same spelling rules", () => {
  test("a file of a locked area looks missing in every spelling", async () => {
    await writeFile(join(root, "offen/gesperrt/bild.png"), "PNG");
    await writeFile(join(root, "offen/bild.png"), "PNG");
    const content = "![a](offen/bild.png) ![b](offen/gesperrt/bild.png) ![c](offen/./gesperrt/bild.png) ![d](./offen/gesperrt/bild.png) ![e](offen//gesperrt/bild.png)";
    const previews = await describePageResources(root, { content }, { readBoundary: readBoundaryFromRights("t", rights, wikiPageArea) });
    const byTarget = new Map(previews.map((preview) => [preview.reference.target, preview]));
    expect(byTarget.get("offen/bild.png")?.availability).toBe("available");
    for (const target of ["offen/gesperrt/bild.png", "offen/./gesperrt/bild.png", "./offen/gesperrt/bild.png", "offen//gesperrt/bild.png"]) {
      expect(byTarget.get(target)).toMatchObject({ availability: "missing", byteSize: null, resolvedPath: null });
    }
  });

  test("the list of released areas is read like a path", () => {
    const { readBoundary } = publicWikiBoundary(" ./offen/ , team//intern ");
    expect(readBoundary.canRead("offen/seite.md")).toBe(true);
    expect(readBoundary.canRead("./offen/./seite.md")).toBe(true);
    expect(readBoundary.canRead("team/intern/seite.md")).toBe(true);
    expect(readBoundary.canRead("team/seite.md")).toBe(false);
    expect(publicWikiBoundary(undefined).readBoundary.canRead("offen/seite.md")).toBe(false);
    expect(publicWikiBoundary("").readBoundary.canRead("offen/seite.md")).toBe(false);
    expect(publicWikiBoundary("*").readBoundary.canRead("irgendwo/seite.md")).toBe(true);
  });
});
