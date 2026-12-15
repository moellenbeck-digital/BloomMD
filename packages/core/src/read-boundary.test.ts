import { describe, expect, test } from "bun:test";
import { readBoundaryFromRights, unrestrictedReadBoundary, type ReadBoundary } from "./read-boundary";
import { searchWorkspace } from "./workspace-search";
import { callWorkspaceAgentTool } from "./workspace-agent";

/** Ticket #668: the search asks the read boundary before it forms any candidate. */

const map = (title: string, body: string) => `# ${title}\n\n${body}\n`;
const A = [
  { path: "Offen/Eins.md", markdown: map("Eins", "Gemeinwort steht hier. Siehe [[Zwei]].") },
  { path: "Offen/Zwei.md", markdown: map("Zwei", "Gemeinwort auch hier.") },
];
const B = [
  { path: "Aaa-Privat/Geheim.md", markdown: map("Gemeinwort Geheim", "Quarkstrudel und Gemeinwort. Siehe [[Eins]].") },
  { path: "Aaa-Privat/Zweite.md", markdown: map("Zweite", "Gemeinwort, Gemeinwort, Gemeinwort.") },
];
const both = [...B, ...A];
const rights = { access: "read" as const, areas: { "Aaa-Privat": "kein" as const } };
const vaultArea = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const agent = () => readBoundaryFromRights("Agent B", rights, vaultArea);
const human = () => unrestrictedReadBoundary("Person");

describe("searchWorkspace with a read boundary (#668)", () => {
  test("Kandidatenmenge: a word that exists only in the hidden area gives the answer of a workspace without it", () => {
    expect(searchWorkspace(both, { text: "Quarkstrudel", readBoundary: agent() })).toEqual([]);
    expect(searchWorkspace(both, { text: "Quarkstrudel", readBoundary: agent() })).toEqual(searchWorkspace(A, { text: "Quarkstrudel", readBoundary: human() }));
  });

  test("Trefferzahl, Reihenfolge and limit equal those of a workspace with only the readable area", () => {
    // The hidden files score higher (title match) and sort first by path: if they took part, they would take the limit.
    for (const limit of [undefined, 1, 2, 5]) {
      const hidden = searchWorkspace(both, { text: "Gemeinwort", limit, readBoundary: agent() });
      const only = searchWorkspace(A, { text: "Gemeinwort", limit, readBoundary: human() });
      expect(hidden).toEqual(only);
    }
    expect(searchWorkspace(both, { text: "Gemeinwort", limit: 1, readBoundary: agent() }).map((hit) => hit.path)).toEqual(["Offen/Eins.md"]);
    // The person without restriction still finds everything.
    expect(searchWorkspace(both, { text: "Gemeinwort", readBoundary: human() })).toHaveLength(4);
  });

  test("no title, path or excerpt of the hidden area appears anywhere in the answer", () => {
    const answer = JSON.stringify(searchWorkspace(both, { text: "Gemeinwort", readBoundary: agent() }));
    for (const secret of ["Geheim", "Aaa-Privat", "Quarkstrudel", "Zweite"]) expect(answer).not.toContain(secret);
  });

  test("the link graph, folder and link filters see only readable files", () => {
    // `Geheim` links to `Eins`: a hidden file must not show up as "links to Eins".
    expect(searchWorkspace(both, { linksTo: "Offen/Eins.md", readBoundary: human() }).map((hit) => hit.path)).toEqual(["Aaa-Privat/Geheim.md"]);
    expect(searchWorkspace(both, { linksTo: "Offen/Eins.md", readBoundary: agent() })).toEqual([]);
    expect(searchWorkspace(both, { linkedFrom: "Aaa-Privat/Geheim.md", readBoundary: agent() })).toEqual([]);
    expect(searchWorkspace(both, { folder: "Aaa-Privat", readBoundary: agent() })).toEqual(searchWorkspace(A, { folder: "Aaa-Privat", readBoundary: human() }));
    expect(searchWorkspace(both, { readBoundary: agent() }).map((hit) => hit.path)).toEqual(["Offen/Eins.md", "Offen/Zwei.md"]);
  });

  test("the boundary is asked on every request and nothing is kept: a right taken away applies to the next search", () => {
    let hidden = false;
    const asks: string[] = [];
    const boundary: ReadBoundary = { actor: "Agent B", now: new Date(), canRead: (path) => (asks.push(path), !hidden || !path.startsWith("Aaa-Privat")) };
    expect(searchWorkspace(both, { text: "Quarkstrudel", readBoundary: boundary })).toHaveLength(1);
    hidden = true;
    expect(searchWorkspace(both, { text: "Quarkstrudel", readBoundary: boundary })).toEqual([]);
    // First request: once for the candidate, once more when the citation is built (#667, second safeguard); the second request asks again, once, and stops there.
    expect(asks.filter((path) => path === "Aaa-Privat/Geheim.md")).toHaveLength(3);
  });

  test("the tool workspace_search applies the boundary of the caller", () => {
    const hidden = callWorkspaceAgentTool(both, "workspace_search", { text: "Quarkstrudel" }, { readBoundary: agent() });
    expect(hidden.value).toEqual([]);
    const person = callWorkspaceAgentTool(both, "workspace_search", { text: "Quarkstrudel" }, { readBoundary: human() });
    expect(person.value).toHaveLength(1);
  });

  test("the boundary follows the existing rights: the deepest rule wins, the default right applies elsewhere", () => {
    const nested = readBoundaryFromRights("x", { access: "kein", areas: { Offen: "read", "Offen/Intern": "kein" } }, vaultArea);
    expect(nested.canRead("Offen/Eins.md")).toBe(true);
    expect(nested.canRead("Offen/Intern/Plan.md")).toBe(false);
    expect(nested.canRead("Woanders/Karte.md")).toBe(false);
    expect(nested.canRead("Top.md")).toBe(false);
  });
});
