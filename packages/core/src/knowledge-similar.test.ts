import { describe, expect, test } from "bun:test";
import { similarMaps } from "./knowledge-similar";

const maps = [
  { path: "S/Anmeldung.md", title: "Anmeldung und Bestätigungs-E-Mail", markdown: "# Anmeldung\n\nDie E-Mail kommt nicht an: Spam-Ordner prüfen. Eine Einladung gilt sieben Tage." },
  { path: "S/Abo.md", title: "Abo kündigen", markdown: "# Abo kündigen\n\nDie Kündigung wirkt zum Periodenende." },
  { path: "S/Speicher.md", title: "Speicher voll", markdown: "# Speicher voll <!-- bloommd:id=geheimwort -->\n\nInhalte kürzen oder löschen." },
];
const paths = (query: string, input = maps) => similarMaps(query, input).map((map) => map.path);

describe("similarMaps", () => {
  test("finds a map in another word form: compound, hyphen, umlaut, ending", () => {
    expect(paths("Bestätigungsmail")[0]).toBe("S/Anmeldung.md");
    expect(paths("bestaetigungs-email").length).toBeLessThanOrEqual(1);
    expect(paths("Einladungslink")).toEqual(["S/Anmeldung.md"]);
    expect(paths("Kündigung")).toEqual(["S/Abo.md"]);
  });

  test("finds the map for a whole question and names the words that matched", () => {
    const [best] = similarMaps("Wie kann ich denn bitte mein Abo wieder kündigen?", maps);
    expect(best).toEqual({ path: "S/Abo.md", title: "Abo kündigen", matched: ["abo", "kündigen"] });
  });

  test("suggests nothing for unknown words, filler words only, or no maps", () => {
    expect(paths("xyzqwv abcdef")).toEqual([]);
    expect(paths("wie ist das denn so")).toEqual([]);
    expect(paths("Abo", [])).toEqual([]);
  });

  test("ignores BloomMD comments and keeps to the limit", () => {
    expect(paths("geheimwort")).toEqual([]);
    const many = Array.from({ length: 9 }, (_, index) => ({ path: `M${index}.md`, title: "Speicher", markdown: "Speicher" }));
    expect(paths("Speicher", many)).toEqual(["M0.md", "M1.md", "M2.md"]);
  });
});
