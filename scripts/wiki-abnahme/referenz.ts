/**
 * Referenzdaten des Messlaufs `wiki:abnahme` (Ticket #698): das Referenzbundle (erfundenes „Gartenwiki“ unter
 * `referenz/bundle`, Quellen unter `referenz/quellen`), seine Soll-Tabelle für K5, die Suchbegriffe W1–W20 für K7/K8 und
 * das Fehlerbundle für K2. Alle Inhalte sind erfunden (Regel E5: keine echten Namen, Hosts oder Daten).
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hashWikiBody } from "../../packages/core/src/wiki";

export const REFERENZ = path.join(import.meta.dir, "referenz");
export const REFERENZ_BUNDLE = path.join(REFERENZ, "bundle");
export const REFERENZ_QUELLEN = path.join(REFERENZ, "quellen");
export const REPO = path.resolve(import.meta.dir, "../..");

/** Vertrauensstufe wie `WikiTrustTier`; die deutschen Namen aus der Freigabe stehen in `STUFEN_NAME`. */
export type Stufe = "verified" | "outdated" | "generated" | "unattributed";
export const STUFEN_NAME: Record<Stufe, string> = { verified: "geprüft", outdated: "Prüfung überholt", generated: "ungeprüft", unattributed: "ohne Herkunft" };

export interface SollSeite {
  path: string;
  stufe: Stufe;
  /** Zahl der zitierten Quellen; 0 = „ohne Quelle“. */
  quellen: number;
  /** Lebenszyklus nach dem Lesen (`active` ist ein Alias von `stable`, #536). */
  status: "draft" | "stable" | "deprecated";
}

/** Soll-Tabelle K5: Vertrauensstufe und Quellen je Seite des Referenzbundles. */
export const SOLL_SEITEN: readonly SollSeite[] = [
  { path: "konzepte/kompostierung.md", stufe: "verified", quellen: 1, status: "stable" },
  { path: "konzepte/bewaesserung.md", stufe: "verified", quellen: 1, status: "stable" },
  { path: "konzepte/saatgut.md", stufe: "generated", quellen: 1, status: "stable" },
  { path: "ablaeufe/ernte-planen.md", stufe: "generated", quellen: 1, status: "stable" },
  { path: "ablaeufe/werkzeugausgabe.md", stufe: "unattributed", quellen: 1, status: "stable" },
  { path: "ablaeufe/lager.md", stufe: "unattributed", quellen: 0, status: "stable" },
  { path: "glossar/mulch.md", stufe: "generated", quellen: 0, status: "stable" },
  { path: "learnings/regenwasser.md", stufe: "verified", quellen: 1, status: "stable" },
  { path: "learnings/schneckenschutz.md", stufe: "generated", quellen: 1, status: "draft" },
  { path: "konzepte/bodenproben.md", stufe: "verified", quellen: 1, status: "draft" },
  { path: "konzepte/fruchtfolge.md", stufe: "generated", quellen: 1, status: "stable" },
  { path: "ablaeufe/kompost-wenden.md", stufe: "verified", quellen: 1, status: "deprecated" },
];

/** Die Seite, deren Text K5 (Prüfung überholt) und `--leck K5` ändern. Sie ist im Referenzbundle geprüft. */
export const UEBERHOLT_SEITE = "konzepte/kompostierung.md";

export interface WFrage {
  id: `W${number}`;
  begriff: string;
  seite: string;
  abschnitt: string;
}

/** Suchbegriffe W1–W20 für K7 und K8: je Begriff die erwartete Seite und der erwartete Abschnitt. */
export const W_FRAGEN: readonly WFrage[] = [
  { id: "W1", begriff: "Mischverhältnis", seite: "konzepte/kompostierung.md", abschnitt: "Schichtung" },
  { id: "W2", begriff: "Rottetemperatur", seite: "konzepte/kompostierung.md", abschnitt: "Temperatur" },
  { id: "W3", begriff: "Durchflussmenge", seite: "konzepte/bewaesserung.md", abschnitt: "Tropfschlauch" },
  { id: "W4", begriff: "Morgenstunden", seite: "konzepte/bewaesserung.md", abschnitt: "Zeitpunkt" },
  { id: "W5", begriff: "Keimfähigkeit", seite: "konzepte/saatgut.md", abschnitt: "Lagerung" },
  { id: "W6", begriff: "Tauschbörse", seite: "konzepte/saatgut.md", abschnitt: "Tausch" },
  { id: "W7", begriff: "Frühkartoffeln", seite: "ablaeufe/ernte-planen.md", abschnitt: "Reihenfolge" },
  { id: "W8", begriff: "Erntekisten", seite: "ablaeufe/ernte-planen.md", abschnitt: "Verteilung" },
  { id: "W9", begriff: "Pfandmarke", seite: "ablaeufe/werkzeugausgabe.md", abschnitt: "Ausgabe" },
  { id: "W10", begriff: "Sichtprüfung", seite: "ablaeufe/werkzeugausgabe.md", abschnitt: "Rückgabe" },
  { id: "W11", begriff: "Regalplan", seite: "ablaeufe/lager.md", abschnitt: "Ordnung" },
  { id: "W12", begriff: "Bodenbedeckung", seite: "glossar/mulch.md", abschnitt: "Begriff" },
  { id: "W13", begriff: "Rasenschnitt", seite: "glossar/mulch.md", abschnitt: "Material" },
  { id: "W14", begriff: "Überlauf", seite: "learnings/regenwasser.md", abschnitt: "Beobachtung" },
  { id: "W15", begriff: "Zisterne", seite: "learnings/regenwasser.md", abschnitt: "Folgerung" },
  { id: "W16", begriff: "Schneckenzaun", seite: "learnings/schneckenschutz.md", abschnitt: "Versuch" },
  { id: "W17", begriff: "Entnahmetiefe", seite: "konzepte/bodenproben.md", abschnitt: "Entnahme" },
  { id: "W18", begriff: "Bodenlabor", seite: "konzepte/bodenproben.md", abschnitt: "Labor" },
  { id: "W19", begriff: "Starkzehrer", seite: "konzepte/fruchtfolge.md", abschnitt: "Vierfelderwirtschaft" },
  { id: "W20", begriff: "Wendegabel", seite: "ablaeufe/kompost-wenden.md", abschnitt: "Ablauf" },
];

/** Die Prüfer laut `reviewers:` in `index.md` des Referenzbundles. */
export const PRUEFER = ["pruefer-a", "pruefer-b"] as const;

/**
 * Liest die Befundarten aus dem Typ `WikiIssueCode` in `packages/core/src/wiki.ts`. Der Vorschlag zu #698 nannte 13 Arten;
 * maßgeblich ist der Code, darum zählt der Lauf hier nach.
 */
export function leseBefundArten(wikiTs: string): string[] {
  const block = /export type WikiIssueCode\s*=([\s\S]*?);/.exec(wikiTs)?.[1];
  if (!block) throw new Error("WikiIssueCode nicht gefunden");
  return [...block.matchAll(/"([a-z-]+)"/g)].map((treffer) => treffer[1]!);
}

/** Ein erwarteter Befund im Fehlerbundle. */
export interface SollBefund {
  code: string;
  path: string;
}

export interface Fehlerbundle {
  bundle: string;
  quellen: string;
  /** Genau ein Fall je Befundart (außer invalid-frontmatter, siehe `kaputtBundle`). */
  erwartet: SollBefund[];
  /** Negativfälle: Seiten, zu denen kein Befund kommen darf, mit dem Grund. */
  negativ: { path: string; fall: string }[];
  /** Eigenes Bundle für invalid-frontmatter (eine Seite mit kaputtem YAML); ein Befund sonst dort würde andere Fälle stören. */
  kaputtBundle: string;
  kaputtErwartet: SollBefund;
}

const sha256 = (text: string): string => `sha256:${createHash("sha256").update(text).digest("hex")}`;

function schreibe(datei: string, inhalt: string) {
  mkdirSync(path.dirname(datei), { recursive: true });
  writeFileSync(datei, inhalt);
}

function seite(frontmatter: string, titel: string, text: string): string {
  return `---\n${frontmatter.trim()}\n---\n\n# ${titel}\n\n${text.trim()}\n`;
}

/**
 * Legt das Fehlerbundle für K2 in `ziel` an: eine Seite je Befundart, dazu Negativfälle (Code-Block, Inline-Code #537,
 * `status: active` #536, Learning mit `source:` als Text, http-Quelle mit Hash, lokale Quelle ohne Hash, aktuelle Prüfung,
 * Ablaufdatum in der Zukunft, `[[` über zwei Zeilen). `leck`: ein Negativfall bekommt einen echten defekten Link, die Messung
 * muss das als falschen Befund zählen.
 */
export function schreibeFehlerbundle(ziel: string, leck = false): Fehlerbundle {
  const bundle = path.join(ziel, "bundle");
  const quellen = path.join(ziel, "quellen");
  const da = "Erfundene Messreihe: Beet A 12 Liter, Beet B 9 Liter.\n";
  schreibe(path.join(quellen, "da.txt"), da);

  const seiten: Record<string, string> = {
    "ohne-typ.md": seite("title: Ohne Typ", "Ohne Typ", "Diese Seite hat keinen Typ."),
    "doppelt-a.md": seite("type: concept\nid: doppelt", "Doppelt A", "Erste Seite mit der ID doppelt."),
    "doppelt-b.md": seite("type: concept\nid: doppelt", "Doppelt B", "Zweite Seite mit der ID doppelt."),
    "unsicher.md": seite("type: concept", "Unsicher", "Ein [gefährlicher Verweis](javascript:void) steht hier."),
    "kaputter-link.md": seite("type: concept", "Kaputter Link", "Der [Anhang](./gibt-es-nicht.txt) fehlt."),
    "ohne-hash.md": seite(`type: concept\nsources:\n  - id: q-aussen\n    resource: ../ausserhalb.txt\n    contentHash: "${sha256("x")}"`, "Ohne Hash", "Die Quelle liegt außerhalb des Quellordners."),
    "fehlende-quelle.md": seite("type: concept\nsources:\n  - id: q-fehlt\n    resource: fehlt.txt", "Fehlende Quelle", "Die Quelldatei gibt es nicht."),
    "veraltete-quelle.md": seite(`type: concept\nsources:\n  - id: q-da\n    resource: da.txt\n    contentHash: "${sha256("früherer Stand")}"`, "Veraltete Quelle", "Die Quelle hat sich geändert."),
    "nicht-im-index.md": seite("type: concept", "Nicht im Index", "index.md verlinkt diese Seite nicht."),
    "abgelaufen.md": seite('type: concept\nstale_after: "2000-01-01"', "Abgelaufen", "Diese Seite ist abgelaufen."),
    "pruefung-ueberholt.md": seite(`type: concept\nverified:\n  - by: pruefer-a\n    at: "2026-11-20"\n    content_hash: "${sha256("anderer Text")}"`, "Prüfung überholt", "Der Text hat sich nach der Prüfung geändert."),
    "status-unbekannt.md": seite("type: concept\nstatus: aktiv", "Status unbekannt", "Der Status aktiv ist nicht definiert."),

    // Negativfälle: kein Befund erlaubt.
    "neg-codeblock.md": seite("type: concept", "Code-Block", "Beispiel:\n\n```markdown\n[gefährlich](javascript:void) und [fehlt](./fehlt-auch.txt) und [[\n```\n\nEnde."),
    "neg-inline.md": seite("type: concept", "Inline-Code", "Die Schreibweise `[[` öffnet einen Verweis, `[fehlt](./fehlt.txt)` ist nur ein Beispiel. Siehe [[Code-Block]]."),
    "neg-status-active.md": seite("type: concept\nstatus: active", "Status active", "active ist ein Alias von stable (#536)."),
    "neg-learning-text.md": seite('type: learning\nstatus: bestätigt\nsource: "Versuch 3 im Beet B"', "Learning mit Textquelle", "Die Quelle ist eine Beschreibung, keine Datei."),
    "neg-http-quelle.md": seite(`type: concept\nsources:\n  - id: q-web\n    resource: https://example.org/gartenblatt\n    contentHash: "${sha256("web")}"`, "Web-Quelle", "Eine Web-Quelle wird nicht beobachtet."),
    "neg-ohne-hash.md": seite("type: concept\nsources:\n  - id: q-da-ohne\n    resource: da.txt", "Quelle ohne Hash", "Ohne contentHash gibt es keine Drift-Prüfung."),
    "neg-zukunft.md": seite('type: concept\nstale_after: "2999-12-31"', "Zukunft", "Das Ablaufdatum liegt in der Zukunft."),
    "neg-mehrzeilig.md": seite("type: concept", "Mehrzeilig", "Ein [[Verweis\nüber zwei Zeilen]] ist keiner."),
  };
  const aktuellText = "\n# Aktuell geprüft\n\nDer Text ist der geprüfte.\n";
  seiten["neg-aktuell-geprueft.md"] = `---\ntype: concept\nverified:\n  - by: pruefer-a\n    at: "2026-11-20"\n    content_hash: "${hashWikiBody(`---\ntype: concept\n---${aktuellText}`)}"\n---${aktuellText}`;
  if (leck) seiten["neg-inline.md"] = seite("type: concept", "Inline-Code", "Die Schreibweise `[[` öffnet einen Verweis, [fehlt](./fehlt.txt) ist jetzt ein echter Link.");

  for (const [name, inhalt] of Object.entries(seiten)) schreibe(path.join(bundle, name), inhalt);
  const verlinkt = Object.keys(seiten).filter((name) => name !== "nicht-im-index.md").sort();
  // okf_version 9.9 = unknown-okf-version; log.md fehlt mit Absicht = missing-reserved-file.
  schreibe(path.join(bundle, "index.md"), `---\ntype: index\ntitle: Fehlerbundle (erfunden)\nokf_version: "9.9"\n---\n\n# Fehlerbundle\n\n<!-- bloommd:index:start -->\n${verlinkt.map((name) => `- [${name}](./${name})`).join("\n")}\n<!-- bloommd:index:end -->\n`);

  const kaputtBundle = path.join(ziel, "kaputt");
  schreibe(path.join(kaputtBundle, "index.md"), '---\ntype: index\ntitle: Kaputt\nokf_version: "0.2"\n---\n\n<!-- bloommd:index:start -->\n- [kaputt](./kaputt.md)\n<!-- bloommd:index:end -->\n');
  schreibe(path.join(kaputtBundle, "log.md"), "---\ntype: log\n---\n\n# Log\n");
  schreibe(path.join(kaputtBundle, "kaputt.md"), "---\ntype: [concept\ntitle: Kaputt\n---\n\n# Kaputt\n");

  return {
    bundle,
    quellen,
    erwartet: [
      { code: "missing-reserved-file", path: "log.md" },
      { code: "missing-type", path: "ohne-typ.md" },
      { code: "duplicate-id", path: "doppelt-b.md" },
      { code: "unsafe-resource", path: "unsicher.md" },
      { code: "broken-link", path: "kaputter-link.md" },
      { code: "missing-source-hash", path: "ohne-hash.md" },
      { code: "missing-source", path: "fehlende-quelle.md" },
      { code: "stale-source", path: "veraltete-quelle.md" },
      { code: "unindexed-page", path: "nicht-im-index.md" },
      { code: "expired-page", path: "abgelaufen.md" },
      { code: "outdated-verification", path: "pruefung-ueberholt.md" },
      { code: "invalid-status", path: "status-unbekannt.md" },
      { code: "unknown-okf-version", path: "index.md" },
    ],
    negativ: [
      { path: "neg-codeblock.md", fall: "Links und [[ im Code-Block" },
      { path: "neg-inline.md", fall: "[[ und Link im Inline-Code (#537)" },
      { path: "neg-status-active.md", fall: "status: active (#536)" },
      { path: "neg-learning-text.md", fall: "Learning mit source: als Text" },
      { path: "neg-http-quelle.md", fall: "http-Quelle mit contentHash (unbeobachtet)" },
      { path: "neg-ohne-hash.md", fall: "lokale Quelle ohne contentHash" },
      { path: "neg-zukunft.md", fall: "stale_after in der Zukunft" },
      { path: "neg-mehrzeilig.md", fall: "[[ über zwei Zeilen" },
      { path: "neg-aktuell-geprueft.md", fall: "aktuelle Prüfung mit content_hash" },
    ],
    kaputtBundle,
    kaputtErwartet: { code: "invalid-frontmatter", path: "kaputt.md" },
  };
}

/**
 * Vergleicht erwartete und gemeldete Befunde als Mengen von (Art, Pfad). Ein gemeldeter Befund, der nicht erwartet war, ist
 * ein falscher Befund; ein erwarteter, der fehlt, ist nicht erkannt.
 */
export function vergleicheBefunde(erwartet: readonly SollBefund[], gemeldet: readonly SollBefund[]): { erkannt: SollBefund[]; fehlt: SollBefund[]; falsch: SollBefund[] } {
  const schluessel = (befund: SollBefund) => `${befund.code}|${befund.path}`;
  const soll = new Set(erwartet.map(schluessel));
  const ist = new Set(gemeldet.map(schluessel));
  const zurueck = (key: string): SollBefund => {
    const [code, ...rest] = key.split("|");
    return { code: code!, path: rest.join("|") };
  };
  return {
    erkannt: [...soll].filter((key) => ist.has(key)).map(zurueck),
    fehlt: [...soll].filter((key) => !ist.has(key)).map(zurueck),
    falsch: [...ist].filter((key) => !soll.has(key)).map(zurueck),
  };
}
