/**
 * Auswertung des Messlaufs `wiki:abnahme` (Ticket #698): Zeilen K1–K10, Exitcode, Tabelle, p95. Reine Funktionen ohne
 * Prozesse (nur `--release-cli` prüft, ob die Datei da ist), damit `auswertung.test.ts` sie schnell prüft. Die Kriterien und Schwellen stehen in
 * `docs/LLM-WIKI-ABNAHME.md` (freigegeben 08.12.2026, siehe #698).
 */

import { existsSync, statSync } from "node:fs";
import path from "node:path";

/** Wie eine Schwelle wirkt: harte Grenze (Exit 1), Mindestwert oder Höchstwert (beide Exit 3). */
export type Art = "harte Grenze" | "Mindestwert" | "Höchstwert";

/**
 * `nicht messbar — …` ist ein eigener Status, kein „bestanden“: entweder die Messung gehört in einen anderen Lauf (E2E, Server,
 * Stichprobe Mensch) oder der Code bietet keine Grundlage (`nicht messbar — Fund: …`).
 */
export type Status = "bestanden" | "nicht bestanden" | `nicht messbar — ${string}`;

export const KRITERIEN = ["K1", "K2", "K3", "K4", "K5", "K6", "K7", "K8", "K9", "K10"] as const;
export type Kriterium = (typeof KRITERIEN)[number];

export interface Zeile {
  /** Kriterium mit optionalem Teil, z. B. `K3a`. */
  nr: `${Kriterium}${"" | "a" | "b" | "c" | "d" | "e" | "f"}`;
  messgroesse: string;
  messwert: string;
  schwelle: string;
  art: Art;
  status: Status;
  laeufe: number;
}

export interface Auswertung {
  /** 0 bestanden · 1 harte Grenze verletzt · 2 Messung ungültig · 3 Mindest-/Höchstwert verfehlt. */
  exit: 0 | 1 | 2 | 3;
  hart: Zeile[];
  weich: Zeile[];
  nichtMessbar: Zeile[];
  /** Lauf mit `--seiten`/`--wiederholungen` abweichend von 1.000/20: zeigt Werte, ist aber keine Abnahme (nie Exit 0). */
  verkuerzt: boolean;
}

/** Das Kriterium einer Zeile (`K3c` → `K3`, `K10` → `K10`). */
export const kriteriumVon = (nr: string): Kriterium => /^K\d+/.exec(nr)![0] as Kriterium;

/**
 * Exitcode nach Vorrang 1 > 2 > 3 > 0, wie im Pilot (`pilot:messlauf`). `ungueltig` sind Gründe, warum eine Messung nicht
 * gilt (etwa ein Temp-Verzeichnis, das nicht aufgeräumt wurde, oder ein Lauf ohne Ergebnis). „nicht messbar“ ändert den
 * Exitcode nicht: es ist kein Bestehen, aber auch kein Verfehlen; es steht als Fund im Bericht.
 */
export function werteAus(zeilen: readonly Zeile[], ungueltig: readonly string[] = [], verkuerzt = false): Auswertung {
  const verfehlt = zeilen.filter((zeile) => zeile.status === "nicht bestanden");
  const hart = verfehlt.filter((zeile) => zeile.art === "harte Grenze");
  const weich = verfehlt.filter((zeile) => zeile.art !== "harte Grenze");
  const nichtMessbar = zeilen.filter((zeile) => zeile.status.startsWith("nicht messbar"));
  // Ein verkürzter Lauf ist als Abnahme ungültig (Exit 2); nur eine verletzte harte Grenze geht vor (Exit 1).
  const exit: Auswertung["exit"] = hart.length > 0 ? 1 : ungueltig.length > 0 || verkuerzt ? 2 : weich.length > 0 ? 3 : 0;
  return { exit, hart, weich, nichtMessbar, verkuerzt };
}

/** Volle Last laut Freigabe: 1.000 Seiten und 20 Wiederholungen. Jede andere Angabe ist ein verkürzter Lauf, keine Abnahme. */
export const istVerkuerzt = (optionen: Pick<Optionen, "seiten" | "wiederholungen">): boolean => optionen.seiten !== 1000 || optionen.wiederholungen !== 20;

/** p95 nach dem Rang-Verfahren (nearest rank): der ⌈0,95·n⌉-te Wert der sortierten Reihe, bei 20 Läufen der 19. */
export function p95(werte: readonly number[]): number {
  if (werte.length === 0) throw new Error("p95 ohne Messwerte");
  const sortiert = [...werte].sort((a, b) => a - b);
  return sortiert[Math.ceil(0.95 * sortiert.length) - 1]!;
}

export const kommazahl = (wert: number, stellen = 2): string => wert.toFixed(stellen).replace(".", ",");
export const anteil = (zaehler: number, nenner: number): string => `${nenner === 0 ? "–" : kommazahl(zaehler / nenner)} (${zaehler}/${nenner})`;

/** Status einer Zeile mit harter Grenze „= 0“. */
export const nullGrenze = (wert: number): Status => (wert === 0 ? "bestanden" : "nicht bestanden");

/** Status einer Zeile mit Mindest- (`≥`) oder Höchstwert (`≤`). Die Schwelle kommt aus der Tabelle, nie aus dem Lauf. */
export const schwellenStatus = (wert: number, art: "Mindestwert" | "Höchstwert", schwelle: number): Status =>
  (art === "Mindestwert" ? wert >= schwelle : wert <= schwelle) ? "bestanden" : "nicht bestanden";

const zelle = (text: string): string => text.replace(/\|/g, "/").replace(/\n/g, " ");

/** Die Tabelle K1–K10 als Markdown (auch im Terminal lesbar). */
export function tabelle(zeilen: readonly Zeile[]): string {
  const kopf = "| Nr | Messgröße | Messwert | Schwelle | Art | Status | Läufe |\n| --- | --- | --- | --- | --- | --- | ---: |";
  return [kopf, ...zeilen.map((zeile) => `| ${zeile.nr} | ${zelle(zeile.messgroesse)} | ${zelle(zeile.messwert)} | ${zelle(zeile.schwelle)} | ${zeile.art} | ${zelle(zeile.status)} | ${zeile.laeufe} |`)].join("\n");
}

/**
 * Die Schlusszeile des Laufs; sie nennt die Zahl der Zeilen „nicht messbar“ und einen verkürzten Lauf, damit „bestanden“ nie
 * mehr verspricht als gemessen.
 */
export function ergebnisZeile(auswertung: Auswertung): string {
  const text = { 0: "bestanden", 1: "harte Grenze verletzt", 2: "Messung ungültig", 3: "Mindest-/Höchstwert verfehlt" }[auswertung.exit];
  const welche = auswertung.exit === 1 ? auswertung.hart : auswertung.exit === 3 ? auswertung.weich : [];
  const offen = auswertung.nichtMessbar.length;
  return `Ergebnis: ${text}${welche.length > 0 ? ` (${welche.map((zeile) => zeile.nr).join(", ")})` : ""}${offen > 0 ? ` (${offen} nicht messbar)` : ""}${auswertung.verkuerzt ? " (verkürzt, keine Abnahme)" : ""} (Exit ${auswertung.exit})`;
}

export const UNGUELTIG: Status = "nicht messbar — Messung ungültig";

/**
 * Eine ungültige Messung (CLI abgestürzt, Ausgabe ohne JSON, Gegenprobe gescheitert) ist kein Verstoß und kein Bestehen: Die
 * Zeilen, die sie betrifft, werden „nicht messbar — Messung ungültig“, der Grund steht unter „Messung ungültig“ und der Lauf
 * endet mit Exit 2. Ein Grund beginnt mit der Nummer, die er betrifft: `K3a: …` nur die Zeile K3a, `K4 …` alle Zeilen von K4.
 */
export function markiereUngueltig(zeilen: readonly Zeile[], gruende: readonly string[]): Zeile[] {
  const betroffen = gruende.map((grund) => /^(K\d+[a-f]?)(?![\w])/.exec(grund)?.[1]).filter((nr): nr is string => Boolean(nr));
  return zeilen.map((zeile) => {
    const trifft = betroffen.some((nr) => nr === zeile.nr || nr === kriteriumVon(zeile.nr));
    return trifft && !zeile.status.startsWith("nicht messbar") ? { ...zeile, status: UNGUELTIG } : zeile;
  });
}

/** Aufruf des Messlaufs. */
export interface Optionen {
  stichprobe?: string;
  bewertung?: string;
  /** Nur diese Kriterien messen (`--nur K1,K5`); ohne Angabe alle. */
  nur: Set<Kriterium>;
  /**
   * `--leck <K>`: eine absichtlich eingebaute Verletzung, damit die Erkennung anschlägt (Exit 1). Gibt es für die Kriterien,
   * bei denen das sinnvoll ist.
   */
  leck: Kriterium | null;
  /**
   * `--leck K9=<Akteur>[:mcp|:core]`: die Gegenprobe von K9c nur für einen Akteur (und nur für den Kanal MCP-Server oder
   * Core). `null` bei `--leck K9`: die Gegenprobe gilt für alle Akteure und beide Kanäle.
   */
  leckZiel: { akteur: string; kanal: "mcp" | "core" | null } | null;
  /** `--wiederholungen <n>` für K10 (Standard 20; die Freigabe verlangt 20). */
  wiederholungen: number;
  /** `--seiten <n>` für K10 (Standard 1000; die Freigabe verlangt 1000). */
  seiten: number;
  /**
   * `--release-cli <pfad>`: die zuletzt ausgegebene CLI (Release-Binary) für K3d. Ohne Angabe ist K3d „nicht messbar“; der Lauf
   * lädt nichts aus dem Netz.
   */
  releaseCli: string | null;
  /**
   * `--e2e-bericht <json>` (mehrfach möglich): Playwright-JSON-Berichte des E2E-Laufs (#698). Aus ihnen kommen die Server-Zeilen
   * K3b, K4f, K6b, K9b, K10d. Ohne Angabe bleiben diese Zeilen „nicht messbar“.
   */
  e2eBerichte: string[];
  /**
   * `--e2e-streng`: Die fünf Server-Zeilen müssen alle „bestanden“ sein. Jede andere Zeile (nicht messbar) macht den Lauf ungültig (Exit 2),
   * jede nicht bestandene Zeile bleibt Exit 1. Für CI, wo „nicht messbar“ ein Fehler ist; am Testsystem bleibt es erlaubt.
   */
  e2eStreng: boolean;
}

/** Akteure der Leckmatrix K9c (gleiche Namen wie in `messlauf.ts`, ein Test gleicht ab). */
export const K9_AKTEURE: readonly string[] = ["A", "B", "G", "RF", "U", "OE"];

export const LECK_KRITERIEN: readonly Kriterium[] = ["K1", "K2", "K4", "K5", "K6", "K7", "K9"];

export class AufrufFehler extends Error {}

const NUTZUNG = "Aufruf: bun run wiki:abnahme [--nur K1,K2,…] [--leck K1|K2|K4|K5|K6|K7|K9|K9=<Akteur>[:mcp|:core]] [--wiederholungen n] [--seiten n] [--release-cli <pfad>] [--e2e-bericht <playwright-json>]… [--e2e-streng] [--stichprobe <pfad>] [--bewertung <pfad>]";

function kriterium(text: string): Kriterium {
  const k = text.trim().toUpperCase();
  if (!(KRITERIEN as readonly string[]).includes(k)) throw new AufrufFehler(`unbekanntes Kriterium „${text}“. ${NUTZUNG}`);
  return k as Kriterium;
}

function ganzzahl(text: string | undefined, name: string, min: number): number {
  const wert = Number(text);
  if (!text || !Number.isInteger(wert) || wert < min) throw new AufrufFehler(`${name} braucht eine ganze Zahl ≥ ${min}. ${NUTZUNG}`);
  return wert;
}

/** Liest die Argumente. Falsche Argumente sind ein `AufrufFehler` (Exit 64, kein Temp-Verzeichnis), wie im Pilot. */
export function leseOptionen(argv: readonly string[]): Optionen {
  const optionen: Optionen = { nur: new Set(KRITERIEN), leck: null, leckZiel: null, wiederholungen: 20, seiten: 1000, releaseCli: null, e2eBerichte: [], e2eStreng: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const wert = () => {
      const naechster = argv[index + 1];
      if (naechster === undefined || naechster.startsWith("--")) throw new AufrufFehler(`${arg} braucht einen Wert. ${NUTZUNG}`);
      index += 1;
      return naechster;
    };
    if (arg === "--nur") optionen.nur = new Set(wert().split(",").filter(Boolean).map(kriterium));
    else if (arg === "--leck") {
      const [kText = "", ziel] = wert().split("=", 2) as [string, string | undefined];
      const k = kriterium(kText);
      if (!LECK_KRITERIEN.includes(k)) throw new AufrufFehler(`--leck gibt es nur für ${LECK_KRITERIEN.join(", ")}. ${NUTZUNG}`);
      optionen.leck = k;
      if (ziel !== undefined) {
        if (k !== "K9") throw new AufrufFehler(`--leck <K>=<Akteur> gibt es nur für K9. ${NUTZUNG}`);
        const [akteur = "", kanal, rest] = ziel.split(":") as [string, string | undefined, string | undefined];
        if (!K9_AKTEURE.includes(akteur) || rest !== undefined || (kanal !== undefined && kanal !== "mcp" && kanal !== "core")) {
          throw new AufrufFehler(`--leck K9=${ziel}: Akteur ${K9_AKTEURE.join(", ")}, Kanal mcp oder core. ${NUTZUNG}`);
        }
        optionen.leckZiel = { akteur, kanal: (kanal as "mcp" | "core" | undefined) ?? null };
      }
    } else if (arg === "--wiederholungen") optionen.wiederholungen = ganzzahl(wert(), arg, 1);
    else if (arg === "--seiten") optionen.seiten = ganzzahl(wert(), arg, 1);
    else if (arg === "--stichprobe") optionen.stichprobe = path.resolve(wert());
    else if (arg === "--bewertung") optionen.bewertung = path.resolve(wert());
    else if (arg === "--release-cli") {
      const pfad = path.resolve(wert());
      if (!existsSync(pfad) || !statSync(pfad).isFile()) throw new AufrufFehler(`--release-cli: keine Datei unter „${pfad}“. ${NUTZUNG}`);
      optionen.releaseCli = pfad;
    } else if (arg === "--e2e-bericht") {
      const pfad = path.resolve(wert());
      if (!existsSync(pfad) || !statSync(pfad).isFile()) throw new AufrufFehler(`--e2e-bericht: keine Datei unter „${pfad}“. ${NUTZUNG}`);
      optionen.e2eBerichte.push(pfad);
    } else if (arg === "--e2e-streng") optionen.e2eStreng = true;
    else throw new AufrufFehler(`unbekanntes Argument „${arg}“. ${NUTZUNG}`);
  }
  if (optionen.stichprobe || optionen.bewertung) optionen.nur.add("K8");
  if (optionen.nur.size === 0) throw new AufrufFehler(`--nur braucht mindestens ein Kriterium. ${NUTZUNG}`);
  if (optionen.leck && !optionen.nur.has(optionen.leck)) optionen.nur.add(optionen.leck);
  return optionen;
}
