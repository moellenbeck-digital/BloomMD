import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Ticket #950 — gemeinsame Pfade und Testdaten für Spec und Config des E2E-Laufs „Bereichsrechte im Wiki-Bundle“ (@t950).
 *
 * Das Bundle liegt in einem eigenen Temp-Ordner (`BLOOMMD_WIKI_DIR` der App) mit drei Bereichen und einer Kanarienseite
 * je Bereich. Welche Bereiche der anonyme Leser sieht, entscheidet `BLOOMMD_WIKI_PUBLIC_AREAS`; die Config setzt je Lauf
 * (`PLAYWRIGHT_T950_MODE`) genau einen Wert, die Spec prüft den passenden Fall. `prepareT950()` ist idempotent.
 */
export const T950_ROOT = process.env.BLOOMMD_T950_DIR ?? path.join(tmpdir(), "bloommd-e2e-t950");
export const T950_WIKI_DIR = path.join(T950_ROOT, "wiki");

/** Lauf → Wert von `BLOOMMD_WIKI_PUBLIC_AREAS` (`undefined` = Variable nicht gesetzt). */
export const T950_MODES = {
  /** K1: Schalter an, aber keine Bereichsliste. */
  ohne: undefined,
  /** K2 und K4: nur `alpha` freigegeben. */
  alpha: "alpha",
  /** K3: alles freigegeben. */
  alles: "*",
  /** K5: Schreibweisen-Varianten in der Liste (`./alpha`, `ALPHA`, `gamma//`); `beta` steht nicht in der Liste. */
  varianten: "./alpha, ALPHA, gamma//",
} as const;

export type T950Mode = keyof typeof T950_MODES;

export function t950Mode(): T950Mode {
  const mode = process.env.PLAYWRIGHT_T950_MODE;
  if (mode && mode in T950_MODES) return mode as T950Mode;
  throw new Error(`PLAYWRIGHT_T950_MODE must be one of ${Object.keys(T950_MODES).join(", ")}; got ${JSON.stringify(mode)}.`);
}

export interface T950Page {
  path: string;
  title: string;
  /** Erfundener Text, der nur auf dieser Seite vorkommt. */
  canary: string;
  tag: string;
  content: string;
}

const page = (area: string, name: string, title: string, body: string): T950Page => {
  const canary = `KANARIE-${area.toUpperCase()}-${name.toUpperCase()}-T950`;
  const tag = `tag-${area}-${name}-t950`;
  return {
    path: `${area}/${name}.md`,
    title,
    canary,
    tag,
    content: `---\ntype: concept\ntitle: "${title}"\nstatus: draft\ntags: [${tag}]\n---\n\n# ${title}\n\n${canary}\n${body}`,
  };
};

export const T950_PAGES = {
  alphaStart: page("alpha", "start", "Alpha Startseite T950", "\nVerweis auf eine Seite eines anderen Bereichs: [[tresor]]\n\nVerweis auf eine Seite, die es nicht gibt: [[gibts-nicht-t950]]\n"),
  alphaZweite: page("alpha", "zweite", "Alpha Zweite T950", ""),
  betaTresor: page("beta", "tresor", "Beta Tresor T950", ""),
  gammaOffen: page("gamma", "offen", "Gamma Offen T950", ""),
} as const;

export const T950_ALL_PAGES: readonly T950Page[] = Object.values(T950_PAGES);

/** Legt das Bundle neu an (vorher entfernt). */
export function prepareT950(): void {
  rmSync(T950_ROOT, { recursive: true, force: true });
  mkdirSync(T950_WIKI_DIR, { recursive: true });
  writeFileSync(path.join(T950_WIKI_DIR, "index.md"), `---\ntype: index\ntitle: "T950 Wiki"\nokf: "0.2"\n---\n\n# T950 Wiki\n\nBundle für den Lauf @t950.\n`);
  for (const entry of T950_ALL_PAGES) {
    mkdirSync(path.dirname(path.join(T950_WIKI_DIR, entry.path)), { recursive: true });
    writeFileSync(path.join(T950_WIKI_DIR, entry.path), entry.content);
  }
}

/** Räumt den gesamten Temp-Ordner des Laufs weg. */
export function removeT950(): void {
  rmSync(T950_ROOT, { recursive: true, force: true });
}
