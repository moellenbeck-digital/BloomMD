/** Area rules written as shown in cloud file names ("A › B") count like "A/B". */
import { describe, expect, test } from "bun:test";
import { accessFor, checkAccessConfig, cloudAreaOf, isUnfinishedArea, normalizeAreaPath, storedAreaName, strictAccessConfig, strictVaultAccessConfig, type VaultAccess } from "./agent-ledger";

const rights = (areas: Record<string, VaultAccess>, access: VaultAccess = "kein") => ({ access, areas });
const SUB = cloudAreaOf("Finanzen › Spesen – Beleg.md");

describe("a rule in the › spelling", () => {
  test("kein for a sub-area under a readable parent", () => {
    expect(accessFor(rights({ Finanzen: "read", "Finanzen › Spesen": "kein" }), SUB)).toBe("kein");
  });

  test("read for a sub-area under a writable parent", () => {
    expect(accessFor(rights({ Finanzen: "write", "Finanzen › Spesen": "read" }), SUB)).toBe("read");
    expect(accessFor(rights({ Finanzen: "propose", "Finanzen › Spesen": "read" }), SUB)).toBe("read");
    expect(accessFor(rights({ "Finanzen › Spesen": "read" }, "write"), SUB)).toBe("read");
  });

  test("a grant under a closed parent", () => {
    expect(accessFor(rights({ Finanzen: "kein", "Finanzen › Spesen": "write" }), SUB)).toBe("write");
    expect(accessFor(rights({ "Finanzen › Spesen": "read" }), `${SUB}/2026`)).toBe("read");
    expect(accessFor(rights({ "Finanzen › Spesen": "read" }), "Finanzen")).toBe("kein");
  });

  test.each([
    "Finanzen›Spesen", "Finanzen ›Spesen", "Finanzen› Spesen", "  Finanzen  ›  Spesen  ", "finanzen › SPESEN",
    "› Finanzen › Spesen", "Finanzen › Spesen ›", "/Finanzen/Spesen/", "Finanzen /› Spesen", "Finanzen › Spesen",
  ])("spelling %p closes the sub-area", (spelling) => {
    expect(accessFor(rights({ Finanzen: "write", [spelling]: "kein" }), SUB)).toBe("kein");
  });

  test("both spellings with different rights: the stricter one counts, in any order", () => {
    expect(accessFor(rights({ "Finanzen/Spesen": "write", "Finanzen › Spesen": "kein" }), SUB)).toBe("kein");
    expect(accessFor(rights({ "Finanzen › Spesen": "write", "Finanzen/Spesen": "read" }), SUB)).toBe("read");
    expect(accessFor(rights({ "Finanzen/Spesen": "read", "Finanzen › Spesen": "propose" }), SUB)).toBe("read");
  });

  test("a name that really contains › never gets more than before", () => {
    // A vault folder "A › B" and a folder A/B are different places; the rule of one must not open the other.
    expect(accessFor(rights({ "A/B": "write" }), "A › B")).toBe("kein");
    expect(accessFor(rights({ "A › B": "kein" }, "write"), "A › B")).toBe("kein");
    expect(accessFor(rights({ "A/B": "kein" }, "write"), "A › B")).toBe("kein");
  });

  test("a saved rule of a name with › still limits it, also next to a deeper rule", () => {
    // Saving turns "A › B" into "A/B"; the folder "A › B/C" must not fall back to the wider default or the deeper grant.
    const saved = strictVaultAccessConfig({ access: "write", areas: { "A › B": "kein", "A/B/C": "write" } });
    expect(accessFor(saved, "A › B/C")).toBe("kein");
    expect(accessFor(rights({ "A › B": "kein", "A/B/C": "write" }, "write"), "A › B/C")).toBe("kein");
  });

  test("a rule of separators only opens nothing", () => {
    expect(accessFor(rights({ "›": "write" }), "")).toBe("kein");
    expect(accessFor(rights({ " › ": "write" }), "Finanzen")).toBe("kein");
    expect(normalizeAreaPath("›")).not.toBe("");
  });

  test("saving stores the / spelling and keeps the stricter right of two spellings", () => {
    expect(normalizeAreaPath(" Finanzen › Spesen › ")).toBe("Finanzen/Spesen");
    expect(strictAccessConfig({ access: "read", areas: { "Finanzen › Spesen": "kein" } }).areas).toEqual({ "Finanzen/Spesen": "kein" });
    expect(Object.values(strictAccessConfig({ access: "read", areas: { "Finanzen/Spesen": "write", "finanzen › spesen": "read" } }).areas!)).toEqual(["read"]);
    expect(Object.values(strictVaultAccessConfig({ access: "read", areas: { "Finanzen›Spesen": "kein", "Finanzen/Spesen": "write" } }).areas!)).toEqual(["kein"]);
  });

  test("rules already stored in the › spelling count without being saved again", () => {
    const stored = checkAccessConfig(JSON.stringify({ access: "write", areas: { "Finanzen › Spesen": "read" } })).config;
    expect(accessFor(stored, SUB)).toBe("read");
  });
});

describe("an unfinished name (a part is missing next to ›)", () => {
  const UNFINISHED = ["Finanzen ›", "Finanzen›", "› Finanzen", "Finanzen ›› Spesen", "Finanzen/›", "Finanzen › /", "Finanzen /› Spesen", "›", "Finanzen\u00a0›\u00a0"];

  test("is recognised; finished names are not", () => {
    for (const name of UNFINISHED) expect([name, isUnfinishedArea(name)]).toEqual([name, true]);
    for (const name of ["Finanzen", "Finanzen/", "/Finanzen › Spesen", "Finanzen › Spesen", "Finanzen›Spesen/", "A > B"]) expect([name, isUnfinishedArea(name)]).toEqual([name, false]);
  });

  test("a half-typed grant opens nothing", () => {
    for (const level of ["read", "propose", "write"] as const) {
      expect(accessFor(rights({ "Finanzen ›": level }), "Finanzen")).toBe("kein");
      expect(accessFor(rights({ "Finanzen ›": level }), SUB)).toBe("kein");
    }
    expect(accessFor(rights({ "› Spesen": "write" }), "Spesen")).toBe("kein");
    expect(accessFor(rights({ Finanzen: "read", "Finanzen ›": "write" }), SUB)).toBe("read");
  });

  test("a half-typed lock or limit is not weaker", () => {
    expect(accessFor(rights({ "Finanzen ›": "kein" }, "write"), SUB)).toBe("kein");
    expect(accessFor(rights({ Finanzen: "write", "Finanzen ›": "kein" }), "Finanzen")).toBe("kein");
    expect(accessFor(rights({ "Finanzen ›": "read" }, "write"), "Finanzen")).toBe("read");
    // A deeper half-typed grant does not lift it either.
    expect(accessFor(rights({ "Finanzen ›": "kein", "Finanzen/Spesen ›": "write" }, "write"), SUB)).toBe("kein");
    // A finished, deeper rule still wins, as with "Finanzen".
    expect(accessFor(rights({ "Finanzen ›": "kein", "Finanzen/Spesen": "read" }, "write"), SUB)).toBe("read");
  });

  test("saving keeps a grant unfinished and stores a lock for the whole area", () => {
    expect(storedAreaName(" Finanzen › ", "write")).toBe("Finanzen ›");
    expect(storedAreaName(" Finanzen › ", "kein")).toBe("Finanzen");
    // Reading stored rules must never turn a half-typed grant into a grant for the parent.
    const reread = strictVaultAccessConfig({ access: "kein", areas: { "Finanzen ›": "write" } });
    expect(reread.areas).toEqual({ "Finanzen ›": "write" });
    expect(accessFor(reread, "Finanzen")).toBe("kein");
    expect(strictAccessConfig({ access: "write", areas: { Finanzen: "write", "Finanzen ›": "kein" } }).areas).toEqual({ Finanzen: "kein" });
  });
});
