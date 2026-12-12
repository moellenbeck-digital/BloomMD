# Transparenz und Vertrauen: Scope und Vorschlag (Ticket #267)

**Status: Scope-Dokument, keine Funktions- und keine Release-Zusage. Kein Produktivcode, keine Oberfläche, kein
Audit-Schema, kein Termin.** Das Dokument bewertet die fünf Bereiche aus Thema 9 der Roadmap
([WISSENSPLATTFORM-ROADMAP.md](WISSENSPLATTFORM-ROADMAP.md), Zeile „Transparenz und Vertrauen“) gegen **ein**
Nutzungsszenario: den **internen Pilot ab 22.12.2026**, wie er in
[SICHERHEIT-UND-GOVERNANCE.md, Abschnitt 1](SICHERHEIT-UND-GOVERNANCE.md#1-szenario-interner-pilot-ab-22122026) (#263)
beschrieben ist. Das Szenario wird dort gepflegt und hier **nicht neu erfunden**. Die Scope-Entscheidung in Abschnitt 10
ist ein **Vorschlag** und wartet auf die Entscheidung des Owners. Planung: W3/Backlog,
[#415](https://github.com/moellenbeck-digital/BloomMD/issues/415) hat weiter Vorrang.

Leitfrage der Roadmap: *Welche Informationen brauchen Nutzer zuerst, um eine Antwort und eine Änderung zu prüfen, ohne dass
das Audit sensible Inhalte offenlegt?* Die Antwort dieses Dokuments steht in Abschnitt 2 (Reihenfolge der Informationen),
Abschnitt 8 (was im Audit inhaltsfrei bleibt) und Abschnitt 10 (Vorschlag).

Stand der Code- und Doc-Aussagen: **Commit `3f284c1`** (`main`, 12.12.2026). Jede Aussage zum Ist-Zustand nennt Datei und
Zeile; ändert sich der Code, gilt die Zeile dieses Commits. „Belegt“ heißt: gefunden und gelesen (der Code wurde nicht
ausgeführt, kein Testsystem wurde abgefragt). „Fehlt“ heißt: dort nicht gefunden, mit den Suchbegriffen im Text. Gesucht
wurde, soweit nicht anders genannt, in `apps/app/src`, `apps/app/db`, `packages/core/src`, `packages/wiki-cli/src` und
`packages/agent-runtime/src` ohne Testdateien, E2E-Dateien und `node_modules`. Zeilen in anderen Dokumenten (Rechte-,
Such- und Pilotdokumente) geben deren Wortlaut zum selben Commit wieder; Aussagen darin mit älterem Stand sind als solche
benannt.

Die Grundlagen werden **verlinkt, nicht kopiert**: [ARCHITECTURE.md](ARCHITECTURE.md) (inhaltsfreie Audit-Ereignisse,
Workspace-Agenten), [SICHERHEIT-UND-GOVERNANCE.md](SICHERHEIT-UND-GOVERNANCE.md) (#263, Abschnitt 8 Audit),
[RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md) (#262, Rechte, Grenze), [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md)
(#260, Zitate, Leck-Schwellen), [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md) (Embeddings),
[HOSTED-AGENT-EXECUTION.md](HOSTED-AGENT-EXECUTION.md) (gehostete Agenten, Entwurf), [PILOT-USAGE.md](PILOT-USAGE.md)
(deutsche Fassung [PILOT-NUTZEN.md](PILOT-NUTZEN.md)), [LEARNINGS.md](LEARNINGS.md) (Trust-Felder) und
[BETRIEB-UND-ADMINISTRATION.md](BETRIEB-UND-ADMINISTRATION.md) (#268). Aufbau und Belegstil folgen
[BETRIEB-UND-ADMINISTRATION.md](BETRIEB-UND-ADMINISTRATION.md). Thema 10 (#268) und #263 bleiben unverändert.

**Grundsatz.** Ein Nachweis wird nur dann „Muss für den Piloten“, wenn ein Nutzer ohne ihn eine Antwort oder Änderung nicht
prüfen kann, obwohl der Pilot genau das belegen soll (Zitate und Rechtegrenze, `PILOT-USAGE.md:7`). Was erst bei einem
anderen Szenario gebraucht wird, ist „später“ und nennt seinen **Auslöser**. Was für den Pilot keinen Nutzen hat oder dem
Schutzziel widerspricht, ist „nicht“ und sagt warum. „Muss für den Piloten“ ist ein **Vorschlag**; es heißt nicht, dass der
Nachweis schon umgesetzt ist.

## Inhalt

1. [Szenario und Prüffragen des Piloten](#1-szenario-und-prüffragen-des-piloten)
2. [Übersicht der Bewertungen](#2-übersicht-der-bewertungen)
3. [Verwendete und ausgeschlossene Quellen](#3-verwendete-und-ausgeschlossene-quellen)
4. [Berechtigungsgrund](#4-berechtigungsgrund)
5. [Begründung und Unsicherheit](#5-begründung-und-unsicherheit)
6. [Agent und Modell](#6-agent-und-modell)
7. [Externe Datenübertragung](#7-externe-datenübertragung)
8. [Was im Audit inhaltsfrei bleibt](#8-was-im-audit-inhaltsfrei-bleibt)
9. [Pilotbeispiel](#9-pilotbeispiel)
10. [Scope-Entscheidung (Vorschlag)](#10-scope-entscheidung-vorschlag)
11. [Folgearbeit](#11-folgearbeit)
12. [English summary](#12-english-summary)

## 1. Szenario und Prüffragen des Piloten

Wer, welche Daten, wo gespeichert und welche Datenwege: siehe
[SICHERHEIT-UND-GOVERNANCE.md, Abschnitt 1](SICHERHEIT-UND-GOVERNANCE.md#1-szenario-interner-pilot-ab-22122026). Für
Transparenz zählt davon nur, **was ein Pilotnutzer prüfen können muss**:

| Prüffrage des Nutzers | Wann sie im Pilot entsteht | Bereich in diesem Dokument |
| --- | --- | --- |
| „Woher stammt die Aussage, und stimmt die Stelle noch?“ | Ein Agent antwortet mit Treffern aus der Stichwortsuche (`PILOT-USAGE.md:25-46`) | 3 |
| „Warum durfte der Agent das lesen oder vorschlagen?“ | Ein Treffer fehlt oder erscheint unerwartet; ein Vorschlag liegt zur Freigabe vor | 4 |
| „Warum schlägt er diese Änderung vor, und wie sicher ist sie?“ | Der Workspace-Owner prüft einen Vorschlag oder ein Learning (`LEARNINGS.md:48-51`) | 5 |
| „Welcher Agent war das?“ | Mehrere Agenten und eine Dienstidentität arbeiten im selben Workspace (`SUCHE-UND-RAG-PILOT.md:394-403`) | 6 |
| „Ging mein Inhalt an einen externen Dienst?“ | Frage der Pilotteilnehmer vor dem Start; E11 lautet „nein, außer“ (`PILOT-USAGE.md:7`) | 7 |

Der Pilot hat nur erfundene Testquellen (`PILOT-USAGE.md:7`), eine rein lexikalische Suche (E11, #689), Agenten mit
höchstens `read` und `propose` (`SUCHE-UND-RAG-PILOT.md:401-402`) und keine gehosteten Agenten
([#90](https://github.com/moellenbeck-digital/BloomMD/issues/90), `HOSTED-AGENT-EXECUTION.md:9`). Jede Bewertung unten
folgt aus diesen Grenzen; fällt eine davon, ändern sich die Bewertungen (Auslöser je Bereich).

## 2. Übersicht der Bewertungen

| # | Bereich | Vorschlag | Kurz |
| --- | --- | --- | --- |
| 3 | Verwendete und ausgeschlossene Quellen | **Muss für den Piloten** (Zitat mit Version und `stale`-Kennzeichnung, vorhanden, beibehalten) · Hinweis auf ausgelassene veraltete Karten: **später** · Hinweis auf wegen Recht ausgelassene Karten: **nicht** | Zitat vorhanden; was weggelassen wurde, sagt keine Stelle; bei Rechtefilter ist Schweigen die Vorgabe |
| 4 | Berechtigungsgrund | **Muss für den Piloten** (Rechte je Token sichtbar, Lese-Audit der Cloud wie in #263) · Rechtestand je Aktion: **später** | Das Recht wird je Anfrage gelesen, aber nicht je Aktion festgehalten |
| 5 | Begründung und Unsicherheit | Begründung (`reason`, `source`): **Muss für den Piloten** (vorhanden) · Unsicherheit als Feld: **später** · Konfidenzwert: **nicht** | `reason` ist eine Selbstauskunft des Agenten; Unsicherheit tragen nur `status`, `verified`, `stale_after` |
| 6 | Agent und Modell | Agent: **Muss für den Piloten** (vorhanden) · Modell: **später** | Kein Feld für das Modell in Audit, Änderungsprotokoll oder Agentenanmeldung |
| 7 | Externe Datenübertragung | **Muss für den Piloten** (eine festgeschriebene Aussage und eine Konfigurationsprüfung) · Anzeige und Audit des Schalters: **später** | BloomMD ruft selbst kein Modell auf; Embeddings sind aus; die Agentenlaufzeit liegt außerhalb |

**Reihenfolge der Informationen (Antwort auf die Leitfrage, Vorschlag).** Nutzer brauchen zuerst, in dieser Reihenfolge:

1. **Die Quelle zur Aussage** (Pfad, Abschnitt, Version, wörtlicher Auszug, Kennzeichnung „veraltet“): ohne sie ist nichts
   prüfbar. Vorhanden (Abschnitt 3).
2. **Wer geändert hat und warum**, bei einer Änderung zusätzlich **wie sie zurückgenommen wird** (Agent, `reason`, `source`,
   Freigabe, Rücknahme). Vorhanden (Abschnitte 5, 6).
3. **Ob Inhalt den Cluster verlassen hat.** Im Pilot eine feste Aussage, kein Messwert (Abschnitt 7).
4. **Welches Recht gegolten hat.** Wichtig bei einem Fund, weniger im Alltag (Abschnitt 4).
5. **Welches Modell.** Im Pilot ohne Prüfwert, weil es nur eine Selbstauskunft wäre (Abschnitt 6).

Das Audit dient dem Owner und dem Workspace-Owner bei einem Fund. Es enthält zu keinem der fünf Punkte Inhalt
(Abschnitt 8); die prüfbaren Inhalte liegen im Dokument selbst und im Änderungsprotokoll.

## 3. Verwendete und ausgeschlossene Quellen

**Begründung aus dem Szenario.** Der Pilot misst, ob die Stichwortsuche echte Belege mit Zitat findet und die Rechte
einhält (`PILOT-USAGE.md:7`). Ein Zitat, das der Nutzer nicht prüfen kann, wäre wertlos; ein Hinweis, der verrät, dass eine
gesperrte Karte existiert, wäre ein Leck und stoppt den Pilot (T1, `SUCHE-UND-RAG-PILOT.md:362`).

### 3.1 Ist-Stand

**Verwendete Quellen (Zitat) — belegt.**

- Jeder Knoten- und Frontmatter-Treffer von `KnowledgeService.search` (`bloommd_search`, MCP und Agenten-CLI) und jeder
  Treffer der Dateisuche trägt `citation`: Pfad, Abschnitt (Überschrift und `nodeId`), Version (dieselbe wie
  `bloommd_get_map`) und wörtlicher Auszug, bei der Dateisuche zusätzlich die Zeile (`packages/core/src/citation.ts:28-49`;
  Regeln `SUCHE-UND-RAG-PILOT.md:239-298`; Nutzersicht `PILOT-USAGE.md:40-46`).
- Der Auszug ist ein Stück der Trefferzeile mit höchstens 60 Zeichen Kontext davor und danach, ohne Auslassungspunkte
  (`packages/core/src/citation.ts:58-68`; `SUCHE-UND-RAG-PILOT.md:270-272`).
- Das Zitat entsteht nur aus einem Dokument, für das `ReadBoundary.canRead(path)` gilt; diese Prüfung läuft beim Bauen noch
  einmal (`packages/core/src/citation.ts:7-10`).
- Eine Karte aus Z2 (abgelaufen oder `veraltet`/`ersetzt`/`verworfen`) trägt am Zitat das Feld `stale` mit Status und
  Prüfdatum, **nur** wenn sie gefunden wird (`packages/core/src/citation.ts:43-48`; `SUCHE-UND-RAG-PILOT.md:297`).
- Die Agenten-CLI liefert das Zitat seit #837; ältere Läufe haben nur den Kurztext geprüft (`SEMANTISCHE-SUCHE.md:767`).
  Der Pilot braucht CLI 0.4.6 oder neuer (`PILOT-USAGE.md:38`, [#836](https://github.com/moellenbeck-digital/BloomMD/issues/836)).
- Die Trefferfelder zu Vertrauen sind `status`, `stale_after`, `review_by`, `owner`, `expired`, `replaced_by` und `ageDays`;
  `verified` gehört **nicht** dazu (`packages/wiki-cli/src/knowledge-service.ts:434-443`). Wer eine Karte bestätigt hat,
  sieht der Nutzer erst in der Karte selbst (`LEARNINGS.md:51`, `:90`).

**Ausgeschlossene Quellen — belegt, aber ohne Anzeige.**

- Der Rechtefilter greift vor Lesen, Gültigkeitsfilter und `limit` (`packages/wiki-cli/src/knowledge-service.ts:777-780`).
  Eine nicht lesbare Karte hat weder Treffer noch Zitat, **ohne jeden Hinweis** (`SUCHE-UND-RAG-PILOT.md:287-289`;
  `RECHTE-UND-DELEGATION.md:175`). Die Nutzeranleitung sagt nur, dass ein fehlender Treffer am Recht liegen kann
  (`PILOT-USAGE.md:50`).
- Abgelaufene und `veraltet`/`ersetzt`/`verworfen` markierte Karten bleiben ohne `includeStale` weg
  (`packages/wiki-cli/src/knowledge-service.ts:789`, Filter `packages/core/src/workspace-search.ts:114`; Parameter
  `packages/wiki-cli/src/knowledge-mcp.ts:121`). Die Anleitung nennt den Weg (`includeStale: true`, `--include-stale`,
  `status`-Filter, `PILOT-USAGE.md:46`), die Antwort selbst sagt nicht, dass etwas ausgelassen wurde.
- **Fehlt:** eine Angabe in der Antwort, wie viele lesbare Karten wegen Gültigkeit ausgelassen wurden, und ein Vermerk,
  welche Karten die Antwort stützen. Gesucht: `excluded`, `ausgeschlossen`, `suppressed`, `hiddenCount`, `filteredCount`,
  `omitted`, `totalHits`, `withheld` in `packages/core/src/workspace-search.ts`, `citation.ts`, `hybrid-ranking.ts`,
  `packages/wiki-cli/src/knowledge-service.ts` und `knowledge-mcp.ts`: keine Treffer.
- **Fehlt:** Eine Antwort, die Quellen auswählt. BloomMD baut keine Antwort; die Antwortbildung ist „nicht umgesetzt“
  (`SUCHE-UND-RAG-PILOT.md:278`). Welche der gelieferten Treffer der Agent in seiner Antwort **verwendet**, weiß BloomMD
  nicht; es kennt nur, was es geliefert hat.
- **Fehlt (Cloud, Audit):** ein Eintrag zu Lesezugriffen und ihrer Ablehnung. Das ist der Befund aus #263 und wird hier nicht
  neu bewertet (`SICHERHEIT-UND-GOVERNANCE.md:290-331`, Abschnitt 8; `RECHTE-UND-DELEGATION.md:182`). Gesucht:
  `access.denied`, `read.denied`, `agent.read`, `event: "read`, `search.performed` in `apps/app/src`: keine Treffer.
- **Belegt (Vault):** `.bloommd/access-log.jsonl` mit Zeit, Agent, Bereich, Aktion, Entscheidung und Zähler `count`, ohne
  Titel, Dateinamen und Suchtext (`packages/wiki-cli/src/vault-agents.ts:67-77`, `:268-285`).
- **Semantische Suche (nach dem Pilot):** `rank` und `foundBy` je Treffer, das Zitat gilt je Chunk (`chunkNo`,
  `packages/core/src/citation.ts:39-42`); der Schalter ist je Workspace aus (`PILOT-USAGE.md:7`). Welches Modell die Frage
  eingebettet hat, steht im Treffer nicht (`modelId` bindet nur den Chunk-Hash, `packages/wiki-cli/src/knowledge-service.ts:456-459`,
  `packages/core/src/hybrid-ranking.ts:128`).

### 3.2 Bewertung

**Muss für den Piloten:** das vorhandene Zitat mit Version, Auszug und `stale`-Kennzeichnung bleibt Pflichtbestandteil jedes
Treffers; ein Treffer ohne Zitat ist ein Fund (#770, `SUCHE-UND-RAG-PILOT.md:239-246`).

**Später (Auslöser: Pilotnutzer verstehen leere Antworten nicht oder melden unerwartet fehlende Karten):** ein Hinweis
„n lesbare Karten wegen Gültigkeit ausgelassen, abrufbar mit `includeStale`“. Er ist leckfrei, wenn die Zahl **nach** dem
Rechtefilter gebildet wird (im Code folgt der Gültigkeitsfilter dem Rechtefilter, `knowledge-service.ts:780`, `:789`); jede
Zahl aus der Menge vor dem Rechtefilter wäre ein Leck (T1 zählt die Trefferzahl als Kanal, `SUCHE-UND-RAG-PILOT.md:362`).

**Nicht:** ein Hinweis auf Karten, die wegen fehlenden Rechts ausgelassen wurden, weder als Zahl noch als Name. Schweigen
ist hier die Vorgabe (`SUCHE-UND-RAG-PILOT.md:287-289`). Die ehrliche Auskunft an den Nutzer bleibt der allgemeine Satz aus
`PILOT-USAGE.md:50`.

### 3.3 Was im Audit inhaltsfrei bleibt

| Erlaubt | Nicht erlaubt |
| --- | --- |
| Akteur (Nutzer-ID, Agent), Bereichspfad, Aktion (`list`, `read`, `search`), Entscheidung (`allowed`/`denied`), Zeit, Zähler (Treffer, abgelehnte Pfade je Aufruf), Werkzeugname, Dokument-ID | Suchtext, Auszug, Zitattext, Titel und Dateiname (in der Cloud steckt der Titel im Dateinamen), Namen oder Zahl nicht lesbarer Karten **in einer Antwort**, Treffer-Liste im Wortlaut |

Eine Zahl abgelehnter Pfade darf im **Audit** stehen (dort liest nur der Owner oder Workspace-Owner), nie in einer
Antwort an den Anfragenden.

## 4. Berechtigungsgrund

**Begründung aus dem Szenario.** Bei einem Fund (ein Akteur bekommt etwas, was er nicht bekommen darf) soll der Workspace-Owner
nachvollziehen, welches Recht wirkte. Zusätzlich fragt ein Nutzer, warum ein Agent einen Vorschlag stellen durfte
(#34, [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md)).

### 4.1 Ist-Stand

- **Belegt (Regel).** Das Recht eines Agent-Tokens je Bereich (`read`, `propose`, `write`, sonst `kein`) wird bei **jeder**
  Anfrage aus der Datenbank gelesen (`apps/app/src/lib/agent-gate.ts:41-46`; Stufen `packages/core/src/agent-ledger.ts:115`,
  `:253-261`). Eine Delegation ist die Schnittmenge aus Rechten des Beauftragenden, des Agenten und des Auftrags
  (`RECHTE-UND-DELEGATION.md:84-90`). Ohne Zuordnung gilt `kein` (E4 = V2, #705; `RECHTE-UND-DELEGATION.md:260`).
- **Belegt (Nutzersicht).** Der Workspace-Owner sieht je Token Agent, Tokenname und Rechte (`apps/app/src/app/app/AgentTokenAccess.tsx:329-345`)
  und liest das Änderungsprotokoll über `GET …/agent-log`, nur als Workspace-Owner
  (`apps/app/src/app/api/workspaces/[workspaceId]/agent-log/route.ts:11-13`).
- **Belegt (Audit der Rechte).** Die Änderung der Rechte ist ein Ereignis `agent.token.rights_changed` mit Stufe und **Zahl**
  der Bereiche, ohne Bereichsnamen (`apps/app/src/lib/db.ts:5383`). Das Ereignis zu einem Vorschlag nennt Workspace und
  Vorschlags-ID (`apps/app/src/lib/db.ts:5828`). Eine Schreibaktion mit Agent-Token nennt Token-ID, Agentenname,
  Workspace und Aktion (`apps/app/src/lib/db.ts:3740-3748`).
- **Belegt (Vault).** Jeder Eintrag des Zugriffsprotokolls trägt Agent, Bereich, Aktion und Entscheidung
  (`packages/wiki-cli/src/vault-agents.ts:67-77`).
- **Belegt (Start eines Auftrags).** `agent gate start` schreibt Aufgabe, Zugriff und gelesene Maps als Vermerk, auch bei
  Ablehnung als `gate_denied` (`apps/app/src/lib/db.ts:5448-5467`, `apps/app/src/lib/agent-gate-start.ts:24-46`;
  `apps/app/db/019_agent_gate_start.sql`).
- **Fehlt:** Eine Angabe, welches Recht **zum Zeitpunkt der Aktion** galt. Die Änderungstabelle hat Token, Bereich und Ereignis
  (`apps/app/src/lib/db.ts:868-891`), aber keine Spalte für die Stufe; das Audit-Ereignis der Schreibaktion kennt keinen
  Bereich (`db.ts:3740-3748`). Wer nach einer Rechteänderung fragt „Durfte er das damals?“, muss die Ereignisse
  `agent.token.rights_changed` zeitlich abgleichen, und die nennen nur eine Zahl. Gesucht: `granted_by`, `allowed_by`,
  `rights_snapshot`, `right_used`, `permission_reason`, `access_used` in `apps/app/src`, `apps/app/db`, `packages/core/src`,
  `packages/wiki-cli/src`: keine Treffer.
- **Fehlt (Cloud, Lesen):** die Entscheidung bei Lesezugriff und Ablehnung (Befund #263, Abschnitt 8; nicht neu bewertet).
- **Fehlt:** die Schnittmenge der Delegation als Nachweis je Antwort. Eine Antwort-Delegation an Dritte gehört nicht zum
  Pilot (Empfänger = Anfragender, `SUCHE-UND-RAG-PILOT.md:279-281`).

### 4.2 Bewertung

**Muss für den Piloten:** (a) die vorhandene Sicht des Owners auf Rechte je Token und Bereich und (b) das inhaltsfreie
Lese- und Ablehnungs-Audit der Cloud, wie in #263 Abschnitt 8 als „erforderlich“ vorgeschlagen. Das ist kein neuer Vorschlag
dieses Dokuments; es ist die Voraussetzung, damit ein Nutzer den Berechtigungsgrund bei einem Fund prüfen kann.

**Später (Auslöser: Streit über eine Aktion nach einer Rechteänderung, oder Rechte für Menschen je Bereich):** der Rechtestand
(Stufe und Bereichspfad) als Teil des Ereignisses der Aktion. Es braucht dafür kein Schema in diesem Ticket; es ist eine
Entscheidung des Owners (Abschnitt 10, offene Frage 3).

**Nicht:** die Begründung „warum das Recht vergeben wurde“. Das ist eine Entscheidung des Workspace-Owners und steht, wenn
überhaupt, im Gespräch oder Ticket, nicht im Audit.

### 4.3 Was im Audit inhaltsfrei bleibt

| Erlaubt | Nicht erlaubt |
| --- | --- |
| Token-ID, Agentenname, Nutzer-ID des Beauftragenden, Workspace-ID, Bereichspfad, Stufe (`read`/`propose`/`write`/`kein`), Zahl der Bereiche, Ereignisart, Entscheidung, Zeit | Token-Wert oder -Hash, Dateiname und Titel, Markdown, Text der Aufgabe, E-Mail-Adresse des Beauftragenden |

Die E-Mail-Adresse zeigt die Owner-Oberfläche bereits an (`AgentTokenAccess.tsx:329`); im Audit steht sie nicht
(`ARCHITECTURE.md:188`).

## 5. Begründung und Unsicherheit

**Begründung aus dem Szenario.** Ein Workspace-Owner entscheidet über Vorschläge von Agenten
(`ARCHITECTURE.md:138-147`) und über Learnings (`LEARNINGS.md:100-106`). Er braucht dazu, was der Agent als Grund und
Quelle nennt, und ein Signal, wie belastbar die Änderung ist.

### 5.1 Ist-Stand

**Begründung — belegt.**

- Ein Agent kann je Änderung `tool` (80 Zeichen), `reason` (500), `source` (500) und `summary` (300) mitgeben; die Felder sind
  „nur informativ, sie entscheiden nie über Rechte“ (`apps/app/src/lib/agent-gate.ts:25-31`, Kürzung `:104-109`).
- Sie landen im Vorschlag und im Änderungsprotokoll (`apps/app/src/lib/agent-access.ts:5-47`;
  Tabelle `apps/app/src/lib/db.ts:868-891`, Spalten `summary`, `reason`, `source`, `tool`). Bei der Freigabe oder Ablehnung
  kommen Prüfer (`reviewer_name`, `reviewer_user_id`) und ein eigener Ablehnungsgrund hinzu
  (`apps/app/src/lib/db.ts:5791-5831`).
- Der Owner sieht Vorschlag samt `reason` in Anführungszeichen, `source` und `tool`
  (`apps/app/src/app/app/AgentTokenAccess.tsx:285-291`) und im Protokoll Agent, Ereignis, Prüfer und dieselben Angaben
  (`:367-371`, Formatierung `apps/app/src/app/app/agent-provenance.ts:11-17`).
- Im Vault tragen Verlauf und Vorschlag dieselben Felder (`packages/core/src/agent-ledger.ts:36-65`; Protokollzeile
  `:387-389`; Vorschlag `:418-434`).
- Ein Token-Vorschlag wird nur vom Workspace-Owner übernommen oder verworfen. Hat sich die Karte seit der Basisversion
  geändert, verweigert die Freigabe mit Konflikt, außer der Owner wählt bewusst `overwrite`; das Protokoll behält, was
  ersetzt wurde (`apps/app/src/lib/agent-review.ts:86-100`; die Lücke dabei benennt `HOSTED-AGENT-EXECUTION.md:71`, G7).
  Der Vorschlag eines Workspace-Agenten (OpenClaw) wird zusätzlich an Hash und Version der Quelle gebunden und bei Änderung
  `stale` (`ARCHITECTURE.md:141-147`).
- Workspace-Agenten (OpenClaw) liefern eine Zusammenfassung und einen Vorschlag mit einem Freitext `rationale`
  (`apps/app/src/lib/db.ts:778`); es gibt keine Zitate je Aussage und keine Quell-Hashes (`HOSTED-AGENT-EXECUTION.md:70`, G6).

**Unsicherheit — nur über Trust-Felder.**

- Eine Wissens-Map trägt `status` (`neu`, `bestätigt`, `veraltet`, `ersetzt`, `unbestätigt`, `verworfen`;
  `packages/core/src/knowledge.ts:654-657`), `stale_after` oder `review_by`, `owner` und `verified` (Liste aus `by`, `at`
  und `content_hash`, `LEARNINGS.md:48-51`, `:90`). `unbestätigt` ist die ausdrückliche Kennzeichnung „abgeleitet, ohne
  Beleg“ (`LEARNINGS.md:100`). Die Felder setzt der Agent mit `bloommd_create_map`/`bloommd_update_map` (#110;
  `packages/core/src/knowledge.ts:703-726`).
- **Fehlt:** ein Feld für die Sicherheit einer **einzelnen** Antwort oder Änderung. Gesucht: `confidence`, `konfidenz`,
  `uncertain`, `unsicher`, `certainty` in `packages/core/src/knowledge.ts`, `citation.ts`,
  `packages/wiki-cli/src/knowledge-service.ts`, `knowledge-mcp.ts`, `apps/app/src/lib/agent-*.ts` und `docs/LEARNINGS.md`:
  keine Treffer (einziger Treffer zu „conflict“ ist der Fall `review_by` und `stale_after` zugleich,
  `packages/core/src/knowledge.ts:1037`, `:1068`).
- **Befund (bekannt aus #263):** Das Änderungsprotokoll der Cloud speichert bei `written` und `approved` die Vorgängerfassung
  (`before_markdown`, `apps/app/src/lib/db.ts:868-891`); die letzten 300 Einträge behalten sie für die Rücknahme
  (`db.ts:5269`; Vault `packages/core/src/agent-ledger.ts:114`). Ein Löschjob für `bloom_agent_token_changes` wurde nicht
  gefunden (gesucht in `apps/app/scripts/maintenance.ts`); das Audit dagegen läuft nach 365 Tagen ab
  (`apps/app/scripts/maintenance.ts:15`, `:26`). Das Änderungsprotokoll ist deshalb **kein** Audit im Sinn von Abschnitt 8.

### 5.2 Bewertung

**Muss für den Piloten:** `reason`, `source`, `tool` und Prüfer bleiben im Vorschlag und im Änderungsprotokoll sichtbar
(vorhanden). Weil `reason` und `source` freiwillig sind und der Agent sie selbst setzt, schlägt dieses Dokument vor, dass der
Pilot **zählt**, wie viele Vorschläge sie leer lassen (Messgröße im Pilotbericht, keine neue Funktion). Die Zahl zeigt, ob die
Selbstauskunft im Alltag trägt.

**Später (Auslöser: Owner verwerfen oder bestätigen Vorschläge, weil „die Sicherheit unklar“ war; oder echte Inhalte):** ein
Pflichtfeld oder Standardwert für `reason`, und ein Hinweis in der Freigabe, wenn `source` fehlt. Unsicherheit trägt im Pilot
`status: unbestätigt`.

**Nicht:** ein Konfidenzwert („87 % sicher“). Er wäre eine unbelegte Selbstauskunft des Modells und würde Vertrauen
vortäuschen. `verified` und `stale_after` sind die belegbare Form.

### 5.3 Was im Audit inhaltsfrei bleibt

| Erlaubt | Nicht erlaubt |
| --- | --- |
| Ereignisart (`proposed`, `approved`, `rejected`, `undone`), Vorschlags-ID, Änderungs-ID, Prüfer-ID, Workspace-ID, Zeit, Statuswert des Trust-Feldes, Zähler (z. B. Vorschläge ohne `reason`) | Text von `reason`, `source`, `summary` und Ablehnungsgrund, Vorgängerfassung, Vorschlagstext, Dateiname und Titel |

Der Text von `reason` und `source` gehört in das **Änderungsprotokoll** (Zugriff nur Workspace-Owner), nicht in das Audit
(`bloom_audit_events`). Das entspricht dem heutigen Stand: Das Audit der Freigabe enthält nur `workspaceId`
(`apps/app/src/lib/db.ts:5828`), das Rücknahme-Ereignis `workspaceId` und `changeId` (`db.ts:5660`).

## 6. Agent und Modell

**Begründung aus dem Szenario.** Im Pilot arbeiten zwei Team-Agenten und eine Dienstidentität im selben Workspace
(`SICHERHEIT-UND-GOVERNANCE.md:49-63`, #263 Abschnitt 1.1). Nutzer müssen unterscheiden, **welcher** Agent geändert hat.

### 6.1 Ist-Stand

**Agent — belegt.**

- Ein Agent-Token trägt `agentName`, `tokenId` und `userId` (`apps/app/src/lib/agent-gate.ts:33-35`); Schreibaktionen
  werden mit diesen drei Angaben protokolliert (`apps/app/src/lib/agent-audit.ts:8-13`) und im Audit als
  `document.agent_write` mit `tokenId`, `agent`, `workspaceId` und `action` (`apps/app/src/lib/db.ts:3740-3748`).
- Das Änderungsprotokoll hat `agent_name`, `tool`, `origin` (`agent`, `approved`, `owner`) und `reviewer_name`
  (`apps/app/src/lib/db.ts:868-891`). Die Oberfläche zeigt Agentenname, Ereignis und Prüfer
  (`AgentTokenAccess.tsx:367-369`).
- Workspace-Agenten haben Anbieter (`openclaw`) und Anzeigenamen bis 80 Zeichen (`apps/app/src/lib/db.ts:662-679`); das Audit
  trägt dafür `actor_agent_id` (`db.ts:689`).
- Der Agentenname ist eine **vom Owner vergebene Bezeichnung**, kein geprüfter Nachweis, welche Software lief.

**Modell — fehlt.**

- BloomMD ruft kein Modell auf; „Modellkontext“ ist alles, was BloomMD einem Agenten übergibt
  (`packages/wiki-cli/src/modellkontext.ts:5-7`). Das Modell liegt in der Agentenlaufzeit des Nutzers
  (`HOSTED-AGENT-EXECUTION.md:19`).
- Weder das Audit, das Änderungsprotokoll noch die Agentenanmeldung haben ein Feld für das Modell. Gesucht: `model`, `modell`
  in `apps/app/src/lib/agent-*.ts`, `workspace-agent-auth.ts`, `packages/core/src/agent-*.ts`,
  `packages/wiki-cli/src/agent-cli.ts`, `packages/agent-runtime/src`: nur Kommentare
  (`packages/wiki-cli/src/agent-cli.ts:309`, `packages/agent-runtime/src/index.ts:345`, `:732`). In `apps/app/src/lib/db.ts`
  steht `model_id` nur für Embeddings (`db.ts:1085`).
- Der Agent kann das Modell nur **selbst angeben**; `tool`, `reason` und `source` sind schon heute Selbstauskünfte
  (`agent-gate.ts:25`). Eine Modellangabe wäre nicht prüfbar.

### 6.2 Bewertung

**Muss für den Piloten:** Agent (Name, Token-ID, Prüfer) in Vorschlag, Protokoll und Audit unterscheidbar; vorhanden.

**Später (Auslöser: gehostete Agenten, #90, oder Pilotfrage „war das Ergebnis des Wechsels auf ein anderes Modell
schlechter?“):** das Modell als **ausgewiesene Selbstauskunft** (Freitext mit Kennzeichnung „vom Agenten angegeben“) oder, bei
gehosteten Agenten, vom Betreiber gesetzt und damit prüfbar (`HOSTED-AGENT-EXECUTION.md:73`, G9: kein Modell-Gateway).

**Nicht:** ein Feld „Modell“, das wie ein Nachweis aussieht, solange es ein Agent frei setzt.

### 6.3 Was im Audit inhaltsfrei bleibt

| Erlaubt | Nicht erlaubt |
| --- | --- |
| Agent-ID oder -Name, Token-ID, Prüfer-ID, Herkunft (`agent`/`approved`/`owner`), Werkzeugname; später eine Modellbezeichnung als Selbstauskunft | Prompt, Systemanweisung, Modellantwort, Aufgabentext, Gedankengang des Modells |

Das Gesagte entspricht der Pilotregel, dass Modellkontext **nie** in Produktion aufgezeichnet wird: Die Aufzeichnung läuft nur
in der Testumgebung (`packages/wiki-cli/src/modellkontext.ts:9-23`) und nie für Cloud-Ziele.

## 7. Externe Datenübertragung

**Begründung aus dem Szenario.** Pilotteilnehmer fragen vor dem Start, ob ihr Inhalt an externe Modelle geht. Die Antwort muss
zu jedem Zeitpunkt stimmen und von jemandem prüfbar sein.

### 7.1 Ist-Stand

- **Belegt (Pilot).** Die Suche ist rein lexikalisch; Embeddings sind aus, der Schalter `semantic_search_enabled` je Workspace
  ist standardmäßig aus; das Modell (BGE-M3) liefe im eigenen Cluster, „no data leaves it“ (`PILOT-USAGE.md:7`;
  `SEMANTISCHE-SUCHE.md:100`, `:124-129`). Der Schalter wird per `embedding:switch` gesetzt (`SEMANTISCHE-SUCHE.md:235`).
- **Belegt (Code).** Der Embedding-Dienst ist nur aktiv, wenn `BLOOMMD_EMBEDDING_URL` gesetzt ist
  (`packages/core/src/embedding.ts:112-118`). **Jede** `http://`- oder `https://`-Adresse wird angenommen
  (`packages/core/src/embedding.ts:96-109`); der Code prüft nicht, ob sie im Cluster liegt. Ob ein Anbieter außerhalb des
  Clusters eingetragen ist, zeigt nur die Konfiguration, nicht die Oberfläche.
- **Belegt (Entscheidung).** API-Anbieter (A1 EU, A2 außerhalb der EU) sind nur als spätere, je Workspace zuschaltbare Option
  vorgesehen, mit Vertrag und **Anzeige „an externe Modelle übertragene Daten“** nach Thema 9 (`SEMANTISCHE-SUCHE.md:103-104`,
  `:129`). Für echte Inhalte geht im Pilot nichts an einen API-Anbieter (`SEMANTISCHE-SUCHE.md:118-120`).
- **Belegt (Protokoll).** Frage, Vektor und Karteninhalt werden in der semantischen Seite nicht protokolliert, und Embeddings erscheinen nicht in
  Protokollen, Metriken und Audit (`apps/app/src/lib/semantic-backend.ts:12`; Regel F8, `SEMANTISCHE-SUCHE.md:544`). Je Chunk steht die Modell-ID in der Datenbank
  (`apps/app/src/lib/db.ts:1085`).
- **Belegt (Agentenlaufzeit).** Ein gepaarter Agent erhält je Auftrag genau einen begrenzten Kontext (Dokument, Version,
  Workspace-Name, Aufgaben-ID, `ARCHITECTURE.md:138-140`). Alles, was ihm BloomMD übergibt, geht an das Modellkonto
  **des Nutzers** (`HOSTED-AGENT-EXECUTION.md:19`), also außerhalb von BloomMD (#263 Abschnitt 1.4, Weg W4;
  `RECHTE-UND-DELEGATION.md:50-56`).
- **Belegt (andere Dienste).** E-Mail, Fehlerberichte, Messung und Rückmeldungen sind im Datenfluss von #263 (W6)
  beschrieben; Fehlerberichte werden von Benutzer, Cookies, Köpfen und Konsolenspuren bereinigt
  (`apps/app/src/lib/telemetryPrivacy.ts:26-39`). Das sind keine Modelle und werden hier nicht neu bewertet.
- **Fehlt:** eine Anzeige für Nutzer, was an externe Modelle ging. Gesucht: `external_transfer`, `data_sent`, `egress`,
  `externe_modelle` in `apps/app/src`, `packages/core/src`, `packages/wiki-cli/src`, `packages/agent-runtime/src`: nur
  unrelated Treffer zur Link-Vorschau (`apps/app/src/lib/link-preview-rate-limit.ts:7`).
- **Fehlt:** ein Audit-Ereignis für das Ein- oder Ausschalten der semantischen Suche. Der Schalter ist ein Befehl
  (`apps/app/scripts/embedding-switch.ts`, `apps/app/src/lib/embedding-switch.ts`); beide enthalten kein `audit` und die
  Ereignisliste kennt keine Embedding-Art (`apps/app/src/lib/db.ts:3525-3570`).
- **Fehlt (gehostete Agenten):** Modell-Gateway, Ausgangssperre und Einwilligung je Workspace (`HOSTED-AGENT-EXECUTION.md:73`
  G9, `:75` G11). Alles in diesem Dokument ist Entwurf (`HOSTED-AGENT-EXECUTION.md:9`).

### 7.2 Bewertung

**Muss für den Piloten:**

1. **Eine feste Aussage**, die jeder Teilnehmer vor dem Start liest: BloomMD sendet im Pilot keinen Inhalt an ein externes
   Modell; die Agentenlaufzeit des Nutzers ist ausgenommen und liegt in seiner Verantwortung. Die Aussage steht schon
   (`PILOT-USAGE.md:7`, `RECHTE-UND-DELEGATION.md:50-56`); sie wäre in die Pilot-Kurzanleitung oder Einladung zu übernehmen.
2. **Eine Konfigurationsprüfung vor dem Start** (Betrieb, #268): `BLOOMMD_EMBEDDING_URL` leer oder Schalter je Pilot-Workspace
   aus (`embedding:report`, `SEMANTISCHE-SUCHE.md`). Ohne diese Prüfung ist die Aussage unter 1. nicht belegt.

**Später (Auslöser: semantische Suche im Pilot-Workspace eingeschaltet, #801; ein API-Anbieter wird zugeschaltet; gehostete
Agenten):** Anzeige je Workspace „an externe Modelle übertragene Daten“ (Anbieter, Modell-ID, Art der Daten: Fragen,
Karten-Chunks), und ein Audit-Ereignis für den Wechsel des Schalters.

**Nicht:** ein Protokoll jeder Anfrage an ein externes Modell mit Text oder Vektor. Das wäre selbst eine Kopie der Inhalte.

### 7.3 Was im Audit inhaltsfrei bleibt

| Erlaubt | Nicht erlaubt |
| --- | --- |
| Workspace-ID, Schalterwechsel (an/aus), Modell-ID und Dienstkennung des Anbieters, Zähler (Zahl der Chunks oder Anfragen je Zeitraum), Zeit | Fragetext, Karteninhalt und Chunk-Text, Vektoren, Prompt, Antwort des Modells, Zugangsdaten |

## 8. Was im Audit inhaltsfrei bleibt

Zwei Speicher werden getrennt behandelt:

| Speicher | Inhalt | Zugriff | Aufbewahrung |
| --- | --- | --- | --- |
| **Audit** (`bloom_audit_events`, im Vault `.bloommd/access-log.jsonl`) | Akteur, Ereignisart, Ziel-UUID, Ergebnis, Zeit, kleine Angaben in `details` | Owner, Workspace-Owner (`SICHERHEIT-UND-GOVERNANCE.md:290-331`) | Cloud 365 Tage (`apps/app/scripts/maintenance.ts:15`, `:26`) |
| **Änderungsprotokoll** (`bloom_agent_token_changes`, im Vault `agent-log.jsonl` und `history/`) | Dateiname, Zusammenfassung, `reason`, `source`, Vorgängerfassung für die Rücknahme | Nur Workspace-Owner (`agent-log/route.ts:11-13`) | Vorgängerfassung für die letzten 300 Änderungen, sonst kein Löschjob gefunden |

Die Regel gilt für das **Audit**: Es nennt, **dass** etwas geschah und **wer** es tat, nie **was** der Inhalt war. Das
Änderungsprotokoll enthält Inhalte, ist aber kein Audit; im Pilot sind die Inhalte erfunden (`PILOT-USAGE.md:7`). Bei echten
Inhalten ändert sich die Bewertung (Auslöser wie in #263 Abschnitt 5 und 8).

Das Audit ist heute inhaltsfrei: Es enthält nie Markdown, Dateinamen, E-Mail-Adressen, URLs, Token-Werte oder Request-Körper
(`ARCHITECTURE.md:188`). `details` ist ein Objekt aus Zeichenketten (`apps/app/src/lib/db.ts:3587-3594`), seine Inhalte sind
im Code festgelegt (Zeilen in den Abschnitten 4 bis 6).

| Bereich | Im Audit erlaubt | Im Audit nicht | Wo der Inhalt stattdessen liegt |
| --- | --- | --- | --- |
| 3 Quellen | Akteur, Bereichspfad, Aktion, Entscheidung, Zähler, Zeit | Suchtext, Auszug, Zitat, Titel, Namen nicht lesbarer Karten | Im Dokument; das Zitat ist ein Rückgabewert der Suche |
| 4 Berechtigungsgrund | Token-ID, Stufe, Bereichspfad, Zahl der Bereiche, Entscheidung | Token-Wert, Titel, Aufgabentext | Rechte in der Datenbank; Ansicht des Owners |
| 5 Begründung, Unsicherheit | Ereignisart, IDs, Statuswert, Zähler | Text von `reason`, `source`, `summary`, Vorgängerfassung | Änderungsprotokoll; Trust-Felder in der Karte |
| 6 Agent, Modell | Agent- und Token-ID, Prüfer, Herkunft, Werkzeugname | Prompt, Modellantwort, Aufgabentext | Agentenlaufzeit (außerhalb) |
| 7 Externe Übertragung | Workspace-ID, Schalter, Modell-ID, Anbieterkennung, Zähler | Frage, Chunk, Vektor, Prompt | Dienst im Cluster oder beim Anbieter |

**Zulässige Angaben im Audit (Vorschlag).** *IDs* (Nutzer, Agent, Token, Workspace, Dokument, Vorschlag, Änderung), *Hashes*
(Version, `content_hash`), *Zähler* (Treffer, abgelehnte Zugriffe, Chunks) und *Bereichspfade* wie `Team/alpha`.
**Dateipfade sind nur zulässig, wenn sie keinen Titel tragen.** In der Cloud steht der Titel im Dateinamen
(`Bereich › Unterbereich – Titel.md`, `RECHTE-UND-DELEGATION.md:184-190`), und das Audit enthält heute keine Dateinamen
(`ARCHITECTURE.md:188`; im Vault `vault-agents.ts:268`). Der Vorschlag lautet daher: Dokument-ID und Bereichspfad, kein
Dateiname. Ob Titel im Pilot als sensibel gelten, entscheidet der Owner (Abschnitt 10, offene Frage 4).

**Nie, in keinem Bereich:** Markdown, Zitattext, Auszüge, Prompts, Modellantworten, Zugangsdaten, Token-Werte.

## 9. Pilotbeispiel

Akteure und Quellen wie im Pilot (`SUCHE-UND-RAG-PILOT.md:394-424`): Nutzer **P-A** (`editor`, Team Alpha), Agent **AG-A**
(Token, Recht `read` im Bereich `Team/alpha`, `propose` für Änderungen), Workspace-Owner. Alle Inhalte sind erfunden. „Sichtbar“
ist, was der genannte Nutzer in Oberfläche, Agentenausgabe oder Protokoll sieht. „Nicht im Audit“ ist, was im Audit nach
Abschnitt 8 nie steht.

### 9.1 Eine Antwort: Suche mit Zitat

| Schritt | Was geschieht | Sichtbar für Nutzer | Nicht im Audit |
| --- | --- | --- | --- |
| 1 | P-A fragt AG-A in der Agentenoberfläche, z. B. nach den Fahrkarten für Dienstreisen | Die eigene Frage und die Antwort in der Agentenoberfläche (außerhalb von BloomMD) | Frage, Prompt und Modellantwort; BloomMD sieht sie nicht (`modellkontext.ts:5-7`) |
| 2 | AG-A ruft `bloommd_search` mit 2–3 Stichwörtern und Token (`PILOT-USAGE.md:25-36`) | Nichts in BloomMD; AG-A sieht die Treffer | Suchtext (auch im Vault-Protokoll nicht, `vault-agents.ts:268`) |
| 3 | Rechtefilter, dann Gültigkeitsfilter, dann Treffer (`knowledge-service.ts:777-789`) | Treffer nur aus lesbaren Bereichen | Zahl und Namen der Karten, die wegen fehlenden Rechts fehlen (Abschnitt 3.2) |
| 4 | Jeder Treffer trägt Zitat: Pfad, Abschnitt, Version, wörtlicher Auszug; Z2-Karten nur auf Anforderung (`includeStale`) und mit `stale` (`citation.ts:28-49`) | Zitat und, falls AG-A es weitergibt, in der Antwort von AG-A. BloomMD kann das nicht erzwingen (`SUCHE-UND-RAG-PILOT.md:278`) | Auszug und Zitattext |
| 5 | Vault: Eintrag in `.bloommd/access-log.jsonl` (Agent, Bereich, Aktion, Entscheidung, `count`). Cloud: **kein** Eintrag zum Lesen (Befund #263, Abschnitt 8; Vorschlag dort: erforderlich) | Der Workspace-Owner liest den Vault-Eintrag mit `agent log` | Titel, Dateinamen, Suchtext, Auszug |
| 6 | P-A öffnet die zitierte Karte und vergleicht Version und Auszug (`PILOT-USAGE.md:40-44`) | Die Quelle selbst; stimmt die Version nicht, ist das Zitat veraltet, nicht falsch | Der Lesezugriff des Menschen wird nicht aufgezeichnet (`RECHTE-UND-DELEGATION.md:182`) |
| 7 | Fehlt ein erwarteter Treffer, liest P-A den allgemeinen Hinweis (Recht oder veraltet) und meldet ihn als Feedback ohne echten Inhalt (`PILOT-USAGE.md:50-52`) | Allgemeiner Hinweis; die Gründe für das Fehlen nennt keine Stelle | Dass eine bestimmte Karte gesperrt war |

### 9.2 Eine Änderung: Vorschlag, Freigabe, Rücknahme

| Schritt | Was geschieht | Sichtbar für Nutzer | Nicht im Audit |
| --- | --- | --- | --- |
| 1 | AG-A schlägt eine Änderung an einer Karte in `Team/alpha` vor, mit `reason`, `source`, `tool`, `summary` (`agent-access.ts:5-27`). Antwort `202 proposed` | AG-A sieht die Vorschlags-ID | Vorschlagstext, `reason`, `source` |
| 2 | Das Änderungsprotokoll erhält `proposed` (`db.ts:5750`); ein Audit-Ereignis zum Anlegen gibt es nicht (Audit erst bei Prüfung, `db.ts:5828`) | Der Workspace-Owner sieht Agent, Datei, Zusammenfassung, `reason` in Anführungszeichen, `source`, `tool` (`AgentTokenAccess.tsx:285-291`) | Alle Inhaltsfelder; nur das Änderungsprotokoll hält sie |
| 3 | Der Owner prüft: Rechte des Agenten (`AgentTokenAccess.tsx:329-345`), `reason`, `source`; Karte und Vorschlag im Vergleich. Hat sich die Karte seit der Basisversion geändert, verweigert die Freigabe mit Konflikt, außer der Owner wählt `overwrite` (`agent-review.ts:79-100`) | Vorschlag, aktuelle Karte, Status | Der Vergleich (Text) |
| 4 | Freigabe: Änderung wird mit der Identität des Prüfers geschrieben; Protokoll `approved` mit Prüfername und Vorgängerfassung (`db.ts:5791-5831`); Audit `agent.token.proposal_approved` mit Workspace-ID | Protokoll: „Agent … freigegeben von …“, `reason`, `source` (`AgentTokenAccess.tsx:367-371`) | Text, `reason`, `source`, Vorgängerfassung, Dateiname |
| 5 | Rücknahme: Der Owner macht die Änderung im Protokoll rückgängig (`AgentTokenAccess.tsx:250`; `agent-log/[changeId]/route.ts`); es entsteht `undone` im Protokoll, im Audit `agent.token.change_undone` mit Workspace-ID und Änderungs-ID (`db.ts:5660`) | Eintrag „zurückgenommen“, die Karte ist wieder in der Vorversion | Vorgängerfassung (wird mit der Rücknahme gelöscht, `db.ts:5646`), Titel |
| 6 | Grenze: Rücknahme geht nur für die letzten 300 Änderungen (`db.ts:5269`); danach bleibt das Protokoll ohne Vorgängerfassung | Der Hinweis, dass die Änderung nicht mehr zurückgenommen werden kann | — |

Variante Vault (Learnings-Ablage, Chief of Staff): Agenten schreiben direkt, mit Protokoll und Rücknahme
(`LEARNINGS.md:10-11`). `bloommd_changes` und `bloommd_undo` ersetzen Schritte 4 und 5. Das Protokoll (`agent-log.jsonl`)
trägt `reason` und `source` (`packages/core/src/agent-ledger.ts:36-65`, `:387-389`).

**Was die beiden Beispiele zeigen.** In 9.1 fehlen für den Pilot nur das Cloud-Lese-Audit (aus #263) und die ehrliche
Aussage zu ausgelassenen Karten; das Zitat selbst ist vorhanden. In 9.2 ist die Kette Agent, Grund, Prüfer und Rücknahme
vorhanden; lückenhaft sind das Modell (Abschnitt 6) und der Rechtestand zum Zeitpunkt der Aktion (Abschnitt 4).

## 10. Scope-Entscheidung (Vorschlag)

Vorschlag an den Owner. Eine Entscheidung ist **nicht** getroffen, und es folgt kein Termin und keine Release-Zusage.

**Muss für den Piloten**

1. **Zitat mit Version, wörtlichem Auszug und `stale`-Kennzeichnung (3):** vorhanden; Nachweis über die bestehenden Pilotfälle
   (#770, `@t770`). Keine neue Arbeit, nur Beibehalten.
2. **Cloud-Lese- und Ablehnungs-Audit, inhaltsfrei (4):** wie in #263 Abschnitt 8 vorgeschlagen; hier nur als Voraussetzung
   benannt.
3. **`reason`, `source`, Agent und Prüfer im Protokoll (5, 6):** vorhanden; Pilotbericht zählt Vorschläge ohne `reason` oder
   `source`.
4. **Feste Aussage zur externen Übertragung und Konfigurationsprüfung vor dem Start (7).**

**Später (jeweils mit Auslöser)**

| Bereich | Auslöser |
| --- | --- |
| Hinweis „n veraltete Karten ausgelassen“ (3) | Pilotnutzer melden unerwartet leere Antworten |
| Rechtestand je Aktion im Ereignis (4) | Streit über eine Aktion nach einer Rechteänderung; Rechte für Menschen je Bereich |
| Pflichtfeld oder Standardwert für `reason`, Hinweis bei fehlender `source` (5) | Owner lehnen Vorschläge wegen unklarer Begründung ab |
| Modellbezeichnung als ausgewiesene Selbstauskunft (6) | Gehostete Agenten (#90); Qualitätsvergleich zwischen Modellen |
| Anzeige „an externe Modelle übertragene Daten“ und Audit des Schalters (7) | Semantische Suche im Pilot-Workspace eingeschaltet (#801); API-Anbieter wird zugeschaltet |

**Nicht**

| Bereich | Grund |
| --- | --- |
| Hinweis auf wegen fehlenden Rechts ausgelassene Karten (3) | Er wäre ein Leck (T1 zählt Trefferzahl und Titel als Kanal, `SUCHE-UND-RAG-PILOT.md:362`) |
| Konfidenzwert je Antwort (5) | Unbelegte Selbstauskunft; `status` und `verified` genügen |
| Protokoll jeder Anfrage an ein externes Modell mit Text oder Vektor (7) | Es wäre eine Kopie der Inhalte im Audit |

**Offen (Owner entscheidet)**

1. Nimmt der Owner die vier Pflichtpunkte an, oder soll der Pilot mit weniger starten (z. B. nur Zitat und feste Aussage zur
   externen Übertragung)?
2. Gilt die feste Aussage zur externen Übertragung (7.2, Punkt 1) so, auch für die Agentenlaufzeit der Nutzer, oder soll sie
   die Laufzeit ausdrücklich als „außerhalb von BloomMD, Verantwortung der Teilnehmer“ benennen?
3. Soll der Rechtestand (Stufe und Bereichspfad) im Ereignis der Aktion stehen (später), oder genügt der Abgleich mit
   `agent.token.rights_changed`?
4. Gelten Titel von Karten im Pilot als sensibel (Folge: Audit nur mit Dokument-ID und Bereichspfad), oder sind Dateipfade im
   Audit zulässig? Heute enthält das Audit keine Dateinamen (`ARCHITECTURE.md:188`).
5. Soll ein Löschjob für das Änderungsprotokoll (`bloom_agent_token_changes`) eingeführt werden, damit `reason` und
   `source` nicht länger als das Audit bleiben (365 Tage)? Aktuell wurde kein solcher Job gefunden.
6. Ist `reason` im Pilot Pflicht für Vorschläge, oder bleibt es freiwillig und wird nur gezählt?
7. Wer prüft vor dem Start die Embedding-Konfiguration (Betrieb, #268), und wo wird das Ergebnis festgehalten?

## 11. Folgearbeit

Dieses Dokument legt **keine neuen Tickets** an. Es verweist nur auf bestehende; für den Rest steht „kein bestehendes Ticket
gefunden“, dann entscheidet der Owner. Durchsucht wurden die offenen Tickets (`team-ticket liste`, 12.12.2026) nach
`transpar`, `vertrau`, `audit`, `zitat`, `modell`, `proven`, `nachweis`, `quelle`, `trust`, `herkunft`, `begründ`, `reason`,
`embedding`, `extern`; geschlossene Tickets wurden nicht durchsucht (#34 und #110 stehen nicht in der Liste der offenen).

| Thema | Bestehendes Ticket oder Dokument |
| --- | --- |
| Agent-Tokens, Protokoll, Review-Regeln (Berechtigungsgrund, Agent, Prüfer) | [#34](https://github.com/moellenbeck-digital/BloomMD/issues/34) (unverändert), [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md) |
| Trust-Felder `status`, `verified`, `stale_after` (Begründung, Unsicherheit) | [#110](https://github.com/moellenbeck-digital/BloomMD/issues/110) (unverändert), [LEARNINGS.md](LEARNINGS.md) |
| Learnings-Pilot (Lebenszyklus, Protokoll, Rücknahme) | [#116](https://github.com/moellenbeck-digital/BloomMD/issues/116) (unverändert), [LEARNINGS-ABLAGE.md](LEARNINGS-ABLAGE.md) |
| Agent-Rechte je Bereich | [#111](https://github.com/moellenbeck-digital/BloomMD/issues/111), [#262](https://github.com/moellenbeck-digital/BloomMD/issues/262) |
| Zitatpfad der Suche, Pilotanleitung | [#770](https://github.com/moellenbeck-digital/BloomMD/issues/770), [#821](https://github.com/moellenbeck-digital/BloomMD/issues/821), [#836](https://github.com/moellenbeck-digital/BloomMD/issues/836) |
| Semantische Suche auf dem Testsystem, Embeddings | [#801](https://github.com/moellenbeck-digital/BloomMD/issues/801), [#689](https://github.com/moellenbeck-digital/BloomMD/issues/689), [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md) |
| Sicherheit und Governance, Audit-Umfang | [#263](https://github.com/moellenbeck-digital/BloomMD/issues/263), [SICHERHEIT-UND-GOVERNANCE.md](SICHERHEIT-UND-GOVERNANCE.md) |
| Betrieb (Konfigurationsprüfung vor dem Start) | [#268](https://github.com/moellenbeck-digital/BloomMD/issues/268), [BETRIEB-UND-ADMINISTRATION.md](BETRIEB-UND-ADMINISTRATION.md) |
| Gehostete Agenten (nicht Pilot) | [#90](https://github.com/moellenbeck-digital/BloomMD/issues/90), [HOSTED-AGENT-EXECUTION.md](HOSTED-AGENT-EXECUTION.md) |
| Hinweis auf ausgelassene veraltete Karten in der Antwort | kein bestehendes Ticket gefunden; Owner entscheidet |
| Rechtestand je Aktion im Ereignis | kein bestehendes Ticket gefunden; Owner entscheidet |
| Modellangabe als Selbstauskunft im Protokoll | kein bestehendes Ticket gefunden; Owner entscheidet |
| Audit des Schalters der semantischen Suche | kein bestehendes Ticket gefunden; Owner entscheidet |
| Anzeige „an externe Modelle übertragene Daten“ | kein bestehendes Ticket gefunden; Owner entscheidet |
| Löschfrist für das Änderungsprotokoll der Agenten | kein bestehendes Ticket gefunden; Owner entscheidet |

**Befund außerhalb des Auftrags (nicht geändert).** Der Embedding-Dienst nimmt jede `http(s)`-Adresse an
(`packages/core/src/embedding.ts:96-109`); die Zusage „kein Datenabfluss im Pilot“ beruht auf der Konfiguration, nicht auf
einer Prüfung im Code. `RECHTE-UND-DELEGATION.md:182` und `:327-331` tragen den Stand `d5bfd8a` und können neuere Aussagen
nicht kennen; hier wurde stattdessen der Code zum Stand dieses Dokuments gelesen.

## 12. English summary

**Status: scope document, no commitment to build, no release promise, no date.** It rates the five areas of theme 9
(transparency and trust) of the [platform roadmap](WISSENSPLATTFORM-ROADMAP.md) against **one** scenario: the **internal
pilot starting 22 December 2026**, taken from [#263, section 1](SICHERHEIT-UND-GOVERNANCE.md#1-szenario-interner-pilot-ab-22122026)
and not re-invented (invented test sources only, lexical search only, agents with at most `read` and `propose`, no hosted
agents). Code statements refer to commit `3f284c1` (`main`, 12 December 2026); each cites file and line or is marked
*missing* with the search terms. Nothing was run or measured.

**Guiding question.** Which details do users need first to verify an answer and a change, without the audit exposing
sensitive content? Proposed order: (1) the source of a statement (path, section, version, verbatim excerpt, "outdated"
mark) — exists; (2) who changed it and why, and how to undo it (agent, `reason`, `source`, reviewer, undo) — exists;
(3) whether content left the cluster — a fixed statement for the pilot; (4) which right applied; (5) which model.

| Area | Proposal | Note |
| --- | --- | --- |
| Sources used and excluded | citation: required in the pilot (exists) · note on omitted outdated cards: later · note on cards omitted for lack of rights: **not** | no place says what was left out; for the rights filter, silence is the rule (leak channel T1) |
| Permission reason | required in the pilot: owner view of rights per token and the content-free read/deny audit proposed in #263 · rights state per action: later | rights are read per request but not recorded per action |
| Reason and uncertainty | `reason`/`source`: required (exists) · uncertainty field: later · confidence score: **not** | `reason` is the agent's own statement; uncertainty is carried only by `status`, `verified`, `stale_after` |
| Agent and model | agent: required (exists) · model: later | no model field in audit, change log or agent registration; a model name would only be self-declared |
| External data transfer | required in the pilot: one fixed statement and a configuration check · display and audit of the switch: later | BloomMD calls no model itself; embeddings are off; the agent runtime is outside BloomMD; the embedding URL is not restricted in code |

**Audit rule.** The audit says *that* something happened and *who* did it, never *what* the content was. Allowed: IDs,
hashes, counters, area paths. Not allowed: Markdown, excerpt or citation text, prompts, model answers, credentials. The
change log (`reason`, `source`, previous version for undo) holds content but is **not** an audit; only the workspace owner
can read it and no deletion job was found for it, which section 10 raises as a question. File paths are allowed only
without a title, because in the cloud the title is part of the file name.

**Pilot example.** (a) An answer: a user asks an agent, the agent searches by keyword, the rights filter runs before any
hit, each hit carries a citation with version and excerpt, the user opens the source and compares the version; what is left
out for lack of rights is never shown. (b) A change: the agent proposes with `reason`/`source`, the workspace owner sees
agent, reason and source, approves, the change log keeps the previous version, undo restores it (last 300 changes only); the
audit records IDs only. Each step names what the user sees and what never reaches the audit.

Section 10 lists what is required for the pilot, what is deferred with its trigger, what is not recommended, and seven open
questions for the owner (scope of the required list, wording on the agent runtime, rights state per action, whether card
titles are sensitive, a retention rule for the change log, whether `reason` is mandatory, who checks the embedding
configuration). Follow-up work points only to existing tickets (#34, #110, #116, #111, #262, #263, #268, #801, #770, #90);
where none exists, the owner decides. No new tickets are created. Theme 10 (#268) and #263 are unchanged.
