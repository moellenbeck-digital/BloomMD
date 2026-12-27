import { describe, expect, test } from "bun:test";
import {
  AgentLedger,
  AgentProposalConflictError,
  ACCESS_CONFIG_INVALID_MESSAGE,
  accessFor,
  checkAccessConfig,
  areaCovers,
  areaKey,
  cloudAreaOf,
  cloudFilenameFromPath,
  allowedAreasOf,
  hasAreaRule,
  shortenTitle,
  stripAreaPrefix,
  allowedAreasOf,
  hasAreaRule,
  shortenTitle,
  stripAreaPrefix,
  normalizeAreaPath,
  vaultAreaPath,
  isVaultNotePath,
  knowledgeVersion,
  outlineDiff,
  parseAccessConfig,
  strictAccessConfig,
  strictVaultAccessConfig,
  type VaultAccessConfig,
  vaultArea,
  type AgentDocuments,
  type AgentStateFiles,
} from "./agent-ledger";
import { localIsoDay } from "./knowledge";

/** In-memory state folder and notes, the way the Obsidian plugin's vault adapter behaves. */
function memoryTarget() {
  const state = new Map<string, string>();
  const notes = new Map<string, string>();
  const files: AgentStateFiles = {
    read: async (name) => state.get(name) ?? null,
    write: async (name, text) => void state.set(name, text),
    append: async (name, text) => void state.set(name, (state.get(name) ?? "") + text),
    remove: async (name) => void state.delete(name),
    list: async (dir) => [...state.keys()].filter((name) => name.startsWith(`${dir}/`)).map((name) => name.slice(dir.length + 1)),
  };
  const documents: AgentDocuments = {
    read: async (path) => (notes.has(path) ? { path, markdown: notes.get(path)!, version: knowledgeVersion(notes.get(path)!) } : null),
    write: async (path, markdown, expected) => {
      const current = notes.get(path);
      if (expected === null ? current !== undefined : current === undefined || knowledgeVersion(current) !== expected) throw new Error(`${path} changed since it was read.`);
      notes.set(path, markdown);
      return { version: knowledgeVersion(markdown) };
    },
    remove: async (path) => void notes.delete(path),
  };
  return { state, notes, files, documents };
}

const MAP = "# Physik <!-- bloommd:id=root -->\n\n## Wärme <!-- bloommd:id=w -->\n\nArbeit.\n";
const NEXT = "# Physik <!-- bloommd:id=root -->\n\n## Wärme <!-- bloommd:id=w -->\n\nArbeit und Energie.\n\n## Optik <!-- bloommd:id=o -->\n";
/** What is written on approval: the proposal brought no `updatedAt`, so the changed and new nodes get the day of the approval (#528). */
const stampOfToday = `<!-- bloommd:meta={"kind":"topic","updatedAt":"${localIsoDay()}"} -->`;
const APPROVED_NEXT = `# Physik <!-- bloommd:id=root -->\n\n## Wärme <!-- bloommd:id=w --> ${stampOfToday}\n\nArbeit und Energie.\n\n## Optik <!-- bloommd:id=o --> ${stampOfToday}\n`;

describe("rights", () => {
  test("areas fold case, strictest wins; an area with an unknown value is closed, not opened", () => {
    const config = parseAccessConfig(JSON.stringify({ access: "write", areas: { Arbeit: "propose", arbeit: "read", Schule: "nope" } }));
    expect(config.areas).toEqual({ Arbeit: "propose", arbeit: "read", Schule: "kein" });
    expect(accessFor(config, "ARBEIT")).toBe("read");
    expect(accessFor(config, "Schule")).toBe("kein");
    expect(accessFor(config, "Sonst")).toBe("write");
  });

  test("E4 = V2 (#705): without, with a broken or with an old agent.json without a valid value the agent has no access (kein)", () => {
    const kein: VaultAccessConfig = { access: "kein", areas: {} };
    expect(parseAccessConfig(null)).toEqual(kein);
    expect(parseAccessConfig("{oops")).toEqual(kein);
    expect(parseAccessConfig("")).toEqual(kein);
    expect(parseAccessConfig("null")).toEqual(kein);
    expect(parseAccessConfig("[]")).toEqual(kein);
    expect(parseAccessConfig("{}")).toEqual(kein);
    expect(parseAccessConfig('{"areas":{"Arbeit":"write"}}')).toEqual(kein);
    expect(parseAccessConfig('{"access":"admin"}')).toEqual(kein);
    expect(parseAccessConfig('{"access":7,"areas":{}}')).toEqual(kein);
    expect(parseAccessConfig('{"access":"write","areas":"Arbeit"}')).toEqual(kein);
    // An explicitly set right stays valid, `kein` included.
    expect(parseAccessConfig('{"access":"propose"}')).toEqual({ access: "propose", areas: {} });
    expect(parseAccessConfig('{"access":"read","areas":{"Geheim":"kein"}}')).toEqual({ access: "read", areas: { Geheim: "kein" } });
  });

  test("E4 = V2 (#705): checkAccessConfig names the problem for a file that cannot be trusted, not for a missing one or a good one", () => {
    expect(checkAccessConfig(null).problem).toBeUndefined();
    expect(checkAccessConfig('{"access":"write","areas":{"Arbeit":"read"}}').problem).toBeUndefined();
    for (const bad of ["{oops", "{}", '{"access":"admin"}', '{"access":"write","areas":{"Arbeit":"nope"}}', '{"access":"write","areas":[1]}']) {
      expect(checkAccessConfig(bad).problem).toBe(ACCESS_CONFIG_INVALID_MESSAGE);
    }
    expect(ACCESS_CONFIG_INVALID_MESSAGE).toBe("agent.json ungültig – kein Zugriff, neu einrichten mit `agent setup`");
  });

  test("E4 = V2 (#705): a ledger without agent.json, or with a broken one, gives the agent no access in any area", async () => {
    const { files } = memoryTarget();
    const ledger = new AgentLedger(files, "Agent", "vault");
    expect(await ledger.access("Arbeit")).toBe("kein");
    await files.write("agent.json", "{oops");
    expect(await ledger.access("Arbeit")).toBe("kein");
    expect((await ledger.rightsChecked()).problem).toBe(ACCESS_CONFIG_INVALID_MESSAGE);
    await ledger.setRights({ access: "propose" });
    expect(await ledger.access("Arbeit")).toBe("propose");
  });

  test("the longest matching area wins: sub-area before parent area before the default", () => {
    const config = { access: "propose" as const, areas: { Learnings: "read" as const, "Learnings/dev-team": "write" as const, "learnings/dev-team/privat": "read" as const } };
    expect(accessFor(config, "Learnings")).toBe("read");
    expect(accessFor(config, "Learnings/dev-team")).toBe("write");
    expect(accessFor(config, "LEARNINGS/Dev-Team/Coder")).toBe("write");
    expect(accessFor(config, "Learnings/dev-team/Privat/x")).toBe("read");
    expect(accessFor(config, "Learnings/andere")).toBe("read");
    expect(accessFor(config, "Arbeit")).toBe("propose");
    expect(accessFor(config, "")).toBe("propose");
    // "Learnings-extra" is not below "Learnings": whole parts are compared, not text prefixes.
    expect(accessFor(config, "Learnings-extra")).toBe("propose");
    // Composed and decomposed umlauts are the same area; so are stray spaces around the parts.
    expect(accessFor({ access: "read", areas: { "Küche/Rezepte": "write" } }, "Ku\u0308che / rezepte")).toBe("write");
  });

  test("two spellings of the same sub-area keep the strictest right; the top level only covers itself", () => {
    expect(accessFor({ access: "write", areas: { "Arbeit/Plan": "write", "arbeit/PLAN": "propose" } }, "Arbeit/Plan")).toBe("propose");
    expect(accessFor({ access: "write", areas: { "": "read" } }, "")).toBe("read");
    expect(accessFor({ access: "write", areas: { "": "read" } }, "Arbeit")).toBe("write");
  });

  test("strict rights from a request are normalized; invalid ones are refused", () => {
    expect(strictAccessConfig({ access: "propose", areas: { " Learnings / dev-team ": "write", Arbeit: "read", arbeit: "write" } })).toEqual({ access: "propose", areas: { "Learnings/dev-team": "write", Arbeit: "read" } });
    expect(strictAccessConfig({ access: "read" })).toEqual({ access: "read", areas: {} });
    expect(() => strictAccessConfig({ access: "admin" })).toThrow(/read, propose or write/);
    expect(() => strictAccessConfig(null)).toThrow(/read, propose or write/);
    expect(() => strictAccessConfig({ access: "read", areas: { Arbeit: "nope" } })).toThrow(/"Arbeit" must be/);
    expect(() => strictAccessConfig({ access: "read", areas: { " / ": "read" } })).toThrow(/needs a name/);
    expect(() => strictAccessConfig({ access: "read", areas: [] })).toThrow(/object/);
    expect(() => strictAccessConfig({ access: "read", areas: Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`a${index}`, "read"])) })).toThrow(/At most 100/);
  });

  test("area helpers fold names and read the area from a cloud file name", () => {
    expect(areaCovers("Learnings", "learnings/dev-team")).toBe(true);
    expect(areaCovers("Learnings/dev-team", "Learnings")).toBe(false);
    expect(areaCovers("", "")).toBe(true);
    expect(areaCovers("", "Arbeit")).toBe(false);
    expect(areaKey(" Arbeit / Plan ")).toBe("arbeit/plan");
    expect(normalizeAreaPath("/Arbeit//Plan/")).toBe("Arbeit/Plan");
    expect(cloudAreaOf("Arbeit – Projekt X.md")).toBe("Arbeit");
    expect(cloudAreaOf("Learnings › dev-team – Idee – Teil 2.md")).toBe("Learnings/dev-team");
    expect(cloudAreaOf("Ohne Bereich.md")).toBe("");
    expect(cloudAreaOf(" – Nur Titel.md")).toBe("");
    expect(vaultAreaPath("Learnings/dev-team/Idee.md")).toBe("Learnings/dev-team");
    expect(vaultAreaPath("Top.md")).toBe("");
  });

  test("note paths stay inside the vault", () => {
    expect(isVaultNotePath("Schule/Physik.md")).toBe(true);
    for (const bad of ["../x.md", ".obsidian/a.md", "a/.bloommd/x.md", "/abs.md", "Schule/bild.png", "a//b.md", "C:/x.md"]) expect(isVaultNotePath(bad)).toBe(false);
    expect(vaultArea("Schule/Physik/Optik.md")).toBe("Schule");
    expect(vaultArea("Top.md")).toBe("");
  });
});

describe("proposals", () => {
  test("approve writes the note, records an approved history entry, removes the proposal and logs the reviewer", async () => {
    const target = memoryTarget();
    target.notes.set("Schule/Physik.md", MAP);
    const agent = new AgentLedger(target.files, "OpenClaw", "vault");
    const id = await agent.propose({ tool: "bloommd_update_map", path: "Schule/Physik.md", area: "Schule", baseVersion: knowledgeVersion(MAP), markdown: NEXT, summary: "1 created", reason: "Unterricht" });
    const owner = new AgentLedger(target.files, "Max", "vault");
    const [proposal] = await owner.proposals();
    expect(proposal).toEqual(expect.objectContaining({ id, agent: "OpenClaw", reason: "Unterricht" }));
    const result = await owner.applyProposal(proposal!, "Max", target.documents);
    expect(target.notes.get("Schule/Physik.md")).toBe(APPROVED_NEXT);
    expect(await owner.proposals()).toEqual([]);
    const [entry] = await owner.history();
    expect(entry).toEqual(expect.objectContaining({ changeId: result.changeId, origin: "approved", tool: "bloommd_update_map (approved by Max)", before: MAP, afterVersion: knowledgeVersion(APPROVED_NEXT) }));
    expect((await owner.changes()).map((line) => [line.event, line.reviewer ?? null])).toEqual([["approved", "Max"], ["proposed", null]]);
  });

  test("a changed note is a conflict with the current text; overwriting is a deliberate choice", async () => {
    const target = memoryTarget();
    target.notes.set("Schule/Physik.md", MAP);
    const owner = new AgentLedger(target.files, "Max", "vault");
    await owner.propose({ tool: "bloommd_update_map", path: "Schule/Physik.md", area: "Schule", baseVersion: knowledgeVersion(MAP), markdown: NEXT, summary: "x" });
    target.notes.set("Schule/Physik.md", `${MAP}\nEdited by hand.\n`);
    const [proposal] = await owner.proposals();
    const conflict = await owner.applyProposal(proposal!, "Max", target.documents).catch((error: unknown) => error);
    expect(conflict).toBeInstanceOf(AgentProposalConflictError);
    expect((conflict as AgentProposalConflictError).current?.markdown).toContain("Edited by hand.");
    expect(target.notes.get("Schule/Physik.md")).toContain("Edited by hand.");
    await owner.applyProposal(proposal!, "Max", target.documents, { overwrite: true });
    expect(target.notes.get("Schule/Physik.md")).toBe(APPROVED_NEXT);
    expect((await owner.history())[0]?.before).toContain("Edited by hand.");
  });

  test("reject removes the proposal and logs reviewer and reason; unknown ids fail", async () => {
    const target = memoryTarget();
    const owner = new AgentLedger(target.files, "Max", "vault");
    const id = await owner.propose({ tool: "bloommd_create_map", path: "Arbeit/Neu.md", area: "Arbeit", baseVersion: null, markdown: "# Neu\n", summary: "new" });
    await owner.rejectProposal(id, "Max", "Gehört nach Projekte");
    expect(await owner.proposals()).toEqual([]);
    expect((await owner.changes(1))[0]).toEqual(expect.objectContaining({ event: "rejected", reviewer: "Max", reason: "Gehört nach Projekte" }));
    await expect(owner.rejectProposal(id, "Max")).rejects.toThrow(/not found/);
    await expect(owner.rejectProposal("../agent", "Max")).rejects.toThrow(/not found/);
  });
});

describe("undo", () => {
  test("the agent may undo only its own direct writes within its rights; the owner may undo anything", async () => {
    const target = memoryTarget();
    target.notes.set("Schule/Physik.md", NEXT);
    const agent = new AgentLedger(target.files, "OpenClaw", "vault");
    const owner = new AgentLedger(target.files, "Max", "vault");
    const options = { areaOf: vaultArea };
    const written = await agent.remember({ origin: "agent", tool: "bloommd_update_map", path: "Schule/Physik.md", before: MAP, afterVersion: knowledgeVersion(NEXT) });
    await owner.setRights({ access: "write", areas: { Schule: "read" } });
    await expect(agent.undo(written, target.documents, options)).rejects.toThrow(/may only read/);
    await owner.setRights({ access: "propose" });
    expect(await agent.undo(written, target.documents, options)).toEqual(expect.objectContaining({ proposed: expect.stringMatching(/^p/) }));
    expect(target.notes.get("Schule/Physik.md")).toBe(NEXT);
    await expect(new AgentLedger(target.files, "Other", "vault").undo(written, target.documents, options)).rejects.toThrow(/only the owner/);
    expect(await owner.undo(written, target.documents, { ...options, asOwner: true })).toEqual({ undone: written, path: "Schule/Physik.md" });
    expect(target.notes.get("Schule/Physik.md")).toBe(MAP);
    expect((await owner.changes(1))[0]).toEqual(expect.objectContaining({ event: "undone", by: "owner" }));
    await expect(owner.undo(written, target.documents, options)).rejects.toThrow(/not in the history/);
  });

  test("an edited note is not undone; a created note is removed", async () => {
    const target = memoryTarget();
    const owner = new AgentLedger(target.files, "Max", "vault");
    target.notes.set("Neu.md", "# Neu\n");
    const created = await owner.remember({ origin: "agent", tool: "bloommd_create_map", path: "Neu.md", before: null, afterVersion: knowledgeVersion("# Neu\n") });
    target.notes.set("Neu.md", "# Neu\n\nbearbeitet\n");
    await expect(owner.undo(created, target.documents, { asOwner: true, areaOf: vaultArea })).rejects.toThrow(/edited after change/);
    target.notes.set("Neu.md", "# Neu\n");
    await owner.undo(created, target.documents, { asOwner: true, areaOf: vaultArea });
    expect(target.notes.has("Neu.md")).toBe(false);
    await expect(owner.undo("../x", target.documents, { areaOf: vaultArea })).rejects.toThrow(/Unknown change id/);
  });

  test("history keeps the newest entries only", async () => {
    const target = memoryTarget();
    const ledger = new AgentLedger(target.files, "Max", "vault");
    for (let index = 0; index < 3; index += 1) await ledger.remember({ tool: "t", path: "a.md", before: "", afterVersion: "v" });
    expect((await ledger.history()).length).toBe(3);
  });
});

describe("requests", () => {
  test("a person asks about a node, the agent answers, the person removes it", async () => {
    const target = memoryTarget();
    const owner = new AgentLedger(target.files, "Max", "vault");
    await expect(owner.createRequest({ path: "Schule/Physik.md", question: "  " })).rejects.toThrow(/needs a question/);
    const request = await owner.createRequest({ path: "Schule/Physik.md", nodeId: "w", nodeTitle: "Wärme", question: "Erklär den 1. Hauptsatz" });
    expect(request).toEqual(expect.objectContaining({ status: "open", by: "Max", nodeId: "w" }));
    const agent = new AgentLedger(target.files, "OpenClaw", "vault");
    const answered = await agent.answerRequest(request.id, { answer: "ΔU = Q + W", proposalId: "pabc" });
    expect(answered).toEqual(expect.objectContaining({ status: "answered", agent: "OpenClaw", answer: "ΔU = Q + W", proposalId: "pabc" }));
    expect((await owner.requests())[0]?.status).toBe("answered");
    await owner.removeRequest(request.id);
    expect(await owner.requests()).toEqual([]);
    await expect(owner.request("x")).rejects.toThrow(/not found/);
  });
});

describe("outline diff", () => {
  test("lists added, changed and removed headings", () => {
    expect(outlineDiff(MAP, NEXT)).toEqual([{ mark: "~", id: "w", title: "Wärme", level: 2 }, { mark: "+", id: "o", title: "Optik", level: 2 }]);
    expect(outlineDiff(NEXT, MAP)).toEqual([{ mark: "~", id: "w", title: "Wärme", level: 2 }, { mark: "-", id: "o", title: "Optik", level: 2 }]);
    expect(outlineDiff(null, "# Neu\n").map((line) => line.mark)).toEqual(["+"]);
  });
});

describe("cloudFilenameFromPath (#446)", () => {
  test("maps the segments before the last / to the cloud area spelling", () => {
    expect(cloudFilenameFromPath("Team/ops/Übersicht.md")).toBe("Team › ops – Übersicht.md");
    expect(cloudFilenameFromPath("Team/Übersicht.md")).toBe("Team – Übersicht.md");
    expect(cloudFilenameFromPath("A/B/C/Titel.md")).toBe("A › B › C – Titel.md");
  });

  test("drops empty segments and edge whitespace", () => {
    expect(cloudFilenameFromPath("/Team//ops/x.md")).toBe("Team › ops – x.md");
    expect(cloudFilenameFromPath(" Team / ops / x.md ")).toBe("Team › ops – x.md");
    expect(cloudFilenameFromPath("/Notiz.md")).toBe("Notiz.md");
  });

  test("keeps a name without / as it is, and one without a title", () => {
    expect(cloudFilenameFromPath("Notiz.md")).toBe("Notiz.md");
    expect(cloudFilenameFromPath("Team › ops – Übersicht.md")).toBe("Team › ops – Übersicht.md");
    expect(cloudFilenameFromPath("Team/")).toBe("Team/");
  });

  test("the result is read back by cloudAreaOf", () => {
    expect(cloudAreaOf(cloudFilenameFromPath("Team/ops/Übersicht.md"))).toBe("Team/ops");
    expect(cloudAreaOf(cloudFilenameFromPath("Team/Übersicht.md"))).toBe("Team");
    expect(cloudAreaOf(cloudFilenameFromPath("Notiz.md"))).toBe("");
  });
});

describe("kein in a vault (#597)", () => {
  test("accessFor knows kein: the longest rule wins, two spellings keep the strictest, the default applies without a rule", () => {
    const config = { access: "read" as const, areas: { Learnings: "kein" as const, "Learnings/shared": "write" as const } };
    expect(accessFor<"kein" | "read" | "propose" | "write">(config, "Learnings/team-a")).toBe("kein");
    expect(accessFor<"kein" | "read" | "propose" | "write">(config, "Learnings/shared")).toBe("write");
    expect(accessFor<"kein" | "read" | "propose" | "write">(config, "Arbeit")).toBe("read");
    expect(accessFor<"kein" | "read" | "propose" | "write">({ access: "kein", areas: {} }, "Arbeit")).toBe("kein");
    expect(accessFor<"kein" | "read" | "propose" | "write">({ access: "write", areas: { Arbeit: "write", arbeit: "kein" } }, "Arbeit")).toBe("kein");
  });

  test("strictAccessConfig (cloud) and strictVaultAccessConfig both take kein as default and per area (#598)", () => {
    const input: unknown = { access: "kein", areas: { " Learnings / team-a ": "kein", Arbeit: "write" } };
    const expected: VaultAccessConfig = { access: "kein", areas: { "Learnings/team-a": "kein", Arbeit: "write" } };
    expect(strictVaultAccessConfig(input)).toEqual(expected);
    expect(strictAccessConfig(input)).toEqual(expected);
    expect(strictAccessConfig({ access: "read", areas: { Arbeit: "kein", arbeit: "write" } })).toEqual({ access: "read", areas: { Arbeit: "kein" } });
    expect(() => strictVaultAccessConfig({ access: "nichts" })).toThrow("Access must be kein, read, propose or write.");
    expect(() => strictAccessConfig({ access: "nichts" })).toThrow("Access must be kein, read, propose or write.");
    expect(() => strictAccessConfig({ access: "read", areas: { Arbeit: "nope" } })).toThrow('The right for "Arbeit" must be kein, read, propose or write.');
  });

  test("a ledger with a rights source decides by it, the old agent.json does not count", async () => {
    const { files } = memoryTarget();
    await new AgentLedger(files, "x", "vault").setRights({ access: "write" });
    const own = new AgentLedger(files, "B", "vault", undefined, async () => ({ access: "read", areas: { Geheim: "kein" } }));
    expect(await own.access("Geheim")).toBe("kein");
    expect(await own.access("Arbeit")).toBe("read");
    expect(await new AgentLedger(files, "x", "vault").access("Geheim")).toBe("write");
  });
});

describe("Bereich ohne Regel und Namensbildung (#1297)", () => {
  type Right = "kein" | "read" | "propose" | "write";
  const config = { access: "kein" as Right, areas: { Arbeit: "write" as Right, "Arbeit/Notizen": "propose" as Right, Privat: "kein" as Right, "Finanzen ›": "kein" as Right } };

  test("hasAreaRule tells an own rule (also `kein`, also of a parent area) from the default", () => {
    expect(hasAreaRule(config, "Arbeit")).toBe(true);
    expect(hasAreaRule(config, "Arbeit/Notizen/2026")).toBe(true);
    expect(hasAreaRule(config, "arbeit")).toBe(true);
    expect(hasAreaRule(config, "Privat")).toBe(true);
    expect(hasAreaRule(config, "Privat/Konten")).toBe(true);
    expect(hasAreaRule(config, "Recherche")).toBe(false);
    expect(hasAreaRule(config, "")).toBe(false);
    expect(hasAreaRule({ access: "propose" as Right }, "Recherche")).toBe(false);
  });

  test("allowedAreasOf lists only the own rules other than kein, sorted, never the default or hidden areas", () => {
    expect(allowedAreasOf(config)).toEqual([{ area: "Arbeit", access: "write" }, { area: "Arbeit/Notizen", access: "propose" }]);
    expect(allowedAreasOf({ access: "write" as Right, areas: { Geheim: "kein" as Right } })).toEqual([]);
  });

  test("stripAreaPrefix removes both spellings of the area, whole area only", () => {
    expect(stripAreaPrefix("Arbeit › Notizen – Plan", "Arbeit/Notizen")).toBe("Plan");
    expect(stripAreaPrefix("Arbeit/Notizen/Plan", "Arbeit/Notizen")).toBe("Plan");
    expect(stripAreaPrefix("arbeit › notizen – Plan", "Arbeit/Notizen")).toBe("Plan");
    expect(stripAreaPrefix("Arbeit – Plan", "Arbeit")).toBe("Plan");
    expect(stripAreaPrefix("Arbeit › Plan", "Arbeit/Notizen")).toBe("Arbeit › Plan");
    expect(stripAreaPrefix("Arbeitsplan", "Arbeit")).toBe("Arbeitsplan");
    expect(stripAreaPrefix("Arbeit – ", "Arbeit")).toBe("Arbeit – ");
    expect(stripAreaPrefix("Plan", "")).toBe("Plan");
  });

  test("cloudFilenameFromPath does not double the area prefix", () => {
    expect(cloudFilenameFromPath("Arbeit/Notizen/Arbeit › Notizen – Plan.md")).toBe("Arbeit › Notizen – Plan.md");
    expect(cloudFilenameFromPath("Arbeit/Notizen/Plan.md")).toBe("Arbeit › Notizen – Plan.md");
  });

  test("shortenTitle cuts at a word boundary and says so", () => {
    expect(shortenTitle("Kurz")).toEqual({ title: "Kurz", shortened: false });
    const long = Array.from({ length: 20 }, (_, i) => `Wort${i}`).join(" ");
    expect(long.length).toBeGreaterThan(80);
    const cut = shortenTitle(long);
    expect(cut.shortened).toBe(true);
    expect(cut.title.length).toBeLessThanOrEqual(80);
    expect(long.startsWith(cut.title)).toBe(true);
    expect(long[cut.title.length]).toBe(" ");
    const eighty = "a".repeat(80);
    expect(shortenTitle(eighty)).toEqual({ title: eighty, shortened: false });
    expect(shortenTitle("x".repeat(120))).toEqual({ title: "x".repeat(80), shortened: true });
  });
});
