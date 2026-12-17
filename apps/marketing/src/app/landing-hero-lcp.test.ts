import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// #498: Die Hero-Section darf nicht mit opacity 0 starten (Einblend-Animation),
// sonst zählt Lighthouse den H1 erst nach der Animation als LCP.
const pages = [
  ["/", "page.tsx"],
  ["/en", join("en", "english-landing-page.tsx")],
] as const;

describe("Landingpage-Hero ohne Einblend-Animation (LCP)", () => {
  for (const [route, file] of pages) {
    test(`${route}: Hero-Section startet sichtbar`, () => {
      const source = readFileSync(join(import.meta.dir, file), "utf8");
      const start = source.indexOf("<h1");
      expect(start).toBeGreaterThan(0);
      const heroOpen = source.lastIndexOf("<section", start);
      const heroTag = source.slice(heroOpen, source.indexOf(">", heroOpen) + 1);
      expect(heroTag).not.toContain("animate-");
      expect(heroTag).not.toContain("sectionIn");
      expect(heroTag).not.toContain("opacity-0");
    });
  }
});
