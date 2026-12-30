import { describe, expect, test } from "bun:test";
import { inkEmbedNames } from "./attachments";

describe("inkEmbedNames (#1265)", () => {
  test("finds a drawing with a size hint in a table cell", () => {
    expect(inkEmbedNames("| ![[Skizze ink.svg\\|200]] |")).toEqual(["Skizze ink.svg"]);
  });
});
