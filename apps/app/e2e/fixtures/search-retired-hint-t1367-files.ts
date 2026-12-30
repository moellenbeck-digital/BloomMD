/** Die Karten des Falls #1367 (`bloommd_search` meldet Karten, die nur wegen Überfälligkeit fehlen): Vault-Datei und Cloud-Fixture lesen dieselben Texte. */

const card = (title: string, text: string, front: string[]) =>
  [...(front.length > 0 ? ["---", ...front, "---"] : []), `# ${title} <!-- bloommd:id=root01 -->`, "", "## Regel <!-- bloommd:id=n1 -->", "", text, ""].join("\n");

const EXPIRED = ["status: bestätigt", "stale_after: 2020-01-01"];

/** Bereich → Dateiname ohne Bereich → Markdown. `Arbeit` darf der Agent lesen, `Privat` nicht. */
export const T1367_FILES: Record<string, Record<string, string>> = {
  Arbeit: {
    "Abgelaufen.md": card("Abgelaufen", "Zuluwort steht hier.", EXPIRED),
    "Veraltet.md": card("Veraltet", "Yankeewort steht hier.", ["status: veraltet"]),
    "Gueltig.md": card("Gueltig", "Xraywort gilt Karte.", ["status: bestätigt", "review_by: 2999-01-01"]),
    "AltEins.md": card("Alt eins", "Xraywort gilt Karte alt eins.", EXPIRED),
    "AltZwei.md": card("Alt zwei", "Xraywort gilt Karte alt zwei.", ["status: ersetzt"]),
    "AndereAlt.md": card("Andere alt", "Etwas ganz anderes.", EXPIRED),
  },
  Privat: {
    "Geheim.md": card("Geheim", "Zuluwort Quarkstrudel.", EXPIRED),
    "GeheimVeraltet.md": card("Geheim veraltet", "Whiskeywort Quarkstrudel.", ["status: veraltet"]),
  },
};

/** Cloud-Dateiname: `Bereich – Karte.md`. */
export const cloudName = (area: string, file: string) => `${area} – ${file}`;
