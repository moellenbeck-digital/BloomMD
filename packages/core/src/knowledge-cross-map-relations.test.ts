/** Ticket #522, Stufe 1: a relation can point at a node of another map (`<map path>#<nodeId>`). */
import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import {
  applyKnowledgeNodes,
  crossMapTarget,
  crossMapTargets,
  KnowledgeInputError,
  knowledgeNodeDetail,
  outlineMarkdown,
  parseKnowledgeNodeInputs,
  parseKnowledgeNodePatch,
} from "./knowledge";
import { applyKnowledgeNodesToYDoc } from "./knowledge-yjs";
import { materializeHeadingIds, removeHeadingIds } from "./obsidian-markdown";
import { parseFile, serializeForTransport, serializeToMarkdown } from "./parser";
import { buildWorkspaceIndex } from "./workspace-index";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";

const TARGET = "Arbeit/Ziel.md#text-abc123";
const source = "# Quelle <!-- bloommd:id=root01 -->\n\n## Plan <!-- bloommd:id=plan01 -->\n\n## Offen <!-- bloommd:id=offen01 -->\n";
const goal = "# Ziel <!-- bloommd:id=root01 -->\n\n## Ergebnis <!-- bloommd:id=erg01 -->\n";
/** The id a node has in a map as the tools show it (written maps carry no stored ids: they are derived from the text). */
const idOf = (markdown: string, title: string) => outlineMarkdown(markdown).nodes.find((node) => node.title === title)!.id;

describe("crossMapTarget", () => {
  test("splits at the last # (a file name may contain one); no # means the same map", () => {
    expect(crossMapTarget("Arbeit/Ziel.md#erg01")).toEqual({ path: "Arbeit/Ziel.md", nodeId: "erg01" });
    expect(crossMapTarget("C# Notizen.md#erg01")).toEqual({ path: "C# Notizen.md", nodeId: "erg01" });
    expect(crossMapTarget("erg01")).toBeNull();
    expect(crossMapTarget("t1")).toBeNull();
  });

  test("a # without path or node id is an input error", () => {
    expect(() => crossMapTarget("#erg01")).toThrow(KnowledgeInputError);
    expect(() => crossMapTarget("Arbeit/Ziel.md#")).toThrow(KnowledgeInputError);
    expect(() => parseKnowledgeNodeInputs([{ id: "plan01", relations: [{ target: "#x" }] }])).toThrow(/<map path>#<node id>/);
  });

  test("crossMapTargets lists each target of the inputs once", () => {
    expect(crossMapTargets([
      { id: "a", relations: [{ target: TARGET }, { target: "plan01" }] },
      { id: "b", relations: [{ target: TARGET }, { target: "Arbeit/Z.md#n2", label: "x" }] },
    ])).toEqual([{ path: "Arbeit/Ziel.md", nodeId: "text-abc123" }, { path: "Arbeit/Z.md", nodeId: "n2" }]);
  });
});

describe("writing a cross-map relation", () => {
  test("is stored as written; the node and the other relation stay", () => {
    const change = applyKnowledgeNodes(source, [{ id: "plan01", relations: [{ target: TARGET, label: "liefert" }, { target: "offen01" }] }]);
    const planId = idOf(change.markdown, "Plan");
    const detail = knowledgeNodeDetail(change.markdown, planId);
    expect(detail.relations).toEqual([{ target: TARGET, label: "liefert" }, { target: idOf(change.markdown, "Offen") }]);
    // The same call again changes nothing (the target is the identity of the relation).
    expect(applyKnowledgeNodes(change.markdown, [{ id: planId, relations: [{ target: TARGET, label: "liefert" }] }]).markdown).toBe(change.markdown);
  });

  test("a target without # keeps today's behaviour: a missing node of the same map is Unknown node", () => {
    expect(() => applyKnowledgeNodes(source, [{ id: "plan01", relations: [{ target: "gibt-es-nicht" }] }])).toThrow(/Unknown node "gibt-es-nicht"/);
    expect(() => parseKnowledgeNodePatch({ relations: [{ target: "gibt-es-nicht" }] }, "plan01")).not.toThrow();
  });

  test("the live (Yjs) document stores it too, and a missing same-map node is still refused", () => {
    const doc = new Y.Doc();
    documentToYDoc(parseFile("quelle.md", source), doc);
    applyKnowledgeNodesToYDoc(doc, [{ id: "plan01", relations: [{ target: TARGET }] }]);
    expect(yDocToDocument(doc).nodes.get("plan01")?.metadata?.relations).toEqual([{ target: TARGET }]);
    expect(() => applyKnowledgeNodesToYDoc(doc, [{ id: "plan01", relations: [{ target: "fehlt" }] }])).toThrow(/Unknown node/);
  });
});

describe("round trip: the edge stays unchanged", () => {
  const withRelation = applyKnowledgeNodes(source, [{ id: "plan01", relations: [{ target: TARGET, label: "liefert" }] }]).markdown;
  const relationsOf = (markdown: string) => [...parseFile("quelle.md", markdown).nodes.values()].find((node) => node.title === "Plan")?.metadata?.relations;

  test("parse and serialize (app save, with and without transport ids)", () => {
    const parsed = parseFile("quelle.md", withRelation);
    expect(relationsOf(serializeToMarkdown(parsed))).toEqual([{ target: TARGET, label: "liefert" }]);
    expect(relationsOf(serializeForTransport(parsed))).toEqual([{ target: TARGET, label: "liefert" }]);
    // Twice: a second save does not rewrite the target either.
    expect(relationsOf(serializeToMarkdown(parseFile("quelle.md", serializeToMarkdown(parsed))))).toEqual([{ target: TARGET, label: "liefert" }]);
  });

  test("Obsidian: ids are materialized and removed again without touching the target", () => {
    const materialized = materializeHeadingIds(withRelation);
    expect(materialized).toContain(TARGET);
    expect(removeHeadingIds(materialized)).toContain(TARGET);
    expect(relationsOf(removeHeadingIds(materialized))).toEqual([{ target: TARGET, label: "liefert" }]);
  });

  test("Yjs: map to live document and back", () => {
    const doc = new Y.Doc();
    documentToYDoc(parseFile("quelle.md", withRelation), doc);
    const markdown = serializeToMarkdown(yDocToDocument(doc));
    expect(relationsOf(markdown)).toEqual([{ target: TARGET, label: "liefert" }]);
  });

  test("saving a map whose same-map relation is a text anchor still resolves it, next to the cross-map one", () => {
    const both = applyKnowledgeNodes(withRelation, [{ id: idOf(withRelation, "Plan"), relations: [{ target: idOf(withRelation, "Offen") }] }]).markdown;
    const saved = serializeToMarkdown(parseFile("quelle.md", both));
    const relations = relationsOf(saved)!;
    expect(relations.map((relation) => relation.target)).toContain(TARGET);
    expect(relations).toHaveLength(2);
  });
});

describe("workspace index: broken-relation", () => {
  const linked = applyKnowledgeNodes(source, [{ id: "plan01", relations: [{ target: "Arbeit/Ziel.md#erg01", label: "liefert" }] }]).markdown;
  const files = (target = goal) => [{ path: "Arbeit/Quelle.md", markdown: linked }, ...(target ? [{ path: "Arbeit/Ziel.md", markdown: target }] : [])];
  const broken = (list: ReturnType<typeof files>, options = {}) => buildWorkspaceIndex(list, { today: "2026-12-12", ...options }).findings.filter((finding) => finding.code === "broken-relation");

  test("a valid target is no finding", () => {
    expect(broken(files())).toEqual([]);
  });

  test("a renamed or moved target map is reported with source and target as written", () => {
    const moved = [{ path: "Arbeit/Quelle.md", markdown: linked }, { path: "Archiv/Ziel.md", markdown: goal }];
    expect(broken(moved)).toEqual([expect.objectContaining({
      code: "broken-relation",
      path: "Arbeit/Quelle.md",
      source: { nodeId: idOf(linked, "Plan"), nodeTitle: "Plan" },
      target: "Arbeit/Ziel.md#erg01",
      line: 3,
    })]);
    expect(broken(files(""))).toHaveLength(1);
  });

  test("a deleted or renamed target node is reported", () => {
    expect(broken(files("# Ziel <!-- bloommd:id=root01 -->\n\n## Anderes <!-- bloommd:id=x1 -->\n"))).toHaveLength(1);
  });

  test("a target without a stored id: the derived id (path + title) changes on renaming, the relation is reported and not followed (#560)", () => {
    const bareGoal = "# Ziel\n\n## Ergebnis\n";
    const derivedId = [...parseFile("Arbeit/Ziel.md", bareGoal).nodes.values()].find((node) => node.title === "Ergebnis")!.id;
    const stored = '# Quelle\n\n## Plan <!-- bloommd:meta={"kind":"topic","relations":[{"target":"Arbeit/Ziel.md#' + derivedId + '","label":"liefert"}]} -->\n';
    const list = (target: string) => [{ path: "Arbeit/Quelle.md", markdown: stored }, { path: "Arbeit/Ziel.md", markdown: target }];
    expect(broken(list(bareGoal))).toEqual([]);
    expect(broken(list(bareGoal.replace("## Ergebnis", "## Ergebnis neu")))).toEqual([expect.objectContaining({ code: "broken-relation", target: `Arbeit/Ziel.md#${derivedId}` })]);
    // Mit gespeicherter ID bleibt dieselbe Umbenennung ohne Befund.
    expect(broken(files(goal.replace("## Ergebnis", "## Ergebnis neu")))).toEqual([]);
  });

  test("the path may leave out .md and differ in case", () => {
    const loose = applyKnowledgeNodes(source, [{ id: "plan01", relations: [{ target: "arbeit/ziel#erg01" }] }]).markdown;
    expect(broken([{ path: "Arbeit/Quelle.md", markdown: loose }, { path: "Arbeit/Ziel.md", markdown: goal }])).toEqual([]);
  });

  test("a relation into a map the caller may not read is not judged", () => {
    expect(broken(files(""), { unreadableRelationTargets: (path: string) => path.startsWith("Arbeit/") })).toEqual([]);
  });

  test("a hand-written relation in the file is checked, too; same-map relations are not", () => {
    const manual = `# Quelle <!-- bloommd:id=root01 -->\n\n## Plan <!-- bloommd:id=plan01 --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"Arbeit/Weg.md#n1"},{"target":"offen01"},{"target":"#kaputt"}]} -->\n\n## Offen <!-- bloommd:id=offen01 -->\n`;
    const findings = broken([{ path: "Arbeit/Quelle.md", markdown: manual }]);
    expect(findings.map((finding) => finding.target)).toEqual(["Arbeit/Weg.md#n1"]);
  });
});
