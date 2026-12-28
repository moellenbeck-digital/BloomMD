import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Ticket #698 — gemeinsame Pfade und Bestände für Spec und Config der Server-Zeilen der Wiki-Abnahme (K3b, K4f, K6b, K9b, K10d).
 *
 * Eigener Server (`playwright.wiki-abnahme-t698.config.ts`), eigener Ordner im Temp-Verzeichnis:
 *   <Wurzel>/referenz        Referenzbestand: Kopie von `scripts/wiki-abnahme/referenz/bundle` (12 Seiten, 4 Bereiche)
 *   <Wurzel>/last            Lastbestand: 1.000 Seiten in 10 Ordnern, Generator `schreibeLastbestand`
 *   <Wurzel>/aktuell         Symlink auf `referenz` oder `last`; `BLOOMMD_WIKI_DIR` zeigt darauf (wird je Anfrage gelesen)
 *   <Wurzel>/quellen         Quellen beider Bestände (`BLOOMMD_WIKI_SOURCES_DIR`)
 *   <Wurzel>/vorschlaege     `BLOOMMD_WIKI_PROPOSALS_DIR`
 * Alle Inhalte sind erfunden.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "../../..");

export const T698_ROOT = process.env.BLOOMMD_T698_DIR ?? path.join(tmpdir(), "bloommd-e2e-t698");
export const T698_REFERENZ = path.join(T698_ROOT, "referenz");
export const T698_LAST = path.join(T698_ROOT, "last");
export const T698_AKTUELL = path.join(T698_ROOT, "aktuell");
export const T698_QUELLEN = path.join(T698_ROOT, "quellen");
export const T698_VORSCHLAEGE = path.join(T698_ROOT, "vorschlaege");

/** Soll des Referenzbestands. Die Zahlen stehen auch in `scripts/wiki-abnahme/referenz.ts` (`SOLL_SEITEN`). */
export const REFERENZ_SEITEN = 12;
export const LAST_SEITEN = 1000;
/** Der Bereich, den der Server freigibt (`BLOOMMD_WIKI_PUBLIC_AREAS`); alle anderen Bereiche dürfen nie erscheinen. */
export const FREIGEGEBENER_BEREICH = "konzepte";
/** Name des Prüfers in der Prüferliste des lokalen Referenzbestands (Anmeldung über den E2E-Bypass). */
export const PRUEFER_EMAIL = "t698-pruefer@example.com";
export const FREMDER_EMAIL = "t698-fremd@example.com";

const sha = (text: string | Buffer) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** Legt Referenz- und Lastbestand, Quellen und Vorschlagsordner neu an und zeigt `aktuell` auf den Referenzbestand. */
export function prepareT698(): void {
  rmSync(T698_ROOT, { recursive: true, force: true });
  mkdirSync(T698_ROOT, { recursive: true });
  cpSync(path.join(REPO, "scripts/wiki-abnahme/referenz/bundle"), T698_REFERENZ, { recursive: true });
  cpSync(path.join(REPO, "scripts/wiki-abnahme/referenz/quellen"), T698_QUELLEN, { recursive: true });
  // Der Prüfer der Anmeldung steht auf der Liste; ein anderer Name steht nicht darauf.
  const index = path.join(T698_REFERENZ, "index.md");
  writeFileSync(index, readFileSync(index, "utf8").replace("  - pruefer-b\n", `  - pruefer-b\n  - ${PRUEFER_EMAIL}\n`), "utf8");
  schreibeLastbestand(T698_LAST, T698_QUELLEN, LAST_SEITEN);
  mkdirSync(T698_VORSCHLAEGE, { recursive: true });
  zeigeAuf(T698_REFERENZ);
}

/** Setzt den Wiki-Ordner des Servers (`aktuell`) auf `referenz` oder `last`. */
export function zeigeAuf(ziel: string): void {
  if (existsSync(T698_AKTUELL)) unlinkSync(T698_AKTUELL);
  symlinkSync(ziel, T698_AKTUELL, "dir");
}

export function leereVorschlaege(): void {
  for (const name of readdirSync(T698_VORSCHLAEGE)) rmSync(path.join(T698_VORSCHLAEGE, name), { force: true });
}

export function removeT698(): void {
  rmSync(T698_ROOT, { recursive: true, force: true });
}

/**
 * Generator des Lastbestands: `seiten` Seiten in 10 Ordnern (`konzepte/ordner-0` … `konzepte/ordner-9`), je Seite 5 Abschnitte und eine von 100
 * Quellen, deren Hash stimmt. Die Quellen liegen als `last-q-<n>.md` neben denen des Referenzbestands. Gleicher Aufbau wie das
 * Lastbundle des Messlaufs (K10 von `wiki:abnahme`), nur ohne Bun.
 */
export function schreibeLastbestand(bundle: string, quellen: string, seiten: number): void {
  mkdirSync(quellen, { recursive: true });
  const hashes = new Map<string, string>();
  for (let q = 0; q < 100; q += 1) {
    const name = `last-q-${q}.md`;
    const text = `# Quelle ${q}\n\nErfundener Quelltext ${q} für den Lastbestand.\n`;
    writeFileSync(path.join(quellen, name), text, "utf8");
    hashes.set(name, sha(text));
  }
  const links: string[] = [];
  for (let s = 0; s < seiten; s += 1) {
    // Unter dem freigegebenen Bereich: /api/wiki zeigt nur dessen Seiten, sonst wäre die Antwort leer.
    const ordner = `${FREIGEGEBENER_BEREICH}/ordner-${s % 10}`;
    const name = `seite-${s}.md`;
    const quelle = `last-q-${s % 100}.md`;
    const titel = `Lastseite ${s}`;
    const text = [
      `---\ntype: concept\ntitle: ${titel}\nid: last-${s}\nsources:\n  - id: q-${s % 100}\n    resource: ${quelle}\n    contentHash: "${hashes.get(quelle)}"\n---`,
      `\n# ${titel}\n`,
      ...Array.from({ length: 5 }, (_, a) => `## Abschnitt ${a + 1}\n\nErfundener Text ${s}.${a}: Beete, Wege und Werkzeuge im Lastgarten.\n`),
    ].join("\n");
    mkdirSync(path.join(bundle, ordner), { recursive: true });
    writeFileSync(path.join(bundle, ordner, name), text, "utf8");
    links.push(`- [${titel}](./${ordner}/${name})`);
  }
  writeFileSync(path.join(bundle, "index.md"), `---\ntype: index\ntitle: Lastbestand (erfunden)\nokf_version: "0.2"\n---\n\n# Lastbestand\n\n<!-- bloommd:index:start -->\n${links.join("\n")}\n<!-- bloommd:index:end -->\n`, "utf8");
  writeFileSync(path.join(bundle, "log.md"), "---\ntype: log\n---\n\n# Log\n", "utf8");
}
