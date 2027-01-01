/** Die Karten des Falls #1366 (`bloommd_get_map` zeigt expired, review_by, Kopffelder und Freigabe): Vault-Datei und Cloud-Fixture lesen dieselben Texte. */
import { hashWikiBody } from "../../../../packages/core/src/wiki-verification";

const BODY = ["# Karte <!-- bloommd:id=root01 -->", "", "## Regel <!-- bloommd:id=n1 -->", "", "Text.", "", "### Detail <!-- bloommd:id=n2 -->", "", "Mehr.", "", "## Andere <!-- bloommd:id=n3 -->", ""].join("\n");

const card = (fields: string[]) => ["---", ...fields, "---", BODY].join("\n");
const HASH = JSON.stringify(hashWikiBody(BODY));
const SIGNED = ["verified:", "  - by: Max", '    at: "2026-12-01"', `    content_hash: ${HASH}`];

/** Dateiname ohne Bereich → Markdown. Der Bereich ist `Arbeit`. */
export const T1366_FILES: Record<string, string> = {
  "Abgelaufen.md": card(["title: Abgelaufen", "status: bestätigt", "owner: team", "review_by: 2000-01-01"]),
  "Gueltig.md": card(["title: Gueltig", "status: bestätigt", "owner: team", "review_by: 2999-01-01"]),
  "Freigegeben.md": card(["title: Freigegeben", "status: bestätigt", "owner: team", "review_by: 2999-01-01", "freigabe: freigegeben", "freigegeben_von: Anna", `freigegeben_hash: ${HASH}`]),
  "Entwurf.md": card(["title: Entwurf", "status: entwurf", "owner: team", "review_by: 2999-01-01", "freigabe: entwurf"]),
  "ZurFreigabe.md": card(["title: Zur Freigabe", "status: entwurf", "owner: team", "review_by: 2999-01-01", "freigabe: zur-freigabe"]),
  "Alt.md": card(["title: Alt", "status: bestätigt", "owner: team", "review_by: 2999-01-01", ...SIGNED]),
  "Ersetzt.md": card(["title: Ersetzt", "status: ersetzt", "replaced_by: Arbeit/Gueltig.md", "review_by: 2999-01-01"]),
  "Notiz.md": BODY,
};

export const T1366_BODY_IDS = ["root01", "n1", "n2", "n3"];
