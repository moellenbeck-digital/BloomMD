import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Registration is open (#164, #829), so public text must not call the product a closed or
 * invite-only beta (#949). Same wording as `apps/app/e2e/testaccount-texte.spec.ts`.
 *
 * Not checked on purpose:
 * - code identifiers and comments of the access gate (`BLOOMMD_BETA_ACCESS`, #167), tests, e2e;
 * - the URL slug `closed-beta-zugang` of the help page "Kostenloser Testaccount": it is an address,
 *   not text (renaming it needs a redirect and is a decision, see the PR of #949).
 */
const CLOSED_BETA = /geschlossen\w*\s+(M1[ -])?Beta|closed[ -](M1[ -])?beta|invite-only|einladungspflichtig|nur auf Einladung|by invitation only/i;

const REPO = join(import.meta.dir, "..", "..", "..", "..");
const MARKETING = join(REPO, "apps", "marketing");

/** Historic records: they describe what was true when written. Keep this list short. */
const HISTORIC = new Set([
  "docs/M1-TESTPLAN.md",
  "docs/M1-UI-QA-MATRIX.md",
]);
const HISTORIC_PREFIXES = ["docs/nachweise/", "docs/seo/"];

function walk(dir: string, extensions: string[]): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "node_modules" || name === ".next") continue;
      found.push(...walk(path, extensions));
    } else if (extensions.some((extension) => name.endsWith(extension))) {
      found.push(path);
    }
  }
  return found;
}

/** The text a reader sees: the slug of the help page is an address, not wording. */
function readable(source: string): string {
  return source.replace(/closed-beta-zugang(-en)?/g, "");
}

const publicFiles = [
  join(REPO, "README.md"),
  ...walk(join(REPO, "docs"), [".md"]),
  ...walk(join(MARKETING, "content"), [".md"]),
  ...walk(join(MARKETING, "src", "app"), [".tsx"]),
  ...walk(join(MARKETING, "src", "components"), [".tsx"]),
].filter((file) => {
  const path = relative(REPO, file);
  return !HISTORIC.has(path) && !HISTORIC_PREFIXES.some((prefix) => path.startsWith(prefix)) && !/\.test\.tsx?$/.test(path);
});

describe("no closed-beta wording in public text (#949)", () => {
  test("the check covers README, docs and the marketing site", () => {
    const paths = publicFiles.map((file) => relative(REPO, file));
    expect(paths).toContain("README.md");
    expect(paths).toContain("docs/BETA-SCOPE.md");
    expect(paths).toContain("apps/marketing/content/docs/web.md");
    expect(paths).toContain("apps/marketing/src/app/page.tsx");
  });

  test("the pattern finds the old wording", () => {
    for (const text of ["Closed Beta", "closed-beta gate", "geschlossenen M1-Beta", "geschlossene Beta", "invite-only", "einladungspflichtig"]) {
      expect(CLOSED_BETA.test(text), text).toBe(true);
    }
    expect(CLOSED_BETA.test("Registrierung offen, Beta")).toBe(false);
    expect(CLOSED_BETA.test(readable("[Kostenloser Testaccount](/docs/closed-beta-zugang?lang=en)"))).toBe(false);
  });

  for (const file of publicFiles) {
    test(relative(REPO, file), () => {
      const lines = readable(readFileSync(file, "utf8")).split("\n");
      const hits = lines.flatMap((line, index) => (CLOSED_BETA.test(line) ? [`${index + 1}: ${line.trim().slice(0, 120)}`] : []));
      expect(hits).toEqual([]);
    });
  }

  test("every historic exception exists", () => {
    for (const path of HISTORIC) expect(existsSync(join(REPO, path)), path).toBe(true);
  });
});
