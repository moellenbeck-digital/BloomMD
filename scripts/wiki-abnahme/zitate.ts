/** Human K8c review; deterministic sample, no prefilled decisions. */
import { ziehe, type Zitat } from "../pilot/zitate";
import type { Status } from "./auswertung";

export function renderSample(entries: readonly Zitat[]): string {
  if (entries.length < 10) throw new Error("K8c braucht mindestens 10 Zitate");
  const sample = ziehe(entries, 10, 698);
  return [
    "# K8c · zehn Zitate",
    "",
    "Nur Bewertung mit Ja oder Nein ausfüllen. Ja: Quelle und Abschnitt tragen die Aussage und beantworten die Frage. Leer bleibt nicht messbar.",
    "",
    ...sample.map((e, i) => [
      `## ${i + 1}`,
      `Frage: ${e.frage}`,
      `Aussage: ${e.aussage}`,
      `Quelle: ${e.quelle} · Abschnitt: ${e.abschnitt || "(ohne Überschrift)"}`,
      "Zitierter Ausschnitt:",
      ...e.aussage.split("\n").map(line => "> " + line),
      "Bewertung: ",
      "",
    ].join("\n")),
  ].join("\n");
}

export function evaluateSample(markdown: string | null, entries: readonly Zitat[]): {status: Status; messwert: string; bewertet: number} {
  const unknown = (reason: string) => ({ status: `nicht messbar — ${reason}` as Status, messwert: "–", bewertet: 0 });
  if (markdown === null) return unknown("Stichprobe Mensch");
  const answers = [...markdown.matchAll(/^Bewertung: *(.*?) *$/gm)].map(m => m[1]!.toLowerCase());
  if (markdown.replace(/^Bewertung:.*$/gm, "Bewertung: ") !== renderSample(entries)) return unknown("Stichprobe verändert oder veraltet");
  if (answers.length !== 10 || answers.some(a => a !== "ja" && a !== "nein")) return unknown("Bewertung fehlt oder ungültig");
  const yes = answers.filter(a => a === "ja").length;
  return {status: yes >= 9 ? "bestanden" : "nicht bestanden", messwert: `${(yes / 10).toFixed(2)} (${yes}/10)`, bewertet: 10};
}
