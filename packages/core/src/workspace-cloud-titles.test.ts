import { describe, expect, test } from "bun:test";
import { buildWorkspaceGraph, type ReferenceEdge, type WorkspaceFileInput, type WorkspaceGraphCache } from "./workspace-graph";
import { buildWorkspaceIndex } from "./workspace-index";
import { backlinksFor, searchWorkspace } from "./workspace-search";
import { unrestrictedReadBoundary } from "./read-boundary";

const file = (path: string, markdown = "# Seite\n"): WorkspaceFileInput => ({ path, markdown });
const references = (files: WorkspaceFileInput[], source: string, cloudTitles = true, unreadPaths?: string[]) =>
  buildWorkspaceGraph(files, undefined, { cloudTitles, unreadPaths }).edges.filter(
    (edge): edge is ReferenceEdge => edge.kind === "reference" && edge.source === `file:${source}`,
  );

describe("cloud title links", () => {
  const rule = "Team – Lieferregel.md";
  const source = "Team – Vorlage.md";

  test("resolves a bare title, with anchor and alias", () => {
    const files = [file(rule, "# Lieferregel\n\n## Fristen\n"), file(source, "# Vorlage\n\n[[Lieferregel]]\n[[Lieferregel#Fristen]]\n[[lieferregel|die Regel]]\n")];
    const edges = references(files, source);
    expect(edges.map((edge) => [edge.resolution, edge.target, edge.anchor])).toEqual([
      ["resolved", `file:${rule}`, null],
      ["resolved", `file:${rule}`, "Fristen"],
      ["resolved", `file:${rule}`, null],
    ]);
  });

  test("resolves a title below a sub-area", () => {
    const nested = "Team › Einkauf – Lieferregel.md";
    expect(references([file(nested), file(source, "[[Lieferregel]]\n")], source)[0]).toMatchObject({ resolution: "resolved", target: `file:${nested}` });
  });

  test("reports two maps with the same title as ambiguous", () => {
    const other = "Archiv – Lieferregel.md";
    const edge = references([file(rule), file(other), file(source, "[[Lieferregel]]\n")], source)[0]!;
    expect(edge).toMatchObject({ resolution: "ambiguous", target: null });
    expect([...(edge.candidates ?? [])].sort()).toEqual([other, rule]);
  });

  test("an exact file name wins over a title", () => {
    const files = [file("Lieferregel.md"), file(rule), file(source, "[[Lieferregel]]\n")];
    expect(references(files, source)[0]).toMatchObject({ resolution: "resolved", target: "file:Lieferregel.md" });
  });

  test("the title is everything behind the first separator", () => {
    const dashed = "Team – Lieferregel – Entwurf.md";
    const files = [file(dashed), file(source, "[[Lieferregel – Entwurf]]\n[[Entwurf]]\n[[Lieferregel]]\n")];
    expect(references(files, source).map((edge) => edge.resolution)).toEqual(["resolved", "broken", "broken"]);
  });

  test("compares the title literally, without sanitising the link text", () => {
    const files = [file("Team – Soll-Ist.md"), file(source, "[[Soll:Ist]]\n[[Soll-Ist]]\n")];
    expect(references(files, source).map((edge) => edge.resolution)).toEqual(["broken", "resolved"]);
  });

  test("leaves targets with a path alone", () => {
    const files = [file(rule), file(source, "[[Archiv/Lieferregel]]\n[Regel](./Lieferregel.md)\n")];
    expect(references(files, source).map((edge) => edge.resolution)).toEqual(["broken", "broken"]);
  });

  test("does not call a title unique while a matching map could not be read", () => {
    const files = [file(rule), file(source, "[[Lieferregel]]\n")];
    expect(references(files, source, true, ["Archiv – Lieferregel.md"])[0]).toMatchObject({ resolution: "broken", target: null });
    expect(references(files, source, true, ["Lieferregel.md"])[0]).toMatchObject({ resolution: "broken", target: null });
    expect(references(files, source, true, ["Archiv – Preisliste.md"])[0]).toMatchObject({ resolution: "resolved" });
  });

  test("stays off without the option", () => {
    const files = [file(rule), file(source, "[[Lieferregel]]\n")];
    expect(references(files, source, false)[0]).toMatchObject({ resolution: "broken" });
    expect(buildWorkspaceGraph(files).edges.filter((edge) => edge.kind === "reference")).toEqual([expect.objectContaining({ resolution: "broken" })]);
    expect(backlinksFor(files, rule)).toEqual([]);
    expect(buildWorkspaceIndex(files).summary.links).toBe(0);
  });

  test("a graph cache does not carry the option over", () => {
    const files = [file(rule), file(source, "[[Lieferregel]]\n")];
    const cache: WorkspaceGraphCache = { files: new Map() };
    const resolution = (options?: { cloudTitles: boolean }) =>
      buildWorkspaceGraph(files, cache, options).edges.find((edge): edge is ReferenceEdge => edge.kind === "reference")!.resolution;
    expect(resolution()).toBe("broken");
    expect(resolution({ cloudTitles: true })).toBe("resolved");
    expect(resolution()).toBe("broken");
  });

  test("backlinks and the index use the same resolution", () => {
    const files = [file(rule, "# Lieferregel\n"), file(source, "# Vorlage\n\n[[Lieferregel]]\n")];
    expect(backlinksFor(files, rule, { cloudTitles: true })).toEqual([{ path: source, title: "Vorlage", line: 3, raw: "[[Lieferregel]]" }]);
    const index = buildWorkspaceIndex(files, { cloudTitles: true });
    expect(index.summary.links).toBe(1);
    expect(index.findings).toEqual([]);
  });
});

describe("cloud titles with a dot", () => {
  const source = "Team – Vorlage.md";
  const meeting = "Team – Treffen 11.12.2026.md";
  const release = "Team – Release 2.0.md";

  test("resolves them like any title, with anchor and alias, and by full name", () => {
    const files = [file(meeting), file(release), file(source, "[[Treffen 11.12.2026]]\n[[Release 2.0#Fristen|Fristen]]\n[[Team – Release 2.0]]\n")];
    expect(references(files, source).map((edge) => [edge.resolution, edge.target])).toEqual([
      ["resolved", `file:${meeting}`],
      ["resolved", `file:${release}`],
      ["resolved", `file:${release}`],
    ]);
    expect(backlinksFor(files, release, { cloudTitles: true }).map((entry) => entry.line)).toEqual([2, 3]);
  });

  test("two maps with the same title are ambiguous", () => {
    const files = [file(release), file("Archiv – Release 2.0.md"), file(source, "[[Release 2.0]]\n")];
    expect(references(files, source)[0]).toMatchObject({ resolution: "ambiguous", target: null });
  });

  test("stays unresolved while a matching map could not be read", () => {
    const files = [file(release), file(source, "[[Release 2.0]]\n")];
    expect(references(files, source, true, ["Archiv – Release 2.0.md"])[0]).toMatchObject({ resolution: "broken", target: null });
  });

  test("attachments without a matching map stay out of the graph", () => {
    const files = [file(release), file(source, "[[bild.png]]\n![[bild.png]]\n[[Anhang/liste.xlsx]]\n[[Release 3.0]]\n")];
    expect(references(files, source)).toEqual([]);
    expect(buildWorkspaceIndex(files, { cloudTitles: true }).findings).toEqual([]);
  });

  test("Markdown links to files and PDF page links are left alone", () => {
    const files = [file(release), file("Team – Handbuch.pdf.md"), file(source, "[Datei](Release%202.0)\n[[Handbuch.pdf#page=2]]\n")];
    expect(references(files, source)).toEqual([]);
  });

  test("stays off without the option", () => {
    const files = [file(release), file("Release 2.0.md"), file(source, "[[Release 2.0]]\n")];
    expect(references(files, source, false)).toEqual([]);
  });
});

describe("titles without BloomMD comments", () => {
  const files = [
    file("regel.md", "# Regel <!-- bloommd:id=bm-aaa -->\n"),
    file("vorlage.md", "# Vorlage Angebot <!-- bloommd:id=bm-bbb -->\n\n[[regel]]\n"),
  ];

  test("in backlinks", () => {
    expect(backlinksFor(files, "regel.md")[0]?.title).toBe("Vorlage Angebot");
  });

  test("in search hits", () => {
    const hits = searchWorkspace(files, { text: "Angebot", readBoundary: unrestrictedReadBoundary("test") });
    expect(hits[0]?.title).toBe("Vorlage Angebot");
  });

  test("a heading that is only a comment falls back to the file name", () => {
    const only = [file("regel.md"), file("leer.md", "# <!-- bloommd:id=bm-ccc -->\n\n[[regel]]\n")];
    expect(backlinksFor(only, "regel.md")[0]?.title).toBe("leer");
  });
});
