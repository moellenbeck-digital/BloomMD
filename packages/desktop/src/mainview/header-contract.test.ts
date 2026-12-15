import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const app = readFileSync(join(import.meta.dir, "App.tsx"), "utf8");
const headerStart = app.indexOf('<header className="h-13');

function headerLine(fragment: string): string {
  expect(headerStart).toBeGreaterThanOrEqual(0);
  const line = app.slice(headerStart).split("\n").find((entry) => entry.includes(fragment));
  expect(line).toBeDefined();
  return line!;
}

describe("Kopfzeile der Desktop-App bei schmalem Fenster (#1033)", () => {
  // Ein Flex-Kind ist mindestens so breit wie sein Inhalt (min-width: auto). Ohne min-w-0 schiebt die Gruppe aus
  // Zurück-Pfeilen, Dateiname und Autosave-Status die Werkzeugleiste bei 600 px über den rechten Fensterrand.
  test("die linke Gruppe darf schrumpfen (min-w-0)", () => {
    expect(headerLine('className="ml-3 flex')).toContain("min-w-0");
  });

  test("Dateiname und Autosave-Status werden gekürzt statt zu überlaufen", () => {
    expect(headerLine('className="min-w-0 text-sm')).toContain("truncate");
    expect(headerLine('data-testid="autosave-status"')).toContain("truncate");
  });

  test("die Werkzeugleiste behält ihre Breite (shrink-0) am rechten Rand", () => {
    expect(headerLine('className="ml-auto flex')).toContain("shrink-0");
  });
});
