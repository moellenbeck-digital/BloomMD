# Learnings: Format, Bereiche und Lebenszyklus

Learnings halten fest, was das Team (Agenten und Menschen) bei der Arbeit gelernt hat: ein Fehlerbild, seine
Ursache und was künftig anders zu tun ist. Ohne feste Konvention werden sie nicht wiedergefunden und nicht
gepflegt. Dieses Dokument legt Format, Bereiche und Lebenszyklus fest. Wo die Learnings im Cluster liegen
(Vault, Rechte, MCP, Export), steht in [LEARNINGS-ABLAGE.md](LEARNINGS-ABLAGE.md).

## Grundsatz: Wissen, keine Regeln

- **Learnings sind Wissen, keine Regeln.** Ein Learning beschreibt, was beobachtet wurde und was sich bewährt hat.
- Agenten schreiben Learnings **direkt** in die Ablage, mit Protokoll (`bloommd_changes`) und Undo
  (`bloommd_undo`). Ein Review ist dafür nicht nötig.
- Änderungen am **Verhalten der Agenten** (Regeln, Rollen, Hooks, Arbeitsanweisungen) bleiben **Pull Request mit
  Review**. Sie werden nie nur als Learning abgelegt. Ein Learning darf auf einen solchen Pull Request
  hinweisen oder ihn auslösen, ersetzt ihn aber nicht.

## Bereiche

- Oberste Ebene (Bereich): `Learnings`. Alle Learning-Maps liegen in diesem Bereich (Ordner `Learnings/`).
- Je Rolle ein Tag: `architect`, `coder`, `tester`, `chief`. Ein Learning kann mehrere Rollen tragen.
- Der Bereich-Tag `bereich/learnings` entsteht automatisch beim Anlegen; die Rollen-Tags gibt der Aufruf mit
  (`tags`).

## Eine Map je Learning

Jedes Learning ist eine eigene Map aus der Vorlage `learning`. Der Titel nennt Symptom oder Regel in einem
kurzen Satz. Die Knoten:

| Knoten | Inhalt |
|---|---|
| Symptom | Was wurde beobachtet? Fehlermeldung nur als kurzer Auszug. |
| Ursache | Warum ist es passiert? |
| Regel | Was ist künftig zu tun? Eine konkrete Handlung, kein Gemeinplatz. |
| Beleg | Ticket, Pull Request oder CI-Lauf als Link. Auszug und Link, keine Rohlogs. |
| Gilt für | Brand, Rolle und Komponente, für die das Learning gilt. |
| Aufgaben | Optional. Nur füllen, wenn aus dem Learning Folgearbeit entsteht; sonst leer lassen. |

`bloommd_templates {id: learning}` liefert Vorlage und Hinweise für den Agenten.

## Frontmatter

Das Format entspricht dem Frontmatter einer Seite im Wiki-Bundle (OKF 0.2): Eine Learning-Map ist eine
gewöhnliche Wiki-Seite mit `type: learning` und lässt sich mit `bloommd-wiki lint` prüfen.

| Feld | Bedeutung |
|---|---|
| `type` | Immer `learning`. Die Vorlage setzt es. |
| `status` | `neu`, `bestätigt`, `veraltet`, `ersetzt`, `unbestätigt` oder `verworfen` (siehe Lebenszyklus). Neue Learnings mit Vorfall und Quelle starten mit `neu`. |
| `scope` | Wofür das Learning gilt, kurz, z. B. `BloomMD, coder`. Kommt aus dem Aufruf. |
| `source` | Woher es stammt (Ticket, PR, Lauf, Datum). Kommt aus dem Aufruf. |
| `verified` | Wer es bestätigt hat, als Liste aus `by` und `at` (wie überall im Wiki). Bei neuen Learnings leer oder nicht gesetzt. |
| `stale_after` | Datum (`YYYY-MM-DD`), ab dem das Learning erneut zu prüfen ist. Standard: Anlegetag plus 90 Tage; die Vorlage trägt das konkrete Datum ein. |
| `replaced_by` | Pfad des Nachfolgers, nur bei `ersetzt`. |

Beispiel:

```yaml
---
type: learning
title: "Bun-Version je Repo festhalten, das dev-team-Image braucht Bun 1.4 oder neuer"
status: neu
scope: "bloommd-cluster, md-agents, coder"
source: "bloommd-cluster, Commit 1da7950, 2026-10-26"
stale_after: 2027-01-24
tags: ["bereich/learnings", "coder"]
---
```

### Verträglichkeit mit dem Wiki-Lint

`bloommd-wiki lint` (`lintWikiBundle`) kennt für Wiki-Seiten die Status `draft`, `stable` und `deprecated` und
meldet jeden anderen Wert als `invalid-status`. Für Seiten mit `type: learning` gelten stattdessen die
Learning-Status; alle anderen Seiten verhalten sich unverändert, nur dass dort `active` als Alias für `stable` gilt
(der Lint meldet nichts, die Seite hat den Lebenszyklus `stable`; auf `type: learning` bleibt `active` ein
`invalid-status`). Die Status werden auf den Wiki-Lebenszyklus
abgebildet:

| Learning-Status | Wiki-Lebenszyklus |
|---|---|
| `neu` | `draft` |
| `bestätigt` | `stable` |
| `veraltet` | `deprecated` |
| `ersetzt` | `deprecated` |
| `unbestätigt` | `draft` |
| `verworfen` | `deprecated` |

- Auf einer Learning-Seite sind nur diese sechs Wörter gültig; `draft`, `stable` und `deprecated` meldet der Lint
  dort als `invalid-status`. Auf jeder anderen Seite meldet er `neu` & Co. als `invalid-status`.
- `stale_after` ist ein Datum. Ist es überschritten, meldet der Lint `expired-page`, auch bei Learnings.
- `verified` bleibt die Liste aus `by` und `at`; neue Einträge tragen zusätzlich `content_hash` (sha256 über den Text ohne Frontmatter). Ändert sich der Text danach, zeigt die Seite „Prüfung überholt“ (Stufe `outdated`, Befund `outdated-verification`), bis neu geprüft wird (`agent append`/`agent decide` bestätigen den dann gültigen Text).
- **Anzeige:** Der Lebenszyklus `deprecated` hat Vorrang. Eine ausgemusterte Seite (`veraltet`, `ersetzt`, `verworfen`) zeigt in der Wiki-Ansicht, in der Knotenliste und im statischen Export keinen Vertrauens-Badge (verified, generated, unattributed), nur „deprecated“. `verified` im Frontmatter und das abgeleitete `trustTier` in Daten, API und Suche bleiben unverändert; die Regel gilt nur für die Anzeige.

## Lebenszyklus

```text
neu → bestätigt → veraltet → ersetzt
```

1. **neu:** frisch angelegt; Vorfall und Quelle (Ticket, PR, Lauf) liegen vor.
   **unbestätigt:** abgeleitete Aussage ohne Beleg. `Beleg` nennt, was fehlt. Kein Ruhestand: Die Standardsuche
   liefert die Map weiter und nennt den Status im Treffer; der Lint meldet ihn als gültig (`draft`). Sobald ein
   Beleg vorliegt, wird sie `neu` (ein Beleg) oder `bestätigt`.
2. **bestätigt:** ein zweiter, unabhängiger Beleg oder die Bestätigung durch einen Menschen bzw. den Chief. In `verified` einen
   Eintrag (`by`, `at`) ergänzen und `status` ändern.
3. **veraltet:** `stale_after` ist überschritten und das Learning wurde nicht erneut geprüft, oder es gilt nicht
   mehr. Stimmt es weiterhin, bleibt es `bestätigt`: `stale_after` um 90 Tage verlängern und `verified`
   ergänzen.
4. **ersetzt:** ein Nachfolger deckt es ab. `replaced_by` zeigt auf den Nachfolger; das alte Learning bleibt als
   Verlauf erhalten und wird nicht gelöscht.
5. **verworfen:** ein Mensch (der Chief of Staff) hat gegen das Learning entschieden, mit Grund und Quelle. Es ist
   ausgemustert wie `veraltet` und `ersetzt`: Die Standardsuche blendet es aus, `includeStale` und ein
   `status`-Filter holen es zurück, es zählt nicht für die Duplikatprüfung, und der Lint bildet es auf
   `deprecated` ab. Es bleibt als Verlauf erhalten und wird nicht gelöscht.

### Bestätigen und Verwerfen (Kreislauf)

Kein Learning wird von allein `bestätigt`: Der Chief of Staff (CoS) entscheidet. Der Preflight (#171) liest nur
Bestätigtes. Er ist ein Produktbefehl: `bloommd-wiki agent gate start <ziel> --task <id> --area <bereich>` (MCP:
`bloommd_gate_start`) prüft das Recht des Agenten im Bereich, liefert das bestätigte, nicht abgelaufene Wissen des
Bereichs samt Unterbereichen (Pfad, Titel, Version, `review_by`) und schreibt einen Startvermerk ins Protokoll
(Voraussetzung für `gate finish`; seit #636 nur freigegebenes Wissen, siehe „Freigabestatus“). Nach der Arbeit ruft der Agent `bloommd-wiki agent gate finish <ziel> --task <id>`
(MCP: `bloommd_gate_finish`) auf: Es verlangt ein neues oder geändertes Learning (Wissens-Map mit `owner`, `review_by`
und `source`) oder ein begründetes `--nichts-neues "<Grund>"`, prüft das Recht und endet grün (Exitcode 0) oder rot
(Exitcode 1, Befunde als JSON); der Abschlussvermerk steht im Protokoll neben dem Startvermerk.
`bloommd-wiki agent search --status bestätigt` bleibt die freie Suche; ohne diesen Filter bleibt die Suche wie sie ist.

| von | nach `bestätigt` | nach `verworfen` |
|---|---|---|
| `neu` | ja | ja |
| `unbestätigt` | nein (eine Ableitung ohne Vorfall bleibt `unbestätigt`) | ja |
| `bestätigt` | nein (schon bestätigt) | ja (Korrektur) |
| `veraltet`, `ersetzt`, `verworfen` | nein | nein |

`bloommd-wiki agent decide` führt den Wechsel aus (`docs/LEARNINGS-ABLAGE.md`): Er setzt `status`, hängt
`verified` (`by`, `at`) an, setzt bei `bestätigt` `stale_after` auf heute plus 90 Tage und hängt einen Knoten
„Entscheidung“ mit Datum, Entscheid, Grund, Quelle und Name an. Grund und Quelle sind Pflicht. Der Eintrag steht im
Protokoll und lässt sich mit `agent undo` zurücknehmen.

Einmal in der Woche (Montag 07:00 UTC, `scripts/learnings-review.sh`, Einrichtung in `docs/LEARNINGS-ABLAGE.md`) fasst
`bloommd-wiki agent review` zusammen, was zu tun ist: die Learnings mit Status `neu` (älteste zuerst, mit Beleg-Link),
abgelaufene und bald ablaufende Learnings und Duplikat-Kandidaten. Das ist die Meldung an den CoS; sie soll höchstens
zehn Minuten Aufmerksamkeit je Woche kosten. Ohne Befund ist die Ausgabe genau `NO_REPLY`. Kommen in einer Woche mehr als
10 neue Learnings ohne Bestätigung hinzu, steht oben die Zeile „Qualitätsmeldung: n neue Learnings ohne Bestätigung“.

**Wer entscheidet was**

- **`neu`:** der Chief of Staff entscheidet `bestätigt` oder `verworfen` (`agent decide`, mit Grund und Quelle).
  `unbestätigt` (Ableitung ohne Vorfall) bleibt `unbestätigt`, bis ein Beleg vorliegt; es lässt sich nur verwerfen.
- **Abgelaufen (`stale_after` überschritten):** der architect prüft und entscheidet mit Beleg: bestätigen (neues
  `stale_after` und `verified` per `agent append`), ersetzen (`ersetzt` mit `replaced_by`) oder archivieren
  (`veraltet`). Nie ohne Beleg löschen.
- **Preflight:** Neue Learnings aus Tickets sind erst nach der Bestätigung für den Preflight sichtbar; er ruft
  `bloommd-wiki agent gate start <ziel> --task <id> --area <bereich>` (MCP: `bloommd_gate_start`) auf: nur
  `status: bestätigt` und nicht abgelaufen (`review_by`, sonst `stale_after`, liegt nicht vor heute), neueste
  Bestätigung (`verified.at`) zuerst, höchstens `--limit` Maps (Standard 5).

Statuswechsel sind Änderungen wie jede andere: `bloommd_update_map` bzw. Bearbeitung der Datei, mit Protokoll
und Undo.

### Freigabestatus (#636)

Nur freigegebenes Wissen gilt als verlässlich. Jede Wissens-Map trägt im Frontmatter `freigabe`:

| `freigabe` | Bedeutung |
|---|---|
| `entwurf` | noch nicht zur Prüfung gestellt |
| `zur-freigabe` | wartet auf einen Prüfer |
| `freigegeben` | von einem Prüfer freigegeben (`freigegeben_von`, `freigegeben_am`) |
| `abgelehnt` | von einem Prüfer abgelehnt |

- **Bestand ohne `freigabe`:** Eine Map mit `status: bestätigt` und gültigem `verified` (der Inhalts-Hash aus #532 passt zum
  Text) gilt als `freigegeben`, jede andere als `entwurf`. Es gibt keine Massenmigration. Eine Bestätigung ohne `content_hash`
  kann nicht zeigen, dass der Text der geprüfte ist, und zählt deshalb nicht. Die Funktion `effectiveKnowledgeRelease`
  (`packages/core/src/knowledge-release.ts`) ist die einzige Stelle, die das entscheidet.
- **Prüfer:** Freigeben und Ablehnen darf nur, wer unter `reviewers` im Kopf der `index.md` des Bereichs steht (Parser
  `parseWikiReviewers` aus #531). Für einen Unterbereich gilt die nächste Liste nach oben; die oberste Ebene zählt mit. Gibt es
  keine Liste, geben nur Menschen frei (Sitzung in der App), nie Agenten. Der Agent braucht außerdem das Recht `write` im Bereich.
- **Nie der Autor:** Wer die Map erzeugt oder ihren Text zuletzt geändert hat (Frontmatter `autor`, vom Dienst bei jeder
  inhaltlichen Änderung gesetzt), gibt sie nicht frei, auch wenn er auf der Liste steht. Der Befehl wird mit einem
  maschinenlesbaren `code` abgelehnt, die Map bleibt unverändert: `selbstfreigabe`, `kein_pruefer`, `nur_menschen`, `kein_recht`.
- **Textänderung hebt die Freigabe auf:** Ändert sich der Text einer freigegebenen Map (Hash wie in #532, ohne Frontmatter), steht
  sie wieder auf `zur-freigabe`, `freigegeben_von` und `freigegeben_am` entfallen. Eine Änderung nur im Frontmatter ändert
  nichts. Die Freigabe ist zusätzlich mit `freigegeben_hash` an den Text gebunden: Wird die Datei von Hand bearbeitet, gilt die
  Map sofort als `zur-freigabe`.
- **Gate:** `gate start` liefert nur Maps, die effektiv `freigegeben` und nicht abgelaufen sind. `gate finish` stellt die neuen
  oder geänderten Wissens-Maps des Agenten auf `zur-freigabe` (Antwortfeld `zur_freigabe`); ein Vorschlag bleibt beim Menschen,
  der ihn prüft.
- **Bedienen:** `bloommd-wiki agent freigabe liste|beantragen|freigeben|ablehnen <ziel> …` und die MCP-Werkzeuge
  `bloommd_release_list`, `bloommd_release_request`, `bloommd_release_grant`, `bloommd_release_decline` (Vault und Cloud). In der
  App zeigt `/freigabe` (Konto, „Wissen freigeben“) die Maps, die auf Freigabe warten, je Bereich; ein berechtigter Mensch gibt dort
  frei oder lehnt ab.

## Felder setzen, finden und prüfen (Wissens-MCP)

- **Schreiben:** `bloommd_create_map` und `bloommd_update_map` nehmen `status`, `stale_after`, `verified`
  (`{by, at}`), `scope` und `replaced_by`. Beim Anlegen überschreiben `status` und `stale_after` die Werte der
  Vorlage (`neu`, heute plus 90 Tage). `bloommd_update_map` ändert nur die mitgegebenen Felder und braucht dann
  keine `nodes`. `verified` hängt einen Eintrag an die Liste an und ersetzt sie nie. `replaced_by` ist nur
  zusammen mit `status: ersetzt` erlaubt. Ungültige Eingaben (Status außerhalb der sechs Wörter, kein echtes
  Datum, Text über mehrere Zeilen oder zu lang) lehnt der Server ab.
- **Finden:** `bloommd_search` durchsucht zusätzlich `tags`, `scope`, `source`, `status` und `title` im
  Frontmatter (Trefferart `frontmatter`, `nodeId` leer) und filtert mit `status` (exakt), `tag` (exakt, ohne
  Beachtung der Groß-/Kleinschreibung) und `scope` (Teilstring); mit Filter darf `query` leer sein. Jeder Treffer
  nennt `status`, `stale_after`, `expired` und `ageDays` (ab `created`, sonst ab dem letzten `verified.at`), soweit
  die Map sie hat.
- **Mehrwortsuche:** Eine Anfrage mit mehreren Wörtern trifft eine Karte, wenn jedes Wort irgendwo in ihr vorkommt
  (Titel, Knoten oder Frontmatter), in beliebiger Reihenfolge und ohne Beachtung der Groß-/Kleinschreibung (UND
  über die Karte, nicht über einen Knoten). Treffer-Knoten sind die Knoten, die mindestens ein Suchwort enthalten.
  Ein einzelnes Wort verhält sich wie bisher; `status`, `tag`, `scope` und `includeStale` gelten unverändert. Das
  gilt für `bloommd_search` und `bloommd-wiki agent search`/`wissen suchen` gleichermaßen.
- **Abgelaufenes:** Die Suche liefert Maps mit überschrittenem `stale_after` und Status `veraltet`, `ersetzt` oder `verworfen`
  nur mit `includeStale: true`; ein `status`-Filter hat Vorrang. `bloommd_stale` (nur lesend) listet Maps mit
  `stale_after` bis heute, mit `days` auch die der nächsten n Tage (ohne Treffer ist der Text genau `NO_REPLY`,
  `structuredContent` bleibt `{stale: []}`); `bloommd-wiki agent stale <ziel> [--days <n>]` gibt dasselbe als
  kurze Liste aus (leer: `NO_REPLY`), z. B. für eine tägliche Routine.

## Anlegen

1. **Suchen vor anlegen:** `bloommd_search` im Bereich `Learnings` nach Symptom und Stichworten. Gibt es das
   Learning, ergänzen (weiterer Beleg, erweitertes `Gilt für`, ggf. Status `bestätigt`), statt zu duplizieren.
2. Sonst `bloommd_create_map` mit der Vorlage:

   ```json
   {
     "area": "Learnings",
     "title": "Bun-Version je Repo festhalten, das dev-team-Image braucht Bun 1.4 oder neuer",
     "template": "learning",
     "scope": "BloomMD, coder",
     "source": "Ticket #109",
     "tags": ["coder"],
     "nodes": [
       { "parent": "symptom", "title": "…", "content": "…" },
       { "parent": "regel", "title": "…", "content": "…" }
     ]
   }
   ```

   `type`, `status: neu` und `stale_after` (heute plus 90 Tage) setzt die Vorlage; `scope` und `source` kommen
   aus dem Aufruf.

## Verbote

- **Keine Secrets:** keine Tokens, Passwörter, Schlüssel und keine Zugangsdaten, auch nicht „zur Illustration“.
  Bei Fehlermeldungen mit Zugangsdaten diese vorher entfernen.
- **Keine Personendaten:** keine Namen, E-Mail-Adressen oder Chat-IDs von Personen.
- **Keine Rohlogs:** nur ein kurzer Auszug (die aussagekräftigen Zeilen) und der Link auf Ticket, PR oder
  CI-Lauf.

## Minimales Schema (W0)

Das Format oben reicht für die Pflichtangaben eines Learnings; es gibt **kein neues Feld und keine neue Entität**.
Die Angaben liegen auf bestehenden Feldern und Knoten:

- **Quelle/Beleg:** `source` und der Knoten „Beleg“ (Link auf Ticket, PR, Commit oder CI-Lauf). Fehlt der Beleg,
  nennt „Beleg“, was fehlt.
- **Verantwortlichkeit:** `scope` (Rolle, Komponente), `verified` (`by`, `at`) und bei einer Entscheidung
  (`agent decide`) der Knoten „Entscheidung“.
- **Gültigkeit:** `status` und `stale_after`; `replaced_by` nur bei `ersetzt`.
- **Review:** der Lebenszyklus `neu` → `bestätigt` oder `verworfen` durch den Chief of Staff (`agent decide`) und
  die Wochenübersicht (`agent review`), siehe „Bestätigen und Verwerfen“.
- **Schema-Version:** `okf: "0.2"` in der `index.md` des Bündels.

Erwartetes Verhalten je Status (Suche über `bloommd-wiki agent search`, Lint über `bloommd-wiki lint`):

| Status | Standardsuche | `--status bestätigt` | Lint |
|---|---|---|---|
| `bestätigt` | liefert den Treffer, Status im Treffer | liefert ihn | gültig (`stable`) |
| `neu` | liefert den Treffer, Status im Treffer | liefert ihn nicht | gültig (`draft`) |
| `unbestätigt` | liefert den Treffer, Status `unbestätigt` im Treffer (nicht als bestätigt) | liefert ihn nicht | gültig (`draft`) |
| `veraltet`, `ersetzt`, `verworfen` | liefert ihn nicht; mit `--include-stale` oder `--status <s>` erscheint er (bei `ersetzt` mit `replaced_by`) | liefert ihn nicht | gültig (`deprecated`) |
| Seite ohne `type: learning` (z. B. `stable`) | wie jede Wiki-Seite, keine Learning-Regeln | liefert sie nicht | unverändert |

Ist `stale_after` überschritten, meldet der Lint zusätzlich `expired-page` und die Standardsuche blendet die Map
aus (`--include-stale` holt sie zurück).

Das Beispielbündel [learnings-beispiel-w0/index.md](learnings-beispiel-w0/index.md) zeigt je einen Fall
(`gueltig`, `korrigiert`, `unbelegt`) und eine normale Wiki-Seite (`vergleich`). `agent search` liest einen Vault, in
dem die Learnings im Ordner `Learnings/` liegen; das Bündel dafür in einen Vault kopieren:

```bash
bloommd-wiki lint docs/learnings-beispiel-w0
V=$(mktemp -d) && mkdir -p "$V/Learnings" && cp docs/learnings-beispiel-w0/*.md "$V/Learnings/"
bloommd-wiki agent search Bun --vault "$V"                       # gueltig.md; korrigiert.md nicht
bloommd-wiki agent search "" --status bestätigt --vault "$V"     # nur gueltig.md
bloommd-wiki agent search Platzhalter --vault "$V"               # unbelegt.md mit Status unbestätigt
bloommd-wiki agent search Bun --include-stale --vault "$V"       # zusätzlich korrigiert.md (ersetzt)
bloommd-wiki agent read Learnings/korrigiert.md --vault "$V"     # frontmatter.replaced_by: gueltig.md
```

Die Trefferliste nennt auch `index.md` des Bündels, wenn der Suchtext darin vorkommt.

## Beispielbündel

> Die drei Beispiele hat der Brand-Chief am 28.10.2026 gegen die Belege im Repo `bloommd-cluster` (Forgejo)
> geprüft und bestätigt (`status: bestätigt`, `verified`).

[learnings-beispiel/index.md](learnings-beispiel/index.md) enthält drei Learnings aus den Vorfällen vom
26.10.2026 (kubectl/NetworkPolicy, GHCR-Platzhalter, Bun-Lockfile) als lint-fähiges Wiki-Bundle
(`bloommd-wiki lint docs/learnings-beispiel`).

Ein zweites Bündel für das minimale Schema (W0) steht in [learnings-beispiel-w0/index.md](learnings-beispiel-w0/index.md).
