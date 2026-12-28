/** Human K8c review; deterministic sample, no prefilled decisions. */
import { ziehe, zitateStand, type Zitat } from "../pilot/zitate";
import type { Status } from "./auswertung";
import { kommazahl } from "./auswertung";

/** Ein Zitat der Suche mit allem, was der Mensch zum Prüfen braucht. */
export interface Stichzitat extends Zitat {
  /** Voller Pfad der Quelldatei im Repo, z. B. `scripts/wiki-abnahme/referenz/bundle/konzepte/x.md`. */
  pfad?: string;
  /** Zeilennummer (1-basiert) in der Quelldatei. */
  zeile?: number;
  /** Die ganze Quellzeile, nichts abgeschnitten. */
  quellzeile?: string;
  /** Erwartung aus dem Referenzbestand, z. B. `konzepte/x.md § Abschnitt`. */
  erwartet?: string;
}

/** Stand aller Zitate (nicht nur der gezogenen) samt der Felder, die der Mensch sieht. */
export function standAller(entries: readonly Stichzitat[]): string {
  return zitateStand(entries.map(e => ({
    frage: e.frage,
    quelle: `${e.pfad ?? e.quelle}:${e.zeile ?? ""}`,
    abschnitt: e.abschnitt,
    aussage: [e.quellzeile ?? "", e.erwartet ?? "", e.aussage].join("\u0002"),
  })));
}

const norm = (text: string): string => text.replace(/\r\n?/g, "\n").trimEnd();

export function renderSample(entries: readonly Stichzitat[]): string {
  if (entries.length < 10) throw new Error("K8c braucht mindestens 10 Zitate");
  const sample = ziehe(entries, 10, 698);
  return [
    "# K8c · zehn Zitate",
    "",
    `Stand der Zitate: ${standAller(entries)}`,
    "",
    "Pflicht: Name hinter „Geprüft von:“ eintragen. Dann nur Bewertung mit Ja oder Nein ausfüllen. Ja: Quelle und Abschnitt tragen die Aussage und beantworten die Frage. Leer bleibt nicht messbar.",
    "",
    "Geprüft von: ",
    "",
    ...sample.map((e, i) => {
      const zeileText = e.quellzeile ?? e.aussage;
      return [
        `## ${i + 1}`,
        `Suchbegriff: ${e.frage}`,
        ...(e.erwartet ? [`Erwartet laut Referenzbestand: ${e.erwartet}`] : []),
        `Quelle: ${e.pfad ?? e.quelle}${e.zeile ? `:${e.zeile}` : ""} · Abschnitt: ${e.abschnitt || "(ohne Überschrift)"}`,
        "Ganze Quellzeile:",
        ...zeileText.split("\n").map(line => "> " + line),
        ...(e.quellzeile !== undefined && !e.quellzeile.includes(e.aussage) ? ["Zitierter Ausschnitt der Suche:", ...e.aussage.split("\n").map(line => "> " + line)] : []),
        "Bewertung: ",
        "",
      ].join("\n");
    }),
  ].join("\n");
}

export function evaluateSample(markdown: string | null, entries: readonly Stichzitat[]): {status: Status; messwert: string; bewertet: number} {
  const unknown = (reason: string) => ({ status: `nicht messbar — ${reason}` as Status, messwert: "–", bewertet: 0 });
  if (markdown === null) return unknown("Stichprobe Mensch");
  const md = norm(markdown);
  const stand = /^Stand der Zitate: *(\S*)/m.exec(md)?.[1];
  if (stand !== standAller(entries)) return unknown("Zitate haben sich seit der Stichprobe geändert");
  const blank = (text: string) => text.replace(/^Bewertung:.*$/gm, "Bewertung: ").replace(/^Geprüft von:.*$/m, "Geprüft von: ");
  if (norm(blank(md)) !== norm(blank(renderSample(entries)))) return unknown("Stichprobe verändert oder veraltet");
  const pruefer = /^Geprüft von: *(.*?) *$/m.exec(md)?.[1] ?? "";
  if (!pruefer) return unknown("Geprüft von fehlt");
  const answers = [...md.matchAll(/^Bewertung: *(.*?) *$/gm)].map(m => m[1]!.toLowerCase());
  if (answers.length !== 10 || answers.some(a => a !== "ja" && a !== "nein")) return unknown("Bewertung fehlt oder ungültig");
  const yes = answers.filter(a => a === "ja").length;
  return {status: yes >= 9 ? "bestanden" : "nicht bestanden", messwert: `${kommazahl(yes / 10)} (${yes}/10, geprüft von ${pruefer})`, bewertet: 10};
}
