import { describe, expect, test } from "bun:test";
import { restoreEditorEscapes, restoreSpacedImagePaths } from "./image-path-escape";

describe("restoreSpacedImagePaths", () => {
  test("restores an image path with spaces the editor escaped (#572)", () => {
    expect(restoreSpacedImagePaths("!\\[Fehlt]\\(bilder/Strand am Meer.png)")).toBe("![Fehlt](bilder/Strand am Meer.png)");
  });

  test("restores several references, umlauts, parentheses in the name and escaped characters", () => {
    expect(restoreSpacedImagePaths("Text !\\[x]\\(a b.png) mehr !\\[]\\(ä ö.png)")).toBe("Text ![x](a b.png) mehr ![](ä ö.png)");
    expect(restoreSpacedImagePaths("!\\[A\\_b]\\(Strand\\_am Meer\\&1.png)")).toBe("![A_b](Strand_am Meer&1.png)");
  });

  test("keeps a title", () => {
    expect(restoreSpacedImagePaths('!\\[x]\\(a b.png "t")')).toBe('![x](a b.png "t")');
  });

  test("leaves real images, `<…>` and %20 paths alone", () => {
    for (const line of ["![Fehlt](<bilder/Strand am Meer.png>)", "![Fehlt](bilder/Strand%20am%20Meer.png)", "![a](b.png)"]) {
      expect(restoreSpacedImagePaths(line)).toBe(line);
    }
  });

  test("leaves escaped text without a space in the path alone", () => {
    expect(restoreSpacedImagePaths("!\\[x]\\(a.png)")).toBe("!\\[x]\\(a.png)");
    expect(restoreSpacedImagePaths("\\[x]\\(a b)")).toBe("\\[x]\\(a b)");
  });
});

describe("restoreEditorEscapes", () => {
  test("restores wiki links and spaced image paths together", () => {
    expect(restoreEditorEscapes("\\[\\[Arbeit]]\n\n!\\[Fehlt]\\(bilder/Strand am Meer.png)")).toBe("[[Arbeit]]\n\n![Fehlt](bilder/Strand am Meer.png)");
  });
});
