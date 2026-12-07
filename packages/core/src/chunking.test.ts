import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  CHUNKER_VERSION,
  CHUNK_OVERLAP_CHARS,
  MAX_CHUNK_CHARS,
  chunkContentHash,
  chunkMap,
  type Chunk,
  type ChunkableMap,
} from "./chunking";
import { flattenHeadings, parseHeadingTree } from "./obsidian-markdown";

/** Ticket #679 (W12-3), test marker @t679: the deterministic chunker and the citation fields of a chunk. */

const MODEL = "bge-m3:1024";

const sentence = (n: number) => `Satz Nummer ${n} steht hier, damit der Text lang genug wird.`;
const sentences = (count: number, from = 0) => Array.from({ length: count }, (_, i) => sentence(from + i)).join(" ");
const paragraph = (length: number, seed: string) => {
  let text = "";
  for (let i = 0; text.length < length; i += 1) text += `${seed}${i} `;
  return text.slice(0, length).trim();
};

const map = (markdown: string, path = "Arbeit/Karte.md", version = "v1"): ChunkableMap => ({ path, version, markdown });
const doc = (...parts: string[]) => parts.join("\n");
const hashes = (chunks: Chunk[], modelId = MODEL) => chunks.map((chunk) => chunkContentHash(chunk, modelId));

/** The own content of every node of `markdown`, as the parser shows it. */
const contentOf = (markdown: string, id: string) => flattenHeadings(parseHeadingTree(markdown)).find((node) => node.id === id)?.content ?? "";

/** Asserts the invariants of ANY chunking: size, verbatim text, unique `(nodeId, chunkNo)`. */
function expectSound(chunks: Chunk[]) {
  const seen = new Set<string>();
  for (const chunk of chunks) {
    expect(chunk.text.length).toBeGreaterThan(0);
    expect(chunk.text.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
    expect(chunk.text).toBe(chunk.text.trim());
    expect(chunk.chunkerVersion).toBe(CHUNKER_VERSION);
    expect(chunk.text).not.toMatch(/[\uD800-\uDBFF]$/);
    expect(chunk.text).not.toMatch(/^[\uDC00-\uDFFF]/);
    const key = `${chunk.nodeId}#${chunk.chunkNo}`;
    expect(seen.has(key)).toBe(false);
    seen.add(key);
  }
}

describe("@t679 chunkMap: Grundregeln", () => {
  test("1 Knoten = 1 Chunk; Überschrift und Kinder gehören nicht zum Text des Knotens", () => {
    const markdown = doc(
      "# Wurzel <!-- bloommd:id=root -->",
      "",
      "Text der Wurzel.",
      "",
      "## Kind <!-- bloommd:id=kind -->",
      "",
      "Text des Kindes.",
      "",
    );
    const chunks = chunkMap(map(markdown));
    expect(chunks.map((c) => [c.nodeId, c.chunkNo, c.text])).toEqual([
      ["root", 0, "Text der Wurzel."],
      ["kind", 0, "Text des Kindes."],
    ]);
    expect(chunks.some((c) => c.text.includes("<!--") || c.text.startsWith("#"))).toBe(false);
    expect(chunks[0]!.text).not.toContain("Kindes");
  });

  test("leerer Knoten ergibt keinen Chunk (auch nur Leerzeichen und Zeilenumbrüche)", () => {
    const markdown = doc(
      "# Leer <!-- bloommd:id=leer -->",
      "",
      "## Nur Leerraum <!-- bloommd:id=blank -->",
      "   ",
      "\t",
      "",
      "## Mit Text <!-- bloommd:id=voll -->",
      "Inhalt.",
    );
    const chunks = chunkMap(map(markdown));
    expect(chunks.map((c) => c.nodeId)).toEqual(["voll"]);
    expect(chunkMap(map(""))).toEqual([]);
    expect(chunkMap({ path: "a.md", version: "v1", nodes: [{ id: "x", title: "X", content: "" }] })).toEqual([]);
  });

  test("Karten- und Frontmatterebene hat nodeId ''; das Frontmatter selbst wird nicht geschnitten", () => {
    const markdown = doc("---", "title: Karte", "status: neu", "---", "Vorspann über der ersten Überschrift.", "", "# Erste <!-- bloommd:id=a -->", "Inhalt.");
    const chunks = chunkMap(map(markdown));
    expect(chunks.map((c) => [c.nodeId, c.text, c.citation.section])).toEqual([
      ["", "Vorspann über der ersten Überschrift.", { heading: "", nodeId: "" }],
      ["a", "Inhalt.", { heading: "Erste", nodeId: "a" }],
    ]);
    expect(chunks.some((c) => c.text.includes("status"))).toBe(false);
    // A change of the frontmatter changes neither chunks nor hashes (docs 2.3).
    const changed = chunkMap(map(markdown.replace("status: neu", "status: veraltet")));
    expect(changed).toEqual(chunks);
    expect(hashes(changed)).toEqual(hashes(chunks));
  });

  test("Text ohne Überschrift und ohne Frontmatter: ein Chunk auf Kartenebene", () => {
    expect(chunkMap(map("Nur ein Absatz."))).toMatchObject([{ nodeId: "", chunkNo: 0, text: "Nur ein Absatz." }]);
  });

  test("Zeilenenden: CRLF und LF geben dieselben Chunks", () => {
    const markdown = doc("# A <!-- bloommd:id=a -->", "", paragraph(900, "wort"), "", paragraph(900, "mehr"));
    expect(chunkMap(map(markdown.replace(/\n/g, "\r\n")))).toEqual(chunkMap(map(markdown)));
  });
});

describe("@t679 chunkMap: sehr lange Knoten", () => {
  test("mehrere Chunks, jeder höchstens 1500 Zeichen, mit Überlappung, der Text ist lückenlos abgedeckt", () => {
    const body = sentences(120); // ~ 7000 characters in one paragraph
    const markdown = doc("# Lang <!-- bloommd:id=lang -->", "", body);
    const chunks = chunkMap(map(markdown));
    expect(chunks.length).toBeGreaterThan(3);
    expectSound(chunks);
    expect(chunks.map((c) => c.chunkNo)).toEqual(chunks.map((_, i) => i));
    expect(new Set(chunks.map((c) => c.nodeId))).toEqual(new Set(["lang"]));
    const content = contentOf(markdown, "lang");
    let covered = 0;
    chunks.forEach((chunk, index) => {
      const at = content.indexOf(chunk.text, Math.max(0, covered - MAX_CHUNK_CHARS));
      expect(at).toBeGreaterThanOrEqual(0); // verbatim slice of the node
      if (index === 0) expect(at).toBe(0);
      // The next chunk starts before the end of this one: overlap, at most CHUNK_OVERLAP_CHARS (plus the cut to a boundary).
      expect(at).toBeLessThanOrEqual(covered); // no gap
      covered = at + chunk.text.length;
    });
    expect(covered).toBe(content.length);
    for (let i = 1; i < chunks.length; i += 1) {
      const previous = chunks[i - 1]!;
      const next = chunks[i]!;
      const start = content.indexOf(next.text, content.indexOf(previous.text));
      const overlap = content.indexOf(previous.text) + previous.text.length - start;
      expect(overlap).toBeGreaterThan(0);
      expect(overlap).toBeLessThanOrEqual(CHUNK_OVERLAP_CHARS);
    }
  });

  test("zuerst Absätze: ein Chunk endet an der Absatzgrenze", () => {
    const p1 = paragraph(700, "alpha");
    const p2 = paragraph(700, "beta");
    const p3 = paragraph(700, "gamma");
    const chunks = chunkMap(map(doc("# K <!-- bloommd:id=k -->", "", p1, "", p2, "", p3)));
    expectSound(chunks);
    expect(chunks[0]!.text).toBe(`${p1}\n\n${p2}`);
    expect(chunks[1]!.text.endsWith(p3)).toBe(true);
  });

  test("dann Zeilen: ohne Absatzgrenze wird an einem Zeilenumbruch geschnitten", () => {
    const lines = Array.from({ length: 60 }, (_, i) => `- Punkt ${i}: ${paragraph(40, "x")}`);
    const chunks = chunkMap(map(doc("# L <!-- bloommd:id=l -->", "", ...lines)));
    expect(chunks.length).toBeGreaterThan(1);
    expectSound(chunks);
    for (const chunk of chunks.slice(0, -1)) expect(lines).toContain(chunk.text.split("\n").at(-1)!);
  });

  test("dann Satzenden: eine lange Zeile wird nach einem Satzzeichen geschnitten", () => {
    const chunks = chunkMap(map(doc("# S <!-- bloommd:id=s -->", "", sentences(80))));
    expect(chunks.length).toBeGreaterThan(2);
    expectSound(chunks);
    for (const chunk of chunks.slice(0, -1)) expect(chunk.text.endsWith(".")).toBe(true);
  });

  test("erst zuletzt hart: Text ohne jede Schnittstelle wird bei 1500 Zeichen geschnitten", () => {
    const text = "x".repeat(4000);
    const chunks = chunkMap(map(doc("# H <!-- bloommd:id=h -->", "", text)));
    expectSound(chunks);
    expect(chunks.map((c) => c.text.length)).toEqual([1500, 1500, 1400]); // 4000 = 1500 + (1500 - 200) + (rest from the second overlap)
  });

  test("Ersatzpaare (Emoji) werden nie geteilt, auch nicht am harten Schnitt und an der Überlappung", () => {
    for (const prefix of ["", "a", "ab"]) {
      const chunks = chunkMap(map(doc("# E <!-- bloommd:id=e -->", "", prefix + "😀".repeat(2000))));
      expect(chunks.length).toBeGreaterThan(2);
      expectSound(chunks);
      for (const chunk of chunks) expect(chunk.text).toMatch(/^(?:a|b|[\uD800-\uDBFF][\uDC00-\uDFFF])+$/);
    }
  });

  test("Überlappung gibt es nur innerhalb eines Knotens: Nachbarknoten teilen keinen Text", () => {
    const a = paragraph(1000, "erst");
    const b = paragraph(1000, "zweit");
    const chunks = chunkMap(map(doc("# A <!-- bloommd:id=a -->", "", a, "", "# B <!-- bloommd:id=b -->", "", b)));
    expect(chunks.map((c) => [c.nodeId, c.text])).toEqual([["a", a], ["b", b]]);
  });
});

describe("@t679 chunkMap: Umlaute und Tabellen", () => {
  test("Umlaute und ß bleiben wörtlich; die Länge zählt in Zeichen der Zeichenkette", () => {
    const text = "Größenänderung öffnet Übergänge für Straßen, Mäuse und Füße. ".repeat(60);
    const markdown = doc("# Übung <!-- bloommd:id=u -->", "", text);
    const chunks = chunkMap(map(markdown));
    expectSound(chunks);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(text).toContain(chunk.text);
    expect(chunks[0]!.text.startsWith("Größenänderung öffnet Übergänge")).toBe(true);
    // Composed and decomposed umlauts are different texts: nothing is normalised.
    const decomposed = chunkMap(map(doc("# U <!-- bloommd:id=u -->", "", "Mäuse")));
    const composed = chunkMap(map(doc("# U <!-- bloommd:id=u -->", "", "Mäuse")));
    expect(hashes(decomposed)).not.toEqual(hashes(composed));
  });

  test("Tabellenzeilen werden nie geteilt", () => {
    const rows = Array.from({ length: 90 }, (_, i) => `| Zeile ${i} | ${paragraph(30, "zelle")} | ${i * 7} |`);
    const table = ["| Name | Text | Wert |", "| --- | --- | --- |", ...rows];
    const header = table.slice(0, 2);
    const markdown = doc("# T <!-- bloommd:id=t -->", "", "Einleitung zur Tabelle.", "", ...table, "", "Schluss.");
    const chunks = chunkMap(map(markdown));
    expect(chunks.length).toBeGreaterThan(1);
    expectSound(chunks);
    const known = new Set([...table, "Einleitung zur Tabelle.", "Schluss.", ""]);
    for (const chunk of chunks) for (const line of chunk.text.split("\n")) expect(known.has(line)).toBe(true);
    // No row is lost: every row stands whole in some chunk.
    for (const row of [...header, ...rows]) expect(chunks.some((c) => c.text.split("\n").includes(row))).toBe(true);
  });

  test("Tabellenzeilen mit Sätzen: auch ohne Absatzgrenze kein Schnitt durch eine Zelle", () => {
    const rows = Array.from({ length: 50 }, (_, i) => `| ${i} | Erster Satz. Zweiter Satz. Dritter Satz mit Umlaut Ä${i}. |`);
    const chunks = chunkMap(map(doc("# T <!-- bloommd:id=t -->", "", ...rows)));
    expect(chunks.length).toBeGreaterThan(1);
    expectSound(chunks);
    for (const chunk of chunks) for (const line of chunk.text.split("\n")) expect(rows).toContain(line);
  });
});

describe("@t679 chunkMap: doppelte nodeIds", () => {
  test("bei geparsten Knoten mit gleicher id zählt chunkNo in Dokumentreihenfolge weiter", () => {
    const long = sentences(60);
    const chunks = chunkMap({
      path: "Karte.md",
      version: "v1",
      nodes: [
        { id: "dup", title: "Erste", content: "Kurzer Text." },
        { id: "other", title: "Andere", content: "Anderer Text." },
        { id: "dup", title: "Zweite", content: long },
        { id: "dup", title: "Dritte", content: "Noch ein Text." },
      ],
    });
    expectSound(chunks);
    const dup = chunks.filter((c) => c.nodeId === "dup");
    expect(dup.length).toBeGreaterThan(3);
    expect(dup.map((c) => c.chunkNo)).toEqual(dup.map((_, i) => i));
    expect(dup[0]!.citation.section.heading).toBe("Erste");
    expect(dup[1]!.citation.section.heading).toBe("Zweite");
    expect(dup.at(-1)!.citation.section.heading).toBe("Dritte");
    expect(chunks.filter((c) => c.nodeId === "other").map((c) => c.chunkNo)).toEqual([0]);
    expect(new Set(chunks.map((c) => `${c.nodeId}#${c.chunkNo}`)).size).toBe(chunks.length);
  });

  test("aus Markdown mit doppelter bloommd:id bleibt (nodeId, chunkNo) eindeutig", () => {
    const markdown = doc(
      "# A <!-- bloommd:id=same -->",
      "Eins.",
      "## B <!-- bloommd:id=same -->",
      "Zwei.",
      "## C <!-- bloommd:id=same -->",
      "Drei.",
    );
    const chunks = chunkMap(map(markdown));
    expect(chunks.map((c) => c.text)).toEqual(["Eins.", "Zwei.", "Drei."]);
    expect(new Set(chunks.map((c) => `${c.nodeId}#${c.chunkNo}`)).size).toBe(3);
  });
});

describe("@t679 Determinismus, Hash und Umbenennung", () => {
  const markdown = doc(
    "---",
    "title: Karte",
    "---",
    "Vorspann.",
    "",
    "# Alt <!-- bloommd:id=a -->",
    "",
    sentences(70),
    "",
    "## Unter <!-- bloommd:id=b -->",
    "",
    "Kurz mit Umlauten: äöüß.",
  );

  test("gleiche Karte zweimal geschnitten: identische Chunks und content_hash", () => {
    const first = chunkMap(map(markdown));
    const second = chunkMap(map(markdown));
    expect(second).toEqual(first);
    expect(hashes(second)).toEqual(hashes(first));
    expect(first.length).toBeGreaterThan(3);
  });

  test("content_hash: sha256 über Chunker-Version, Modell-ID und Chunk-Text", () => {
    const [chunk] = chunkMap(map(markdown));
    const expected = createHash("sha256").update(JSON.stringify([CHUNKER_VERSION, MODEL, chunk!.text]), "utf8").digest("hex");
    expect(chunkContentHash(chunk!, MODEL)).toBe(`sha256:${expected}`);
    expect(chunkContentHash(chunk!, MODEL)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  test("anderer modelId gibt einen anderen Hash; ebenso eine andere Chunker-Version und ein anderer Text", () => {
    const [chunk] = chunkMap(map(markdown));
    expect(chunkContentHash(chunk!, "other-model:768")).not.toBe(chunkContentHash(chunk!, MODEL));
    expect(chunkContentHash({ ...chunk!, chunkerVersion: CHUNKER_VERSION + 1 }, MODEL)).not.toBe(chunkContentHash(chunk!, MODEL));
    expect(chunkContentHash({ ...chunk!, text: `${chunk!.text}!` }, MODEL)).not.toBe(chunkContentHash(chunk!, MODEL));
    // Part boundaries are unambiguous: moving a character from the model id to the text does not collide.
    const a = chunkContentHash({ text: "bc", chunkerVersion: 1 }, "xa");
    const b = chunkContentHash({ text: "abc", chunkerVersion: 1 }, "x");
    expect(a).not.toBe(b);
  });

  test("leere Modell-ID ist ein Fehler", () => {
    const [chunk] = chunkMap(map(markdown));
    expect(() => chunkContentHash(chunk!, "")).toThrow();
  });

  test("Karte umbenannt (anderer Pfad): nur der Pfad ändert sich, Chunks und Hashes bleiben", () => {
    const before = chunkMap(map(markdown, "Bereich-A/Alt.md"));
    const after = chunkMap(map(markdown, "Bereich-B/Neu.md"));
    expect(after.length).toBe(before.length);
    expect(hashes(after)).toEqual(hashes(before));
    expect(before.every((c) => c.citation.source === "Bereich-A/Alt.md")).toBe(true);
    expect(after.every((c) => c.citation.source === "Bereich-B/Neu.md")).toBe(true);
    const withoutSource = (chunk: Chunk) => ({ ...chunk, citation: { ...chunk.citation, source: "" } });
    expect(after.map(withoutSource)).toEqual(before.map(withoutSource));
  });

  test("Überschrift umbenannt (gleiche id): der Hash bleibt, nur der Abschnitt ändert sich", () => {
    const before = chunkMap(map(markdown));
    const after = chunkMap(map(markdown.replace("# Alt <!--", "# Ganz anders <!--")));
    expect(hashes(after)).toEqual(hashes(before));
    expect(after.map((c) => c.text)).toEqual(before.map((c) => c.text));
    const headings = (chunks: Chunk[]) => chunks.filter((c) => c.nodeId === "a").map((c) => c.citation.section.heading);
    expect(new Set(headings(before))).toEqual(new Set(["Alt"]));
    expect(new Set(headings(after))).toEqual(new Set(["Ganz anders"]));
  });

  test("geänderter Absatz ändert nur die Hashes seines Knotens", () => {
    const before = chunkMap(map(markdown));
    const after = chunkMap(map(markdown.replace("Kurz mit Umlauten", "Kurz mit mehr Umlauten")));
    const changed = after.filter((c, i) => chunkContentHash(c, MODEL) !== chunkContentHash(before[i]!, MODEL));
    expect(changed.map((c) => c.nodeId)).toEqual(["b"]);
  });
});

describe("@t679 Zitatfelder", () => {
  test("jeder Chunk hat Pfad, nodeId, Überschrift, Version, chunkNo und Auszug (= Chunk-Text)", () => {
    const markdown = doc("Vorspann.", "", "# Titel <!-- bloommd:id=t -->", "", sentences(60), "", "## Sub <!-- bloommd:id=s -->", "Text.");
    const chunks = chunkMap(map(markdown, "Arbeit/Karte.md", "42"));
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) {
      expect(chunk.citation).toEqual({
        source: "Arbeit/Karte.md",
        section: { heading: chunk.nodeId === "t" ? "Titel" : chunk.nodeId === "s" ? "Sub" : "", nodeId: chunk.nodeId },
        version: "42",
        excerpt: chunk.text,
        chunkNo: chunk.chunkNo,
      });
    }
  });

  test("der Auszug steht wörtlich im Text des Knotens", () => {
    const markdown = doc("# T <!-- bloommd:id=t -->", "", sentences(60));
    const content = contentOf(markdown, "t");
    for (const chunk of chunkMap(map(markdown))) expect(content).toContain(chunk.citation.excerpt);
  });
});

describe("@t679 Regelwerk eingefroren", () => {
  test("Größe, Überlappung und Schnittregeln: ändert sich das, muss CHUNKER_VERSION steigen", () => {
    expect(MAX_CHUNK_CHARS).toBe(1500);
    expect(CHUNK_OVERLAP_CHARS).toBe(200);
    expect(CHUNKER_VERSION).toBe(1);
    const sample = doc("# G <!-- bloommd:id=g -->", "", sentences(90), "", paragraph(1800, "wort"), "", `| a | b |\n`.repeat(200));
    const chunks = chunkMap(map(sample));
    const fingerprint = createHash("sha256").update(JSON.stringify(chunks.map((c) => [c.nodeId, c.chunkNo, c.text]))).digest("hex");
    expect({ count: chunks.length, lengths: chunks.map((c) => c.text.length), fingerprint }).toEqual(GOLDEN_V1);
  });
});

const GOLDEN_V1 = {
  count: 7,
  lengths: [1464, 1498, 1498, 1439, 1499, 1493, 1409],
  fingerprint: "35c792dba9f0240f7d9dfce236003589ddb4c59149d0762479806174122eb270",
};
