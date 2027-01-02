import { describe, expect, test } from "bun:test";
import { parseFrontmatter } from "@bloommd/core/frontmatter";
import { applyKnowledgeFrontmatter } from "@bloommd/core/knowledge";
import { hashWikiBody, parseWikiPage } from "@bloommd/core/wiki";
import { applyKnowledgeRelease, effectiveKnowledgeRelease, readKnowledgeRelease, stampKnowledgeAuthor } from "@bloommd/core/knowledge-release";
import { decideHumanRelease, releaseAreaOf, releaseHuman, releaseQueue, releaseStatus, type ReleaseFiles } from "./knowledge-release";

const learning = (title: string, extra: string[] = []) => ["---", `title: ${title}`, "status: neu", "owner: team", "review_by: 2099-01-01", "source: Test", ...extra, "---", `# ${title}`, "", "Text.", ""].join("\n");
const index = (reviewers: string[] | null) => ["---", "title: Index", ...(reviewers ? [`reviewers: [${reviewers.join(", ")}]`] : []), "---", "# Index", ""].join("\n");

function filesOf(maps: Record<string, string>): ReleaseFiles {
  return { list: async () => Object.keys(maps).map((filename) => ({ filename })), read: async (filename) => maps[filename] ?? null };
}

const max = { names: ["Max", "max@example.org"], display: "Max" };
const waiting = (title: string, autor = "coder") => stampKnowledgeAuthor(applyKnowledgeRelease(learning(title), { kind: "beantragen" }), autor);

describe("releaseHuman (#636)", () => {
  test("a session and a deployment without sign-in are people; tokens and the instance key are not", () => {
    expect(releaseHuman({ authKind: "session", name: "Max", email: "max@example.org" })).toEqual({ names: ["Max", "max@example.org"], display: "Max" });
    expect(releaseHuman({ authKind: "session", email: "max@example.org" })?.display).toBe("max@example.org");
    expect(releaseHuman({ authKind: "anonymous" })?.display).toBe("Lokal");
    expect(releaseHuman({ authKind: "access-token", userId: "u", agentName: "coder", tokenId: "t" })).toBeNull();
    expect(releaseHuman({ authKind: "instance-key" })).toBeNull();
  });
});

describe("releaseAreaOf", () => {
  test("cloud file names and folder paths", () => {
    expect(releaseAreaOf("Learnings › dev-team – Idee.md")).toBe("Learnings/dev-team");
    expect(releaseAreaOf("Learnings/dev-team/Idee.md")).toBe("Learnings/dev-team");
    expect(releaseAreaOf("Idee.md")).toBe("");
  });
});

describe("releaseQueue (#636)", () => {
  const maps = {
    "Learnings › dev-team – index.md": index(null),
    "Learnings › dev-team – Wartet.md": waiting("Wartet"),
    "Learnings › dev-team – Entwurf.md": learning("Entwurf"),
    "Learnings › dev-team – Frei.md": applyKnowledgeRelease(learning("Frei"), { kind: "freigeben", by: "ada", at: "2026-12-08" }),
    "Learnings › andere – Woanders.md": waiting("Woanders"),
  };

  test("lists only the maps on zur-freigabe in the area and below", async () => {
    const queue = await releaseQueue(filesOf(maps), "Learnings/dev-team", max);
    expect(queue.maps.map((map) => map.filename)).toEqual(["Learnings › dev-team – Wartet.md"]);
    expect(queue).toMatchObject({ area: "Learnings/dev-team", total: 1, reviewer: "Max" });
    expect((await releaseQueue(filesOf(maps), "", max)).total).toBe(2);
  });

  test("without a list a person may release; the author is named", async () => {
    const entry = (await releaseQueue(filesOf(maps), "Learnings/dev-team", max)).maps[0]!;
    expect(entry).toMatchObject({ autor: "coder", darfFreigeben: true, area: "Learnings/dev-team", title: "Wartet" });
  });

  test("with a list the person must be on it", async () => {
    const withList = { ...maps, "Learnings › dev-team – index.md": index(["ada"]) };
    expect((await releaseQueue(filesOf(withList), "Learnings/dev-team", max)).maps[0]).toMatchObject({ darfFreigeben: false, grund: "kein_pruefer" });
    expect((await releaseQueue(filesOf(withList), "Learnings/dev-team", { names: ["ada"], display: "ada" })).maps[0]).toMatchObject({ darfFreigeben: true });
  });

  test("a person who wrote the map may not release it", async () => {
    const own = { "Learnings › dev-team – Meine.md": waiting("Meine", "Max") };
    expect((await releaseQueue(filesOf(own), "", max)).maps[0]).toMatchObject({ darfFreigeben: false, grund: "selbstfreigabe" });
  });

  test("an invalid list lets nobody release", async () => {
    const broken = { ...maps, "Learnings › dev-team – index.md": "---\nreviewers: 5\n---\n# Index\n" };
    expect((await releaseQueue(filesOf(broken), "Learnings/dev-team", max)).maps[0]).toMatchObject({ darfFreigeben: false });
  });

  test("a list in the index of a parent area holds below it", async () => {
    const parent = { "Learnings – index.md": index(["Max"]), "Learnings › dev-team › unter – Tief.md": waiting("Tief") };
    expect((await releaseQueue(filesOf(parent), "Learnings", max)).maps[0]).toMatchObject({ darfFreigeben: true });
    expect((await releaseQueue(filesOf(parent), "Learnings", { names: ["Anna"], display: "Anna" })).maps[0]).toMatchObject({ darfFreigeben: false, grund: "kein_pruefer" });
  });
});

describe("decideHumanRelease (#636)", () => {
  const maps = { "Learnings › dev-team – Wartet.md": waiting("Wartet"), "Learnings › dev-team – Notiz.md": "# Notiz\n\nText.\n" };
  const name = "Learnings › dev-team – Wartet.md";

  test("freigeben writes the release for the text with the person and the day", async () => {
    const result = await decideHumanRelease(filesOf(maps), name, "freigeben", max, "2026-12-08");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(readKnowledgeRelease(result.markdown)).toMatchObject({ freigabe: "freigegeben", freigegeben_von: "Max", freigegeben_am: "2026-12-08", autor: "coder" });
    expect(effectiveKnowledgeRelease(result.markdown)).toBe("freigegeben");
  });

  test("freigeben also signs the card off: verified {by, at, content_hash} over the text, earlier entries stay (#1596)", async () => {
    const earlier = applyKnowledgeFrontmatter(waiting("Wartet"), { verified: { by: "Anna", at: "2026-11-01" } }).markdown;
    const result = await decideHumanRelease(filesOf({ [name]: earlier }), name, "freigeben", max, "2026-12-08");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const signOffs = parseFrontmatter(result.markdown).data.verified as Array<Record<string, string>>;
    expect(signOffs).toEqual([
      { by: "Anna", at: "2026-11-01", content_hash: hashWikiBody(earlier) },
      { by: "Max", at: "2026-12-08", content_hash: hashWikiBody(earlier) },
    ]);
  });

  test("a card without knowledge frontmatter is released by a person, without keine_wissens_map (#1596)", async () => {
    const note = "Learnings › dev-team – Notiz.md";
    const result = await decideHumanRelease(filesOf(maps), note, "freigeben", max, "2026-12-08");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(parseFrontmatter(result.markdown).data.status).toBe("stable");
    expect(effectiveKnowledgeRelease(result.markdown)).toBe("freigegeben");
    expect(parseWikiPage(note, result.markdown).trustTier).toBe("verified");
  });

  test("a person on the list is not enough when the map is refused: nothing is signed (#1596)", async () => {
    const own = { [name]: waiting("Wartet", "Max") };
    const result = await decideHumanRelease(filesOf(own), name, "freigeben", max, "2026-12-08");
    expect(result).toMatchObject({ ok: false, code: "selbstfreigabe" });
    expect("markdown" in result).toBe(false);
  });

  test("a broken verified field is refused instead of overwritten (#1596)", async () => {
    const broken = { [name]: waiting("Wartet").replace("status: neu", "status: neu\nverified: kaputt") };
    expect(await decideHumanRelease(filesOf(broken), name, "freigeben", max, "2026-12-08")).toMatchObject({ ok: false, status: 409, code: "frontmatter_ungueltig" });
  });

  test("ablehnen sets abgelehnt", async () => {
    const result = await decideHumanRelease(filesOf(maps), name, "ablehnen", max, "2026-12-08");
    expect(result.ok && readKnowledgeRelease(result.markdown).freigabe).toBe("abgelehnt");
  });

  test("the author and a person not on the list are refused with a code", async () => {
    const own = { [name]: waiting("Wartet", "Max") };
    expect(await decideHumanRelease(filesOf(own), name, "freigeben", max, "2026-12-08")).toMatchObject({ ok: false, status: 403, code: "selbstfreigabe" });
    const listed = { ...maps, "Learnings › dev-team – index.md": index(["ada"]) };
    expect(await decideHumanRelease(filesOf(listed), name, "freigeben", max, "2026-12-08")).toMatchObject({ ok: false, status: 403, code: "kein_pruefer" });
  });

  test("a missing map, a plain note and an invalid list", async () => {
    expect(await decideHumanRelease(filesOf(maps), "Gibt es nicht.md", "freigeben", max, "2026-12-08")).toMatchObject({ ok: false, status: 404 });
    expect(await decideHumanRelease(filesOf(maps), "Learnings › dev-team – Notiz.md", "ablehnen", max, "2026-12-08")).toMatchObject({ ok: false, status: 400, code: "keine_wissens_map" });
    expect(await decideHumanRelease(filesOf(maps), "Learnings › dev-team – Notiz.md", "beantragen", max, "2026-12-08")).toMatchObject({ ok: false, status: 400, code: "keine_wissens_map" });
    const broken = { ...maps, "Learnings › dev-team – index.md": "---\nreviewers: 5\n---\n# Index\n" };
    expect(await decideHumanRelease(filesOf(broken), name, "freigeben", max, "2026-12-08")).toMatchObject({ ok: false, status: 409, code: "ungueltige_liste" });
  });

  test("beantragen puts a draft on zur-freigabe and leaves a waiting or released map as it is", async () => {
    const draft = { [name]: learning("Wartet") };
    const result = await decideHumanRelease(filesOf(draft), name, "beantragen", max, "2026-12-08");
    expect(result.ok && result.freigabe).toBe("zur-freigabe");
    const again = await decideHumanRelease(filesOf(maps), name, "beantragen", max, "2026-12-08");
    expect(again).toMatchObject({ ok: true, unchanged: true });
  });
});

describe("releaseStatus (#1596)", () => {
  const name = "Learnings › dev-team – Karte.md";
  const signed = (markdown: string) => applyKnowledgeRelease(markdown, { kind: "freigeben", by: "Max", at: "2026-12-08", verify: true });

  test("a card that waits: the person may release it, and it is not signed off", async () => {
    expect(await releaseStatus(filesOf({ [name]: waiting("Karte") }), name, max)).toEqual({ filename: name, wissens: true, karte: true, freigabe: "zur-freigabe", verifiziert: false, darfFreigeben: true });
  });

  test("released by a person: freigegeben and verified; after a text change it waits again and the sign-off does not match", async () => {
    const released = signed(waiting("Karte"));
    expect(await releaseStatus(filesOf({ [name]: released }), name, max)).toMatchObject({ freigabe: "freigegeben", verifiziert: true });
    const changed = released.replace("Text.", "Anderer Text.");
    expect(await releaseStatus(filesOf({ [name]: changed }), name, max)).toMatchObject({ freigabe: "zur-freigabe", verifiziert: false });
  });

  test("freigegeben without a sign-off (released by an agent or before this change) is not verified", async () => {
    const byAgent = applyKnowledgeRelease(waiting("Karte"), { kind: "freigeben", by: "ada", at: "2026-12-08" });
    expect(await releaseStatus(filesOf({ [name]: byAgent }), name, max)).toMatchObject({ freigabe: "freigegeben", verifiziert: false, darfFreigeben: true });
  });

  test("the answer on who may release is the one of the list: author, reviewer list", async () => {
    expect(await releaseStatus(filesOf({ [name]: waiting("Karte", "Max") }), name, max)).toMatchObject({ darfFreigeben: false, grund: "selbstfreigabe" });
    const listed = { [name]: waiting("Karte"), "Learnings › dev-team – index.md": index(["ada"]) };
    expect(await releaseStatus(filesOf(listed), name, max)).toMatchObject({ darfFreigeben: false, grund: "kein_pruefer" });
    const broken = { [name]: waiting("Karte"), "Learnings › dev-team – index.md": "---\nreviewers: 5\n---\n# Index\n" };
    expect(await releaseStatus(filesOf(broken), name, max)).toMatchObject({ darfFreigeben: false });
  });

  test("a plain map in a Team area is a card the person may release; a plain note elsewhere is none; a missing map is null", async () => {
    const card = "Team › ops – Übersicht.md";
    expect(await releaseStatus(filesOf({ [card]: "# Übersicht\n\nText.\n" }), card, max)).toEqual({ filename: card, wissens: false, karte: true, freigabe: "entwurf", verifiziert: false, darfFreigeben: true });
    const note = "Notiz.md";
    expect(await releaseStatus(filesOf({ [note]: "# Notiz\n\nText.\n" }), note, max)).toMatchObject({ wissens: false, karte: false, darfFreigeben: false });
    expect(await releaseStatus(filesOf({}), "Gibt es nicht.md", max)).toBeNull();
  });
});
