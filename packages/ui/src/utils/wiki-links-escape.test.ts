import { describe, expect, test } from "bun:test";
import { restoreWikiLinks } from "./wiki-links-escape";

describe("restoreWikiLinks", () => {
  test("restores links and embeds the editor escaped", () => {
    expect(restoreWikiLinks("Wärme und \\[\\[Arbeit]].\n\n!\\[\\[Thermodynamik ink.svg]]")).toBe("Wärme und [[Arbeit]].\n\n![[Thermodynamik ink.svg]]");
  });

  test("restores aliases, headings and fully escaped closing brackets", () => {
    expect(restoreWikiLinks("\\[\\[Physik#Arbeit\\|die Arbeit\\]\\]")).toBe("[[Physik#Arbeit|die Arbeit]]");
    expect(restoreWikiLinks("\\[\\[T\\_kalt]]")).toBe("[[T_kalt]]");
  });

  test("restores PDF page links: = & ~ stay as written (#5)", () => {
    expect(restoreWikiLinks("\\[\\[papers/smith.pdf#page\\=3]]")).toBe("[[papers/smith.pdf#page=3]]");
    expect(restoreWikiLinks("\\[\\[a.pdf#page\\=3\\&zoom\\=2|Label\\_x]] \\[\\[c\\~d.pdf#page\\=2]]")).toBe("[[a.pdf#page=3&zoom=2|Label_x]] [[c~d.pdf#page=2]]");
  });

  test("leaves unescaped links and single escaped brackets alone", () => {
    expect(restoreWikiLinks("[[Arbeit]] und ![[a.svg]]")).toBe("[[Arbeit]] und ![[a.svg]]");
    expect(restoreWikiLinks("Liste \\[x] und \\[Text]")).toBe("Liste \\[x] und \\[Text]");
  });

  test("keeps the masked pipe in table rows, where it separates no cell (#1265)", () => {
    expect(restoreWikiLinks("| Link | b |\n| - | - |\n| \\[\\[Ziel\\|Alias]] | !\\[\\[b.png\\|200]] |")).toBe("| Link | b |\n| - | - |\n| [[Ziel\\|Alias]] | ![[b.png\\|200]] |");
    expect(restoreWikiLinks("> | \\[\\[T\\_kalt\\|A]] |")).toBe("> | [[T_kalt\\|A]] |");
    expect(restoreWikiLinks("- | x | \\[\\[Ziel\\|Alias]] |")).toBe("- | x | [[Ziel\\|Alias]] |");
  });
});
