# Wissenslebenszyklus über Learnings hinaus: Scope und Vorschlag (Ticket #265)

**Status: Scope-Dokument, keine Funktionszusage. Kein Produktivcode, kein Termin.**
Das Dokument bewertet, welche Lebenszyklus-Regeln des Learnings-Pilots auch für andere Wissensräume taugen
(offene Frage zu Thema 7 in [WISSENSPLATTFORM-ROADMAP.md](WISSENSPLATTFORM-ROADMAP.md)). Die Scope-Entscheidung in
Abschnitt 12 ist ein **Vorschlag** und wartet auf die Entscheidung des Owners. Planung: W3/Backlog,
[#415](https://github.com/moellenbeck-digital/BloomMD/issues/415) und der lokale Markdown-Kern haben weiter Vorrang.

Stand der Code- und Doc-Aussagen: **Commit `338a9d2`** (`main`, 29.11.2026). Jede Aussage zum Ist-Zustand nennt Datei
und Zeile; ändert sich der Code, gilt die Zeile dieses Commits. „Belegt“ heißt: gefunden und gelesen (der Code wurde
nicht ausgeführt). „Fehlt“ heißt: dort nicht gefunden, mit den Suchbegriffen im Text. Gesucht wurde, soweit nicht
anders genannt, in `packages/core/src` und `packages/wiki-cli/src` ohne Testdateien.

Die Grundlagen werden **verlinkt, nicht kopiert**: [LEARNINGS.md](LEARNINGS.md) (Format, Lebenszyklus),
[LEARNINGS-ABLAGE.md](LEARNINGS-ABLAGE.md) (Vault, Rechte, Einzelbefehle),
[learnings-beispiel/index.md](learnings-beispiel/index.md) und
[learnings-beispiel-w0/index.md](learnings-beispiel-w0/index.md) (Beispielbündel). Nachbardokumente:
[AGENTEN-WORKFLOW.md](AGENTEN-WORKFLOW.md) (#266, Ablaufprüfung als Agentenaktion),
[RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md) (#262), [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md) (#260).
Die Tickets [#109](https://github.com/moellenbeck-digital/BloomMD/issues/109),
[#114](https://github.com/moellenbeck-digital/BloomMD/issues/114) und
[#116](https://github.com/moellenbeck-digital/BloomMD/issues/116) bleiben unverändert.

**Grundsatz.** Eine Regel gilt für einen anderen Wissensraum nur, wenn sie ohne die Annahmen des Pilots auskommt
(Rollen-Tags, 90-Tage-Takt, Chief of Staff, ein Bereich `Learnings`) **und** jede automatische Änderung einen
Review-Pfad hat: Vorschlag, Freigabe durch einen Menschen, Protokoll, Rücknahme. Was keinen hat, ist ausgeschlossen
(Abschnitt 11).

## Inhalt

1. [Wissensräume im Vergleich](#1-wissensräume-im-vergleich)
2. [Erkennen von neuen und veralteten Inhalten](#2-erkennen-von-neuen-und-veralteten-inhalten)
3. [Review- und Ablaufdatum](#3-review--und-ablaufdatum)
4. [Verantwortliche](#4-verantwortliche)
5. [Dubletten](#5-dubletten)
6. [Widersprüche](#6-widersprüche)
7. [Zusammenführung](#7-zusammenführung)
8. [Archivierung](#8-archivierung)
9. [Wiederherstellung](#9-wiederherstellung)
10. [Aufbewahrungsgrund](#10-aufbewahrungsgrund)
11. [Automatische Änderungen](#11-automatische-änderungen)
12. [Scope-Entscheidung (Vorschlag)](#12-scope-entscheidung-vorschlag)
13. [Folgearbeit](#13-folgearbeit)
14. [English summary](#14-english-summary)

## 1. Wissensräume im Vergleich

Ein „Wissensraum“ ist hier ein Bereich (Ordner) mit Maps eines Typs und einem Zweck. Verglichen werden der Pilot und
zwei Räume, die es heute schon gibt.

| Raum | Typ und Vorlage | Lebenszyklus-Felder heute | Beleg |
| --- | --- | --- | --- |
| **Learnings** (Pilot) | `type: learning`, Vorlage `learning`, Bereich `Learnings` | `status`, `stale_after` (Standard heute plus 90 Tage), `verified`, `scope`, `source`, `replaced_by` | `packages/core/src/knowledge-templates.ts:172`, `:25`; `LEARNINGS.md:45-53` |
| **Meeting-Map** | Vorlage `meeting`, Bereich `Arbeit` | keine: die Vorlage setzt weder `type` noch `status` noch `stale_after` | `packages/core/src/knowledge-templates.ts:37-56` (kein `frontmatter`-Eintrag; nur `learning` hat einen, `:172`) |
| **Projektnotiz** | Vorlage `project`, Bereich `Projekte` | keine, wie bei der Meeting-Map | `packages/core/src/knowledge-templates.ts:114-132` |

Die Lebenszyklus-Felder selbst sind **nicht an Learnings gebunden**: `bloommd_create_map` und `bloommd_update_map`
nehmen `status`, `stale_after`, `verified`, `scope` und `replaced_by` für jede Map an, ohne den Typ zu prüfen
(`packages/core/src/knowledge.ts:573-582`, `:606-632`). Die Auswertung (`knowledgeLifecycle`,
`isKnowledgeRetired`, `bloommd_stale`, Suchfilter) liest das Frontmatter jeder Map
(`packages/core/src/knowledge.ts:809-824`, `packages/wiki-cli/src/knowledge-service.ts:489-511`). Die Ausnahme ist der
Wiki-Lint: Er kennt für Seiten ohne `type: learning` nur `draft`, `stable` und `deprecated` und meldet `neu`,
`veraltet` & Co. dort als `invalid-status` (`packages/core/src/wiki.ts:27-28`, `:513-519`; `LEARNINGS.md:71-73`,
`:85-86`). Das ist die wichtigste Grenze der Übertragbarkeit und kommt in den Abschnitten 2, 8 und 12 wieder vor.

Beispiele aus anderen Räumen sind in diesem Dokument **konstruiert** und als solche gekennzeichnet; sie liegen
nirgends im Repository.

## 2. Erkennen von neuen und veralteten Inhalten

**Bewertung: übertragbar** für „veraltet“ (Ablauf von `stale_after`), **nur Learnings** für „neu“ (Status `neu`).

**Ist im Pilot (belegt)**

- *Neu:* Status `neu` markiert ein frisch angelegtes Learning; der Wochenlauf `agent review` listet alle mit Status
  `neu`, älteste zuerst (`packages/wiki-cli/src/agent-learnings.ts:763`; `LEARNINGS.md:97-100`, `:130-134`). Mehr als
  10 neue Learnings pro Woche lösen die Qualitätsmeldung aus (`agent-learnings.ts:41`, `:776`).
- *Veraltet:* `stale_after` vor heute gilt als abgelaufen (`packages/core/src/knowledge.ts:809-819`). Die
  Standardsuche blendet solche Maps und die Status `veraltet`, `ersetzt`, `verworfen` aus (`knowledge.ts:566`,
  `:822-824`); `bloommd_stale` listet sie (`packages/wiki-cli/src/knowledge-service.ts:489-511`); der Lint meldet
  `expired-page` (`packages/core/src/wiki.ts:292-296`, `:520-522`).
- *Verweise auf Veraltetes:* Der Workspace-Index warnt bei Links auf eine ausgemusterte oder abgelaufene Map
  (`stale-document`, mit Nachfolger) (`packages/core/src/workspace-index.ts:335-344`).
- Der Wochenlauf liest nur den Bereich `Learnings` (`agent-learnings.ts:35`, `:739-776`).

**Übertragbare Regel.** Ein Inhalt gilt als veraltet, wenn sein `stale_after` überschritten ist und niemand ihn
erneut geprüft hat; er verschwindet dann aus der Standardsuche, bleibt aber auffindbar (`includeStale`), und
Verweise darauf werden gemeldet. Die Erkennung schreibt nichts. Das gilt für jede Map mit `stale_after`.

**Ausnahmen.** (a) Inhalte ohne Haltbarkeit (Protokoll einer Besprechung: sie war so, auch wenn sie alt ist) bekommen
kein `stale_after` und werden nie „veraltet“. (b) „Neu“ ist ein Learning-Status: Auf anderen Seiten meldet der Lint
`neu` als `invalid-status` (`wiki.ts:513-519`); der Wochenlauf kennt andere Bereiche nicht. Neues in anderen Räumen
zu erkennen braucht ein eigenes Kennzeichen (z. B. `created`, `knowledge.ts:712`) und ist **offen**.

**Beispiel Learnings.** [learnings-beispiel-w0/unbelegt.md](learnings-beispiel-w0/unbelegt.md) hat `status:
unbestätigt` und `stale_after: 2027-02-28` (Zeilen 5 und 8): Es erscheint in der Standardsuche mit Statushinweis;
ab 01.03.2027 verschwindet es daraus, bis jemand es prüft ([LEARNINGS.md:221-230](LEARNINGS.md)).

**Beispiel anderer Raum (konstruiert).** Eine Projektnotiz „Betriebsablauf Release“ im Bereich `Projekte` trägt
`stale_after: 2027-03-31`. Am 01.04.2027 meldet `bloommd_stale` sie mit `daysOverdue: 1`; ein Link aus der
Meeting-Map „Release-Planung“ darauf erzeugt den Befund `stale-document`.

## 3. Review- und Ablaufdatum

**Bewertung: übertragbar** (Feld und Wirkung); die **Frist** je Raum ist **offen**.

**Ist im Pilot (belegt)**

- `stale_after` ist ein echtes Datum `YYYY-MM-DD` (`packages/core/src/knowledge.ts:606-617`, `:576`). Die Vorlage
  `learning` trägt „Anlegetag plus 90 Tage“ ein (`knowledge-templates.ts:25`, `:172`, `:196`).
- Verlängern: `agent append` setzt `stale_after` auf heute plus 90 Tage, wenn es früher liegt, und hängt `verified`
  an (`agent-learnings.ts:664-667`); `agent decide … bestätigt` setzt es ebenfalls (`agent-learnings.ts:706-707`).
  Der architect prüft Abgelaufenes und bestätigt, ersetzt oder archiviert mit Beleg (`LEARNINGS.md:140-142`).
- Wochenlauf: abgelaufene und bald ablaufende Learnings, Standard 14 Tage Vorlauf (`agent-learnings.ts:44`, `:764`).

**Übertragbare Regel.** Jede Map mit Haltbarkeit trägt ein `stale_after`; wer es verlängert, nennt einen Beleg, und
die Verlängerung ist im Protokoll sichtbar. Ohne Beleg gibt es keine Verlängerung (vgl.
[AGENTEN-WORKFLOW.md, Abschnitt 1.1](AGENTEN-WORKFLOW.md#11-die-eine-aktion)).

**Ausnahmen.** (a) 90 Tage sind ein Pilotwert für schnell alterndes Betriebswissen; eine Architekturentscheidung oder
ein Vertragsvermerk altert anders. (b) Ohne Haltbarkeit: kein Feld. (c) `append` verlängert **ohne** Beleg-Pflicht
und ohne Freigabe (`agent-learnings.ts:632-637`: `--inhalt` **oder** `--beleg` genügt; `:664-667`); das weicht vom Grundsatz
„kein Verlängern ohne Beleg“ ab und ist in Abschnitt 11 als nicht übertragbar markiert.

**Beispiel Learnings.** [gueltig.md](learnings-beispiel-w0/gueltig.md): `verified` am 28.10.2026 (Zeilen 6-8), `stale_after:
2027-02-28` (Zeile 11); nach einer Prüfung am 01.03.2027 mit Beleg würde `agent append` es um 90 Tage verlängern
(`LEARNINGS.md:140-142`); `agent decide` lehnt `bestätigt` → `bestätigt` ab (`agent-learnings.ts:678`).

**Beispiel anderer Raum (konstruiert).** Eine Meeting-Map „Wochenplanung 2026-W48“ bekommt **kein** `stale_after`
(Protokoll). Die Projektnotiz „Betriebsablauf Release“ bekommt `stale_after` 180 Tage nach dem Anlegen; die Frist
legt der Raum fest, nicht der Pilot.

**Fehlt (zum Stand des Dokuments; für Team-Bereiche umgesetzt, siehe unten).** Eine raumbezogene Standardfrist: Nur die Vorlage `learning` setzt `stale_after`
(Suche `staleAfterDays` in `packages/core/src`: `knowledge-templates.ts:21`, `:172`, `:196`).

**Umgesetzt (Ticket #595): `review_by`.** Das Prüfdatum heißt jetzt `review_by` (echtes Datum `YYYY-MM-DD`);
`stale_after` bleibt als **Alias**, es gibt keine Migration.

- *Wirksames Datum:* `review_by`, fehlt es, `stale_after`. Stehen beide da, gewinnt `review_by`; sind sie verschieden,
  meldet der Lint `knowledge-review-by-conflict` (Warnung). Vorlage `learning`, `agent append` und `agent decide` schreiben
  weiter `stale_after`; hat eine Map schon `review_by`, erneuern `append` und `decide` dort `review_by`, damit
  `stale_after` es nicht überdecken muss. Alle bestehenden Learnings bleiben gültig.
- *Setzen:* CLI `agent create --review-by`, `agent set <pfad> --review-by`, MCP `bloommd_create_map`/`bloommd_update_map`
  (`review_by`). Wer `review_by` setzt, entfernt `stale_after` aus der Map (kein Doppel).
- *Verlängern braucht Beleg:* Liegt das neue `review_by` **später** als das bisher wirksame Datum, verlangt der Schreibweg
  einen nicht leeren Beleg (MCP `source`, CLI `--beleg`); ohne ihn wird abgelehnt (Exit 2) und nichts geschrieben. Der
  Beleg steht im Änderungsprotokoll (`agent log`, `bloommd_changes`). Erstes Setzen und Vorziehen brauchen keinen.
- *Abfrage:* `agent stale` und `bloommd_stale` liefern das wirksame `review_by` („review_by überschritten“) und weiterhin
  `stale_after`, wie es in der Map steht.

**Umgesetzt (Ticket #596): Standardfrist je Vorlage im Team-Bereich.** Der Team-Bereich `Team/<team>/` (Abschnitt 4)
bringt vier feste Vorlagen mit je einer Standardfrist; die Fristen gelten nur dort, die Learnings-Frist von 90 Tagen
außerhalb bleibt, wie sie ist.

| Vorlage (`template`) | `review_by` nach |
| --- | --- |
| `entscheidung` | 365 Tagen |
| `runbook` | 180 Tagen |
| `learning` | 90 Tagen |
| `protokoll` | 365 Tagen |

- *Überschreiben je Bereich:* im Frontmatter der Übersicht, z. B. `review_by_tage: {runbook: 120}`. Bekannt sind nur die
  vier Vorlagen-Kennungen; Werte sind ganze Tage von 1 bis 3650, alles andere gilt nicht (Standardfrist bleibt).
- *Neue Map aus einer Vorlage im Team-Bereich* (`bloommd_create_map` mit `template` und Bereich `Team/<team>` oder darunter):
  `owner` des Bereichs, `review_by` = Anlegetag plus Frist, `template: <Kennung>`; kein `stale_after` daneben (Ausnahme: die
  Anfrage setzt selbst nur `stale_after`). Ausdrücklich gesetzte `owner`, `review_by` oder `stale_after` gewinnen. Es ist
  dieselbe Vorlagen-Mechanik wie bei `learning` (`staleAfterDays`), keine zweite; ohne Übersicht im Bereich bleibt es
  beim bisherigen Verhalten.
- *Vorlagen in `Vorlagen/`* tragen `type: team-vorlage` (nicht `learning`, sie sind keine echten Learnings), `template`,
  `owner` und `review_by` mit der Standardfrist ihrer Vorlage.

### Freigabestatus (#636)

Seit W9-8 trägt jede Wissens-Map zusätzlich einen Freigabestatus (`freigabe`: `entwurf`, `zur-freigabe`, `freigegeben`,
`abgelehnt`; dazu `freigegeben_von` und `freigegeben_am`). Nur freigegebenes Wissen gilt als verlässlich: der Preflight `gate start`
liefert nichts anderes, `gate finish` stellt neue oder geänderte Wissens-Maps auf `zur-freigabe`. Die Freigabe ist an den Text gebunden
(Hash wie bei `verified`, #532): ändert sich der Text, fällt sie auf `zur-freigabe` zurück, eine Änderung nur im Frontmatter ändert nichts.
Bestand ohne `freigabe` gilt als freigegeben, wenn `status: bestätigt` und `verified` zum Text passen, sonst als Entwurf. Freigeben und
Ablehnen dürfen nur Prüfer (`reviewers` im Kopf der `index.md` des Bereichs, vererbt an Unterbereiche, Parser aus #531), nie der Autor der Map;
ohne Liste nur Menschen in der App. Details und Bedienung: [LEARNINGS.md](LEARNINGS.md), Abschnitt „Freigabestatus“.

## 4. Verantwortliche

**Bewertung: offen.**

**Ist im Pilot (belegt)**

- Verantwortung hängt an **Rollen**, nicht an Personen: `scope` (Brand, Rolle, Komponente), Rollen-Tag
  (`architect`, `coder`, `tester`, `chief`) und `verified` (`by`, `at`) (`LEARNINGS.md:19-22`, `:212-213`;
  `LEARNINGS-ABLAGE.md:299-301`).
- Zuständigkeit je Schritt: Chief of Staff entscheidet `neu`; der architect prüft Abgelaufenes
  (`LEARNINGS.md:136-144`).
- Eine Person je **Knoten** gibt es über `assignee`/`owner` an Aufgaben (`packages/core/src/knowledge.ts:41-43`).

**Übertragbare Regel.** Verantwortlich ist eine Rolle, die für den Raum festgelegt ist; die Entscheidung trägt ihren
Namen im Protokoll (`verified.by`, Knoten „Entscheidung“, `agent-learnings.ts:708-711`).

**Ausnahmen.** (a) Die Rollen `chief` und `architect` sind Rollen des dev-team; ein anderer Raum (Meeting-Map,
Projektnotiz) hat andere Verantwortliche, die der Pilot nicht kennt. (b) Im Vault ist `--name` nur ein Etikett: Es gibt
keine Sperre je Rolle (`LEARNINGS-ABLAGE.md:59-61`), und `agent decide` prüft nicht, ob wirklich ein Mensch
entscheidet (`agent-learnings.ts:687-713`, Suche `chief` in `decide`: kein Treffer). Der Review-Pfad hängt daran
(Abschnitt 11).

**Fehlte (zum Stand des Dokuments).** Ein Frontmatter-Feld für die Verantwortlichen **der Map**. `KnowledgeFrontmatter`
kannte `title`, `status`, `scope`, `source`, `stale_after`, `replaced_by`, `created`, `tags`, `verified`
(`knowledge.ts:705-715`); Suche nach `owner`/`verantwortlich` ergab nur den Knoten-`assignee` (`knowledge.ts:41-43`,
`:127-133`).

**Umgesetzt (Ticket #595): `owner` und Lint.**

- *Feld:* `owner` im Frontmatter der Map: nicht leerer, einzeiliger Text (Rolle, Agent oder Mensch), höchstens 120 Zeichen
  beim Schreiben; es wird nicht gegen eine Liste geprüft. Setzen mit CLI `agent create --owner`, `agent set <pfad> --owner`,
  MCP `bloommd_create_map`/`bloommd_update_map` (`owner`).
- *Wissens-Map:* eine Map mit `type: learning` oder mit mindestens einem Vertrauensfeld (`status`, `stale_after`,
  `review_by`, `owner`, `verified`). Nur für sie gelten die Regeln unten.
- *Lint (`bloommd lint` = `bloommd-wiki workspace lint`):* `knowledge-missing-owner`, `knowledge-invalid-owner`,
  `knowledge-missing-review-by`, `knowledge-invalid-review-by` und `knowledge-review-by-conflict` (Warnung). Der
  **Team-Bereich** ist ein Pfadpräfix relativ zum geprüften Ordner, per `--team-bereich <ordner>` (wiederholbar; Standard:
  keiner). Darin sind fehlende oder ungültige Felder ein `error` (Exit 1), außerhalb nur ein `info` (Hinweis, Exit 0, auch
  mit `--strict`). Ein Learning nur mit `stale_after` löst keinen `review_by`-Befund aus.
- *Abfrage „ohne Verantwortliche“:* `agent stale --ohne-owner` (JSON: `{"ohne_owner":[{"pfad","titel","bereich"}]}`; mit
  `agent stale <ordner> --ohne-owner` als Text) und MCP `bloommd_stale` mit `withoutOwner: true` (Feld `withoutOwner`).
- *Beispiele:* [test-wiki/wissen](../test-wiki/wissen): eine Map mit gültigen Feldern, eine ohne `owner`, eine mit
  ungültigem `review_by`; `bloommd-wiki workspace lint test-wiki --team-bereich wissen` meldet für die beiden letzten je
  einen Fehler. (Das Test-Bundle enthält absichtlich einen defekten Link in `konzepte/ohne-quelle.md`; Exit 0 zeigt
  `workspace lint test-wiki/wissen`.)

**Umgesetzt (Ticket #596): Team-Bereich `Team/<team>/`.** Jedes Team (z. B. `dev-team`, `ops`, `chief-of-staff`,
`marketing`, `menschen`) bekommt mit einem Befehl einen eigenen Bereich mit Übersicht und vier festen Vorlagen. Gilt im
Vault und in der Cloud.

- *Anlegen:* CLI `bloommd-wiki agent team init <ziel> <team> [--owner <name>]` (`<ziel>` ein Vault-Ordner oder
  `--cloud <url> [--workspace <id>]`) und MCP `bloommd_team_init` (`team`, optional `owner`, `target`). `<team>` besteht nur
  aus `a-z`, `0-9` und `-` (höchstens 64 Zeichen); sonst Exit 2 mit Meldung und nichts angelegt (kein `/`, kein `..`).
  Ohne `--owner` ist der Owner der Teamname.
- *Was entsteht:* `Team/<team>/Übersicht` (`type: team-bereich`, `owner`, `review_by`, Tabelle der Fristen, Links auf
  die Vorlagen) und `Team/<team>/Vorlagen/{Entscheidung,Runbook,Learning,Protokoll}` mit dem Gerüst der Vorlage (die
  Knoten tragen je einen kurzen Hinweis) und vorbelegtem `owner`. Im Vault sind das `Team/ops/Übersicht.md` und
  `Team/ops/Vorlagen/Runbook.md`; in der Cloud `Team › ops – Übersicht.md` und `Team › ops › Vorlagen – Runbook.md`
  (Schreibweise nach [RECHTE-UND-DELEGATION.md, Abschnitt 4.1](RECHTE-UND-DELEGATION.md); die Vorlagen liegen im
  Unterbereich `Team/ops/Vorlagen`, ein Recht für `Team/ops` deckt sie ab). In der Cloud nennen die Links die Maps
  mit ihrem Dateinamen.
- *Idempotent:* Vorhandene Maps werden nie überschrieben, auch nicht von Hand geänderte. Die Ausgabe nennt `angelegt`,
  `vorgeschlagen` und `uebersprungen`; ein zweiter Aufruf meldet alle fünf als übersprungen, Exit 0.
- *Rechte:* wie `bloommd_create_map`. Mit `propose` wird jede der fünf Maps ein Vorschlag (`vorgeschlagen`), mit `read`
  wird abgelehnt. Jede Map ist eine eigene Änderung im Protokoll (Werkzeug `bloommd_team_init`) und einzeln rücknehmbar.
- *Lint (`bloommd lint`):* Ein Ordner mit einer Übersicht `type: team-bereich` gilt **von selbst** als Team-Bereich:
  die Regeln von #595 (`owner`, `review_by`) sind dort Fehler, zusätzlich zu `--team-bereich`. Neue Regel
  `team-map-without-template` (Fehler, Exit 1): eine Map im Bereich ohne gültiges `template` (`entscheidung`, `runbook`,
  `learning`, `protokoll`); die Übersicht und `Vorlagen/` sind ausgenommen, Maps außerhalb von `Team/` bekommen keinen
  neuen Befund. Eine Übersicht an der Wurzel des Workspace macht diesen nicht zum Team-Bereich.
- *Vorlagen und Fristen:* Abschnitt 3. `agent ingest` nimmt die Team-Vorlagen nicht an (wie `learning`); sie entstehen mit
  `bloommd_create_map`. Eine Aufnahme in einen Team-Bereich legt keinen Bereichs-Hub an, die Übersicht übernimmt das.
- *Beispiel:* [test-wiki/Team/dev-team](../test-wiki/Team/dev-team) (mit `team init` erzeugt) plus je eine Map mit
  `template: runbook` und ohne `template`; `bloommd-wiki workspace lint test-wiki` meldet `team-map-without-template` nur für
  `Notiz ohne Vorlage.md`.

**Beispiel Learnings.** [kubectl-networkpolicy.md](learnings-beispiel/kubectl-networkpolicy.md): `scope: "bloommd-cluster,
chief"`, `tags: [… "chief"]`, `verified: Brand-Chief bloommd` (Zeilen 5-13): Die Rolle `chief` ist Besitzer.

**Beispiel anderer Raum (konstruiert).** Projektnotiz „Betriebsablauf Release“: Verantwortlich ist die Rolle
„Release-Verantwortung“. Der Pilot bietet dafür nur `scope` als freien Text; eine Abfrage „alle Maps ohne
Verantwortliche“ ist heute nicht möglich.

## 5. Dubletten

**Bewertung: nur Learnings.** Das Prinzip „vorschlagen statt löschen“ ist übertragbar, das Verfahren nicht.

**Ist im Pilot (belegt)**

- `agent create` legt kein Learning an, wenn Titel gleich (ohne Groß-/Kleinschreibung und Satzzeichen) oder sehr
  ähnlich ist: 70 % Wortüberlappung der Titel plus 30 % der Tags, Schwelle 0,7, **mindestens ein gemeinsamer
  Inhalts-Tag** (`agent-learnings.ts:39`, `:472-484`, `:487-500`, `:618`). Exitcode 3, kein `--force`
  (`LEARNINGS-ABLAGE.md:139-143`).
- Ausgemusterte Learnings zählen nicht (`agent-learnings.ts:49`, `:493`: „they may be re-learned“).
- Der Wochenlauf listet Duplikat-Kandidaten (Teil c) (`agent-learnings.ts:766-772`; `LEARNINGS-ABLAGE.md:154-158`).
- Außerhalb von Learnings prüft nur der Ingest den Titel: Eine Map mit gleichem Titel im selben Bereich wird nicht
  angelegt (`IngestDuplicateError`, `packages/wiki-cli/src/knowledge-service.ts:598`, `:631-637`), ebenso eine schon
  abgelegte Quelle in derselben Map (`packages/wiki-cli/src/ingest-in-map.ts:47-50`).

**Übertragbare Regel.** Dubletten werden gemeldet und von einem Menschen oder auf Vorschlag zusammengeführt; nie
automatisch gelöscht.

**Ausnahmen.** (a) Die Ähnlichkeit stützt sich auf Rollen-Tags; Räume ohne gemeinsame Tag-Konvention bekommen nie einen
Treffer (`learningSimilarity` gibt 0 ohne gemeinsamen Tag, `agent-learnings.ts:481-482`). (b) Gleiche Titel sind bei
wiederkehrenden Besprechungen **keine** Dubletten: Der Ingest-Titelvergleich würde „Weekly“ im selben Bereich ein
zweites Mal ablehnen. (c) `bloommd_create_map` prüft den Titel nicht: Bei gleichem Titel wählt es einen weiteren freien Pfad
(`freePath`, `knowledge-service.ts:566-568`, `:583-586`); der Titelvergleich des Ingest greift dort nicht.

**Beispiel Learnings.** Ein zweiter `agent create` mit dem Titel von
[bun-lockfile-version.md](learnings-beispiel/bun-lockfile-version.md), nur mit anderen Satzzeichen oder Großschreibung,
ist titelgleich (Ähnlichkeit 1) und endet mit Exitcode 3; der Aufrufer nimmt `agent append`. Die ersetzte Fassung
[korrigiert.md](learnings-beispiel-w0/korrigiert.md) (`status: ersetzt`) zählt bei dieser Prüfung nicht mit.

**Beispiel anderer Raum (konstruiert).** Zwei Projektnotizen „Betriebsablauf Release“ und „Release-Ablauf Betrieb“ ohne
gemeinsamen Tag: Der Pilot-Vergleich meldet nichts. Ob eine Titelähnlichkeit hier reicht oder ein anderes Signal
(gleiche Quelle, gleiche Links) nötig ist, ist **offen**.

## 6. Widersprüche

**Bewertung: offen.**

**Ist im Pilot (belegt)**

- Widersprüche werden **von Menschen oder Agenten festgestellt** und im Status abgebildet: Das widerlegte Learning wird
  `ersetzt` mit `replaced_by` auf den Nachfolger, oder ein Mensch setzt `verworfen` mit Grund und Quelle
  (`LEARNINGS.md:106-111`; `agent-learnings.ts:678`, `:704-713`).
- Das Beispiel [korrigiert.md](learnings-beispiel-w0/korrigiert.md) zeigt es: `status: ersetzt`, `replaced_by:
  gueltig.md` (Zeilen 5-6); der Beleg nennt den Widerspruch.

**Fehlt.** Eine automatische Erkennung von Widersprüchen zwischen zwei Maps. Suche `widerspr|contradict|Widerspruch` in
`packages/core/src` und `packages/wiki-cli/src` (ohne Tests): kein Treffer. Die Roadmap nennt „Widersprüche“ unter
Thema 1 und 7 ([WISSENSPLATTFORM-ROADMAP.md:13](WISSENSPLATTFORM-ROADMAP.md), `:19`).

**Übertragbare Regel (nur das Festhalten).** Ein festgestellter Widerspruch wird nie durch Überschreiben aufgelöst,
sondern durch `ersetzt` mit `replaced_by` oder `verworfen` mit Grund und Quelle; das alte Wissen bleibt als Verlauf
erhalten (`LEARNINGS.md:106-107`).

**Ausnahmen.** In einer Meeting-Map ist ein späterer, anderslautender Beschluss kein Widerspruch zum Protokoll,
sondern ein neuer Beschluss; ersetzt wird der **Beschluss** (`decision: rejected`, `knowledge.ts:39`), nicht die Map.

**Beispiel Learnings.** [korrigiert.md](learnings-beispiel-w0/korrigiert.md) gegen [gueltig.md](learnings-beispiel-w0/gueltig.md).

**Beispiel anderer Raum (konstruiert).** Meeting-Map A beschließt „Release am Donnerstag“ (`decision: accepted`),
Meeting-Map B „Release am Freitag“. Der Beschluss in A wird `rejected`, in B bleibt `accepted`; eine Beziehung
(`relations`) verbindet beide. Eine Erkennung ohne Mensch gibt es nicht.

## 7. Zusammenführung

**Bewertung: übertragbar** für den manuellen Weg (Nachfolger plus `replaced_by`); ein **Zusammenführen-Werkzeug fehlt**.

**Ist im Pilot (belegt)**

- Bei einem Duplikat ergänzt der Aufrufer das bestehende Learning (`agent append`), statt ein neues anzulegen
  (`LEARNINGS.md:175-177`; `LEARNINGS-ABLAGE.md:142-143`).
- Das zusammengeführte Alte wird `ersetzt` mit `replaced_by`; `replaced_by` ist nur mit `ersetzt` erlaubt
  (`packages/core/src/knowledge.ts:627-629`). Das Alte bleibt erhalten (`LEARNINGS.md:106-107`).

**Fehlt.** Ein Befehl, der zwei Maps zusammenführt. Suche `zusammen|merge|Merge` in `agent-learnings.ts`: nur der
Kommentar bei `reviewData` (`:735`: „to merge (duplicates)“) ohne Funktion dahinter.

**Übertragbare Regel.** Zusammenführen heißt: Inhalt in den Nachfolger übernehmen, Nachfolger benennen, Alt auf
`ersetzt` setzen. Es entsteht nichts, was sich nicht über Protokoll und Undo zurücknehmen lässt (Abschnitt 9).

**Ausnahmen.** Besprechungsprotokolle werden nicht zusammengeführt (sie sind Zeitpunkte). Zusammenführen über
Rechtegrenzen hinweg (Quelle lesbar, Ziel nicht) ist ungeklärt und hängt an den Rechten
([RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md)).

**Beispiel Learnings.** [gueltig.md](learnings-beispiel-w0/gueltig.md) ist der Nachfolger von
[korrigiert.md](learnings-beispiel-w0/korrigiert.md).

**Beispiel anderer Raum (konstruiert).** Zwei Projektnotizen zum selben Betriebsablauf: Die ältere bekommt `status:
ersetzt` und `replaced_by: Projekte/Betriebsablauf Release.md`; `stale-document` meldet jeden Link auf die ältere mit
dem Nachfolger (`workspace-index.ts:343`).

## 8. Archivierung

**Bewertung: übertragbar** (Ausmustern per Status, nichts löschen); das **Status-Vokabular** für Seiten ohne
`type: learning` ist **offen**.

**Ist im Pilot (belegt)**

- Archivieren heißt: Status `veraltet`, `ersetzt` oder `verworfen`; die Map bleibt, wird nicht gelöscht
  (`LEARNINGS.md:103-111`; `LEARNINGS.md:142` „Nie ohne Beleg löschen“).
- Wirkung: Standardsuche blendet aus, `includeStale` und `status`-Filter holen zurück (`knowledge.ts:566`,
  `:822-824`); Lint bildet auf `deprecated` ab (`wiki.ts:30-42`); in Wiki-Ansicht und Export zeigt die Seite nur
  „deprecated“ (`LEARNINGS.md:89`).
- Das Verhalten je Status steht als Tabelle in `LEARNINGS.md:221-227`.

**Fehlt.** Ein Archivordner oder Verschieben. Suche `archiv|Archiv` in `packages/core/src` und `packages/wiki-cli/src`
(ohne Tests): kein Treffer; ausgemustert wird nur über den Status.

**Übertragbare Regel.** Ausmustern ändert nur das Frontmatter (`status`, ggf. `replaced_by`), nicht den Inhalt, und
nimmt die Map aus der Standardsuche.

**Ausnahmen.** Der Lint kennt die sechs Status nur für `type: learning` (`wiki.ts:28-42`, `:513-519`): `veraltet` auf
einer Meeting-Map wäre ein `invalid-status`. Entweder erkennt der Lint die Status typunabhängig, oder jeder Raum
bildet sie auf `draft`/`stable`/`deprecated` ab. Das ist **offen**.

**Beispiel Learnings.** [korrigiert.md](learnings-beispiel-w0/korrigiert.md): ausgemustert, findbar mit
`--include-stale` ([LEARNINGS.md:239-243](LEARNINGS.md)).

**Beispiel anderer Raum (konstruiert).** Die Projektnotiz „Altes Release-Verfahren“ wird nach Ende des Verfahrens
`veraltet`. Sie bleibt im Bereich, taucht in der Standardsuche nicht mehr auf, und Links darauf erzeugen
`stale-document`.

## 9. Wiederherstellung

**Bewertung: übertragbar** für Rücknahme einzelner Änderungen; **Reaktivieren** einer ausgemusterten Map ist **offen**.

**Ist im Pilot (belegt)**

- `agent undo <change-id>` stellt den Stand vor einer Änderung wieder her, auch eine freigegebene; ein angelegtes
  Learning verschwindet dabei (`LEARNINGS-ABLAGE.md:188-196`; `packages/wiki-cli/src/agent-cli.ts:40`, `:282-286`).
- Der Agent selbst darf nur eigene, direkt geschriebene Änderungen zurücknehmen, keine von Menschen freigegebenen
  (`packages/wiki-cli/src/knowledge-service.ts:862-873`).
- Undo wird verweigert, wenn die Map danach bearbeitet wurde (`packages/core/src/agent-ledger.ts:398-401`).
- Das Protokoll hält Vorschlag, Freigabe, Ablehnung und Rücknahme fest (`agent-ledger.ts:352`, `:379`, `:386`, `:424`).

**Fehlt.** Der Weg zurück aus „ausgemustert“. `agent decide` lehnt jeden Ausgangsstatus `veraltet`, `ersetzt`,
`verworfen` ab (`agent-learnings.ts:678`, `:699-701`). Ein Mensch könnte `status` per `bloommd_update_map` setzen
(`knowledge.ts:611-615`), aber ein Verfahren mit Beleg und Protokolleintrag „reaktiviert“ ist nicht beschrieben (Suche
`reaktiv|reactivat` in `packages/core/src` und `packages/wiki-cli/src`: kein Treffer).

**Übertragbare Regel.** Jede Änderung am Frontmatter einer Map ist über das Protokoll auffindbar und zurücknehmbar,
solange niemand die Map danach bearbeitet hat. Das Werkzeug ist typunabhängig (arbeitet auf Pfad und Bereich).

**Ausnahmen.** (a) Nach einer Folgebearbeitung bleibt nur die manuelle Korrektur. (b) Die **Dateiversionen** der App
(Wiederherstellen einer älteren Fassung einer Datei, Ticket 505, `Changelog.md:7-10`) sind ein anderer Mechanismus und
hier nicht bewertet.

**Beispiel Learnings.** Ein Chief verwirft ein Learning versehentlich (`agent decide … verworfen`); `agent undo` mit der
Änderungs-ID aus `agent log` stellt es wieder her, solange niemand es seither bearbeitet hat.

**Beispiel anderer Raum (konstruiert).** Ein Agent setzt auf Vorschlag die Projektnotiz „Altes Release-Verfahren“ auf
`veraltet`; der Mensch gibt frei, merkt am nächsten Tag den Fehler und nimmt die Änderung mit `agent undo` zurück.

## 10. Aufbewahrungsgrund

**Bewertung: offen.**

**Ist im Pilot (belegt)**

- Der Grund für eine Statusentscheidung steht im Knoten „Entscheidung“ (Datum, Entscheid, **Grund**, **Quelle**, wer),
  Grund und Quelle sind Pflicht (`agent-learnings.ts:692-693`, `:708-711`; `LEARNINGS-ABLAGE.md:149-152`).
- Warum ein Inhalt **da** ist, steht in `source` und im Knoten „Beleg“ (`LEARNINGS.md:34`, `:210-211`).
- „Nie ohne Beleg löschen“ (`LEARNINGS.md:142`); ausgemusterte Maps bleiben als Verlauf (`LEARNINGS.md:107`, `:111`).

**Fehlt.** Ein eigenes Feld oder ein Knoten „Aufbewahrungsgrund“, der sagt, **warum eine ausgemusterte oder alte Map
behalten wird** (Nachweis, Entscheidungsverlauf, rechtliche Pflicht). Suche `retention|Aufbewahrung|retain` in
`packages/core/src` und `packages/wiki-cli/src`: einziger Treffer `fileStore.ts:240`, eine unabhängige Aufbewahrung
von Dateiversionen. Rechtliche Fristen für Konto- und Nutzerdaten stehen im [Löschkonzept](LOESCHKONZEPT.md) (Entwurf,
#199) und gehören zu Roadmap-Thema 5, nicht zu diesem Dokument.

**Übertragbare Regel (nur das Festhalten).** Jede Statusänderung nennt Grund und Quelle; ein Mensch, der etwas
**behält** statt ausmustert, hält den Grund fest.

**Ausnahmen.** Gesetzliche Aufbewahrungs- und Löschpflichten (DSGVO) gehen jeder Wissensregel vor und sind nicht Teil
des Piloten.

**Beispiel Learnings.** Der Knoten „Entscheidung“ nach `agent decide … bestaetigt`: `- Grund: Zweiter Vorfall im Cluster
belegt die Regel`, `- Quelle: <Link>` (Beispielaufruf in `LEARNINGS-ABLAGE.md:129-131`).

**Beispiel anderer Raum (konstruiert).** Die Meeting-Map „Review Vertragsverlängerung“ wird nach Ablauf nicht gelöscht;
der Aufbewahrungsgrund „Nachweis für den Beschluss vom 15.12.2026“ steht heute nur als freier Text in einem Knoten.

## 11. Automatische Änderungen

Jede automatische oder agentische Änderung am Wissensbestand mit ihrem Review-Pfad. **Pfad** heißt: Vorschlag →
Freigabe durch einen Menschen → Protokoll → Rücknahme. Quelle der Rechte: im Vault gelten Rechte je Agent und Bereich
(`.bloommd/agents.json`, #597); ohne Einstellung gilt `kein`, kein Zugriff (E4 = V2, #705; `vault-agents.ts:11-13`).
`propose` gilt nur, wo es ausdrücklich gesetzt ist; `write` im Bereich `Learnings` setzt die Einrichtung je Agent
(`--area Learnings/…=write`, [LEARNINGS-ABLAGE.md](LEARNINGS-ABLAGE.md), Abschnitt „Rechte“). Stand vor #597/#705:
eine Rechtedatei für alle Agenten, ohne Einstellung `propose`.

| # | Änderung | Vorschlag | Freigabe durch Menschen | Protokoll | Rücknahme | Für andere Räume |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Agent legt ein Map an (`bloommd_create_map`, `agent create`) | nur bei `propose` | nur bei `propose` (`agent approve`) | ja (`agent log`) | `agent undo` | **zulässig nur mit `propose`** |
| 2 | Agent schreibt direkt (`write`, Bereich `Learnings`) | nein | **nein**, nachgelagert: Status `neu`, Entscheidung des Chief (`LEARNINGS.md:11-12`, `:136-139`) | ja | `agent undo` (eigene Änderungen) | **ausgeschlossen** außerhalb Learnings: Der Pilot nimmt das Risiko im Vault Learnings bewusst an |
| 3 | `agent append`: Ergänzung, `verified` anhängen, `stale_after` verlängern | nein | **nein** | ja | `agent undo` | **ausgeschlossen**: Verlängerung ohne Beleg und Freigabe (`agent-learnings.ts:632-637`, `:664-667`) |
| 4 | `agent decide`: Status `neu` → `bestätigt`/`verworfen`, `bestätigt` → `verworfen` | Entscheidung selbst | gemeint: Chief of Staff als Mensch; im Vault nur das Etikett `--name` (`LEARNINGS-ABLAGE.md:59-61`), kein Identitätscheck (`agent-learnings.ts:687-713`) | ja, Knoten „Entscheidung“ plus Log | `agent undo` | **zulässig nur**, wenn ein Mensch nachweislich entscheidet; sonst wie Nr. 2 |
| 5 | Ablaufprüfung durch einen Agenten: erneuern, ausmustern, ersetzen | ja (Vorschlag in [AGENTEN-WORKFLOW.md, Abschnitt 1.1](AGENTEN-WORKFLOW.md#11-die-eine-aktion)) | ja | ja | ja | **zulässig, nicht umgesetzt**: Der Ablauf steht nur als Vorschlag in #266 |
| 6 | Ablauf von `stale_after` blendet die Map aus der Standardsuche aus | nein (keine Schreibänderung) | nicht nötig | nicht nötig | `stale_after` verlängern, `includeStale` | **zulässig**: ändert keine Datei und ist sichtbar (`bloommd_stale`, `includeStale`) |
| 7 | Wochenlauf `agent review` und Skript `learnings-review.sh` | – | – | – | – | **zulässig**: liest nur (`LEARNINGS-ABLAGE.md:154-162`, `:228-232`) |
| 8 | Täglicher statischer Export | – | – | – | Export neu erzeugen | **zulässig**: abgeleitete Kopie, `.bloommd/` wird nie exportiert (`LEARNINGS-ABLAGE.md:200-209`) |
| 9 | Ingest legt Hub-Map an oder ergänzt sie (`keepHub`) | wie die Map | wie die Map | ja | wie die Map | **zulässig**: gleiche Rechte, gleicher Log und Undo (`knowledge-service.ts:651-652`) |

**Ausgeschlossen (ohne Review-Pfad, auch wenn technisch möglich oder denkbar).**

- **Automatisches Löschen** einer Map (zeitgesteuert oder nach Ablauf). Es gibt keinen Mechanismus im Code
  (Suche `delete|remove|unlink|rm` in `agent-learnings.ts`: nur das Aufräumen von Sperr- und Zählerdateien, `:415`, `:443`, `:451`; keine Map-Löschung), und es soll keinen geben: Ausmustern ist Statuswechsel.
- **Automatisches Statussetzen nach Ablauf** (`veraltet` ohne Entscheidung). Heute wirkt der Ablauf nur auf die
  Anzeige (Nr. 6); ein Statuswechsel braucht Vorschlag und Freigabe (Nr. 5).
- **Automatisches Verlängern von `stale_after`** ohne Beleg und Freigabe (Nr. 3 im heutigen Verhalten).
- **Automatisches Zusammenführen** oder Entfernen von Dubletten. Der Pilot meldet nur Kandidaten (Abschnitte 5 und 7).
- **Automatisches Auflösen von Widersprüchen** (Abschnitt 6).
- **Setzen von `verified` durch einen Agenten** als Bestätigung. Den Status `bestätigt` setzt der Chief of Staff
  (`LEARNINGS.md:115`), und die Ablaufprüfung des Agenten schreibt nie `verified`
  ([AGENTEN-WORKFLOW.md, Abschnitt 1.1](AGENTEN-WORKFLOW.md#11-die-eine-aktion)); Nr. 3 hängt heute dennoch einen
  `verified`-Eintrag an (Befund, siehe Abschnitt 13).
- **Änderungen am Verhalten der Agenten** (Regeln, Rollen, Hooks) über Wissen: bleiben Pull Request mit Review
  (`LEARNINGS.md:13-15`).
- **Rechteänderungen durch einen Agenten**: Freigabe geben nur Menschen (`LEARNINGS-ABLAGE.md:56-57`).

## 12. Scope-Entscheidung (Vorschlag)

Vorschlag an den Owner. Eine Entscheidung ist **nicht** getroffen, und es folgt kein Termin.

**Als Regel für andere Wissensräume vorschlagen (übertragbar)**

1. `review_by` (Alias `stale_after`) als optionales Feld je Raum mit Haltbarkeit; Wirkung: Ausblenden und Meldung, nie
   Schreiben (Abschnitte 2 und 3). Umgesetzt mit #595, ebenso `owner`.
2. Ausmustern per Status, nie Löschen; Nachfolger über `replaced_by`; Alt bleibt als Verlauf (Abschnitte 7 und 8).
3. Grund und Quelle bei jeder Statusänderung (Abschnitt 10, Teil „Festhalten“).
4. Protokoll und Undo für jede Änderung (Abschnitt 9); für andere Räume gilt **zuerst `propose`**, nicht `write`
   (Abschnitt 11).

**Nur im Learnings-Pilot belassen**

1. Status `neu`/`unbestätigt` und der Wochenlauf mit Chief of Staff.
2. Standardfrist 90 Tage und Tag-gestützte Dublettenprüfung mit Schwelle 0,7.
3. Schreibzähler je Ticket (3 Schreibvorgänge) und Rollen-Tags als Ordnungsprinzip.

**Offen (vor jeder Übertragung zu klären)**

1. ~~Verantwortliche je Map: Feld oder Konvention (Abschnitt 4).~~ Erledigt mit #595: Feld `owner`, Lint je Team-Bereich; mit #596 je Team ein Bereich `Team/<team>/` mit Vorlagen und Standardfristen.
2. Erkennung von „neu“ und von Widersprüchen außerhalb von Learnings (Abschnitte 2 und 6).
3. Status-Vokabular und Lint für Seiten ohne `type: learning` (Abschnitt 8).
4. Reaktivieren ausgemusterter Maps (Abschnitt 9).
5. Aufbewahrungsgrund als Feld oder Knoten (Abschnitt 10).
6. Dublettenkriterium für Räume ohne gemeinsame Tags (Abschnitt 5).
7. Ob der Pilot Nr. 3 (`append` verlängert ohne Beleg) ändert: Entscheidung über #114, nicht hier.

Die Aussage der Roadmap bleibt: Eine Ausbaustufe braucht eine konkrete Nutzerfrage, Abnahmekriterien, Kapazität und
ein eigenes Release-Ticket ([WISSENSPLATTFORM-ROADMAP.md:5](WISSENSPLATTFORM-ROADMAP.md)).

## 13. Folgearbeit

Dieses Dokument legt **keine neuen Tickets** an. Es verweist nur auf bestehende; für den Rest steht „kein
bestehendes Ticket gefunden“, dann entscheidet der Owner.

| Thema | Bestehendes Ticket oder Dokument |
| --- | --- |
| Vertrauensfelder und Wissens-MCP (Status, `stale_after`, `verified`, `replaced_by`) | [#110](https://github.com/moellenbeck-digital/BloomMD/issues/110) |
| Kuratierung (Veraltung, Duplikate, Aufmerksamkeit) im Pilot | [#114](https://github.com/moellenbeck-digital/BloomMD/issues/114) (unverändert) |
| Agentenaktion „Ablaufprüfung“ mit Freigabe und Rücknahme | [#266](https://github.com/moellenbeck-digital/BloomMD/issues/266), [AGENTEN-WORKFLOW.md](AGENTEN-WORKFLOW.md); Testübernahme laut diesem Dokument in [#347](https://github.com/moellenbeck-digital/BloomMD/issues/347) |
| Agent-Rechte, `propose` statt `write`, widerrufbare Rechte | [#111](https://github.com/moellenbeck-digital/BloomMD/issues/111), [#262](https://github.com/moellenbeck-digital/BloomMD/issues/262), [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md) |
| Suche mit Zeit- und Statusfilter | [#260](https://github.com/moellenbeck-digital/BloomMD/issues/260), [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md) |
| Aufbewahrungsfristen und Löschung (rechtlich) | [#199](https://github.com/moellenbeck-digital/BloomMD/issues/199), [LOESCHKONZEPT.md](LOESCHKONZEPT.md) |
| Verantwortliche je Map, Widerspruchserkennung, Zusammenführen, Reaktivieren, Aufbewahrungsgrund | kein bestehendes Ticket gefunden; Owner entscheidet |

**Befund außerhalb des Auftrags (nicht geändert).** `agent append` hängt `verified` an und verlängert `stale_after`,
ohne dass ein Beleg Pflicht ist (`agent-learnings.ts:632-637`, `:664-667`). [AGENTEN-WORKFLOW.md, Abschnitt 1.1](AGENTEN-WORKFLOW.md#11-die-eine-aktion) schließt für die Ablaufprüfung aus, dass
ein Agent `verified` schreibt, und `LEARNINGS.md:115` lässt nur den Chief of Staff bestätigen. Ob das Verhalten von
`append` gewollt ist, ist eine Frage an #114.

## 14. English summary

**Status: scope document, no commitment to build.** It assesses which lifecycle rules of the learnings pilot (#109,
#114, #116, unchanged) also fit other knowledge spaces, as asked under theme 7 of the
[platform roadmap](WISSENSPLATTFORM-ROADMAP.md). Code statements refer to commit `338a9d2` (`main`, 29 November 2026);
each cites file and line or is marked *missing* with the search terms.

| Aspect | Rating | Note |
| --- | --- | --- |
| Detect new and stale content | transferable (stale) / learnings only (new) | `stale_after` works on any map; status `neu` and the weekly run are learnings-only |
| Review and expiry date | transferable (field), period per team area (#596) | 90 days is a pilot value for learnings; since #596 a team area `Team/<team>/` has default periods per template (decision 365, runbook 180, learning 90, minutes 365 days), overridable with `review_by_tage` in its Übersicht. Since #595 the field is `review_by`; `stale_after` stays as an alias (no migration); extending `review_by` needs evidence that lands in the change log |
| Owners | transferable (field) | since #596 `agent team init <target> <team>` / MCP `bloommd_team_init` creates `Team/<team>/` with an Übersicht (`type: team-bereich`) and four template maps (owner preset; vault and cloud); such a folder counts as team area for the lint by itself and a map there without a valid `template` is the error `team-map-without-template`; since #595 the frontmatter field `owner`; `bloommd lint --team-bereich <folder>` makes a missing or invalid `owner`/`review_by` an error inside the team area and a hint elsewhere; `agent stale --ohne-owner` / MCP `withoutOwner` list maps without owner |
| Release state | transferable (field), since #636 | `freigabe` (`entwurf`, `zur-freigabe`, `freigegeben`, `abgelehnt`) with `freigegeben_von`/`freigegeben_am`; bound to the text hash like `verified` (#532), so a change of the text sets a released map back to `zur-freigabe`; only reviewers (`reviewers` in the area's `index.md`, inherited by sub-areas) release, never the author, and without a list only people in the app; `gate start` returns released maps only |
| Duplicates | learnings only | title plus shared-tag heuristic; principle "report, do not delete" transfers |
| Contradictions | open | no detection; handled by `ersetzt`/`verworfen` with reason |
| Consolidation | transferable (manual) | successor plus `replaced_by`; no merge tool |
| Archive | transferable (status), open (vocabulary) | the wiki lint only knows the six statuses for `type: learning` |
| Restore | transferable (undo), open (reactivation) | undo is type-independent; no reactivation procedure |
| Retention reason | open | reason and source are recorded per decision; no dedicated field |

Every automatic change needs the path *proposal → human approval → log → undo*. Excluded for other spaces: automatic
deletion, automatic status change after expiry, renewal without evidence and approval, automatic merging, automatic
contradiction resolution, agent-set `verified`, and rights changes by agents. The proposal in section 12 keeps expiry,
retire-by-status, reason and source, and log plus undo as transferable rules; it leaves the rest open for the owner.
