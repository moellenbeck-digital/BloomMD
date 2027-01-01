/**
 * Ticket #1300 — `agent context` without `--stand`: the start page and the released cards it links to,
 * everything else only as a hint; rights, size limit, self-signed cards, same answer for CLI and MCP.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentRevision } from "@bloommd/core";
import { parseFrontmatter } from "@bloommd/core/frontmatter";
import { applyKnowledgeRelease } from "@bloommd/core/knowledge-release";
import { hashWikiBody } from "@bloommd/core/wiki";
import { agentVaultService, runAgentCli } from "./agent-cli";
import { CONTEXT_MAX_CHARS_DEFAULT, cardSize, fitCards, judgeContextCard, linkCandidatePaths, maskHiddenLinks, parseContextInput, type ContextCard } from "./agent-context";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";
import { parseFile } from "@bloommd/core/parser";
import { AGENT_KEY_ENV, setAgentRights } from "./vault-agents";

setDefaultTimeout(30_000);

const FUTURE = "2099-01-01";
const PAST = "2020-01-01";
const DAY = "2026-12-28";

interface CardOptions {
  type?: string;
  status?: string;
  /** Who signed it off; null: nobody. */
  verifiedBy?: string | null;
  /** The sign-off was given for another text. */
  staleSignOff?: boolean;
  generated?: boolean;
  freigabe?: string;
  releasedBy?: string;
  autor?: string;
  reviewBy?: string;
  text?: string;
  links?: string[];
}

/** A card as the gate knows it: front matter with sign-off and release bound to the text of the body. */
function card(title: string, options: CardOptions = {}): string {
  const text = options.text ?? `Regel von ${title}`;
  const body = [`# ${title} <!-- bloommd:id=root -->`, "", "## Regel <!-- bloommd:id=n1 -->", "", text, ...(options.links ?? []).flatMap((link) => ["", link]), ""].join("\n");
  const lines = ["---", `title: ${title}`, ...(options.type ? [`type: ${options.type}`] : []), `status: ${options.status ?? "stable"}`, "owner: team", `review_by: ${options.reviewBy ?? FUTURE}`, "source: Test"];
  if (options.generated) lines.push("generated:", "  by: Modell", '  at: "2026-12-01"');
  if (options.verifiedBy !== null) lines.push("verified:", `  - by: ${options.verifiedBy ?? "Max"}`, '    at: "2026-12-01"', `    content_hash: ${JSON.stringify(hashWikiBody(options.staleSignOff ? "anderer Text" : body))}`);
  if (options.autor) lines.push(`autor: ${options.autor}`);
  const freigabe = options.freigabe ?? "freigegeben";
  if (freigabe !== "keine") {
    lines.push(`freigabe: ${freigabe}`);
    if (freigabe === "freigegeben") lines.push(`freigegeben_von: ${options.releasedBy ?? "Erika"}`, 'freigegeben_am: "2026-12-02"', `freigegeben_hash: ${JSON.stringify(hashWikiBody(body))}`);
  }
  lines.push("---", body);
  return lines.join("\n");
}

const START = (links: string[]) => card("Übersicht", { type: "team-bereich", links });

const roots: string[] = [];
afterEach(async () => {
  delete process.env[AGENT_KEY_ENV];
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function vault(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-context-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  await writeAccessConfig(join(root, ".bloommd"), { access: "write", areas: {} });
  return root;
}

async function agent(root: string, name: string, config: Parameters<typeof setAgentRights>[2]): Promise<KnowledgeService> {
  const key = (await setAgentRights(join(root, ".bloommd"), name, config)).key!;
  return agentVaultService(root, "x", key);
}

const owner = (root: string) => new KnowledgeService(new VaultKnowledgeStore(root), "Owner");

/** The files of a team area `Team/ops` with a start page that links to `names`. */
function team(cards: Record<string, string>, links: string[] = Object.keys(cards).map((name) => `[[Team/ops/${name}]]`)): Record<string, string> {
  return { "Team/ops/Übersicht.md": START(links), ...Object.fromEntries(Object.entries(cards).map(([name, markdown]) => [`Team/ops/${name}.md`, markdown])) };
}

describe("agent context: released cards @t1300", () => {
  test("start page first, then the directly linked released cards with version and hash", async () => {
    const files = team({ Entscheidung: card("Entscheidung"), Runbook: card("Runbook") });
    const root = await vault(files);
    const result = await (await agent(root, "coder", { access: "read" })).agentContext({ bereich: "Team/ops" });
    expect(result).toMatchObject({ ok: true, bereich: "Team/ops", startseite: "Team/ops/Übersicht.md", abgeschnitten: [], hinweise: [] });
    if (!result.ok) throw new Error("expected ok");
    expect(result.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Entscheidung.md", "Team/ops/Runbook.md"]);
    expect(result.karten[1]).toMatchObject({ titel: "Entscheidung", typ: "karte", hash: contentRevision(files["Team/ops/Entscheidung.md"]!) });
    expect(result.karten[1]!.version).toBeTruthy();
    expect(result.karten[1]!.gliederung).toContain("Regel von Entscheidung");
    expect(result.karten[1]!.gliederung).not.toContain("freigegeben_hash");
    expect(result.ausgeblendet).toBeUndefined();
  });

  test("links are followed one level only", async () => {
    const root = await vault(team({ Eins: card("Eins", { links: ["[[Team/ops/Zwei]]"] }), Zwei: card("Zwei") }, ["[[Team/ops/Eins]]"]));
    const result = await owner(root).agentContext({ bereich: "Team/ops" });
    if (!result.ok) throw new Error("expected ok");
    expect(result.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Eins.md"]);
  });

  test("a card with type: skill has typ skill", async () => {
    const root = await vault(team({ Skill: card("Skill Alpha", { type: "skill" }) }));
    const result = await owner(root).agentContext({ bereich: "Team/ops" });
    if (!result.ok) throw new Error("expected ok");
    expect(result.karten.find((entry) => entry.pfad === "Team/ops/Skill.md")).toMatchObject({ typ: "skill", titel: "Skill Alpha" });
  });

  test("without --bereich the team area of the agent: Team/<name>, or the one Team area its rights name", async () => {
    const root = await vault({ "Team/coder/Übersicht.md": START([]), ...team({}) });
    expect((await (await agent(root, "coder", { access: "read" })).agentContext({}))).toMatchObject({ ok: true, bereich: "Team/coder" });
    const named = await agent(root, "Anderer", { access: "kein", areas: { "Team/ops": "read" } });
    expect(await named.agentContext({})).toMatchObject({ ok: true, bereich: "Team/ops" });
    const none = await agent(root, "Dritter", { access: "read" });
    expect(await none.agentContext({})).toMatchObject({ ok: false, code: "bereich_fehlt" });
  });
});

describe("agent context: not released cards are hints @t1300", () => {
  test("unverified, generated, draft, outdated, proposed, rejected and expired cards appear only under hinweise, without content", async () => {
    const secret = (name: string) => `GEHEIM-${name}`;
    const root = await vault(
      team({
        Frei: card("Frei"),
        Unverifiziert: card("Unverifiziert", { verifiedBy: null, text: secret("unverifiziert") }),
        Generiert: card("Generiert", { verifiedBy: null, generated: true, text: secret("generiert") }),
        Entwurf: card("Entwurf", { status: "draft", text: secret("entwurf") }),
        Geaendert: card("Geaendert", { staleSignOff: true, text: secret("geaendert") }),
        Vorgeschlagen: card("Vorgeschlagen", { freigabe: "zur-freigabe", text: secret("vorgeschlagen") }),
        Abgelehnt: card("Abgelehnt", { freigabe: "abgelehnt", text: secret("abgelehnt") }),
        Abgelaufen: card("Abgelaufen", { reviewBy: PAST, text: secret("abgelaufen") }),
      }),
    );
    const result = await (await agent(root, "coder", { access: "read" })).agentContext({ bereich: "Team/ops" });
    if (!result.ok) throw new Error("expected ok");
    expect(result.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Frei.md"]);
    expect(Object.fromEntries(result.hinweise.map((hint) => [hint.pfad.replace(/^Team\/ops\/|\.md$/g, ""), hint.grund]))).toEqual({
      Unverifiziert: "nicht_verifiziert",
      Generiert: "generated",
      Entwurf: "entwurf",
      Geaendert: "outdated",
      Vorgeschlagen: "vorgeschlagen",
      Abgelehnt: "abgelehnt",
      Abgelaufen: "abgelaufen",
    });
    for (const hint of result.hinweise) expect(Object.keys(hint).sort()).toEqual(["grund", "pfad"]);
    expect(JSON.stringify(result)).not.toContain("GEHEIM-");
  });

  test("a card whose text changed after verified is only a hint, also when a person edits the file", async () => {
    const original = card("Regel", { text: "Alter Text" });
    const root = await vault(team({ Regel: original }));
    expect((await owner(root).agentContext({ bereich: "Team/ops" })) as { karten: unknown[] }).toMatchObject({ karten: [expect.anything(), expect.anything()] });
    await writeFile(join(root, "Team/ops/Regel.md"), original.replace("Alter Text", "Neuer Text"), "utf8");
    const after = await owner(root).agentContext({ bereich: "Team/ops" });
    if (!after.ok) throw new Error("expected ok");
    expect(after.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md"]);
    // The text changed, the release was given for the old text: the verdict is the trust tier (verified no longer matches).
    expect(after.hinweise).toEqual([{ pfad: "Team/ops/Regel.md", grund: "outdated" }]);
  });
});

describe("agent context: no self-service @t1300", () => {
  test("a verified the asking agent set itself does not count; neither does a card it wrote without a release", async () => {
    const root = await vault(
      team({
        Selbst: card("Selbst", { type: "skill", verifiedBy: "coder", autor: "coder", freigabe: "keine" }),
        Fremdname: card("Fremdname", { type: "skill", status: "bestätigt", verifiedBy: "Max", autor: "coder", freigabe: "keine" }),
        Selbstfreigabe: card("Selbstfreigabe", { type: "skill", autor: "Anna", releasedBy: "Anna" }),
        Fremd: card("Fremd", { type: "skill", verifiedBy: "Max", autor: "anna", releasedBy: "Erika" }),
      }),
    );
    const result = await (await agent(root, "coder", { access: "read" })).agentContext({ bereich: "Team/ops" });
    if (!result.ok) throw new Error("expected ok");
    expect(result.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Fremd.md"]);
    expect(Object.fromEntries(result.hinweise.map((hint) => [hint.pfad.replace(/^Team\/ops\/|\.md$/g, ""), hint.grund]))).toEqual({
      Selbst: "selbst_verifiziert",
      Fremdname: "selbstfreigabe",
      Selbstfreigabe: "selbstfreigabe",
    });
  });

  test("an agent that creates a skill card and verifies it itself does not get it in its context, also not after updating it", async () => {
    const root = await vault(team({}, []));
    const service = await agent(root, "coder", { access: "kein", areas: { "Team/ops": "write" } });
    const created = await service.createMap({ area: "Team/ops", title: "Mein Skill", frontmatter: { status: "bestätigt", owner: "coder", review_by: FUTURE, verified: { by: "coder", at: "2026-12-01" } }, source: "Test", nodes: [{ title: "Regel", content: "Mach es so." }] });
    // The start page of a team is a person's: the agent links its card there only in this test, to see what the context makes of it.
    await writeFile(join(root, "Team/ops/Übersicht.md"), START([`[[${created.path.replace(/\.md$/, "")}]]`]), "utf8");
    const first = await service.agentContext({ bereich: "Team/ops" });
    if (!first.ok) throw new Error("expected ok");
    expect(first.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md"]);
    expect(first.hinweise).toHaveLength(1);
    expect(first.hinweise[0]!.pfad).toBe(created.path);
    const map = await service.getMap(created.path);
    await service.updateMap({ path: created.path, nodes: [{ id: map.nodes[1]!.id, content: "Mach es anders.", contentMode: "replace" }], frontmatter: { verified: { by: "coder", at: "2026-12-05" } }, source: "Test" });
    const second = await service.agentContext({ bereich: "Team/ops" });
    if (!second.ok) throw new Error("expected ok");
    expect(second.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md"]);
  });

  test("an unreleased start page is no instruction: nothing is loaded and its links are not followed", async () => {
    const root = await vault({ "Team/ops/Übersicht.md": card("Übersicht", { type: "team-bereich", freigabe: "entwurf", links: ["[[Team/ops/Frei]]"] }), "Team/ops/Frei.md": card("Frei") });
    expect(await owner(root).agentContext({ bereich: "Team/ops" })).toMatchObject({ ok: false, code: "startseite_nicht_freigegeben", pfad: "Team/ops/Übersicht.md", grund: "nicht_freigegeben" });
  });
});

describe("agent context: release by a person signs the card off @t1596", () => {
  /** A card as an agent writes it: no knowledge frontmatter at all, headings with ids. */
  const plain = (title: string, links: string[] = []) => [`# ${title} <!-- bloommd:id=root -->`, "", "## Regel <!-- bloommd:id=n1 -->", "", `Regel von ${title}`, ...links.flatMap((link) => ["", link]), ""].join("\n");
  const byPerson = (markdown: string) => applyKnowledgeRelease(markdown, { kind: "freigeben", by: "Max", at: "2026-12-28", verify: true });

  test("start page and skill card without knowledge frontmatter are instructions after the release by a person", async () => {
    const root = await vault({ "Team/ops/Übersicht.md": byPerson(plain("Übersicht", ["[[Team/ops/Skill]]"])), "Team/ops/Skill.md": byPerson(plain("Skill")) });
    const result = await (await agent(root, "coder", { access: "read" })).agentContext({ bereich: "Team/ops" });
    expect(result).toMatchObject({ ok: true, startseite: "Team/ops/Übersicht.md", hinweise: [] });
    if (!result.ok) throw new Error("expected ok");
    expect(result.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Skill.md"]);
  });

  test("the same cards without the person's sign-off stay out: the start page is no instruction", async () => {
    const root = await vault({ "Team/ops/Übersicht.md": plain("Übersicht", ["[[Team/ops/Skill]]"]), "Team/ops/Skill.md": plain("Skill") });
    expect(await (await agent(root, "coder", { access: "read" })).agentContext({ bereich: "Team/ops" })).toMatchObject({ ok: false, code: "startseite_nicht_freigegeben" });
  });

  test("a released card whose text changes afterwards is only a hint again", async () => {
    const skill = byPerson(plain("Skill"));
    const root = await vault({ "Team/ops/Übersicht.md": byPerson(plain("Übersicht", ["[[Team/ops/Skill]]"])), "Team/ops/Skill.md": skill });
    await writeFile(join(root, "Team/ops/Skill.md"), skill.replace("Regel von Skill", "Regel von Skill, heimlich geändert"), "utf8");
    const result = await (await agent(root, "coder", { access: "read" })).agentContext({ bereich: "Team/ops" });
    if (!result.ok) throw new Error("expected ok");
    expect(result.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md"]);
    expect(result.hinweise.map((hint) => hint.pfad)).toEqual(["Team/ops/Skill.md"]);
  });

  test("an agent that is a reviewer of the area releases another author's card, but no verified entry is written and nothing is loaded", async () => {
    const waiting = card("Skill", { type: "skill", verifiedBy: null, freigabe: "zur-freigabe", autor: "anna" });
    const root = await vault({ ...team({ Skill: waiting }), "Team/ops/index.md": "---\ntitle: Index\nreviewers: [coder]\n---\n# Index\n" });
    const service = await agent(root, "coder", { access: "kein", areas: { "Team/ops": "write" } });
    expect(await service.decideRelease({ path: "Team/ops/Skill.md", action: "freigeben" })).toMatchObject({ ok: true, freigabe: "freigegeben" });
    const written = await readFile(join(root, "Team/ops/Skill.md"), "utf8");
    expect(parseFrontmatter(written).data.verified).toBeUndefined();
    const result = await service.agentContext({ bereich: "Team/ops" });
    if (!result.ok) throw new Error("expected ok");
    expect(result.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md"]);
    expect(result.hinweise).toEqual([{ pfad: "Team/ops/Skill.md", grund: "nicht_verifiziert" }]);
  });

  test("without a reviewer list an agent cannot release at all, and the card stays as it is", async () => {
    const waiting = card("Skill", { type: "skill", verifiedBy: null, freigabe: "zur-freigabe", autor: "anna" });
    const root = await vault(team({ Skill: waiting }));
    const service = await agent(root, "coder", { access: "kein", areas: { "Team/ops": "write" } });
    expect(await service.decideRelease({ path: "Team/ops/Skill.md", action: "freigeben" })).toMatchObject({ ok: false, code: "nur_menschen" });
    expect(await readFile(join(root, "Team/ops/Skill.md"), "utf8")).toBe(waiting);
  });
});

describe("agent context: rights and errors @t1300", () => {
  test("a link into an area without the right to read only raises ausgeblendet; path and content appear nowhere", async () => {
    const root = await vault({
      ...team({ Offen: card("Offen") }, ["[[Team/ops/Offen]]", "[[Privat/Tagebuch]]", "[Tagebuch](../../Privat/Tagebuch2.md)"]),
      "Privat/Tagebuch.md": card("Tagebuch", { text: "GEHEIMTEXT" }),
      "Privat/Tagebuch2.md": card("Tagebuch2", { text: "GEHEIMTEXT" }),
    });
    const service = await agent(root, "coder", { access: "read", areas: { Privat: "kein" } });
    const result = await service.agentContext({ bereich: "Team/ops" });
    if (!result.ok) throw new Error("expected ok");
    expect(result.ausgeblendet).toBe(2);
    expect(result.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Offen.md"]);
    expect(result.hinweise).toEqual([]);
    const text = JSON.stringify(result);
    expect(text).not.toContain("Tagebuch");
    expect(text).not.toContain("GEHEIMTEXT");
    expect(result.karten[0]!.gliederung).toContain("[ausgeblendet]");
    // The person sees both cards.
    const all = await owner(root).agentContext({ bereich: "Team/ops" });
    if (!all.ok) throw new Error("expected ok");
    expect(all.karten.map((entry) => entry.pfad)).toContain("Privat/Tagebuch.md");
    expect(all.ausgeblendet).toBeUndefined();
  });

  test("a start page in an area without the right is as missing as one that does not exist", async () => {
    const root = await vault(team({}));
    const service = await agent(root, "coder", { access: "kein", areas: {} });
    const denied = await service.agentContext({ bereich: "Team/ops" });
    const missing = await service.agentContext({ bereich: "Team/gibtsnicht" });
    expect(denied).toMatchObject({ ok: false, code: "startseite_fehlt" });
    expect(missing).toMatchObject({ ok: false, code: "startseite_fehlt" });
    expect(JSON.stringify(denied).replaceAll("Team/ops", "X")).toBe(JSON.stringify(missing).replaceAll("Team/gibtsnicht", "X"));
  });

  test("a missing start page is a clear error with a code", async () => {
    const root = await vault({ "Team/ops/Runbook.md": card("Runbook") });
    expect(await owner(root).agentContext({ bereich: "Team/ops" })).toMatchObject({ ok: false, code: "startseite_fehlt", bereich: "Team/ops" });
  });

  test("input is checked: bereich is one line, maxZeichen an integer in range", async () => {
    const root = await vault(team({}));
    for (const input of [{ bereich: 5 }, { bereich: "a\nb" }, { maxZeichen: 10 }, { maxZeichen: "viel" }, { maxZeichen: 1.5 }]) {
      expect(await owner(root).agentContext({ bereich: "Team/ops", ...input })).toMatchObject({ ok: false, code: "ungueltige_eingabe" });
    }
    expect(parseContextInput({})).toEqual({ maxZeichen: CONTEXT_MAX_CHARS_DEFAULT });
    expect(parseContextInput({ bereich: " Team/ops ", maxZeichen: "1000" })).toEqual({ bereich: "Team/ops", maxZeichen: 1000 });
  });
});

describe("agent context: size limit @t1300", () => {
  const big = (name: string) => card(name, { text: `${name} `.repeat(120) });

  test("cards that no longer fit are abgeschnitten as a whole; no card is shown in part", async () => {
    const root = await vault(team({ A: big("Aaa"), B: big("Bbb"), C: big("Ccc") }));
    const all = await owner(root).agentContext({ bereich: "Team/ops", maxZeichen: 200_000 });
    if (!all.ok) throw new Error("expected ok");
    const sizes = all.karten.map(cardSize);
    const limit = sizes[0]! + sizes[1]! + sizes[2]! + 50;
    const cut = await owner(root).agentContext({ bereich: "Team/ops", maxZeichen: limit });
    if (!cut.ok) throw new Error("expected ok");
    expect(cut.karten.map((entry) => entry.pfad)).toEqual(["Team/ops/Übersicht.md", "Team/ops/A.md", "Team/ops/B.md"]);
    expect(cut.abgeschnitten).toEqual([{ pfad: "Team/ops/C.md", zeichen: sizes[3]! }]);
    expect(cut.zeichen).toBeLessThanOrEqual(limit);
    // What is in is exactly what the unlimited call returns for that card.
    expect(cut.karten).toEqual(all.karten.slice(0, 3));
    expect(JSON.stringify(cut)).not.toContain("Ccc Ccc");
  });

  test("the start page alone too big: an error, never half a page", async () => {
    const root = await vault({ "Team/ops/Übersicht.md": card("Übersicht", { type: "team-bereich", text: "x ".repeat(600) }) });
    expect(await owner(root).agentContext({ bereich: "Team/ops", maxZeichen: 500 })).toMatchObject({ ok: false, code: "limit_zu_klein", pfad: "Team/ops/Übersicht.md", max_zeichen: 500 });
  });

  test("fitCards: after the first card that does not fit, all later ones are cut, even smaller ones", () => {
    const make = (pfad: string, size: number): ContextCard => ({ pfad, titel: pfad, typ: "karte", version: "1", hash: "h", gliederung: "x".repeat(size) });
    const cards = [make("a", 10), make("b", 500), make("c", 10)];
    const fitted = fitCards(cards, cardSize(cards[0]!) + 100);
    expect(fitted.karten.map((entry) => entry.pfad)).toEqual(["a"]);
    expect(fitted.abgeschnitten.map((entry) => entry.pfad)).toEqual(["b", "c"]);
  });
});

describe("agent context: judgeContextCard and links", () => {
  const judge = (markdown: string, actor = "coder") => judgeContextCard(markdown, { actorNames: [actor], day: DAY, path: "Team/ops/X.md" });

  test("released means all criteria at once; the first one that fails is the reason", () => {
    expect(judge(card("X"))).toEqual({ frei: true, typ: "karte" });
    expect(judge(card("X", { type: "skill" }))).toEqual({ frei: true, typ: "skill" });
    expect(judge(card("X", { status: "deprecated" }))).toEqual({ frei: false, grund: "veraltet" });
    expect(judge(card("X", { status: "draft" }))).toEqual({ frei: false, grund: "entwurf" });
    expect(judge(card("X", { freigabe: "entwurf" }))).toEqual({ frei: false, grund: "nicht_freigegeben" });
    expect(judge("---\nstatus: stable\n: [kaputt\n---\n# X\n")).toEqual({ frei: false, grund: "unlesbar" });
    // The asking agent is compared like a reviewer name: case and spaces do not matter.
    expect(judge(card("X", { verifiedBy: "Coder" }), " coder ")).toEqual({ frei: false, grund: "selbst_verifiziert" });
  });

  test("an old-rule card (no freigabe field, status bestätigt, valid sign-off) counts as released", () => {
    const body = ["# X <!-- bloommd:id=root -->", "", "Text", ""].join("\n");
    const old = ["---", "type: skill", "status: bestätigt", `review_by: ${FUTURE}`, "verified:", "  - by: Max", '    at: "2026-12-01"', `    content_hash: ${JSON.stringify(hashWikiBody(body))}`, "---", body].join("\n");
    expect(judge(old)).toEqual({ frei: true, typ: "skill" });
  });

  test("maskHiddenLinks hides only links into unreadable areas that lead to no visible map", () => {
    const text = "[[Privat/Tagebuch]] [[Team/ops/Offen]] [Zurück](../Privat/X.md) [[Vorlagen/Foo]]";
    const masked = maskHiddenLinks(text, "Team/ops/Übersicht.md", { canRead: (path) => !path.startsWith("Privat/") && !path.startsWith("Team/Privat/") && !path.startsWith("Team/ops/Privat/"), visible: new Set(["Team/ops/Offen.md", "Team/ops/Vorlagen/Foo.md"]) });
    expect(masked).toBe("[ausgeblendet] [[Team/ops/Offen]] [ausgeblendet] [[Vorlagen/Foo]]");
  });

  test("linkCandidatePaths: relative to the map and from the root, with .md, percent-decoded", () => {
    expect(linkCandidatePaths("Privat/Tagebuch", "Team/ops/Übersicht.md")).toEqual(["Privat/Tagebuch.md", "Team/ops/Privat/Tagebuch.md"]);
    expect(linkCandidatePaths("../../Privat/Mein%20Tag.md", "Team/ops/Übersicht.md")).toEqual(["Privat/Mein Tag.md"]);
    expect(linkCandidatePaths("", "a.md")).toEqual([]);
  });
});

describe("agent context: CLI and MCP give the same cards @t1300", () => {
  async function viaCli(root: string, key: string | undefined, args: string[]) {
    const out: string[] = [];
    const original = console.log;
    console.log = (...values: unknown[]) => void out.push(values.join(" "));
    if (key === undefined) delete process.env[AGENT_KEY_ENV];
    else process.env[AGENT_KEY_ENV] = key;
    try {
      const code = await runAgentCli(["context", ...args, "--vault", root], "test");
      return { code, json: JSON.parse(out.join("\n")) as Record<string, any> };
    } finally {
      console.log = original;
      delete process.env[AGENT_KEY_ENV];
    }
  }

  test("agent context without --stand, agent context --bereich and the MCP tool return the same", async () => {
    const root = await vault({ ...team({ Eins: card("Eins"), Zwei: card("Zwei", { verifiedBy: null }) }), "Team/coder/Übersicht.md": START(["[[Team/ops/Eins]]"]) });
    const key = (await setAgentRights(join(root, ".bloommd"), "coder", { access: "read" })).key!;
    const explicit = await viaCli(root, key, ["--bereich", "Team/ops"]);
    const standard = await viaCli(root, key, []);
    expect(explicit.code).toBe(0);
    expect(explicit.json.karten.map((entry: { pfad: string }) => entry.pfad)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Eins.md"]);
    expect(explicit.json.hinweise).toEqual([{ pfad: "Team/ops/Zwei.md", grund: "nicht_verifiziert" }]);
    // Default area of the agent "coder" is Team/coder.
    expect(standard.json).toMatchObject({ ok: true, bereich: "Team/coder" });

    const service = await agentVaultService(root, "x", key);
    const options = knowledgeServerOptions({ vault: service }, "test");
    const tool = options.tools.find((entry) => entry.name === "bloommd_agent_context")!;
    expect(tool.annotations?.readOnlyHint).toBe(true);
    const answer = await options.call("bloommd_agent_context", { bereich: "Team/ops" });
    expect(answer).toEqual(explicit.json);
    expect(await options.call("bloommd_agent_context", { bereich: "Team/gibtsnicht" })).toMatchObject({ ok: false, code: "startseite_fehlt" });
  });

  test("errors come as ok: false with a code and exit 1; --stand with --bereich is a usage error", async () => {
    const root = await vault({ "Team/ops/Runbook.md": card("Runbook") });
    const missing = await viaCli(root, undefined, ["--bereich", "Team/ops"]);
    expect(missing.code).toBe(1);
    expect(missing.json).toMatchObject({ ok: false, code: "startseite_fehlt" });
    const noArea = await viaCli(root, undefined, []);
    expect(noArea.json).toMatchObject({ ok: false, code: "bereich_fehlt" });
  });
});

describe("agent context: cloud, the name the server knows @t1300", () => {
  async function cloudService(label: string): Promise<KnowledgeService> {
    const maps: Record<string, string> = {
      "Team › ops – Übersicht.md": START(["[[Team › ops – Eigen]]", "[[Team › ops – Fremd]]"]),
      "Team › ops – Eigen.md": card("Eigen", { type: "skill", verifiedBy: "ServerName" }),
      "Team › ops – Fremd.md": card("Fremd", { type: "skill", verifiedBy: "Max" }),
    };
    const fetcher = (async (input: URL | string) => {
      const path = decodeURIComponent(new URL(String(input)).pathname);
      if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "ServerName", unrestricted: false, rights: { access: "read", areas: {} } });
      if (path === "/api/mindmaps") return Response.json({ files: Object.keys(maps).map((filename) => ({ filename })) });
      const name = path.replace("/api/mindmaps/", "");
      if (!maps[name]) return new Response("missing", { status: 404 });
      const doc = parseFile(name, maps[name]!);
      return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 3 } });
    }) as typeof fetch;
    const stateDir = await mkdtemp(join(tmpdir(), "bloommd-context-cloud-"));
    roots.push(stateDir);
    return new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fetcher }), label);
  }

  test("a verified set under the server's name of the token does not count, although the label of the call is another", async () => {
    const result = await (await cloudService("Label")).agentContext({ bereich: "Team/ops" });
    if (!result.ok) throw new Error(`expected ok: ${JSON.stringify(result)}`);
    expect(result.hinweise).toEqual([{ pfad: "Team › ops – Eigen.md", grund: "selbst_verifiziert" }]);
    expect(result.karten.map((entry) => entry.pfad)).toEqual(["Team › ops – Übersicht.md", "Team › ops – Fremd.md"]);
    expect(result.karten[1]).toMatchObject({ typ: "skill", version: "3" });
  });
});
