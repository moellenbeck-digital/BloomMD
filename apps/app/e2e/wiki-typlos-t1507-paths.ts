import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Ticket #1507 — gemeinsame Pfade für Spec und Config des E2E-Laufs „.md-Datei ohne type in v0.3-Bündeln“.
 *
 * Das Wiki-Bündel (`BLOOMMD_WIKI_DIR` der App) liegt in einem eigenen Temp-Ordner. `prepareT1507(version)` schreibt es
 * komplett neu: README.md ohne `type` (mit dem Suchwort), eine typisierte Seite und index.md mit der angegebenen
 * `okf_version`. Die API liest bei jedem Aufruf von der Platte; ein 0.2- und ein 0.3-Bündel sind also dasselbe Bündel mit
 * anderer Versionszeile in der index.md, ohne dass der Server neu starten muss.
 */
export const T1507_ROOT = process.env.BLOOMMD_T1507_DIR ?? path.join(tmpdir(), "bloommd-e2e-t1507");
export const T1507_WIKI_DIR = path.join(T1507_ROOT, "wiki");

export const T1507_README_TITLE = "Liesmich T1507";
export const T1507_PAGE_TITLE = "Alpha Seite T1507";
/** Steht nur in der README.md. */
export const T1507_README_WORD = "Zebrawort1507";
/** Steht nur in der typisierten Seite. */
export const T1507_PAGE_WORD = "Giraffenwort1507";

export type T1507Version = "0.2" | "0.3";

export function prepareT1507(version: T1507Version): void {
  rmSync(T1507_WIKI_DIR, { recursive: true, force: true });
  mkdirSync(path.join(T1507_WIKI_DIR, "concepts"), { recursive: true });
  writeFileSync(path.join(T1507_WIKI_DIR, "README.md"), `---\ntitle: ${T1507_README_TITLE}\n---\n# ${T1507_README_TITLE}\n\nNur hier steht ${T1507_README_WORD}.\n`);
  writeFileSync(path.join(T1507_WIKI_DIR, "concepts/alpha.md"), `---\ntype: concept\ntitle: ${T1507_PAGE_TITLE}\n---\n# ${T1507_PAGE_TITLE}\n\nNur hier steht ${T1507_PAGE_WORD}.\n`);
  writeFileSync(path.join(T1507_WIKI_DIR, "log.md"), `---\ntype: log\nokf_version: "${version}"\n---\n# Wiki log\n`);
  writeFileSync(
    path.join(T1507_WIKI_DIR, "index.md"),
    `---\ntype: index\ntitle: T1507\nokf_version: "${version}"\n---\n# T1507\n\n- [${T1507_PAGE_TITLE}](./concepts/alpha.md)\n- [${T1507_README_TITLE}](./README.md)\n`,
  );
}

export function removeT1507(): void {
  rmSync(T1507_ROOT, { recursive: true, force: true });
}
