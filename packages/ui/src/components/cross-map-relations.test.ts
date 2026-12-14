/** Ticket #882: a relation into another map (`<map>#<nodeId>`, #522) as the app shows it; the stored line never changes. */
import { describe, expect, test } from "bun:test";
import { parseFile, serializeToMarkdown } from "@bloommd/core/browser";
import { crossMapRelationCount, isCrossMapRelation, resolveCrossMapRelations } from "./cross-map-relations";

const RELATION_LINE = '## Plan <!-- bloommd:id=plan01 --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"Arbeit/Ziel.md#erg01","label":"liefert"},{"target":"offen01"}]} -->';
const SOURCE = ["# Quelle <!-- bloommd:id=root01 -->", "", RELATION_LINE, "", "## Offen <!-- bloommd:id=offen01 -->", ""].join("\n");
const GOAL = ["---", "title: Ziel-Titel", "---", "", "# Ziel-Titel <!-- bloommd:id=root01 -->", "", "## Ergebnis <!-- bloommd:id=erg01 -->", ""].join("\n");

const FILES = [{ filename: "Quelle.md" }, { filename: "Arbeit/Ziel.md" }];
const docs = (extra: Record<string, string> = {}) => new Map(Object.entries({ "Quelle.md": SOURCE, "Arbeit/Ziel.md": GOAL, ...extra }).map(([name, markdown]) => [name, parseFile(name, markdown)]));
const plan = () => parseFile("Quelle.md", SOURCE).nodes.get("plan01")!;

describe("which relations lead into another map", () => {
  test("only a target with <map>#<id> does; a node of the same map and a malformed one do not", () => {
    const relations = [{ target: "Arbeit/Ziel.md#erg01" }, { target: "offen01" }, { target: "#x" }, { target: "x#" }];
    expect(relations.map(isCrossMapRelation)).toEqual([true, false, false, false]);
    expect(crossMapRelationCount(relations)).toBe(1);
    expect(crossMapRelationCount(undefined)).toBe(0);
  });
});

describe("resolveCrossMapRelations", () => {
  test("a valid target shows the node's title and the map's title and keeps the label", () => {
    const [entry] = resolveCrossMapRelations(plan().metadata?.relations, FILES, docs());
    expect(entry).toMatchObject({ raw: "Arbeit/Ziel.md#erg01", label: "liefert", filename: "Arbeit/Ziel.md", mapTitle: "Ziel-Titel", resolution: { state: "ok", nodeId: "erg01", title: "Ergebnis" } });
  });

  test("the same-map relation is not part of it", () => {
    expect(resolveCrossMapRelations(plan().metadata?.relations, FILES, docs())).toHaveLength(1);
  });

  test("a renamed target node shows the new title, nothing is stored anew", () => {
    const renamed = GOAL.replace("## Ergebnis", "## Ergebnis neu");
    const [entry] = resolveCrossMapRelations(plan().metadata?.relations, FILES, docs({ "Arbeit/Ziel.md": renamed }));
    expect(entry?.resolution).toMatchObject({ state: "ok", title: "Ergebnis neu" });
  });

  test("a renamed target node keeps its entry only with a stored id; a derived id changes with the title (#560)", () => {
    // Der Zielknoten ohne gespeicherte ID: die App leitet die ID aus Pfad und Titel ab und schreibt keinen Kommentar.
    const bare = ["---", "title: Ziel-Titel", "---", "", "# Ziel-Titel", "", "## Ergebnis", ""].join("\n");
    const derivedId = [...parseFile("Arbeit/Ziel.md", bare).nodes.values()].find((node) => node.title === "Ergebnis")!.id;
    expect(derivedId).toMatch(/^text-/);
    const relations = [{ target: `Arbeit/Ziel.md#${derivedId}`, label: "liefert" }];

    const [before] = resolveCrossMapRelations(relations, FILES, docs({ "Arbeit/Ziel.md": bare }));
    expect(before?.resolution).toMatchObject({ state: "ok", nodeId: derivedId, title: "Ergebnis" });

    // Umbenannt: die abgeleitete ID ist eine andere, die gespeicherte Relation (Ziel, Label) bleibt, der Eintrag zeigt „Ziel fehlt“.
    const renamed = bare.replace("## Ergebnis", "## Ergebnis neu");
    const renamedId = [...parseFile("Arbeit/Ziel.md", renamed).nodes.values()].find((node) => node.title === "Ergebnis neu")!.id;
    expect(renamedId).not.toBe(derivedId);
    const [after] = resolveCrossMapRelations(relations, FILES, docs({ "Arbeit/Ziel.md": renamed }));
    expect(after).toMatchObject({ raw: `Arbeit/Ziel.md#${derivedId}`, label: "liefert", resolution: { state: "missing" } });
    expect(after?.filename).toBeUndefined();

    // Mit gespeicherter ID (wie aus Obsidian) bleibt der Eintrag beim Umbenennen gültig.
    const stored = bare.replace("## Ergebnis", "## Ergebnis <!-- bloommd:id=erg01 -->");
    const storedRelations = [{ target: "Arbeit/Ziel.md#erg01", label: "liefert" }];
    const [kept] = resolveCrossMapRelations(storedRelations, FILES, docs({ "Arbeit/Ziel.md": stored.replace("## Ergebnis ", "## Ergebnis neu ") }));
    expect(kept?.resolution).toMatchObject({ state: "ok", nodeId: "erg01", title: "Ergebnis neu" });
  });

  test("a node that is gone is missing", () => {
    const [entry] = resolveCrossMapRelations([{ target: "Arbeit/Ziel.md#weg" }], FILES, docs());
    expect(entry).toMatchObject({ resolution: { state: "missing" } });
    expect(entry?.filename).toBeUndefined();
  });

  test("a renamed or moved map is missing; nothing is followed", () => {
    const moved = [{ filename: "Quelle.md" }, { filename: "Archiv/Ziel.md" }];
    const [entry] = resolveCrossMapRelations(plan().metadata?.relations, moved, docs({ "Archiv/Ziel.md": GOAL }));
    expect(entry?.resolution).toEqual({ state: "missing" });
  });

  test("a listed map that cannot be read is not available, without a title", () => {
    const all = docs();
    all.delete("Arbeit/Ziel.md");
    const [entry] = resolveCrossMapRelations(plan().metadata?.relations, FILES, all);
    expect(entry?.resolution).toEqual({ state: "unavailable" });
    expect(entry?.mapTitle).toBeUndefined();
  });

  test("the map path without .md finds the listed file", () => {
    const [entry] = resolveCrossMapRelations([{ target: "Arbeit/Ziel#erg01" }], FILES, docs());
    expect(entry?.resolution.state).toBe("ok");
  });
});

// The app writes a node's heading and its comment in this form; only the cross-map relation is on the line.
const SAVED_LINE = '## Plan <!-- bloommd:meta={"kind":"topic","relations":[{"target":"Arbeit/Ziel.md#erg01","label":"liefert"}]} -->';
const SAVED = ["# Quelle", "", SAVED_LINE, "", "## Offen", ""].join("\n");
const metaLine = (markdown: string) => markdown.split("\n").find((entry) => entry.includes("bloommd:meta="))!;

describe("saving a node of the map", () => {
  test("without any change the relation line comes back as it was read", () => {
    expect(metaLine(serializeToMarkdown(parseFile("Quelle.md", SAVED)))).toBe(SAVED_LINE);
  });

  test("changing the title leaves the relation line byte for byte as it was", () => {
    const doc = parseFile("Quelle.md", SAVED);
    const node = [...doc.nodes.values()].find((entry) => entry.title === "Plan")!;
    node.title = "Plan neu";
    const saved = serializeToMarkdown(doc);
    expect(metaLine(saved)).toBe(SAVED_LINE.replace("## Plan ", "## Plan neu "));
  });

  test("changing another value of the node (its content) leaves the relation line unchanged", () => {
    const doc = parseFile("Quelle.md", SAVED);
    [...doc.nodes.values()].find((entry) => entry.title === "Plan")!.content = "Neuer Text.";
    expect(metaLine(serializeToMarkdown(doc))).toBe(SAVED_LINE);
  });

  test("with a same-map relation next to it, the cross-map relation still stays as written", () => {
    const doc = parseFile("Quelle.md", SOURCE);
    [...doc.nodes.values()].find((entry) => entry.title === "Plan")!.content = "x";
    expect(metaLine(serializeToMarkdown(doc))).toContain('{"target":"Arbeit/Ziel.md#erg01","label":"liefert"}');
  });
});
