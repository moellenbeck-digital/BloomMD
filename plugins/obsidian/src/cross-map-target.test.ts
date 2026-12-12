/** Ticket #882: where a relation into another note leads, and that saving in Obsidian never rewrites it. */
import { describe, expect, test } from "bun:test";
import { parseCrossMapRelationTarget, parseHeadingTree, flattenHeadings, renameHeading, updateHeadingContent, updateHeadingMetadata, withTaskStatus } from "./markdown-document";
import { resolveCrossMapTarget, type CrossMapVault } from "./cross-map-target";

const GOAL = "# Ziel\n\n## Ergebnis <!-- bloommd:id=erg01 -->\n\nText\n\n## Ohne Id\n";

function vault(notes: Record<string, { title: string; markdown: string | Error }>): CrossMapVault {
  return {
    note: (path) => (notes[path] ? { path, title: notes[path]!.title } : null),
    read: async (path) => {
      const markdown = notes[path]!.markdown;
      if (markdown instanceof Error) throw markdown;
      return markdown;
    },
  };
}
const target = (stored: string) => parseCrossMapRelationTarget(stored)!;

describe("resolveCrossMapTarget", () => {
  test("a node that is there shows its title and the note's title", async () => {
    const view = await resolveCrossMapTarget(target("Arbeit/Ziel.md#erg01"), vault({ "Arbeit/Ziel.md": { title: "Das Ziel", markdown: GOAL } }));
    expect(view).toEqual({ resolution: { state: "ok", path: "Arbeit/Ziel.md", nodeId: "erg01", title: "Ergebnis" }, mapTitle: "Das Ziel" });
  });

  test("the path without .md finds the note", async () => {
    const view = await resolveCrossMapTarget(target("Arbeit/Ziel#erg01"), vault({ "Arbeit/Ziel.md": { title: "Ziel", markdown: GOAL } }));
    expect(view.resolution).toMatchObject({ state: "ok", path: "Arbeit/Ziel.md" });
  });

  test("a node without a stored id is found by the id the map gives it when opened", async () => {
    const markdown = GOAL;
    const id = flattenHeadings(parseHeadingTree(markdown)).find((node) => node.title === "Ohne Id")!.id;
    // The stored id of a node of a map without id comments is the one assigned in memory (see assignHeadingIds).
    const view = await resolveCrossMapTarget(target(`Ziel.md#${id}`), vault({ "Ziel.md": { title: "Ziel", markdown } }));
    expect(view.resolution.state).toBe("ok");
  });

  test("a renamed target node shows the new title", async () => {
    const view = await resolveCrossMapTarget(target("Ziel.md#erg01"), vault({ "Ziel.md": { title: "Ziel", markdown: renameHeading(GOAL, "erg01", "Ergebnis neu") } }));
    expect(view.resolution).toMatchObject({ state: "ok", title: "Ergebnis neu" });
  });

  test("a node that is gone is missing", async () => {
    const view = await resolveCrossMapTarget(target("Ziel.md#weg"), vault({ "Ziel.md": { title: "Ziel", markdown: GOAL } }));
    expect(view).toEqual({ resolution: { state: "missing" } });
  });

  test("a renamed or moved note is missing, nothing is followed", async () => {
    const view = await resolveCrossMapTarget(target("Arbeit/Ziel.md#erg01"), vault({ "Archiv/Ziel.md": { title: "Ziel", markdown: GOAL } }));
    expect(view).toEqual({ resolution: { state: "missing" } });
  });

  test("a note that cannot be read is not available, without a title", async () => {
    const view = await resolveCrossMapTarget(target("Ziel.md#erg01"), vault({ "Ziel.md": { title: "Geheim", markdown: new Error("EACCES") } }));
    expect(view).toEqual({ resolution: { state: "unavailable" } });
  });
});

describe("saving a node in Obsidian", () => {
  const RELATION = '{"target":"Arbeit/Ziel.md#erg01","label":"liefert"}';
  const SOURCE = `# Quelle\n\n## Plan <!-- bloommd:id=plan01 --> <!-- bloommd:meta={"kind":"topic","relations":[${RELATION}]} -->\n\nText\n\n## Offen <!-- bloommd:id=offen01 -->\n`;
  const relationLine = (markdown: string) => markdown.split("\n").find((line) => line.includes("bloommd:meta="))!;
  /** True when the relation is stored exactly as it was written. */
  const keepsRelation = (markdown: string) => relationLine(markdown).includes(`"relations":[${RELATION}]`);

  test("renaming the node keeps the stored relation byte for byte", () => {
    const saved = renameHeading(SOURCE, "plan01", "Plan neu");
    expect(relationLine(saved)).toContain("## Plan neu ");
    expect(keepsRelation(saved)).toBe(true);
  });

  test("changing its content leaves the relation line as it was", () => {
    expect(relationLine(updateHeadingContent(SOURCE, "plan01", "Anderer Text"))).toBe(relationLine(SOURCE));
  });

  test("changing another value of its metadata (the type) keeps the stored relation", () => {
    const node = flattenHeadings(parseHeadingTree(SOURCE)).find((entry) => entry.id === "plan01")!;
    const saved = updateHeadingMetadata(SOURCE, "plan01", withTaskStatus({ ...node.metadata!, kind: "task" as const }, "in_progress"));
    expect(keepsRelation(saved)).toBe(true);
    expect(saved).toContain('"status":"in_progress"');
  });

  test("renaming a node of the other note changes nothing in this one", () => {
    // The relation holds the id of the target node, not its title: this note is not touched at all.
    expect(renameHeading(GOAL, "erg01", "Ergebnis neu")).toContain("## Ergebnis neu");
    expect(relationLine(SOURCE)).toContain("Arbeit/Ziel.md#erg01");
  });
});
