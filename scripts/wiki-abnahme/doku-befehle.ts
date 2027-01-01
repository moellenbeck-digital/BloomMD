/**
 * Doku-Regel zu K3 (Ticket #698, gelernt aus #533 und #534): Jeder Befehl und jeder Schalter, den README, Doku, App-Hilfe oder
 * Hilfetexte in App und Marketing (`.tsx`) mit `bloommd-wiki …` nennen, existiert in der CLI. Die Soll-Seite ist die Ausgabe von `bloommd-wiki --help`; dieses Modul
 * liest sie und die Doku-Dateien und vergleicht. Reine Funktionen, damit `doku-befehle.test.ts` sie ohne Prozess prüft.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** Ein Befehl der CLI: seine Wortfolge (`["sources", "refresh"]`) und die Schalter aus seinem Hilfe-Abschnitt. */
export interface CliBefehl {
  woerter: string[];
  schalter: Set<string>;
}

export interface CliHilfe {
  befehle: CliBefehl[];
  /** Schalter aus dem Abschnitt „Optionen:“ (gelten für jeden Befehl, etwa `--format`). */
  global: Set<string>;
  /**
   * Schalter aus den Sammelhinweisen der Agent-Abschnitte („<ziel> ist ein Vault-Ordner oder --cloud <url> …“, „Alle Befehle:
   * --vault … dazu --name“). Sie gelten für jeden `agent …`-Befehl.
   */
  agentGlobal: Set<string>;
}

const WORT = /^[a-z][a-z-]*$/;
const SCHALTER = /(?<![\w-])(--?[a-z][a-z-]*)/g;

/**
 * Liest die Wortfolge einer Befehlszeile. Ein Befehl hat höchstens drei Wörter; danach folgt das Zeilenende, ein Platzhalter
 * (`<`, `[`), ein Schalter oder die Beschreibung nach mindestens zwei Leerzeichen. So bleiben Prosazeilen („erzwungen (auch im
 * Browser …“) draußen.
 */
function befehlsWoerter(kopf: string): string[] | null {
  const treffer = /^((?:[a-z][a-z-]*)(?: [a-z][a-z-]*){0,2})(?=$| {2,}| [<[-])/.exec(kopf);
  return treffer ? treffer[1]!.split(" ") : null;
}

/**
 * Liest die Befehle aus dem Hilfetext. Eine Befehlszeile hat genau zwei Leerzeichen Einzug; die tiefer eingerückten Zeilen
 * darunter gehören zu ihrem Abschnitt. Im ersten Abschnitt („Befehle:“) steht jeder Befehl für sich, in den Agent-Abschnitten
 * beginnt jeder Befehl mit `agent`; andere Zeilen mit zwei Leerzeichen Einzug sind dort Sammelhinweise. „Optionen:“ nennt die
 * globalen Schalter, „Exit-Codes:“ und „Beispiele:“ nennen keine Befehle.
 */
export function leseHilfe(text: string): CliHilfe {
  const befehle: CliBefehl[] = [];
  const global = new Set<string>(["-h", "--help", "-v", "--version"]);
  const agentGlobal = new Set<string>();
  let abschnitt: "befehle" | "agent" | "optionen" | "sonst" = "befehle";
  let aktuell: CliBefehl | null = null;
  for (const zeile of text.split("\n")) {
    if (/^\S.*:\s*$/.test(zeile)) {
      abschnitt = /^Befehle:/.test(zeile)
        ? "befehle"
        : /^Optionen:/.test(zeile)
          ? "optionen"
          : /^(Exit-Codes|Beispiele):/.test(zeile)
            ? "sonst"
            : "agent";
      aktuell = null;
      continue;
    }
    if (abschnitt === "sonst") continue;
    if (abschnitt === "optionen") {
      const erste = /^ {2}(-[\w-]+)(?:,\s*(-[\w-]+))?/.exec(zeile);
      if (erste) {
        global.add(erste[1]!);
        if (erste[2]) global.add(erste[2]);
      }
      continue;
    }
    const kopf = /^ {2}(\S.*)$/.exec(zeile)?.[1];
    if (kopf !== undefined) {
      const woerter = befehlsWoerter(kopf);
      if (woerter && (abschnitt === "befehle" || woerter[0] === "agent")) {
        aktuell = { woerter, schalter: new Set() };
        befehle.push(aktuell);
      } else {
        aktuell = null;
        if (abschnitt === "agent") for (const treffer of zeile.matchAll(SCHALTER)) agentGlobal.add(treffer[1]!);
        continue;
      }
    }
    if (aktuell) for (const treffer of zeile.matchAll(SCHALTER)) aktuell.schalter.add(treffer[1]!);
  }
  return { befehle, global, agentGlobal };
}

/** Ein `bloommd-wiki …`-Aufruf in einer Doku-Datei. */
export interface DokuAufruf {
  datei: string;
  zeile: number;
  text: string;
}

/** Schneidet einen Aufruf am Ende des Befehls ab: Kommentar, Pipe, `&&`, Umleitung, Zeilenfortsetzung. */
function nurBefehl(text: string): string {
  return text.split(/\s(?:#|\||&&|;|>|2>)/)[0]!.replace(/\\\s*$/, "").trim();
}

/**
 * Findet `bloommd-wiki …` in Code-Blöcken (eine Zeile je Aufruf) und in Inline-Code. Fließtext zählt nicht: dort steht der
 * Name oft ohne Befehl („die CLI bloommd-wiki“).
 */
export function findeAufrufe(datei: string, markdown: string): DokuAufruf[] {
  const aufrufe: DokuAufruf[] = [];
  let zaun: string | null = null;
  markdown.split("\n").forEach((zeile, index) => {
    const marke = /^\s*(`{3,}|~{3,})/.exec(zeile)?.[1];
    if (marke) {
      if (zaun === null) zaun = marke[0]!;
      else if (marke[0] === zaun) zaun = null;
      return;
    }
    if (zaun !== null) {
      const treffer = /(?:^|[\s$>(])(bloommd-wiki(?:\s.*)?)$/.exec(zeile.trim());
      if (treffer) aufrufe.push({ datei, zeile: index + 1, text: nurBefehl(treffer[1]!) });
      return;
    }
    for (const span of zeile.matchAll(/(`+)([^`]+?)\1(?!`)/g)) {
      const inhalt = span[2]!.trim();
      const treffer = /(?:^|\s)(bloommd-wiki(?:\s.*)?)$/.exec(inhalt);
      if (treffer) aufrufe.push({ datei, zeile: index + 1, text: nurBefehl(treffer[1]!) });
    }
  });
  return aufrufe;
}

export interface Abweichung {
  aufruf: DokuAufruf;
  grund: string;
}

/** Ist das Token ein Platzhalter oder ein Wert (`<pfad>`, `[titel]`, `…`) und kein Befehlswort? */
const istPlatzhalter = (token: string): boolean => /^[<[{(…]|^\.\.\.$/.test(token);

/**
 * Prüft einen Aufruf gegen die Hilfe:
 * - Die Wortfolge nach `bloommd-wiki` muss ein Befehl sein (der längste passende zählt) oder der Anfang eines Befehls (eine
 *   Gruppe wie `bloommd-wiki agent …`).
 * - `a|b|c` an Befehlsstelle (Kurzschreibweise in der Doku) prüft jede Alternative.
 * - Jeder `--schalter` muss im Abschnitt des Befehls (alle Abschnitte mit derselben Wortfolge), unter „Optionen:“ oder bei
 *   `agent …` in den Sammelhinweisen stehen.
 * Ein Aufruf ohne Befehlswort (nur Platzhalter wie `bloommd-wiki <befehl>`) ist keine Abweichung.
 */
export function pruefeAufruf(aufruf: DokuAufruf, hilfe: CliHilfe): Abweichung[] {
  const tokens = aufruf.text.split(/\s+/).slice(1).filter(Boolean);
  // Die Kompatibilitätsform `bloommd-wiki wiki <befehl>` aus dem Quell-Checkout (siehe runWikiCli).
  if (tokens[0] === "wiki") tokens.shift();
  const alternativ = tokens.findIndex((token) => /^[a-z][a-z-]*(\|[a-z][a-z-]*)+$/.test(token));
  if (alternativ >= 0 && tokens.slice(0, alternativ).every((token) => WORT.test(token))) {
    return tokens[alternativ]!.split("|").flatMap((wort) => {
      const ersetzt = [...tokens];
      ersetzt[alternativ] = wort;
      return pruefeAufruf({ ...aufruf, text: ["bloommd-wiki", ...ersetzt].join(" ") }, hilfe);
    });
  }
  const woerter: string[] = [];
  for (const token of tokens) {
    if (!WORT.test(token)) break;
    woerter.push(token);
  }
  const passend = hilfe.befehle.filter((kandidat) => kandidat.woerter.every((wort, index) => woerter[index] === wort));
  const laenge = Math.max(0, ...passend.map((kandidat) => kandidat.woerter.length));
  const treffer = passend.filter((kandidat) => kandidat.woerter.length === laenge);
  if (woerter.length > 0 && treffer.length === 0) {
    const istGruppe = hilfe.befehle.some((kandidat) => woerter.every((wort, index) => kandidat.woerter[index] === wort));
    const rest = tokens.slice(woerter.length);
    if (istGruppe && rest.every((token) => istPlatzhalter(token) || token === "…")) return [];
    return [{ aufruf, grund: `unbekannter Befehl „${woerter.join(" ")}“` }];
  }
  if (woerter.length === 0 && tokens.length > 0 && !tokens[0]!.startsWith("-") && !istPlatzhalter(tokens[0]!)) {
    return [{ aufruf, grund: `unbekannter Befehl „${tokens[0]}“` }];
  }
  const erlaubt = new Set(hilfe.global);
  for (const kandidat of treffer) for (const schalter of kandidat.schalter) erlaubt.add(schalter);
  if (woerter[0] === "agent") for (const schalter of hilfe.agentGlobal) erlaubt.add(schalter);
  const abweichungen: Abweichung[] = [];
  for (const token of tokens) {
    const schalter = /^(--?[a-zA-Z][\w-]*)/.exec(token)?.[1];
    if (!schalter || erlaubt.has(schalter)) continue;
    const name = treffer[0]?.woerter.join(" ");
    abweichungen.push({ aufruf, grund: `Schalter ${schalter} fehlt in der Hilfe${name ? ` zu „${name}“` : ""}` });
  }
  return abweichungen;
}

/**
 * Die Doku-Dateien, die Befehle nennen dürfen: README, `docs/` (ohne die historischen Belege in `docs/nachweise/`), App-Hilfe,
 * Marketing-Doku und die Plugin-Anleitungen. Changelog.md bleibt draußen: er nennt auch frühere Befehle, mit Absicht.
 */
export const DOKU_WURZELN = ["README.md", "packages/wiki-cli/README.md", "docs", "apps/app/content/docs", "apps/marketing/content/docs", "plugins"] as const;
const AUSGENOMMEN = [/^docs\/nachweise\//, /(^|\/)node_modules\//, /(^|\/)Changelog\.md$/i];

export function dokuDateien(repo: string): string[] {
  const dateien: string[] = [];
  const besuche = (relativ: string) => {
    const absolut = path.join(repo, relativ);
    let info;
    try {
      info = statSync(absolut);
    } catch {
      return;
    }
    if (info.isDirectory()) {
      for (const name of readdirSync(absolut).sort()) if (!name.startsWith(".")) besuche(path.posix.join(relativ, name));
    } else if (relativ.toLowerCase().endsWith(".md") && !AUSGENOMMEN.some((muster) => muster.test(relativ))) dateien.push(relativ);
  };
  for (const wurzel of DOKU_WURZELN) besuche(wurzel);
  return dateien;
}

/**
 * Hilfetexte in den Oberflächen von App und Marketing (`.tsx`, ohne Tests), etwa die Beta-Seite. Geprüft werden `<code>`-Elemente
 * und String-Literale, die mit `bloommd-wiki` beginnen; Kommentare und Fießtext zählen nicht.
 */
export const OBERFLAECHEN_WURZELN = ["apps/app/src", "apps/marketing/src"] as const;

export function oberflaechenDateien(repo: string): string[] {
  const dateien: string[] = [];
  const besuche = (relativ: string) => {
    const absolut = path.join(repo, relativ);
    let info;
    try {
      info = statSync(absolut);
    } catch {
      return;
    }
    if (info.isDirectory()) {
      for (const name of readdirSync(absolut).sort()) if (!name.startsWith(".") && name !== "node_modules") besuche(path.posix.join(relativ, name));
    } else if (relativ.endsWith(".tsx") && !/\.(test|spec)\.tsx$/.test(relativ)) dateien.push(relativ);
  };
  for (const wurzel of OBERFLAECHEN_WURZELN) besuche(wurzel);
  return dateien;
}

/** Findet `bloommd-wiki …` in `<code>…</code>` und in String-Literalen einer `.tsx`-Datei. */
export function findeAufrufeTsx(datei: string, quelltext: string): DokuAufruf[] {
  const aufrufe: DokuAufruf[] = [];
  quelltext.split("\n").forEach((zeile, index) => {
    const inhalte = [
      ...[...zeile.matchAll(/<code\b[^>]*>([^<]*)<\/code>/g)].map((treffer) => treffer[1]!),
      ...[...zeile.matchAll(/(["'`])(bloommd-wiki(?:\s[^"'`]*)?)\1/g)].map((treffer) => treffer[2]!),
    ];
    for (const inhalt of inhalte) {
      const text = inhalt.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
      if (/^bloommd-wiki(\s|$)/.test(text)) aufrufe.push({ datei, zeile: index + 1, text: nurBefehl(text) });
    }
  });
  return aufrufe;
}

/** Liest alle Doku-Dateien und Oberflächen-Hilfetexte und prüft jeden Aufruf. */
export function pruefeDoku(repo: string, hilfe: CliHilfe): { aufrufe: DokuAufruf[]; abweichungen: Abweichung[]; dateien: number } {
  const dateien = dokuDateien(repo);
  const oberflaechen = oberflaechenDateien(repo);
  const aufrufe = [
    ...dateien.flatMap((datei) => findeAufrufe(datei, readFileSync(path.join(repo, datei), "utf8"))),
    ...oberflaechen.flatMap((datei) => findeAufrufeTsx(datei, readFileSync(path.join(repo, datei), "utf8"))),
  ];
  return { aufrufe, abweichungen: aufrufe.flatMap((aufruf) => pruefeAufruf(aufruf, hilfe)), dateien: dateien.length + oberflaechen.length };
}
