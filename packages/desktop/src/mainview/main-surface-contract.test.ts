import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const app = readFileSync(join(import.meta.dir, "App.tsx"), "utf8");

describe("Hauptfläche der Desktop-App", () => {
  // Ein Flex-Kind ist mindestens so breit wie sein Inhalt (min-width: auto). Ohne min-w-0 verbreitert eine breite
  // Tabelle oder Codezeile im Lesemodus die Fläche, statt im eigenen Rahmen zu scrollen (Web: #1022).
  test("hat min-w-0 in jedem Zweig, nicht nur mit Konfliktbanner", () => {
    const marker = "{/* Canvas + Editor */}";
    const start = app.indexOf(marker);
    expect(start).toBeGreaterThanOrEqual(0);
    const line = app.slice(start + marker.length).split("\n").find((entry) => entry.includes("<div className="))!;
    const expression = /className=\{`([^`]*)`\}/.exec(line)![1]!;
    const base = expression.replace(/\$\{[^}]*\}/g, "").split(/\s+/);
    expect(base).toContain("min-w-0");
    expect(base).toContain("flex-1");
  });
});
