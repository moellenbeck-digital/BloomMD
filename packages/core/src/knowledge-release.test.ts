import { describe, expect, test } from "bun:test";
import { applyKnowledgeFrontmatter, isKnowledgeMap } from "./knowledge";
import {
  applyKnowledgeRelease,
  decideKnowledgeRelease,
  effectiveKnowledgeRelease,
  needsKnowledgeSubmission,
  readKnowledgeRelease,
  resetKnowledgeReleaseOnChange,
  stampKnowledgeAuthor,
  stampKnowledgeWrite,
} from "./knowledge-release";
import { parseFrontmatter } from "./frontmatter";
import { hashWikiBody } from "./wiki-verification";

const BASE = "---\ntitle: Idee\nstatus: neu\nowner: team\nreview_by: 2999-01-01\nsource: Test\n---\n# Idee\n\nText.\n";
const verified = (markdown: string) => applyKnowledgeFrontmatter(markdown, { status: "bestätigt", verified: { by: "Max", at: "2026-12-01" } }).markdown;

describe("effectiveKnowledgeRelease (#636)", () => {
  test("an existing map without freigabe: bestätigt and a valid sign-off is freigegeben", () => {
    expect(effectiveKnowledgeRelease(verified(BASE))).toBe("freigegeben");
  });

  test("an existing map without freigabe: changed text (hash differs) is entwurf", () => {
    expect(effectiveKnowledgeRelease(verified(BASE).replace("Text.", "Anderer Text."))).toBe("entwurf");
  });

  test("an existing map without freigabe and without bestätigt is entwurf, also with a valid sign-off", () => {
    const signed = applyKnowledgeFrontmatter(BASE, { verified: { by: "Max", at: "2026-12-01" } }).markdown;
    expect(effectiveKnowledgeRelease(signed)).toBe("entwurf");
    expect(effectiveKnowledgeRelease(BASE)).toBe("entwurf");
  });

  test("a sign-off without content_hash does not count", () => {
    const legacy = "---\nstatus: bestätigt\nverified:\n  - by: Max\n    at: \"2026-01-01\"\n---\n# T\n\nText.\n";
    expect(effectiveKnowledgeRelease(legacy)).toBe("entwurf");
  });

  test("an explicit freigabe wins over the old rule", () => {
    for (const state of ["entwurf", "zur-freigabe", "abgelehnt"] as const) {
      expect(effectiveKnowledgeRelease(verified(BASE).replace("status:", `freigabe: ${state}\nstatus:`))).toBe(state);
    }
  });

  test("an unknown freigabe value falls back to the old rule", () => {
    expect(effectiveKnowledgeRelease(verified(BASE).replace("status:", "freigabe: vielleicht\nstatus:"))).toBe("freigegeben");
  });

  test("freigegeben is bound to the text: an edit outside of the service makes it zur-freigabe", () => {
    const released = applyKnowledgeRelease(BASE, { kind: "freigeben", by: "ada", at: "2026-12-08" });
    expect(effectiveKnowledgeRelease(released)).toBe("freigegeben");
    expect(effectiveKnowledgeRelease(released.replace("Text.", "Neu."))).toBe("zur-freigabe");
    // A change in the frontmatter alone keeps it.
    expect(effectiveKnowledgeRelease(released.replace("owner: team", "owner: anna"))).toBe("freigegeben");
  });
});

describe("applyKnowledgeRelease (#636)", () => {
  test("freigeben writes freigabe, freigegeben_von and freigegeben_am", () => {
    const released = applyKnowledgeRelease(BASE, { kind: "freigeben", by: "ada", at: "2026-12-08" });
    expect(readKnowledgeRelease(released)).toMatchObject({ freigabe: "freigegeben", freigegeben_von: "ada", freigegeben_am: "2026-12-08" });
    expect(released).toContain("# Idee\n\nText.\n");
  });

  test("beantragen and ablehnen remove von/am", () => {
    const released = applyKnowledgeRelease(BASE, { kind: "freigeben", by: "ada", at: "2026-12-08" });
    for (const [change, state] of [[{ kind: "beantragen" }, "zur-freigabe"], [{ kind: "ablehnen" }, "abgelehnt"]] as const) {
      const next = readKnowledgeRelease(applyKnowledgeRelease(released, change));
      expect(next.freigabe).toBe(state);
      expect(next.freigegeben_von).toBeUndefined();
      expect(next.freigegeben_am).toBeUndefined();
      expect(next.freigegeben_hash).toBeUndefined();
    }
  });

  test("a name cannot add YAML of its own", () => {
    const released = applyKnowledgeRelease(BASE, { kind: "freigeben", by: "ada\nstatus: bestätigt", at: "2026-12-08" });
    expect(readKnowledgeRelease(released).freigegeben_von).toBe("ada status: bestätigt");
  });
});

describe("freigeben by a person signs the card off (#1596)", () => {
  const by = { kind: "freigeben", by: "Max", at: "2026-12-08", verify: true } as const;
  const entries = (markdown: string) => parseFrontmatter(markdown).data.verified as Array<Record<string, string>>;

  test("appends a verified entry {by, at, content_hash} over the current text", () => {
    const released = applyKnowledgeRelease(BASE, by);
    expect(entries(released)).toEqual([{ by: "Max", at: "2026-12-08", content_hash: hashWikiBody(BASE) }]);
    expect(readKnowledgeRelease(released)).toMatchObject({ freigabe: "freigegeben", freigegeben_von: "Max", freigegeben_hash: hashWikiBody(BASE) });
    expect(hashWikiBody(released)).toBe(hashWikiBody(BASE));
  });

  test("earlier verified entries stay", () => {
    const earlier = applyKnowledgeFrontmatter(BASE, { verified: { by: "Anna", at: "2026-11-01" } }).markdown;
    const released = applyKnowledgeRelease(earlier, by);
    expect(entries(released).map((entry) => entry.by)).toEqual(["Anna", "Max"]);
    expect(entries(released)[0]!.content_hash).toBe(hashWikiBody(BASE));
  });

  test("status: stable is added only when status is missing", () => {
    const plain = "---\ntitle: Idee\n---\n# Idee\n\nText.\n";
    expect(parseFrontmatter(applyKnowledgeRelease(plain, by)).data.status).toBe("stable");
    expect(parseFrontmatter(applyKnowledgeRelease(BASE, by)).data.status).toBe("neu");
  });

  test("a map without any frontmatter becomes a released knowledge map", () => {
    const released = applyKnowledgeRelease("# Notiz\n\nText.\n", by);
    const data = parseFrontmatter(released).data;
    expect(data.status).toBe("stable");
    expect(isKnowledgeMap(released)).toBe(true);
    expect(effectiveKnowledgeRelease(released)).toBe("freigegeben");
    expect(released).toContain("# Notiz\n\nText.\n");
  });

  test("a later text change cancels the release and leaves an outdated sign-off", () => {
    const released = applyKnowledgeRelease(BASE, by);
    const changed = resetKnowledgeReleaseOnChange(released, released.replace("Text.", "Neu."));
    expect(effectiveKnowledgeRelease(changed)).toBe("zur-freigabe");
    expect(entries(changed)[0]!.content_hash).not.toBe(hashWikiBody(changed));
  });

  test("without verify (agents, ablehnen, beantragen) no verified entry and no status is written", () => {
    const plain = "---\ntitle: Idee\n---\n# Idee\n\nText.\n";
    for (const change of [{ kind: "freigeben", by: "coder", at: "2026-12-08" }, { kind: "beantragen" }, { kind: "ablehnen" }] as const) {
      const data = parseFrontmatter(applyKnowledgeRelease(plain, change)).data;
      expect(data.verified).toBeUndefined();
      expect(data.status).toBeUndefined();
    }
  });
});

describe("a change resets the release (#636)", () => {
  const released = applyKnowledgeRelease(BASE, { kind: "freigeben", by: "ada", at: "2026-12-08" });

  test("a text change sets zur-freigabe and removes von/am", () => {
    const next = resetKnowledgeReleaseOnChange(released, released.replace("Text.", "Neu."));
    expect(readKnowledgeRelease(next)).toMatchObject({ freigabe: "zur-freigabe" });
    expect(readKnowledgeRelease(next).freigegeben_von).toBeUndefined();
    expect(readKnowledgeRelease(next).freigegeben_am).toBeUndefined();
  });

  test("a frontmatter change alone does not", () => {
    const edited = released.replace("owner: team", "owner: anna");
    expect(resetKnowledgeReleaseOnChange(released, edited)).toBe(edited);
  });

  test("an existing map without freigabe that counted as freigegeben becomes zur-freigabe on a text change", () => {
    const old = verified(BASE);
    const next = resetKnowledgeReleaseOnChange(old, old.replace("Text.", "Neu."));
    expect(readKnowledgeRelease(next).freigabe).toBe("zur-freigabe");
  });

  test("a draft stays as it is", () => {
    const draft = `${BASE}`;
    const edited = draft.replace("Text.", "Neu.");
    expect(resetKnowledgeReleaseOnChange(draft, edited)).toBe(edited);
  });

  test("stampKnowledgeWrite sets the author for a new or changed knowledge map, not for a frontmatter change", () => {
    expect(readKnowledgeRelease(stampKnowledgeWrite(null, BASE, "ada")).autor).toBe("ada");
    expect(readKnowledgeRelease(stampKnowledgeWrite(BASE, BASE.replace("Text.", "Neu."), "grace")).autor).toBe("grace");
    const stamped = stampKnowledgeAuthor(BASE, "ada");
    const frontmatterOnly = stamped.replace("owner: team", "owner: anna");
    expect(stampKnowledgeWrite(stamped, frontmatterOnly, "grace")).toBe(frontmatterOnly);
    // A note without any trust field is no knowledge map and stays as it is.
    expect(stampKnowledgeWrite(null, "# Notiz\n\nText.\n", "ada")).toBe("# Notiz\n\nText.\n");
  });

  test("needsKnowledgeSubmission: new maps and drafts yes, waiting and valid releases no", () => {
    expect(needsKnowledgeSubmission(BASE)).toBe(true);
    expect(needsKnowledgeSubmission(applyKnowledgeRelease(BASE, { kind: "beantragen" }))).toBe(false);
    expect(needsKnowledgeSubmission(applyKnowledgeRelease(BASE, { kind: "freigeben", by: "ada", at: "2026-12-08" }))).toBe(false);
    expect(needsKnowledgeSubmission(applyKnowledgeRelease(BASE, { kind: "ablehnen" }))).toBe(true);
    expect(needsKnowledgeSubmission("# Notiz\n")).toBe(false);
  });
});

describe("decideKnowledgeRelease (#636)", () => {
  const agent = (name: string) => ({ kind: "agent" as const, names: [name] });

  test("a listed agent releases the map of another author", () => {
    expect(decideKnowledgeRelease({ actor: agent("ada"), reviewers: ["ada"], author: "grace" })).toEqual({ ok: true });
  });

  test("the author never releases their own map, also when listed", () => {
    expect(decideKnowledgeRelease({ actor: agent("Ada"), reviewers: ["ada"], author: "ada" })).toMatchObject({ ok: false, code: "selbstfreigabe" });
  });

  test("an agent that is not listed is refused; without a list every agent is", () => {
    expect(decideKnowledgeRelease({ actor: agent("linus"), reviewers: ["ada"], author: "grace" })).toMatchObject({ ok: false, code: "kein_pruefer" });
    expect(decideKnowledgeRelease({ actor: agent("ada"), reviewers: null, author: "grace" })).toMatchObject({ ok: false, code: "nur_menschen" });
  });

  test("without a list a person may; with a list the person must be on it", () => {
    const person = { kind: "human" as const, names: ["Max", "max@example.org"] };
    expect(decideKnowledgeRelease({ actor: person, reviewers: null, author: "grace" })).toEqual({ ok: true });
    expect(decideKnowledgeRelease({ actor: person, reviewers: ["max@example.org"], author: "grace" })).toEqual({ ok: true });
    expect(decideKnowledgeRelease({ actor: person, reviewers: ["ada"], author: "grace" })).toMatchObject({ ok: false, code: "kein_pruefer" });
  });

  test("a map without a known author can be released by a listed reviewer", () => {
    expect(decideKnowledgeRelease({ actor: agent("ada"), reviewers: ["ada"], author: null })).toEqual({ ok: true });
  });
});
