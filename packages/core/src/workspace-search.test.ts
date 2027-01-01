import { describe, expect, test } from "bun:test";
import { unrestrictedReadBoundary } from "./read-boundary";
import { backlinksFor, searchWorkspace } from "./workspace-search";

const human = unrestrictedReadBoundary("Person");

const vault = [
  { path: "README.md", markdown: "# Übersicht\n\nEinstieg. Siehe [[Kapitel 1]].\n" },
  { path: "Buch/Kapitel 1.md", markdown: "# Kapitel 1\n\nDer Anfang mit [[Person]].\nEine zweite Zeile.\n" },
  { path: "Buch/Kapitel 2.md", markdown: "# Kapitel 2\n\nWeiter mit [[Person]] und [[Kapitel 1]].\n" },
  { path: "Personen/Person.md", markdown: "# Person\n\nOhne eigene Verweise.\n" },
  { path: "ohne-ueberschrift.md", markdown: "Nur ein Absatz über den Anfang.\n" },
];

describe("text search", () => {
  test("finds a title match and ranks it first", () => {
    const hits = searchWorkspace(vault, { readBoundary: human, text: "kapitel 1" });
    expect(hits[0]!.path).toBe("Buch/Kapitel 1.md");
    expect(hits[0]!.matchedOn).toContain("title");
  });

  test("finds a body match with its line and an excerpt", () => {
    const hits = searchWorkspace(vault, { readBoundary: human, text: "zweite zeile" });
    expect(hits[0]!.path).toBe("Buch/Kapitel 1.md");
    expect(hits[0]!.line).toBe(4);
    expect(hits[0]!.excerpt).toContain("zweite Zeile");
  });

  test("matches the path", () => {
    const hits = searchWorkspace(vault, { readBoundary: human, text: "personen/" });
    expect(hits.map((hit) => hit.path)).toEqual(["Personen/Person.md"]);
  });

  test("is case-insensitive", () => {
    expect(searchWorkspace(vault, { readBoundary: human, text: "ÜBERSICHT" })[0]!.path).toBe("README.md");
  });

  test("falls back to the filename when a document has no heading", () => {
    const hits = searchWorkspace(vault, { readBoundary: human, text: "ohne-ueberschrift" });
    expect(hits[0]!.title).toBe("ohne-ueberschrift");
  });

  test("a query matching nothing returns nothing", () => {
    expect(searchWorkspace(vault, { readBoundary: human, text: "zzz-nicht-vorhanden" })).toEqual([]);
  });

  test("respects a limit", () => {
    expect(searchWorkspace(vault, { readBoundary: human, text: "e", limit: 2 })).toHaveLength(2);
  });
});

describe("filters", () => {
  test("restricts to a folder", () => {
    const hits = searchWorkspace(vault, { readBoundary: human, folder: "Buch" });
    expect(hits.map((hit) => hit.path).sort()).toEqual(["Buch/Kapitel 1.md", "Buch/Kapitel 2.md"]);
  });

  test("a folder filter does not match a prefix of another folder name", () => {
    const tricky = [
      { path: "Buch/one.md", markdown: "# One" },
      { path: "Buchhaltung/two.md", markdown: "# Two" },
    ];
    expect(searchWorkspace(tricky, { readBoundary: human, folder: "Buch" }).map((hit) => hit.path)).toEqual(["Buch/one.md"]);
  });

  test("finds everything linking to a page", () => {
    const hits = searchWorkspace(vault, { readBoundary: human, linksTo: "Personen/Person.md" });
    expect(hits.map((hit) => hit.path).sort()).toEqual(["Buch/Kapitel 1.md", "Buch/Kapitel 2.md"]);
  });

  test("finds everything a page links to", () => {
    const hits = searchWorkspace(vault, { readBoundary: human, linkedFrom: "Buch/Kapitel 2.md" });
    expect(hits.map((hit) => hit.path).sort()).toEqual(["Buch/Kapitel 1.md", "Personen/Person.md"]);
  });

  test("combines a text query with a folder", () => {
    expect(searchWorkspace(vault, { readBoundary: human, text: "kapitel", folder: "Buch" })).toHaveLength(2);
    expect(searchWorkspace(vault, { readBoundary: human, text: "kapitel", folder: "Personen" })).toHaveLength(0);
  });

  test("an empty query returns every file", () => {
    expect(searchWorkspace(vault, { readBoundary: human })).toHaveLength(vault.length);
  });
});

describe("backlinks", () => {
  test("lists who links to a page, with the line and the raw link", () => {
    const entries = backlinksFor(vault, "Personen/Person.md");
    expect(entries.map((entry) => entry.path)).toEqual(["Buch/Kapitel 1.md", "Buch/Kapitel 2.md"]);
    expect(entries[0]).toMatchObject({ line: 3, raw: "[[Person]]", title: "Kapitel 1" });
  });

  test("a page nobody links to has no backlinks", () => {
    expect(backlinksFor(vault, "README.md")).toEqual([]);
  });

  test("ordering is stable", () => {
    const first = backlinksFor(vault, "Buch/Kapitel 1.md").map((entry) => `${entry.path}:${entry.line}`);
    expect(backlinksFor(vault, "Buch/Kapitel 1.md").map((entry) => `${entry.path}:${entry.line}`)).toEqual(first);
  });
});

/** Ticket #666: Z2 (validity of a card) in the file search, after the read boundary and before score and limit. */
describe("Z2: validity of a card (#666)", () => {
  const NOW = new Date("2026-12-06T10:00:00Z");
  const boundary = (canRead: (path: string) => boolean = () => true) => ({ actor: "Test", now: NOW, canRead });
  const card = (title: string, front = "") => `${front}# ${title}\n\nGemeinwort ${title}\n`;
  const files = [
    { path: "G-2.md", markdown: card("G-2", "---\nstatus: bestätigt\nstale_after: 2099-01-01\n---\n") },
    { path: "G-3.md", markdown: card("G-3", "---\nstatus: veraltet\nstale_after: 2020-01-01\n---\n") },
    { path: "Abgelaufen.md", markdown: card("Abgelaufen", "---\nreview_by: 2025-05-01\n---\n") },
    { path: "Ersetzt.md", markdown: card("Ersetzt", "---\nstatus: ersetzt\nreplaced_by: G-2.md\n---\n") },
    { path: "Verworfen.md", markdown: card("Verworfen", "---\nstatus: verworfen\n---\n") },
    { path: "Ohne.md", markdown: card("Ohne") },
  ];

  test("K1: expired and veraltet/ersetzt/verworfen files are no candidates by default", () => {
    const hits = searchWorkspace(files, { readBoundary: boundary(), text: "gemeinwort" });
    expect(hits.map((hit) => hit.path).sort()).toEqual(["G-2.md", "Ohne.md"]);
    for (const hit of hits) expect(hit.citation?.stale).toBeUndefined();
  });

  test("K6: a file without frontmatter, or with unrelated frontmatter, is valid", () => {
    const hits = searchWorkspace([{ path: "a.md", markdown: "# A\n\nGemeinwort\n" }, { path: "b.md", markdown: "---\ntitle: B\n---\n# B\n\nGemeinwort\n" }], { readBoundary: boundary(), text: "gemeinwort" });
    expect(hits).toHaveLength(2);
    expect(hits.every((hit) => hit.status === undefined && hit.expired === undefined)).toBe(true);
  });

  test("the cut-off is the day of readBoundary.now, not the clock", () => {
    const doc = [{ path: "x.md", markdown: card("X", "---\nreview_by: 2026-12-06\n---\n") }];
    expect(searchWorkspace(doc, { readBoundary: boundary(), text: "gemeinwort" })).toHaveLength(1);
    expect(searchWorkspace(doc, { readBoundary: { ...boundary(), now: new Date("2026-12-07T00:00:00Z") }, text: "gemeinwort" })).toEqual([]);
    expect(searchWorkspace(doc, { readBoundary: { ...boundary(), now: new Date("2020-01-01T00:00:00Z") }, text: "gemeinwort" })).toHaveLength(1);
  });

  test("K2: limit counts valid hits only", () => {
    // The stale files sort first by path; with the filter after the limit the cut would leave one valid hit.
    const many = [
      { path: "A1.md", markdown: card("A1", "---\nstatus: veraltet\n---\n") },
      { path: "A2.md", markdown: card("A2", "---\nstatus: veraltet\n---\n") },
      { path: "B1.md", markdown: card("B1") },
      { path: "B2.md", markdown: card("B2") },
    ];
    expect(searchWorkspace(many, { readBoundary: boundary(), text: "gemeinwort", limit: 2 }).map((hit) => hit.path)).toEqual(["B1.md", "B2.md"]);
  });

  test("K3: includeStale returns Z2 files marked on the hit and on the citation, valid files unmarked", () => {
    const hits = searchWorkspace(files, { readBoundary: boundary(), text: "gemeinwort", includeStale: true });
    expect(hits.map((hit) => hit.path).sort()).toEqual(["Abgelaufen.md", "Ersetzt.md", "G-2.md", "G-3.md", "Ohne.md", "Verworfen.md"]);
    const g3 = hits.find((hit) => hit.path === "G-3.md")!;
    expect(g3).toMatchObject({ status: "veraltet", stale_after: "2020-01-01", review_by: "2020-01-01", expired: true });
    expect(g3.citation?.stale).toEqual({ status: "veraltet", stale_after: "2020-01-01", review_by: "2020-01-01", expired: true });
    expect(hits.find((hit) => hit.path === "Abgelaufen.md")).toMatchObject({ review_by: "2025-05-01", expired: true });
    expect(hits.find((hit) => hit.path === "Ersetzt.md")?.replaced_by).toBe("G-2.md");
    expect(hits.find((hit) => hit.path === "Ersetzt.md")?.citation?.stale?.replaced_by).toBe("G-2.md");
    const g2 = hits.find((hit) => hit.path === "G-2.md")!;
    expect(g2.status).toBeUndefined();
    expect(g2.expired).toBeUndefined();
    expect(g2.citation?.stale).toBeUndefined();
  });

  test("K5: the boundary comes first — a Z2 card the actor may not read is absent even with includeStale", () => {
    const hits = searchWorkspace(files, { readBoundary: boundary((path) => path !== "G-3.md"), text: "gemeinwort", includeStale: true });
    expect(hits.map((hit) => hit.path)).not.toContain("G-3.md");
    expect(JSON.stringify(hits)).not.toContain("G-3");
    expect(hits).toHaveLength(5);
  });

  test("a Z2 file takes no part in the link filters", () => {
    const linked = [
      { path: "Ziel.md", markdown: "# Ziel\n" },
      { path: "Alt.md", markdown: "---\nstatus: veraltet\n---\n# Alt\n\n[[Ziel]]\n" },
      { path: "Neu.md", markdown: "# Neu\n\n[[Ziel]]\n" },
    ];
    expect(searchWorkspace(linked, { readBoundary: boundary(), linksTo: "Ziel.md" }).map((hit) => hit.path)).toEqual(["Neu.md"]);
    expect(searchWorkspace(linked, { readBoundary: boundary(), linksTo: "Ziel.md", includeStale: true }).map((hit) => hit.path)).toEqual(["Alt.md", "Neu.md"]);
  });

  test("folder queries without text are filtered too", () => {
    const folderFiles = [
      { path: "F/a.md", markdown: "---\nstatus: veraltet\n---\n# A\n" },
      { path: "F/b.md", markdown: "# B\n" },
    ];
    expect(searchWorkspace(folderFiles, { readBoundary: boundary(), folder: "F" }).map((hit) => hit.path)).toEqual(["F/b.md"]);
  });
});

test("body citation prefers Labor over a matching frontmatter source ID (W18)", () => {
 const markdown = "---\nsources:\n  - id: q-bodenlabor-web\n---\n# Bodenproben\n## Labor\nDie Proben gehen an ein Bodenlabor.";
 const hit = searchWorkspace([{path: "boden.md", markdown}], {readBoundary: human, text: "Bodenlabor"})[0]!;
 expect(hit.citation?.section.heading).toBe("Labor");
 expect(hit.line).toBe(7);
});
