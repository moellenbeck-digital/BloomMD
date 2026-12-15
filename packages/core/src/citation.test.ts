import { describe, expect, test } from "bun:test";
import { knowledgeVersion } from "./agent-ledger";
import { fileCitation, frontmatterCitation, lineCitation, nodeCitations } from "./citation";
import { knowledgeNodeDetail, outlineMarkdown } from "./knowledge";
import { readBoundaryFromRights, unrestrictedReadBoundary } from "./read-boundary";
import { searchWorkspace } from "./workspace-search";

/** Ticket #667: the citation of a hit is built only from what the boundary allows, and it can be checked. */

const rights = { access: "read" as const, areas: { "Aaa-Privat": "kein" as const } };
const area = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const agent = () => readBoundaryFromRights("Agent B", rights, area);
const human = () => unrestrictedReadBoundary("Person");

const MAP = [
  "---",
  "title: Karte",
  "---",
  "# Karte <!-- bloommd:id=root -->",
  "",
  "## Abschnitt Eins <!-- bloommd:id=n1 -->",
  "",
  "Vorspann ohne Treffer.",
  "Hier steht das Gemeinwort mitten im Satz, damit ein Auszug entsteht.",
  "",
  "## Gemeinwort im Titel <!-- bloommd:id=n2 -->",
  "",
  "Kein Treffer im Text.",
  "",
].join("\n");

const document = (path: string, markdown = MAP) => ({ path, markdown, version: knowledgeVersion(markdown) });

describe("nodeCitations", () => {
  test("source, section, version and a verbatim excerpt of the node", () => {
    const doc = document("Offen/Karte.md");
    const citation = nodeCitations(human(), doc)("n1", ["gemeinwort"]);
    expect(citation).toMatchObject({ source: "Offen/Karte.md", section: { heading: "Abschnitt Eins", nodeId: "n1" }, version: doc.version });
    const node = knowledgeNodeDetail(MAP, "n1");
    // Word for word in the node `bloommd_get_node` shows — no ellipsis, no joined lines.
    expect(node.content).toContain(citation!.excerpt);
    expect(citation!.excerpt).toContain("Gemeinwort");
    expect(citation!.excerpt).not.toContain("…");
    expect(citation!.excerpt).not.toContain("\n");
    expect("line" in citation!).toBe(false);
  });

  test("the version is the one of the whole map and changes when the map changes", () => {
    const changed = MAP.replace("Vorspann ohne Treffer.", "Vorspann geändert.");
    const before = nodeCitations(human(), document("Offen/Karte.md"))("n1", ["gemeinwort"])!;
    const after = nodeCitations(human(), document("Offen/Karte.md", changed))("n1", ["gemeinwort"])!;
    expect(after.version).not.toBe(before.version);
    expect(after.version).toBe(knowledgeVersion(changed));
  });

  test("a hit on the heading alone quotes the heading", () => {
    const citation = nodeCitations(human(), document("Offen/Karte.md"))("n2", ["gemeinwort"])!;
    expect(citation.excerpt).toBe("Gemeinwort im Titel");
    expect(outlineMarkdown(MAP).nodes.find((node) => node.id === "n2")!.title).toContain(citation.excerpt);
  });

  test("a unknown node has no citation", () => {
    expect(nodeCitations(human(), document("Offen/Karte.md"))("gibt-es-nicht", ["gemeinwort"])).toBeNull();
  });

  test("zweite Absicherung: a path the boundary does not allow gets no citation, whatever the caller asked before", () => {
    const hidden = nodeCitations(agent(), document("Aaa-Privat/Geheim.md"));
    expect(hidden("n1", ["gemeinwort"])).toBeNull();
    expect(hidden("n2", ["gemeinwort"])).toBeNull();
    expect(nodeCitations(agent(), document("Offen/Karte.md"))("n1", ["gemeinwort"])).not.toBeNull();
  });

  test("the excerpt is cut around the match without splitting a character", () => {
    const long = `${"ä".repeat(100)} 😀 Gemeinwort ${"ö".repeat(100)}`;
    const md = `# T <!-- bloommd:id=root -->\n\n## X <!-- bloommd:id=x -->\n\n${long}\n`;
    const citation = nodeCitations(human(), document("Offen/Lang.md", md))("x", ["gemeinwort"])!;
    expect(long).toContain(citation.excerpt);
    expect(citation.excerpt.length).toBeLessThan(long.length);
    expect(citation.excerpt).toContain("Gemeinwort");
  });
});

describe("lineCitation", () => {
  test("the section is the nearest heading above the line; the excerpt stands in the file", () => {
    const md = "# Titel\n\nEinleitung.\n\n## Teil A\n\nText mit Gemeinwort darin.\n\n### Unterteil\n\nAnderes.\n";
    const citation = lineCitation(human(), document("Notiz.md", md), 7, "gemeinwort")!;
    expect(citation.line).toBe(7);
    expect(citation.section.heading).toBe("Teil A");
    expect(knowledgeNodeDetail(md, citation.section.nodeId).title).toBe("Teil A");
    expect(citation.excerpt).toBe("Text mit Gemeinwort darin.");
    expect(md.split("\n")[citation.line! - 1]).toContain(citation.excerpt);
    expect(citation.version).toBe(knowledgeVersion(md));
  });

  test("a line above the first heading has an empty section", () => {
    const citation = lineCitation(human(), document("Notiz.md", "Vorab Gemeinwort.\n\n# Titel\n"), 1, "gemeinwort")!;
    expect(citation.section).toEqual({ heading: "", nodeId: "" });
  });

  test("a heading line is its own section", () => {
    const citation = lineCitation(human(), document("Notiz.md", "# Titel\n\n## Gemeinwort\n"), 3)!;
    expect(citation.section.heading).toBe("Gemeinwort");
  });

  test("CRLF files give the same line and a verbatim excerpt without a carriage return", () => {
    const md = "# Titel\r\n\r\nText Gemeinwort.\r\n";
    const citation = lineCitation(human(), document("Notiz.md", md), 3, "gemeinwort")!;
    expect(citation.line).toBe(3);
    expect(citation.excerpt).toBe("Text Gemeinwort.");
  });

  test("no citation for a forbidden path, a line outside the file and an empty line", () => {
    expect(lineCitation(agent(), document("Aaa-Privat/Geheim.md", "# T\n\nGemeinwort\n"), 3, "gemeinwort")).toBeNull();
    expect(lineCitation(human(), document("Notiz.md", "# T\n"), 9)).toBeNull();
    expect(lineCitation(human(), document("Notiz.md", "# T\n\nText\n"), 2)).toBeNull();
  });
});

describe("searchWorkspace: citation of every hit (#667)", () => {
  const files = [
    { path: "Aaa-Privat/Geheim.md", markdown: "# Geheim\n\n## Gehaltsliste\n\nQuarkstrudel und Gemeinwort.\n" },
    { path: "Offen/Eins.md", markdown: "# Eins\n\n## Teil\n\nText mit Gemeinwort darin.\n" },
    { path: "Offen/Gemeinwort-Pfad.md", markdown: "# Pfadtreffer\n\nOhne den Begriff im Text.\n" },
    { path: "Offen/Ohne.md", markdown: "Nur Text ohne Überschrift, Gemeinwort.\n" },
  ];

  test("each hit has source, section, version, verbatim excerpt and line", () => {
    const hits = searchWorkspace(files, { text: "Gemeinwort", readBoundary: human() });
    expect(hits).toHaveLength(4);
    for (const hit of hits) {
      const file = files.find((entry) => entry.path === hit.path)!;
      expect(hit.citation).not.toBeNull();
      const citation = hit.citation!;
      expect(citation.source).toBe(hit.path);
      expect(citation.version).toBe(knowledgeVersion(file.markdown));
      expect(file.markdown.split("\n")[citation.line! - 1]).toContain(citation.excerpt);
    }
    const eins = hits.find((hit) => hit.path === "Offen/Eins.md")!;
    expect(eins.citation).toMatchObject({ section: { heading: "Teil" }, line: 5, excerpt: "Text mit Gemeinwort darin." });
    expect(hits.find((hit) => hit.path === "Offen/Ohne.md")!.citation!.section).toEqual({ heading: "", nodeId: "" });
  });

  test("a hit without a body match is quoted at its heading", () => {
    const hit = searchWorkspace(files, { text: "gemeinwort-pfad", readBoundary: human() })[0]!;
    expect(hit.matchedOn).toEqual(["path"]);
    expect(hit.citation).toMatchObject({ source: "Offen/Gemeinwort-Pfad.md", line: 1, excerpt: "# Pfadtreffer", section: { heading: "Pfadtreffer" } });
  });

  test("#770: a path hit of a file without any heading is cited with an empty section; the title is the excerpt", () => {
    const markdown = "nur Text\n";
    const [hit] = searchWorkspace([{ path: "Offen/Leer.md", markdown }], { text: "leer", readBoundary: human() });
    expect(hit!.matchedOn).not.toContain("content");
    expect(hit!.citation).toEqual({ source: "Offen/Leer.md", section: { heading: "", nodeId: "" }, version: knowledgeVersion(markdown), excerpt: "Leer" });
  });

  test("#770: a file without a heading: a body hit quotes the line, a title hit the title, a folder hit the title — never null", () => {
    const files = [
      { path: "Offen/Ohne-Kopf.md", markdown: "Erste Zeile.\nHier das Gemeinwort im Satz.\n" },
      { path: "Offen/Gemeinwort-Datei.md", markdown: "Nichts davon im Text.\n" },
    ];
    const hits = searchWorkspace(files, { text: "gemeinwort", readBoundary: human() });
    expect(hits).toHaveLength(2);
    expect(hits.find((hit) => hit.path === "Offen/Ohne-Kopf.md")!.citation).toMatchObject({ section: { heading: "", nodeId: "" }, line: 2, excerpt: "Hier das Gemeinwort im Satz." });
    expect(hits.find((hit) => hit.path === "Offen/Gemeinwort-Datei.md")!.citation).toMatchObject({ section: { heading: "", nodeId: "" }, excerpt: "Gemeinwort-Datei" });
    for (const hit of searchWorkspace(files, { folder: "Offen", readBoundary: human() })) expect(hit.citation).not.toBeNull();
  });

  test("K3: an agent with kein for B gets no citation that names path, title, section or excerpt from B", () => {
    const hits = searchWorkspace(files, { text: "Gemeinwort", readBoundary: agent() });
    expect(hits.map((hit) => hit.path)).toEqual(["Offen/Gemeinwort-Pfad.md", "Offen/Eins.md", "Offen/Ohne.md"]);
    const answer = JSON.stringify(hits);
    for (const secret of ["Aaa-Privat", "Geheim", "Gehaltsliste", "Quarkstrudel"]) expect(answer).not.toContain(secret);
    expect(searchWorkspace(files, { text: "Quarkstrudel", readBoundary: agent() })).toEqual([]);
  });

  test("K5: a person gets citations for all hits, B included", () => {
    const hits = searchWorkspace(files, { text: "Gemeinwort", readBoundary: human() });
    const hidden = hits.find((hit) => hit.path === "Aaa-Privat/Geheim.md")!;
    expect(hidden.citation).toMatchObject({ source: "Aaa-Privat/Geheim.md", section: { heading: "Gehaltsliste" }, line: 5 });
  });

  test("K4: a changed file gives another version; the same text gives the same one", () => {
    const query = { text: "Gemeinwort", readBoundary: human() };
    const before = searchWorkspace(files, query).find((hit) => hit.path === "Offen/Eins.md")!.citation!;
    const same = searchWorkspace(files, query).find((hit) => hit.path === "Offen/Eins.md")!.citation!;
    expect(same.version).toBe(before.version);
    const edited = files.map((file) => (file.path === "Offen/Eins.md" ? { ...file, markdown: `${file.markdown}Neue Zeile.\n` } : file));
    const after = searchWorkspace(edited, query).find((hit) => hit.path === "Offen/Eins.md")!.citation!;
    expect(after.version).not.toBe(before.version);
    expect(after.excerpt).toBe(before.excerpt);
  });

  test("the limit counts hits the boundary allows; every returned hit is cited", () => {
    const hits = searchWorkspace(files, { text: "Gemeinwort", readBoundary: agent(), limit: 1 });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.citation).not.toBeNull();
  });
});

/** Ticket #666: a citation of a Z2 card carries the mark; one of a valid card does not. */
describe("citation of a Z2 card (#666)", () => {
  const now = new Date("2026-12-06T10:00:00Z");
  const boundary = { actor: "Test", now, canRead: () => true };
  const staleMap = (front: string) => `---\n${front}\n---\n${MAP.replace(/^---\ntitle: Karte\n---\n/, "")}`;

  test("nodeCitations: status and review date of an expired, veraltet card", () => {
    const markdown = staleMap("status: veraltet\nstale_after: 2020-01-01");
    const citation = nodeCitations(boundary, document("Offen/Alt.md", markdown))("n1", ["gemeinwort"]);
    expect(citation?.stale).toEqual({ status: "veraltet", stale_after: "2020-01-01", review_by: "2020-01-01", expired: true });
  });

  test("nodeCitations: replaced_by comes along, a valid card has no stale field at all", () => {
    expect(nodeCitations(boundary, document("Offen/Ers.md", staleMap("status: ersetzt\nreplaced_by: Offen/Neu.md")))("n1", ["gemeinwort"])?.stale).toEqual({ status: "ersetzt", replaced_by: "Offen/Neu.md" });
    const valid = nodeCitations(boundary, document("Offen/Karte.md"))("n1", ["gemeinwort"]);
    expect(valid).not.toBeNull();
    expect("stale" in valid!).toBe(false);
  });

  test("lineCitation: the same mark for the file search; none without frontmatter", () => {
    const stale = lineCitation(boundary, document("Offen/Alt.md", staleMap("review_by: 2025-05-01")), 9, "gemeinwort");
    expect(stale?.stale).toEqual({ review_by: "2025-05-01", expired: true });
    const plain = lineCitation(boundary, document("Offen/Plain.md", "# X\n\nGemeinwort\n"), 3, "gemeinwort");
    expect(plain).not.toBeNull();
    expect("stale" in plain!).toBe(false);
  });

  test("the day is the one of boundary.now", () => {
    const markdown = staleMap("review_by: 2026-12-06");
    expect(nodeCitations(boundary, document("Offen/K.md", markdown))("n1", ["gemeinwort"])?.stale).toBeUndefined();
    const later = { ...boundary, now: new Date("2026-12-07T08:00:00Z") };
    expect(nodeCitations(later, document("Offen/K.md", markdown))("n1", ["gemeinwort"])?.stale).toMatchObject({ expired: true });
  });

  test("a forbidden path has no citation, and so no mark", () => {
    const denied = { ...boundary, canRead: () => false };
    expect(nodeCitations(denied, document("Offen/Alt.md", staleMap("status: veraltet")))("n1", ["gemeinwort"])).toBeNull();
    expect(lineCitation(denied, document("Offen/Alt.md", staleMap("status: veraltet")), 9, "gemeinwort")).toBeNull();
  });
});

/** Ticket #770: a frontmatter hit is quoted like the others — empty section, the matched line, the same boundary. */
describe("frontmatterCitation (#770)", () => {
  const FRONT = "---\ntitle: Karte\nstatus: veraltet\nscope: BloomMD, Quarkstrudel-Team\ntags:\n  - Bereich/Gemeinwort\n  - Anderes\nsource: Ticket 109\n---\n# Karte <!-- bloommd:id=root -->\n\n## Teil <!-- bloommd:id=n1 -->\n\nText.\n";

  test("source, empty section, version of the map and the matched frontmatter line word for word", () => {
    const doc = document("Offen/Karte.md", FRONT);
    const scope = frontmatterCitation(human(), doc, ["quarkstrudel-team"], "scope")!;
    expect(scope).toMatchObject({ source: "Offen/Karte.md", section: { heading: "", nodeId: "" }, version: doc.version, excerpt: "scope: BloomMD, Quarkstrudel-Team" });
    expect(FRONT.split("\n")).toContain(scope.excerpt);
    expect("line" in scope).toBe(false);
  });

  test("a tag in a YAML list: the line of that list item, not the line of another field", () => {
    const tag = frontmatterCitation(human(), document("Offen/Karte.md", FRONT), ["gemeinwort"], "tags")!;
    expect(tag.excerpt).toBe("- Bereich/Gemeinwort");
    expect(FRONT.split("\n").map((line) => line.trim())).toContain(tag.excerpt);
  });

  test("CRLF and a leading BOM give the same line without a carriage return", () => {
    const doc = document("Offen/Karte.md", `\uFEFF${FRONT.replace(/\n/g, "\r\n")}`);
    expect(frontmatterCitation(human(), doc, ["ticket"], "source")!.excerpt).toBe("source: Ticket 109");
  });

  test("a card without frontmatter, or without the field, has no frontmatter citation", () => {
    expect(frontmatterCitation(human(), document("Offen/Karte.md", "# X\n\nGemeinwort\n"), ["gemeinwort"], "scope")).toBeNull();
    expect(frontmatterCitation(human(), document("Offen/Karte.md", FRONT), ["gemeinwort"], "owner")).toBeNull();
  });

  test("a path the boundary does not allow gets none — the reading limit asked once more", () => {
    expect(frontmatterCitation(agent(), document("Aaa-Privat/Geheim.md", FRONT), ["quarkstrudel-team"], "scope")).toBeNull();
    expect(frontmatterCitation(agent(), document("Offen/Karte.md", FRONT), ["quarkstrudel-team"], "scope")?.source).toBe("Offen/Karte.md");
  });

  test("the Z2 mark works like on the other citations", () => {
    const boundary = { actor: "Test", now: new Date("2026-12-06T10:00:00Z"), canRead: () => true };
    expect(frontmatterCitation(boundary, document("Offen/Karte.md", "---\nstatus: veraltet\n---\n# X\n"), ["veraltet"], "status")?.stale).toEqual({ status: "veraltet" });
    expect("stale" in frontmatterCitation(boundary, document("Offen/Karte.md", "---\nscope: Gemeinwort\n---\n# X\n"), ["gemeinwort"], "scope")!).toBe(false);
  });
});

describe("fileCitation (#770)", () => {
  test("empty section, the given excerpt, the version of the file; none for a forbidden path or an empty excerpt", () => {
    const doc = document("Offen/Leer.md", "nur Text\n");
    expect(fileCitation(human(), doc, "Leer")).toEqual({ source: "Offen/Leer.md", section: { heading: "", nodeId: "" }, version: doc.version, excerpt: "Leer" });
    expect(fileCitation(agent(), document("Aaa-Privat/Geheim.md", "x\n"), "Geheim")).toBeNull();
    expect(fileCitation(human(), doc, "  ")).toBeNull();
  });
});
