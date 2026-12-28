import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Ticket #698 — gemeinsame Pfade und der EINE Bestand der Server-Zeilen der Wiki-Abnahme (K3b, K4f, K6b, K9b, K10d).
 *
 * Ein Bestand, eine Env-Konfiguration, für den eigenen Lauf und das Testsystem gleich (Regel 12.12.2026). Aufbau von `<Wurzel>/wiki`:
 *   Referenzbundle (`scripts/wiki-abnahme/referenz/bundle`): 12 Seiten in `ablaeufe`, `glossar`, `konzepte`, `learnings`
 *   `konzepte/t698-bestand.md`: Markierung des Bestands mit Verweisen (Wiki-Link, Datei im Bundle, Quelle, externe Adresse)
 *   `konzepte/last/ordner-0` … `ordner-9`: Lastseiten, so viele, dass der freigegebene Bereich genau 1.000 Seiten zeigt
 * Freigegeben ist nur `konzepte` (`BLOOMMD_WIKI_PUBLIC_AREAS=konzepte`). Gesperrt und vorhanden sind `ablaeufe`, `glossar`, `learnings`
 * (7 Seiten mit eigenen Kennwörtern, die in keiner Antwort stehen dürfen).
 *   <Wurzel>/quellen         Quellen des Referenzbundles und der Lastseiten (`BLOOMMD_WIKI_SOURCES_DIR`)
 *   <Wurzel>/vorschlaege     `BLOOMMD_WIKI_PROPOSALS_DIR`
 * Alle Inhalte sind erfunden. `<Wurzel>` ist `BLOOMMD_T698_DIR/bloommd-e2e-t698` oder `<Temp>/bloommd-e2e-t698`; gelöscht wird nur dieser Unterordner.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "../../..");

const WURZEL_NAME = "bloommd-e2e-t698";
/** Eigener Unterordner: auch bei `BLOOMMD_T698_DIR=/irgendwo` wird nur `/irgendwo/bloommd-e2e-t698` angelegt und gelöscht, nie `/irgendwo`. */
export const T698_ROOT = path.join(process.env.BLOOMMD_T698_DIR?.trim() || tmpdir(), WURZEL_NAME);
export const T698_BESTAND = path.join(T698_ROOT, "wiki");
export const T698_QUELLEN = path.join(T698_ROOT, "quellen");
export const T698_VORSCHLAEGE = path.join(T698_ROOT, "vorschlaege");

/** Seiten des freigegebenen Bereichs, die das Referenzbundle mitbringt (`konzepte/*.md`). */
export const REFERENZ_FREIGEGEBEN = ["konzepte/bewaesserung.md", "konzepte/bodenproben.md", "konzepte/fruchtfolge.md", "konzepte/kompostierung.md", "konzepte/saatgut.md"] as const;
/** Gesperrte Seiten des Referenzbundles; ihre Kennwörter dürfen nirgends erscheinen. */
export const GESPERRTE_BEREICHE = ["ablaeufe", "glossar", "learnings"] as const;
export const GESPERRTE_SEITEN = 7;
/** Spuren der gesperrten Seiten: Titel und Pfade, die nur dort stehen. */
export const GESPERRTE_SPUREN = ["ablaeufe/", "glossar/", "learnings/", "Ernte planen", "Werkzeugausgabe", "Schneckenschutz", "Regenwasser sammeln"] as const;
export const MARKER_SEITE = "konzepte/t698-bestand.md";
/** Der Bestand zeigt im freigegebenen Bereich genau diese Zahl (K10d: 1.000 Seiten): 5 Referenzseiten + 1 Markierung + Lastseiten. */
export const SICHTBAR_SEITEN = 1000;
export const LAST_SEITEN = SICHTBAR_SEITEN - REFERENZ_FREIGEGEBEN.length - 1;
/** Der Bereich, den der Server freigibt (`BLOOMMD_WIKI_PUBLIC_AREAS`). */
export const FREIGEGEBENER_BEREICH = "konzepte";
/** Name des Prüfers in der Prüferliste des lokalen Bestands (Anmeldung über den E2E-Bypass). */
export const PRUEFER_EMAIL = "t698-pruefer@example.com";
export const FREMDER_EMAIL = "t698-fremd@example.com";

const sha = (text: string | Buffer) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** Text der Markierungsseite: Verweise für K6b und die Aussage, welche Bereiche gesperrt und vorhanden sind (für K9b am Testsystem). */
const MARKER_TEXT = [
  "---\ntype: concept\ntitle: T698 Bestand\nid: t698-bestand\nbestand: t698-v2\ngesperrt: ablaeufe, glossar, learnings\nsources:\n  - id: q-kompost\n    resource: kompost-leitfaden.md\n---",
  "# T698 Bestand\n",
  "Testbestand der Wiki-Abnahme (erfunden). Vorhanden und gesperrt: ablaeufe, glossar, learnings.\n",
  "Verweise: [[Kompostierung]], [Fruchtfolge](./konzepte/fruchtfolge.md), [Saatgut](./konzepte/saatgut.md), [Anhang](./konzepte/t698-anhang.txt), [Beispiel](https://example.com/t698).\n",
].join("\n");

/** Legt den Bestand, die Quellen und den Vorschlagsordner neu an. */
export function prepareT698(): void {
  if (path.basename(T698_ROOT) !== WURZEL_NAME) throw new Error(`Unerwarteter Ordner: ${T698_ROOT}`);
  rmSync(T698_ROOT, { recursive: true, force: true });
  mkdirSync(T698_ROOT, { recursive: true });
  cpSync(path.join(REPO, "scripts/wiki-abnahme/referenz/bundle"), T698_BESTAND, { recursive: true });
  cpSync(path.join(REPO, "scripts/wiki-abnahme/referenz/quellen"), T698_QUELLEN, { recursive: true });
  // Der Prüfer der Anmeldung steht auf der Liste; ein anderer Name steht nicht darauf.
  const index = path.join(T698_BESTAND, "index.md");
  writeFileSync(index, readFileSync(index, "utf8").replace("  - pruefer-b\n", `  - pruefer-b\n  - ${PRUEFER_EMAIL}\n`), "utf8");
  writeFileSync(path.join(T698_BESTAND, MARKER_SEITE), MARKER_TEXT, "utf8");
  // Eine Datei im freigegebenen Bereich (keine Seite), damit „Datei im Bundle“ als Verweis auflösbar ist.
  writeFileSync(path.join(T698_BESTAND, "konzepte/t698-anhang.txt"), "Erfundener Anhang des Testbestands.\n", "utf8");
  schreibeLastseiten(T698_BESTAND, T698_QUELLEN, LAST_SEITEN);
  mkdirSync(T698_VORSCHLAEGE, { recursive: true });
}

export function leereVorschlaege(): void {
  for (const name of readdirSync(T698_VORSCHLAEGE)) rmSync(path.join(T698_VORSCHLAEGE, name), { force: true });
}

export function removeT698(): void {
  if (path.basename(T698_ROOT) !== WURZEL_NAME) throw new Error(`Unerwarteter Ordner: ${T698_ROOT}`);
  rmSync(T698_ROOT, { recursive: true, force: true });
}

/**
 * Generator der Lastseiten: `seiten` Seiten in 10 Ordnern (`konzepte/last/ordner-0` … `ordner-9`), je Seite 5 Abschnitte und eine von 100
 * Quellen, deren Hash stimmt. Die Quellen liegen als `last-q-<n>.md` neben denen des Referenzbestands. Gleicher Aufbau wie das
 * Lastbundle des Messlaufs (K10 von `wiki:abnahme`), nur ohne Bun. `index.md` des Bundles bleibt unberührt.
 */
export function schreibeLastseiten(bundle: string, quellen: string, seiten: number): void {
  mkdirSync(quellen, { recursive: true });
  const hashes = new Map<string, string>();
  for (let q = 0; q < 100; q += 1) {
    const name = `last-q-${q}.md`;
    const text = `# Quelle ${q}\n\nErfundener Quelltext ${q} für den Lastbestand.\n`;
    writeFileSync(path.join(quellen, name), text, "utf8");
    hashes.set(name, sha(text));
  }
  for (let s = 0; s < seiten; s += 1) {
    // Unter dem freigegebenen Bereich: /api/wiki zeigt nur dessen Seiten, sonst wäre die Antwort leer.
    const ordner = `${FREIGEGEBENER_BEREICH}/last/ordner-${s % 10}`;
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
  }
}
