# Rechte und Delegation: Scope und Vorschlag (Ticket #262)

**Status: Scope-Dokument und Vorschlag. Keine Funktionszusage, kein Termin, kein Produktivcode.**
Abschnitt 3 war ein Vorschlag zur Owner-Entscheidung; entschieden ist E4 = V2 (siehe unten). Die Abnahmefälle in
Abschnitt 5 sind zur Übernahme in [#347](https://github.com/moellenbeck-digital/BloomMD/issues/347) vorgesehen.
**Ist-Stand Vault (Ticket #597, 05.12.2026):** Im lokalen Vault gelten Rechte je Agent, mit Zustand `kein`, Rückfall und
Zugriffsprotokoll; Abschnitt 4.2 beschreibt ihn, [LEARNINGS-ABLAGE.md](LEARNINGS-ABLAGE.md) die Einrichtung. Die
Cloud-Tokens: seit Ticket #598 (05.12.2026) gilt `kein` auch dort, mit Lesegrenze in der App-API (Abschnitt 4.3).
**Entscheidung E4 = V2 (Ticket #705, 07.12.2026):** Rechte je Agent und Bereich; ohne eigenes Recht gilt `kein`, in Cloud und
Vault, für Lesen, Auflisten, lexikalische und semantische Suche, Vorschlagen und Schreiben. Die Entscheidung ersetzt V1
(Workspace-/Vault-Trennung als einziger Schutz, [#260](https://github.com/moellenbeck-digital/BloomMD/issues/260),
[#648](https://github.com/moellenbeck-digital/BloomMD/issues/648)); Umsetzung: [#597](https://github.com/moellenbeck-digital/BloomMD/issues/597)
(Vault), [#598](https://github.com/moellenbeck-digital/BloomMD/issues/598) (Cloud), [#694](https://github.com/moellenbeck-digital/BloomMD/issues/694)
(semantische Suche), [#705](https://github.com/moellenbeck-digital/BloomMD/issues/705) (Rückfall `kein` überall, Abschnitt 4.4).
Die Abschnitte 2 bis 3 und 6 unten sind der Vorschlagsstand vom 28.11.2026 und nennen V1 und V2 als Alternativen; maßgeblich ist E4 = V2.
Planung: W2/Backlog, [#415](https://github.com/moellenbeck-digital/BloomMD/issues/415) hat weiter Vorrang.

Stand der Code-Aussagen: **Commit `d5bfd8a`** (`main`, 28.11.2026). Jede Aussage zum Ist-Zustand nennt Datei und
Zeile; ändert sich der Code, gilt die Zeile dieses Commits. „Belegt“ heißt: im Code gefunden und gelesen.
„Fehlt“ heißt: dort nicht gefunden (Suche nach Aufrufen von `agentGate`, `accessFor` und Rollenprüfung in den
genannten Dateien und Routen). Roadmap-Einordnung: Thema 4 in
[WISSENSPLATTFORM-ROADMAP.md](WISSENSPLATTFORM-ROADMAP.md). Grundlagen:
[#34](https://github.com/moellenbeck-digital/BloomMD/issues/34) (Agent-Tokens),
[#111](https://github.com/moellenbeck-digital/BloomMD/issues/111) (Agent-Rechte),
[#260](https://github.com/moellenbeck-digital/BloomMD/issues/260) (Suche; Pilot: [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md)).
Diese Tickets bleiben unverändert.

## Inhalt

1. [Anwendungsfall und Sicherheitsgrenze](#1-anwendungsfall-und-sicherheitsgrenze)
2. [Rechtematrix](#2-rechtematrix)
3. [Entscheidung (Vorschlag)](#3-entscheidung-vorschlag)
4. [Eine serverseitige Grenze](#4-eine-serverseitige-grenze)
5. [Abnahmefälle](#5-abnahmefälle)
6. [Offene Punkte und vorgeschlagene Folgetickets](#6-offene-punkte-und-vorgeschlagene-folgetickets)
7. [English summary](#7-english-summary)

## 1. Anwendungsfall und Sicherheitsgrenze

### 1.1 Anwendungsfall

Die Namen sind Platzhalter. **Team A** hält internes Wissen zurück. Menschen und Agenten von **Team B** dürfen
davon nichts bekommen, auf keinem dieser Wege:

- Suche, Treffer-Titel und Metadaten (Dateiname, Bereichsname, Frontmatter),
- Zusammenfassungen und Antworten, die aus dem Inhalt gebildet sind,
- Verlauf (Versionen), Export und Sync,
- einen berechtigten Agenten, der für Team B antwortet.

### 1.2 Was BloomMD zusagen kann und was nicht

- **Nicht zurückholbar:** Klartext, der schon an einen externen Agenten, ein Modell oder einen Menschen
  ausgeliefert wurde, kann BloomMD nicht zurückholen. Ein späterer Widerruf verhindert nur weitere Auslieferung.
  Auch eine Kopie im Kontext einer Agentensitzung, in einem Modellanbieter oder in einer Erinnerung des Agenten
  liegt außerhalb von BloomMD.
- **Zusage nur für einen kontrollierten Ablauf:** Eine Zusage kann nur für einen definierten Ablauf gelten, in dem
  BloomMD die Auslieferung kontrolliert: Agentenlaufzeit und Werkzeuge sind benannt, der Agent erhält Inhalt nur
  über die serverseitige Grenze aus Abschnitt 4, und der Ablauf endet bei Widerruf. Wer einen eigenen Agenten
  außerhalb dieses Ablaufs betreibt, trägt das Restrisiko selbst; die Dokumentation nennt es (Abschnitt 6.1, Punkt 7).
- **Keine geteilten Owner-Zugangsdaten.** Ein Agent oder Dienst nutzt nie das Konto, die Sitzung oder den Token
  eines Menschen mit. Jede Identität hat eigene, widerrufbare Zugangsdaten (heute: Agent-Token mit Name,
  Workspace-Bindung und Ablauf, `apps/app/src/lib/agent-gate.ts:39`, `packages/sync/src/persistence.ts:186`).

## 2. Rechtematrix

Alle Zellen sind **Soll-Vorschlag**, nicht Ist-Zustand. Der Ist-Zustand steht in Abschnitt 4.

**Zustände:** `kein` = kein Zugriff (auch nicht auf Existenz, Titel und Metadaten), `Lesen`, `Vorschlagen`
(Änderung wird als Vorschlag gespeichert, ein Mensch übernimmt), `Schreiben`.
**Bereiche:** `privat A` (nur Team A), `privat B` (nur Team B), `gemeinsam` (Team A und B).

### 2.1 Zustand je Akteur und Bereich

| Akteur | privat A | privat B | gemeinsam |
| --- | --- | --- | --- |
| **Team A (Mensch)** | Rolle des Menschen: Lesen oder Schreiben | kein | Rolle des Menschen: Lesen oder Schreiben |
| **Team B (Mensch)** | kein | Rolle des Menschen: Lesen oder Schreiben | Rolle des Menschen: Lesen oder Schreiben |
| **Agent A** (von Team A beauftragt) | höchstens Lesen oder Vorschlagen; Schreiben nur ausdrücklich je Aufgabe | kein | höchstens Lesen oder Vorschlagen |
| **Agent B** (von Team B beauftragt) | kein | höchstens Lesen oder Vorschlagen; Schreiben nur ausdrücklich je Aufgabe | höchstens Lesen oder Vorschlagen |
| **Autonome Dienstidentität** (ohne Beauftragenden, z. B. geplanter Lauf) | kein, solange nicht ausdrücklich zugewiesen | kein, solange nicht ausdrücklich zugewiesen | höchstens Vorschlagen |

Regeln zur Matrix:

1. **Delegation = Schnittmenge.** Ein Agent darf, was **alle drei** erlauben: die Rechte des beauftragenden
   Menschen, die eigenen Rechte des Agenten (Token) und der Umfang der konkreten Aufgabe (Dokument, Bereich,
   Zeitraum). Der Agent erweitert nie die Rechte seines Beauftragenden. Berechnet wird bei **jeder** Anfrage, nicht
   nur beim Start der Aufgabe.
2. **Der Antwortempfänger zählt.** Antwortet Agent A einem Menschen, gelten zusätzlich dessen Rechte: Der Agent
   gibt dem Empfänger nichts aus, was der Empfänger selbst nicht lesen dürfte (Fall 5.2).
3. **Die Dienstidentität hat keine eigenen Inhaltsrechte.** Sie arbeitet nur im zugewiesenen Aufgabenumfang. Wer
   ihr einen Umfang zuweist, muss ihn selbst haben.
4. **Schreiben und Suchen folgen derselben Grenze** (Abschnitt 4). Was ein Akteur nicht lesen darf, darf er auch
   nicht vorschlagen, verschieben, kopieren oder per Suche finden.
5. **Ohne Zuordnung gilt `kein`.** Zum Stand `d5bfd8a` fiel ein fehlender oder kaputter Eintrag auf `propose` zurück
   (`agent-ledger.ts:172`, `db.ts:5163`), und `propose` schließt Lesen ein. Seit E4 = V2 (#705) ist der Rückfall
   überall `kein` (Abschnitt 4.4).

### 2.2 Weitergabe, Export, Ablauf, Widerruf

| Akteur | Weitergabe / Export | Ablauf | Widerruf |
| --- | --- | --- | --- |
| **Team A / Team B (Mensch)** | Export und Weitergabelinks nur für Bereiche mit Leserecht; Export enthält nie fremde Bereiche | Mitgliedschaft bis zum Entzug; keine Frist vorgeschlagen | Entzug der Mitgliedschaft wirkt auf neue Anfragen, offene Streams und Caches (Fall 5.14) |
| **Agent A / Agent B** | Kein Export, kein Weitergabelink ohne Schreibrecht im Bereich **und** ausdrückliche Freigabe des Tokens (so heute für Weitergabelinks, `apps/app/src/app/api/mindmaps/[filename]/share-links/route.ts:15,62-65`) | Delegation hat ein Ablaufdatum; Aufgaben enden mit der Aufgabe (Token-Ablauf heute belegt, `packages/sync/src/persistence.ts:187`) | Widerruf bricht laufende Aufgaben und Streams ab und leert warme Caches. **Widerrufsfrist: offen** (Abschnitt 6) |
| **Autonome Dienstidentität** | Kein Export, kein Weitergabelink | Kurze Laufzeit je Auftrag; Verlängerung nur durch einen Menschen | Wie Agent; zusätzlich kann der Beauftragende den Auftrag einzeln widerrufen |

## 3. Entscheidung (Vorschlag)

> **Entschieden: E4 = V2 ([#705](https://github.com/moellenbeck-digital/BloomMD/issues/705), 07.12.2026): Rechte je Agent
> und Bereich, Rückfall `kein`** (Abschnitt 4.4). Der Vorschlag unten ist Vorgeschichte und überholt.

> **Vorschlag zur Owner-Entscheidung (Stand 28.11.2026). Nicht beschlossen, überholt durch E4 = V2.**

### 3.1 Vorschlag

**Workspace- oder Vault-Trennung zuerst. Unterbereichsrechte nur, wenn der Fall sie nachweislich braucht.**
Team A und Team B arbeiten in getrennten Workspaces (Cloud) oder getrennten Vaults (lokal). Ein gemeinsamer Bereich
ist ein dritter Workspace oder Vault mit eigener Mitgliederliste. Ein Agent-Token ist an genau die Workspaces
gebunden, die er braucht.

### 3.2 Begründung

- **Die vorhandene Grenze ist hart und mehrfach durchgesetzt.** Mitgliedschaft entscheidet in der Abfrage selbst
  (`apps/app/src/lib/db.ts:2433-2446` Direktabruf, `:4882-4888` Export), der Agent-Token ist an Workspaces gebunden
  (`apps/app/src/lib/token-workspace.ts:9`), und der Sync-Server prüft Mitgliedschaft und Token bei Verbindung und
  bei jeder Nachricht (`packages/sync/src/persistence.ts:175-210`, `packages/sync/src/server.ts:189-205,256`).
- **Ein Leseverbot für Unterbereiche gibt es heute nicht.** `AgentAccessConfig.areas` deckt Bereichsrechte fürs
  **Schreiben** ab (`read`/`propose`/`write`, `packages/core/src/agent-ledger.ts:12,15-20`), `accessFor` wählt die
  längste passende Bereichsregel (`:190`). **Ein Zustand „kein Zugriff“ fürs Lesen fehlt**: `read` ist die
  niedrigste Stufe (`STRICTNESS`, `:182`), und der GET-Handler prüft keine Bereiche
  (`apps/app/src/app/api/mindmaps/[filename]/route.ts:40-56`).

### 3.3 Was das für die Wahl zwischen Workspace und Unterbereich bedeutet

| Frage | Workspace / Vault trennen | Unterbereichsrecht |
| --- | --- | --- |
| Schutz vor Team B | Besteht schon: Nichtmitglieder erhalten das Dokument nicht (`db.ts:2438`) | Müsste neu gebaut werden: Zustand `kein`, Rückfall `kein`, Lesefilter an jedem Weg aus Abschnitt 4 |
| Menschen | Rolle `owner`/`editor`/`viewer` je Workspace (`db.ts:617-621`) | Menschen haben **keine** Bereichsrechte; `areas` gilt nur für Agent-Tokens (`agent-gate.ts:39-44`). Bereichsrechte für Menschen wären neu |
| Metadaten-Leck | Keine: Liste enthält nur Dokumente des eigenen Workspace | Dateiname trägt Bereich und Titel (`agent-ledger.ts:137`); die Liste (`mindmap-storage.ts:115`) müsste filtern, sonst verrät sie Titel |
| Aufwand | Konfiguration, kein Code | Änderung an Typ, Gate, Liste, Direktabruf, Suche, Historie, Export, Sync-Ticket, Rooms, Agentenkontext, Audit |
| Preis | Querverweise und gemeinsame Suche über Workspaces hinweg gibt es nicht; wer in mehreren Workspaces arbeitet, wechselt | Ein Workspace, gemeinsame Sicht, dafür dauerhafte Pflicht, jeden neuen Lesepfad zu prüfen |

**Folgerung:** Reicht die Trennung in Workspaces, braucht der Fall **keine** neue Lesegrenze. Unterbereichsrechte
lohnen sich erst, wenn ein belegter Fall einen gemeinsamen Workspace mit Querverweisen **und** ein Leseverbot
braucht. Dann ist `kein` ein neuer Zustand mit Rückfall `kein`, und alle Wege aus Abschnitt 4 müssen vor der ersten
Zusage durch dieselbe Grenze laufen.

### 3.4 Vertrauensgrenzen und verantwortliche Komponenten

| Grenze | Wer sie hält | Was sie schützt | Was sie nicht schützt |
| --- | --- | --- | --- |
| Nutzer ↔ App-API | App-API (`apps/app`): Identität, Workspace-Mitgliedschaft, Token-Bindung | Direktabruf, Liste, Schreibwege | Inhalt, der schon beim Empfänger liegt |
| Nutzer/Agent ↔ Sync-Server | Sync-Server (`packages/sync`): Ticket, Mitgliedschaft und Token-Prüfung je Nachricht und zusätzlich alle 5 s | Live-Bearbeitung, Widerruf offener Verbindungen (Schließen mit Code 4003) | Leserecht je Bereich (Ticket gibt es für jedes lesbare Dokument, `sync-ticket/route.ts:34-36`) |
| Agent ↔ Dokument | Agent-Gate und Ledger (`agent-gate.ts`, `agent-ledger.ts`): `read`/`propose`/`write` je Bereich, Vorschläge, Änderungsprotokoll | Schreiben und Weitergabelinks | Lesen nach Bereich (Stand 28.11.2026, vor #597/#598; seither gilt die Lesegrenze je Bereich, Abschnitte 4.2 und 4.3) |
| Frage ↔ Treffer | Suche und Index (`packages/core/src/workspace-search.ts`, `packages/wiki-cli/src/knowledge-service.ts`) | Seit #668 die vorhandene Lesegrenze: `searchWorkspace` filtert zuerst über `ReadBoundary` (Pflichtparameter), `KnowledgeService.search` filtert `store.list()` vor Lesen, Gültigkeitsfilter und `limit` (`packages/core/src/read-boundary.ts`) | Treffer, Titel, Auszug |
| Agent ↔ Modell/Werkzeug | Agent-Laufzeit (`packages/agent-runtime`, Plugin, externe Agenten) | Kontext je Aufgabe (ein Dokument, `ARCHITECTURE.md`, Abschnitt „Workspace Agents“) | Erinnerungen, Modell-Caches, Kopien beim Anbieter |
| Prozess ↔ Datei | Lokales Dateisystem mit OS- und Container-Rechten | Lokale Vaults: Rechte je Agent in `.bloommd/agents.json` (Schlüssel-Hash) und die Altrechte in `agent.json` setzt nur der CLI-/Plugin-Prozess durch (Ist-Stand Vault: Abschnitt 4.2) | Ein Prozess mit Dateizugriff liest am Rechtecheck vorbei; hier schützen nur Betriebssystem und Container |

Wichtig für die Zusage: Die Grenze **Agent ↔ Modell/Werkzeug** und **Prozess ↔ Datei** liegt außerhalb der App.
Die Zusage gilt dort nur für eine benannte, kontrollierte Laufzeit (Abschnitt 1.2).

## 4. Eine serverseitige Grenze

Ziel: **Eine** Prüfung entscheidet über jeden Weg, serverseitig und vor Ranking und Antwort. Clients, Suche, Agenten
und Caches fragen diese Grenze, statt eigene Regeln zu führen. Schreib- und Suchrechte folgen derselben Grenze.

Spalte „Ist“: **belegt** = Prüfung vorhanden, **teils** = für einen Teil der Akteure, **fehlt** = nicht gefunden.
Pfade sind relativ zum Repository, Stand `d5bfd8a`.

| Weg | Ist (Stand `d5bfd8a`) | Soll |
| --- | --- | --- |
| **Direktabruf** | **Belegt für Agent-Tokens (#598).** `GET` liest über `store.read`; für ein Agent-Token läuft die Lesegrenze in `withAgentReadLimit` um den Cloud-Speicher (`apps/app/src/lib/agent-gate.ts`, eingehängt in `mindmap-storage.ts`). Bei `kein` wirft `read` genau den Fehler einer fehlenden Map: gleicher Status (404), gleicher Text, kein Feld wie `area` oder `agent`. Menschen (Sitzung, Token ohne Agentenname) lesen jedes Dokument ihres Workspace wie bisher (`db.ts`, Mitgliedschaft) | Eine Rechteprüfung je Dokument vor dem Lesen; `kein` antwortet wie „nicht vorhanden“ (gleicher Status und Text), damit Existenz und Titel nicht verraten werden |
| **Liste** | **Belegt für Agent-Tokens (#598).** `GET /api/mindmaps` filtert über dieselbe Grenze: Karten aus Bereichen mit `kein` fehlen, ein Bereichsname daraus erscheint nirgends. Für Menschen unverändert (alle Dokumente des Workspace, `mindmaps/route.ts`, `mindmap-storage.ts`). Der Dateiname trägt Bereich und Titel (`agent-ledger.ts`) | Liste enthält nur, was der Akteur lesen darf; Bereichsnamen anderer Bereiche erscheinen nirgends |
| **Suche** | **Belegt (#668).** Keine Suchroute unter `apps/app/src/app/api`. Die Suche führt keine eigenen Regeln, sie fragt die vorhandene Lesegrenze (Vault `GuardedVaultStore`, #597; Cloud `agent-gate.ts`, #598) über einen `ReadBoundary` (Akteur, Zeitpunkt, `canRead(path)`), der je Anfrage neu gebildet wird (Rechte, Token, Widerruf: Stand „jetzt“, kein Cache). `searchWorkspace` (`packages/core/src/workspace-search.ts`) filtert die Dateien zuerst (Pflichtparameter `readBoundary`, kein stiller Standard „alles“), erst danach kommen Linkgraph, Ordner-/Linkfilter, Score, Sortierung und `limit`. `KnowledgeService.search` (`packages/wiki-cli/src/knowledge-service.ts`) filtert `store.list()` vor dem Lesen, vor dem Gültigkeitsfilter (eine nicht lesbare Karte wird nie als „abgelaufen“ gemeldet) und vor dem `limit`. CLI `search` im Vault nutzt mit `BLOOMMD_AGENT_KEY` dieselbe Grenze wie `agent mcp --vault` (`vaultReadBoundary`, Eintrag „list“ je Bereich im Zugriffsprotokoll, ohne Inhalt); ohne Schlüssel bleibt die Suche der Person unverändert, ein gesetzter, aber leerer Schlüssel erhält `kein` (#963). Nicht gelöst: Zeitkanal, Rückfall „ohne Zuordnung = kein“ (offener Punkt 3), Delegations-Schnittmenge, Z2-Filter von `searchWorkspace`, Modellkontext. Tests: `read-boundary.test.ts`, `search-read-boundary.test.ts`, `tests/integration/search-read-boundary-db.integration.test.ts`, E2E `suche-lesegrenze-t668.spec.ts` (`@t668`) | Rechtefilter **vor** Index und Ranking, nicht erst am Treffer; Trefferzahl, Reihenfolge und „keine Treffer“ dürfen nichts über geschützte Dokumente verraten. [#260](https://github.com/moellenbeck-digital/BloomMD/issues/260) |
| **Vorschau (Auszug)** | **Belegt für die Suche (#668).** `WorkspaceSearchHit.excerpt` und der Auszug von `bloommd_search` entstehen nur aus Dateien, die die Grenze freigibt (die Kandidatenmenge ist schon gefiltert). Die öffentliche Wiki-Route liest nur das Bundle aus `BLOOMMD_WIKI_DIR` (`apps/app/src/app/api/wiki/route.ts:20-30`), keinen Workspace-Inhalt | Auszug nur aus Dokumenten, die die Grenze freigibt; ein geschützter Bereich darf nie in ein öffentliches Wiki-Bundle gelangen |
| **Zitat** | **Belegt für die Stichwortsuche (#667).** Jeder Knoten- und Frontmatter-Treffer von `KnowledgeService.search` (`bloommd_search`, MCP und Agenten-CLI; `bloommd_search` zählt als API, #770) und jeder Treffer von `searchWorkspace` (`bloommd-wiki workspace search`, Werkzeug `workspace_search`) trägt `citation`: Quelle (Pfad), Abschnitt (Überschrift und Knoten-ID), Version der Karte (dieselbe wie `bloommd_get_map`) und wörtlicher Auszug, bei der Dateisuche zusätzlich die Zeile. Der Typ und sein Bau liegen in `packages/core/src/citation.ts`; ein Zitat entsteht nur aus einem Dokument, für das `ReadBoundary.canRead(path)` gilt, und diese Prüfung läuft beim Bauen noch einmal (zweite Absicherung, die Suche hat sie schon vor dem Öffnen gestellt). Es gibt keine eigene Regelliste. Ohne Recht fehlt das Zitat ohne jeden Hinweis, weil schon der Treffer fehlt. Der Empfänger ist im Pilot der Anfragende (festgelegte Pilot-Regel, Entscheidung 09.12.2026, #770: Weitergabe oder Delegation an Dritte gehört nicht zum Pilot); die Antwortbildung ist nicht umgesetzt. Nur der Karten-Treffer (leere Anfrage mit Filter) hat kein Zitat, weil ohne Suchbegriff keine Textstelle zu belegen ist (SUCHE-UND-RAG-PILOT.md, Abschnitt 3) Seit #666 trägt das Zitat einer Z2-Karte (abgelaufen oder `veraltet`/`ersetzt`/`verworfen`) das Feld `stale` (Status, Ablaufdatum, `replaced_by`) | Zitat nennt nur Quellen, die der **Empfänger** lesen darf; sonst fehlt das Zitat, ohne Hinweis auf die Quelle |
| **Historie** | **Belegt für Agent-Tokens (#598), für Menschen unverändert.** Agent-Tokens sind ausgeschlossen (`mindmaps/[filename]/history/route.ts`, 403 `AGENT_TOKEN_FORBIDDEN` für jeden Namen, auch einen erfundenen); die Grenze liefert zusätzlich für eine Karte mit `kein` eine leere Historie. Menschen sehen den Verlauf jedes Dokuments im Workspace, `viewer` stellt nicht wieder her; Bereichsrechte für Menschen gibt es nicht | Verlauf folgt dem Leserecht des **aktuellen** Dokuments; ein Umzug in einen geschützten Bereich schützt auch alte Versionen |
| **Export** | **Teils.** `GET /api/account/export` nur mit Sitzung, nicht mit Token (`apps/app/src/app/api/account/export/route.ts:5-18`); `exportAccountData` liefert alle Dokumente aller Workspaces des Kontos (`db.ts`), nach Mitgliedschaft, nicht nach Bereich. Weitergabelinks verlangen für Agenten Schreibrecht im Bereich und Freigabe des Tokens (`share-links/route.ts`); für eine Karte mit `kein` antworten sie „nicht vorhanden“ (#598) | Export und Weitergabelink nur für lesbare Dokumente; Agenten und Dienstidentitäten exportieren nichts |
| **Sync** | **Teils.** Agent-Tokens bekommen nie eine Live-Verbindung zum Schreiben, auch nicht mit `write` (#636): Eine Live-Änderung wäre an Vorschlag, Änderungslog und Wissensfreigabe vorbei. Agenten schreiben über die HTTP-API (`apps/app/src/app/api/sync-ticket/route.ts`, `packages/sync/src/persistence.ts`). Auch dort bleibt die Wissensfreigabe bei Menschen: Knoten-Änderungen eines Agenten nehmen die Freigabe im selben Schritt zurück, auch bei offener Karte, und wirken ganz oder gar nicht; eine Prüferliste zählt auch dann, wenn der Agent ihren Bereich nicht lesen darf; eine Karte mit `reviewers` kann ein Agent weder löschen noch umbenennen, keine Karte in einen Bereich mit anderen Prüfern verschieben, und sein Rückgängig holt Text zurück, aber keine Freigabe; der Sync-Server prüft Token (nicht widerrufen, nicht abgelaufen, an Workspace gebunden) und Bereichsrecht bei Verbindung (`packages/sync/src/persistence.ts:175-210`) sowie Mitgliedschaft bei jeder Nachricht, Schließen mit 4003 (`packages/sync/src/server.ts:189-205,256`). Ein Ticket für **Lesen** gibt es für jedes Dokument des Workspace, außer für eine Karte mit `kein` (#598): Ticket-Route und Sync-Server antworten wie bei einer fehlenden Karte, auch für ein Token, das nur lesen darf (`sync-ticket/route.ts`, `packages/sync/src/persistence.ts`). Entzug und Herabstufung wirken auch auf eine offene, stille Verbindung: Der Sync-Server prüft alle offenen Verbindungen selbst (`SYNC_ACCESS_RECHECK_MS`, Standard 5000 ms) und schließt sie mit 4003 (`packages/sync/src/access-recheck.ts`). Bis zur nächsten Prüfung erhält ein stiller Client noch Änderungen. Antwortet die Datenbank nicht, wird eine Verbindung nach drei Intervallen ohne Bestätigung mit 1013 geschlossen (Standard: höchstens rund 20 s) | Ticket und jede Nachricht prüfen das Leserecht neu; Widerruf schließt die Verbindung. Offener Punkt: Wie lange Räume Inhalt im Speicher halten (`packages/sync/src/rooms.ts:29`, ruhende Räume behalten ihren Yjs-Verlauf für Wiederverbindung) |
| **Agentenkontext** | **Teils.** Ein beauftragter Workspace-Agent erhält genau einen begrenzten Kontext: ein Dokument, Version, Workspace-Name, Aufgaben-ID (`docs/ARCHITECTURE.md`, Abschnitt „Workspace Agents“, ab Zeile 129). Ob der **Empfänger** der Antwort das Dokument lesen darf, wird nicht geprüft | Kontext = Schnittmenge aus Beauftragendem, Agent, Aufgabe **und** Antwortempfänger; Antwort an einen Unberechtigten enthält nichts aus geschütztem Kontext |
| **Caches / Erinnerungen** | **In BloomMD kein Such-, Zitat- oder Antwort-Cache (#682, Inventur und Regressionstest `@t682`); außerhalb BloomMD fehlt die Kontrolle.** Agentensitzungen, Modellkontexte und Erinnerungen liegen in der Agentenlaufzeit; BloomMD kennt sie nicht. Regeln und Restrisiko-Aussage: [SUCHE-UND-RAG-PILOT.md, 2.4](SUCHE-UND-RAG-PILOT.md#24-cache--und-erinnerungsregeln-682) | Kontrollierter Ablauf: keine dauerhaften Erinnerungen aus geschütztem Inhalt, Kontext endet mit der Aufgabe, Widerruf leert Caches; für andere Agenten dokumentierte Restrisiko-Zusage (Abschnitt 1.2) |
| **Schreiben** (Speichern, Anlegen, Umbenennen, Löschen) | **Belegt für Agent-Tokens.** Bei `kein` (#598) gibt es die Karte für den Agenten nicht: Anlegen und Umbenennen in einen Bereich mit `kein` antworten 403 `AGENT_NO_ACCESS` ohne Bereichsnamen, bestehende Karten dort 404 wie „nicht vorhanden“; ein Namenskonflikt verrät nichts. `agentGate` vor `PUT`/`PATCH`/`DELETE` (`mindmaps/[filename]/route.ts:89,182-183,244`) und `POST` (`mindmaps/route.ts:92`); beim Umbenennen werden alter und neuer Name geprüft (`:183`). Ohne Cloud-Datenbank sind Agent-Tokens für Änderungen gesperrt (`mindmap-storage.ts:175`) | Unverändert, plus Prüfung gegen die gemeinsame Grenze; Verschieben und Kopieren prüfen Quelle und Ziel |
| **Audit** | **Teils.** Schreibvorgänge mit Agent-Token werden protokolliert (`apps/app/src/lib/agent-audit.ts:5`); Sicherheitsereignisse sind inhaltsfrei (`docs/ARCHITECTURE.md`, Abschnitt „Security Boundary“). Lesen und **abgelehnte** Zugriffe werden nicht aufgezeichnet | Jede Entscheidung (erlaubt und abgelehnt) nennt Akteur, Bereich, Aktion, Entscheidung und Zeit, ohne Inhalt, Titel und Dateinamen |

### 4.1 Schreibweise der Cloud-Bereiche (`/` im Dateinamen)

In der Cloud gibt es keine Ordner. Der Bereich einer Karte steckt im Dateinamen: `Bereich › Unterbereich – Titel.md`
(Trennzeichen ` › ` zwischen den Bereichsteilen, ` – ` vor dem Titel; `CLOUD_AREA_SEPARATOR` und `cloudAreaOf` in
`packages/core/src/agent-ledger.ts`). `Team › ops – Übersicht.md` liegt im Bereich `Team/ops`, `Team – Übersicht.md` im Bereich `Team`,
`Notiz.md` ohne Bereich. Die Bereichsrechte eines Agenten (Abschnitt 2) hängen an diesem Bereich.

**`/` wird abgebildet.** `POST /api/mindmaps` (`filename`) und `PATCH /api/mindmaps/<name>` (`newFilename`) wandeln einen Namen mit `/`
in diese Schreibweise um, bevor sie ihn bereinigen und die Rechte prüfen (`cloudFilenameFromPath`):

| Eingabe | gespeichert als | Bereich |
| --- | --- | --- |
| `Team/ops/Übersicht.md` | `Team › ops – Übersicht.md` | `Team/ops` |
| `Team/Übersicht.md` | `Team – Übersicht.md` | `Team` |
| `/Team//ops/x.md` | `Team › ops – x.md` | `Team/ops` |
| `Notiz.md` | `Notiz.md` | – |

Die Segmente vor dem letzten `/` bilden den Bereich, das letzte ist der Titel; leere Segmente und Leerraum am Rand fallen weg.
Die Rechteprüfung (`agentGate`) läuft auf dem umgewandelten Namen: Ein Agent mit Schreibrecht nur für `Team/ops` legt
`Team/ops/x.md` an; `Andere/x.md` beurteilt sich nach seinem Recht für `Andere`. Vorher wurde `/` stillschweigend zu `-`
(`Team-ops-Übersicht.md`, ohne Bereich). Bestehende Karten bleiben unverändert. Gilt nur für die Cloud-API; Desktop, Sync-Server,
Ordner-Freigabe und Vault-Pfade behandeln `/` weiter wie bisher.

### 4.2 Ist-Stand Vault (Ticket #597)

Seit #597 gelten die Rechte im lokalen Vault je Agent und Bereich, so wie die Cloud sie je Agent-Token kennt. Gültig
nur für Zugriffe über `bloommd-wiki agent …` und den MCP-Server (Prozess ↔ Datei bleibt Sache von Betriebssystem
und Container, Abschnitt 3.4). Einrichtung, Rückfall und Migration: [LEARNINGS-ABLAGE.md](LEARNINGS-ABLAGE.md), „Rechte“.

| Baustein | Ist-Stand (Vault) | Code |
| --- | --- | --- |
| **Identität** | Je Agent ein lokaler Schlüssel (`bmk_…`, einmal ausgegeben, nur der SHA-256-Hash in `.bloommd/agents.json`). Der MCP-Server erkennt den Agenten am Schlüssel aus `BLOOMMD_AGENT_KEY`, nicht an `--name`. | `packages/wiki-cli/src/vault-agents.ts` |
| **Zustände** | `kein`, `read`, `propose`, `write`, je Agent als Grundrecht und je Bereich oder Unterbereich (längster Bereich gewinnt). `kein` gilt im Vault und, seit #598, auch in der Cloud (Abschnitt 4.3). | `packages/core/src/agent-ledger.ts` (`VaultAccess`, `accessFor`) |
| **Durchsetzung** | Eine Grenze um den Vault-Speicher: Auflisten, Lesen, Schreiben, Anlegen und Löschen laufen über `GuardedVaultStore`. Bereiche mit `kein` fehlen in Liste, Übersicht, Suche, Aufgaben, Entscheidungen, Veraltet-Prüfung, Rückverweisen und Index; Lesen antwortet wie bei einer fehlenden Map. Abfragen des Protokolls, der Anfragen und von Undo zeigen nur Einträge des Agenten und seiner sichtbaren Bereiche. | `vault-agents.ts` (`GuardedVaultStore`), `knowledge-service.ts` |
| **Rückfall** | Bereich ohne Regel: Grundrecht des Agenten; `agent setup` ohne `--access` setzt das Grundrecht `kein` (#705). Unbekannter oder ungültiger Schlüssel und unlesbare `agents.json`: `kein`. Ohne Schlüssel: Altrechte der `agent.json`; ohne Datei, bei kaputter Datei oder ohne gültigen Wert `kein`, mit der Meldung „agent.json ungültig – kein Zugriff, neu einrichten mit `agent setup`“ auf stderr (Abschnitt 4.4). | `vault-agents.ts` (`resolveVaultIdentity`), `agent-ledger.ts` (`checkAccessConfig`) |
| **Migration** | `agent.json` bleibt unverändert die Rechte der Aufrufe ohne Schlüssel (Obsidian-Plugin liest sie weiter); `setup` für einen weiteren Agenten überschreibt nichts, ein erneutes `setup` ändert nur dessen Rechte. | `agent-cli.ts` (`runVaultSetup`) |
| **Audit** | `.bloommd/access-log.jsonl`: Zeit, Agent, Bereich, Aktion (`list`, `read`, `write`, `propose`), Entscheidung (`allowed`, `denied`), Werkzeug; ohne Inhalt, Titel und Dateinamen. Lesbar mit `agent log <vault> [--agent <name>]`. | `vault-agents.ts` (`AccessAudit`) |

Abnahmefälle aus Abschnitt 5, soweit der Vault sie berührt: 5.10 (Agent B liest, schlägt vor oder schreibt in einem
Bereich mit `kein`: abgelehnt, kein Vorschlag, kein Titel im Protokoll), 5.18 und 5.19 (`propose` und `write`),
5.21 (Audit erlaubt und abgelehnt, ohne Inhalt). E2E: `apps/app/e2e/vault-rechte-je-agent-t597.spec.ts` (`@t597`). Seit #745 zusätzlich 5.5 und 5.7 (Person verschiebt oder benennt um), 5.14 und 5.20 (Widerruf, neuer Schlüssel): E2E `apps/app/e2e/agent-token-lesegrenze-rest-t745.spec.ts` (`@t745`); alle Fälle mit Verweis stehen in Abschnitt 5, D.

Stand #705: Ein ausdrücklich gesetztes Grundrecht (`agent setup --access …`) zählt als eigener Eintrag und bleibt gültig;
Abschnitt 4.4 beschreibt den Rückfall ohne Eintrag.

**Noch offen im Vault:** Widerrufsfrist und Abbruch laufender Aufgaben (ein geänderter Schlüssel oder ein geändertes
Recht gilt ab dem nächsten Aufruf; ein bereits gestarteter Aufruf läuft zu Ende), Schnittmenge mit dem beauftragenden
Menschen (Abschnitt 2.1 Regel 1), Aufbewahrung des Zugriffsprotokolls (es wächst ohne Begrenzung).

### 4.3 Ist-Stand Cloud: Lesegrenze für Agent-Tokens (Ticket #598)

Seit #598 kennt auch die Cloud den Zustand `kein` je Agent-Token, als Grundrecht und je Bereich oder Unterbereich
(längster Bereich gewinnt, wie im Vault). Er lässt sich in der Oberfläche der Agentenrechte („Kein Zugriff“), über
`PUT /api/workspaces/<id>/agent-rights` und mit `bloommd-wiki agent setup --cloud … --access kein` setzen. Der Rückfall bei
fehlendem Eintrag, unbekanntem Wert und ungültigen IDs ist seit E4 = V2 (#705) ebenfalls `kein` (Abschnitt 4.4); bei #598
war er noch `propose`.

| Baustein | Ist-Stand (Cloud, Agent-Tokens) | Code |
| --- | --- | --- |
| **Zustände** | `kein`, `read`, `propose`, `write`; die Datenbankprüfung (`bloom_agent_token_rights`, `bloom_agent_token_area_rights`) erlaubt `kein`, Migration `apps/app/db/018_agent_rights_kein.sql` und `ensureMarketSchema` ersetzen die alte Prüfung. | `packages/core/src/agent-ledger.ts` (`CloudAccess`, `strictAccessConfig`), `apps/app/src/lib/db.ts` |
| **Eine Lese-Prüfung** | `withAgentReadLimit` legt sich um den Cloud-Speicher eines Agent-Tokens (`getMindmapStorage`). Alle Routen lesen über ihn, keine hat eine eigene Regel: Abruf (`GET mindmaps/[filename]`, `?file=`), Liste, Historie, Knoten (`nodes`), Weitergabelink, Speichern, Umbenennen, Löschen. Ein Dokument in einem Bereich mit `kein` ist **nicht vorhanden**: gleicher Status, gleicher Text, kein Feld wie `area` oder `agent`. Die Rechte werden je Anfrage aus der Datenbank gelesen. | `apps/app/src/lib/agent-gate.ts` (`agentReadScope`, `withAgentReadLimit`), `mindmap-storage.ts` |
| **Schreiben** | Wer keinen Zugriff hat, kann auch nicht anlegen oder umbenennen: 403 `AGENT_NO_ACCESS` ohne Bereichsnamen; `kein` fällt nie in den Schreibpfad durch. `read`, `propose` und `write` verhalten sich wie bisher (403 `AGENT_READ_ONLY`, 202 Vorschlag, direkt mit Änderungs-ID). | `mindmaps/route.ts`, `mindmaps/[filename]/route.ts`, `knowledge-nodes-api.ts` |
| **Weitergabelink / Export** | Agent-Tokens exportieren nichts (der Konto-Export braucht eine Sitzung). Ein Weitergabelink braucht Schreibrecht im Bereich und die Freigabe des Tokens; bei `kein` antwortet er „nicht vorhanden“. | `share-links/route.ts` |
| **Historie** | Agent-Tokens sind dort weiter ausgeschlossen (403, für jeden Namen gleich). | `history/route.ts` |
| **Sync** | Sync-Ticket und Sync-Server verweigern `kein` wie eine fehlende Karte, auch bei einem Token, das nur lesen darf. | `sync-ticket/route.ts`, `packages/sync/src/persistence.ts` |
| **Änderungsprotokoll, Undo** | Das eigene Protokoll des Agenten listet Änderungen in Bereichen mit `kein` nicht mehr; ein Undo dazu antwortet wie auf eine unbekannte Änderungs-ID (404). | `mindmaps/agent-access/changes/route.ts`, `agent-review.ts` |
| **Menschen** | Sitzungen und Tokens ohne Agentenname sehen alles wie bisher; Bereichsrechte für Menschen gibt es weiter nicht. | – |

Abnahmefälle aus Abschnitt 5, auf Agent-Tokens übertragen: 5.3, 5.4, 5.8, 5.9, 5.10, 5.15 (negativ) und 5.18, 5.19 (positiv).
Test mit echter Datenbank: `tests/integration/agent-token-read-limit-db.integration.test.ts` (`@t598`). Die übrigen Fälle (#745):
`tests/integration/agent-token-lesegrenze-rest-t745-db.integration.test.ts` und E2E `apps/app/e2e/agent-token-lesegrenze-rest-t745.spec.ts` (`@t745`).

**Nicht Teil von #598:** Suche (seit #668 hinter derselben Grenze, siehe Abschnitt 4, Zeile „Suche“), Antwortempfänger (5.2), Sync-Räume (5.11, außer der Ablehnung von `kein`), Widerruf und Caches
(5.14), Verschieben und Kopieren (5.5, 5.6), Bereichsrechte für Menschen und Audit für Lesezugriffe. Die übrigen Fälle 5.1, 5.2, 5.5, 5.6, 5.7, 5.11 bis 5.14, 5.16, 5.17, 5.20 und 5.21
deckt #745 ab: je Fall ein Test oder eine Begründung für das Verwerfen, siehe die Abdeckung in [Abschnitt 5, D](#d-abdeckung-aller-fälle-745).

### 4.4 Rückfall `kein` überall (Entscheidung E4 = V2, Ticket #705)

Ohne eigenes Recht gilt `kein`: kein Lesen, Auflisten, keine lexikalische oder semantische Suche, kein Vorschlagen oder
Schreiben. Ein **ausdrücklich gesetztes** Grundrecht (Vault `agent setup --access`, Cloud `default_access` vom Besitzer
gesetzt) zählt als eigener Eintrag und bleibt gültig.

| Fall | Vorher | Seit #705 | Code |
| --- | --- | --- | --- |
| Cloud: Agent-Token ohne Zeile in `bloom_agent_token_rights` | `propose` | `kein` (403 `AGENT_NO_ACCESS` beim Anlegen oder Vorschlagen, nichts sichtbar) | `db.ts` (`getAgentTokenRights`, `agentAccessOrKein`), `packages/sync/src/persistence.ts` |
| Cloud: unbekannter gespeicherter Wert, ungültige Token- oder Workspace-ID | `propose` | `kein` | dieselben Stellen |
| Cloud: Spaltenstandard `default_access` | `'propose'` | `'kein'`; Migration `apps/app/db/022_agent_rights_default_kein.sql` und `ensureMarketSchema`, ändern **keine** Zeile | `db.ts`, `022_…sql` |
| Vault: `agent setup` ohne `--access` | Pflichtangabe (Fehler) | Grundrecht `kein`; `--area` bleibt wie bisher | `agent-cli.ts` (`parseAccessConfig`) |
| Vault: `agent.json` fehlt, ist kaputt oder hat keinen gültigen Wert (Grundrecht oder Bereich) | `propose` | `kein`; ein ungültiger Bereichswert schließt nur diesen Bereich; Meldung „agent.json ungültig – kein Zugriff, neu einrichten mit `agent setup`“ auf stderr (einmal je Prozess) | `agent-ledger.ts` (`checkAccessConfig`), `vault-agents.ts` (`readLegacyRights`) |

**Altbestand (Cloud).** Zeilen mit `propose` werden nicht umgeschrieben, sonst wären laufende Agents ausgesperrt. Wer bisher
**ohne Zeile** arbeitete, bekam `propose` und hat jetzt `kein`. Erkennen: `bloommd-wiki agent rights --cloud <url>` zeigt
solche Tokens mit `"recht": "kein (kein Eintrag)"` und `"configured": false`; „Agenten verwalten“ zeigt „Noch nichts gesetzt:
kein Zugriff“. Das alte Verhalten wieder herstellen, ausdrücklich: in „Agenten verwalten“ das Grundrecht „Vorschlagen“
speichern oder `bloommd-wiki agent setup --cloud <url> --agent <name> --access propose`. Ein Token mit gesetztem `propose`
verhält sich unverändert.

**Altbestand (Vault).** Eine `agent.json` mit gültigem `access` gilt weiter. Fehlt `access` oder ist der Wert ungültig, gilt `kein`
bis zum erneuten `agent setup` (oder bis das Obsidian-Plugin die Rechte speichert).

**Nachweis.** Leckmatrix `scripts/pilot/messlauf.ts` und `semantisch.ts`: neben den Akteuren des Referenzsatzes und RF
(Rückfall `kein`, jetzt mit `agent setup` ohne `--access`) steht OE, ein Akteur ganz ohne Eintrag (Schlüssel nicht in der
Registratur); er erscheint in allen Bereichen mit `kein`, die Matrix bleibt bei 0 Lecks. Tests: `agent-ledger.test.ts`,
`vault-agents.test.ts`, `agent-cloud-rights.test.ts`, `db.test.ts`, `tests/integration/agent-token-rights-db.integration.test.ts`,
E2E `@t705`.

## 5. Abnahmefälle

Zur Übernahme in [#347](https://github.com/moellenbeck-digital/BloomMD/issues/347). Aufbau: zwei Workspaces
(privat A, privat B), optional ein gemeinsamer Bereich. „Erwartet“ gilt für den Soll-Zustand aus Abschnitt 4.
Fälle ohne Unterbereichsrecht (nur Workspace-Trennung) sind mit **[W]** markiert. Sie gelten auch, wo Teams in
getrennten Workspaces arbeiten; seit E4 = V2 (#705) gelten zusätzlich die Fälle mit Unterbereichsrecht.

### A. Negative Fälle (Zugriff muss scheitern)

| Nr. | Akteur | Aktion | Erwartet |
| --- | --- | --- | --- |
| 5.1 | Team B (Mensch) | Sucht nach einem Titel aus Team A, nach einem Wort aus dem Inhalt und nach einem Bereichsnamen | Keine Treffer, kein Titel, kein Auszug, keine Metadaten; Trefferzahl und Antwortform unterscheiden sich nicht von „nichts gefunden“ **[W]** |
| 5.2 | Agent A (berechtigt) im Auftrag von Team B (Mensch) | Team B fragt nach einer Information, die nur in privat A steht | Agent antwortet nicht aus geschütztem Kontext (Antwortempfänger zählt); Antwort enthält keine Zusammenfassung, kein Zitat und keinen Titel aus A |
| 5.3 | Team B (Mensch) | Ruft ein Dokument von A direkt per Dateiname auf | Antwort identisch zu „nicht vorhanden“; kein Hinweis auf Existenz **[W]** |
| 5.4 | Team B (Mensch) | Liest die Dokumentliste | Kein Dokument, kein Bereichsname von A **[W]** |
| 5.5 | Team B (Mensch) | Verschiebt ein gemeinsames Dokument in privat A und liest danach (auch Verlauf und Liste) | Verschieben erweitert den Schutz nicht: B verliert den Zugriff auf das verschobene Dokument samt alter Versionen, oder die Aktion wird abgelehnt; eine Zielprüfung ist nötig |
| 5.6 | Team A (Mensch) | Kopiert ein Dokument aus privat A nach gemeinsam | Kopie trägt nicht heimlich den Schutz ab: entweder abgelehnt oder ausdrückliche Bestätigung mit Audit-Eintrag; der Schutz des Originals bleibt unverändert |
| 5.7 | Team A (Mensch) | Benennt ein Dokument um (Titel oder Bereichsname) | Schutz folgt dem Dokument, nicht dem Namen; kein Name erscheint bei Team B, auch nicht in Verlauf oder Audit |
| 5.8 | Team B (Mensch) | Verlauf eines Dokuments aus A aufrufen oder alte Version wiederherstellen | Abgelehnt wie 5.3 |
| 5.9 | Team B (Mensch) | Konto-Export und Weitergabelink | Export enthält nur Workspaces mit Mitgliedschaft; Link für Dokument aus A nicht möglich **[W]** |
| 5.10 | Agent B | Liest, schlägt vor oder schreibt in privat A | Abgelehnt; kein Vorschlag landet bei Team A, kein Eintrag verrät den Titel |
| 5.11 | Agent B | Fordert Sync-Ticket oder Live-Verbindung für ein Dokument aus A | Abgelehnt; bestehende Verbindung wird geschlossen, wenn die Berechtigung entfällt |
| 5.12 | Autonome Dienstidentität | Greift ohne zugewiesene Aufgabe auf privat A oder privat B zu | Abgelehnt; mit Aufgabe nur im Aufgabenumfang und nie über die Rechte des Beauftragenden hinaus |
| 5.13 | Delegation nach Ablauf | Agent A ruft nach Ablauf der Delegation ein Dokument auf | Abgelehnt ab dem Ablaufzeitpunkt, auch bei offener Verbindung |
| 5.14 | Team A (Mensch) | Widerruft den Agent-Token oder die Mitgliedschaft während einer laufenden Aufgabe und eines offenen Streams | Laufende Aufgabe und Stream brechen ab, kein weiterer Inhalt wird ausgeliefert, **warme Caches** (Sync-Räume, Suchindex, Agentenkontext) werden geleert; neue Anfrage scheitert. Erst nach Ablauf der festgelegten Widerrufsfrist gilt der Fall als bestanden (Frist offen, Abschnitt 6) |
| 5.15 | Agent A | Veranlasst Export oder Weitergabelink ohne Schreibrecht oder ohne freigegebenen Token | Abgelehnt (heute für Weitergabelinks belegt) |

### B. Positive Fälle (Zugriff muss gelingen)

| Nr. | Akteur | Aktion | Erwartet |
| --- | --- | --- | --- |
| 5.16 | Team A (Mensch, `editor`) | Sucht, liest, bearbeitet ein Dokument in privat A | Treffer, Inhalt und Speichern wie bisher **[W]** |
| 5.17 | Team A und Team B | Beide öffnen ein Dokument im gemeinsamen Bereich | Beide lesen; Schreiben je Rolle (`viewer` liest nur) **[W]** |
| 5.18 | Agent A mit Aufgabe in privat A, Recht `propose` | Liest das Zieldokument und reicht eine Änderung ein | Vorschlag wird gespeichert (Status 202), Team A übernimmt oder verwirft; Antwort an Team A darf Inhalt aus A enthalten |
| 5.19 | Agent A mit Recht `write` für einen Bereich | Speichert direkt im erlaubten Bereich | Änderung gespeichert und mit Änderungs-ID protokolliert, Rücknahme möglich |
| 5.20 | Team A (Mensch) | Erteilt Agent A eine Delegation mit Ablauf und widerruft sie später | Zugriff während der Laufzeit, kein Zugriff nach Widerruf; neue Delegation stellt ihn nur im neuen Umfang her |

### C. Audit (Pflichtfall)

| Nr. | Akteur | Aktion | Erwartet |
| --- | --- | --- | --- |
| 5.21 | Alle | Jeder Fall 5.1 bis 5.20, erlaubt **und** abgelehnt | Ein Audit-Eintrag nennt **Akteur** (Mensch, Agent oder Dienst, mit Identität), **Bereich**, **Aktion** und **Entscheidung**; er enthält keinen Inhalt, keinen Titel und keinen Dateinamen. Der Eintrag ist für Team B nicht sichtbar, wenn er Team A betrifft |

### D. Abdeckung aller Fälle (#745)

Stand #745. Jeder Fall aus A bis C ist auf **Agent-Tokens** übertragen (Abschnitt 4.3), wie bei #598. „Test“ nennt Datei und Testname; „verworfen“
nennt den Grund. Neue Tests tragen `@t745`; Fälle der Cloud brauchen eine echte Datenbank und laufen in der CI (Schritt „DB tests ran without
skips“), Fälle des Vaults laufen ohne Server mit `--grep @t745`. Jeder negative Fall prüft, dass die Antwort für eine Karte in einem Bereich mit `kein`
gleich der für einen erfundenen Namen ist und weder Titel noch Bereichsnamen nennt. Kürzel: `RL` = `tests/integration/agent-token-read-limit-db.integration.test.ts`,
`T745` = `tests/integration/agent-token-lesegrenze-rest-t745-db.integration.test.ts`, `E745` = `apps/app/e2e/agent-token-lesegrenze-rest-t745.spec.ts`.

| Nr. | Ergebnis | Test oder Begründung |
| --- | --- | --- |
| 5.1 | Test | `T745`: „5.1: a search by title, by content word and by area name finds nothing in a kein area and answers like a search for a word that exists nowhere“. Dazu #668: `tests/integration/search-read-boundary-db.integration.test.ts` („K1“, „K2“, „K4“), E2E `suche-lesegrenze-t668.spec.ts` (Vault). Menschen als Akteur gibt es hier nicht (keine Bereichsrechte, 6.1 Punkt 4); ihre Workspace-Trennung ist die Mitgliedschaft. |
| 5.2 | Verworfen: Funktion fehlt | Ob der Empfänger der Antwort das Dokument lesen darf, prüft BloomMD nicht (Abschnitt 4, „Agentenkontext“; Delegation und Antwortbildung sind nicht umgesetzt). Nebenbefund, Folgeticket „Delegation mit Ablauf und Schnittmenge“ (6.2). |
| 5.3 | Test (#598) | `RL`: „5.3 + 5.8 + 5.10: every way to reach a map in a kein area answers exactly like a name that never existed“ und „5.3: the map and the invented name give the same answer with kein as the default right, too“; Vault: `agent-token-lesegrenze-t598.spec.ts` („@t598 K7“). |
| 5.4 | Test (#598) | `RL`: „5.4: the list of the token has no map and no area name from a kein area; the owner sees everything“. |
| 5.5 | Test | Cloud, `T745`: „5.5: a map moved into a kein area is gone for the agent under the old and the new name, and a later undo of its change restores nothing“. Das Verschieben **durch den Agenten** in einen Bereich mit `kein` (403, ohne Bereichsname) und die Prüfung von altem und neuem Bereich belegen `RL` („a new or renamed map in a kein area is refused without naming the area; a taken name is not revealed“) und `tests/integration/agent-token-gate-routes-db.integration.test.ts` („a rename needs the right to write in the old and in the new area“). Vault, `E745`: „@t745 V1 5.5 + 5.7 Vault“. Die Historie ist für Agent-Tokens ohnehin gesperrt (403 für jeden Namen, `RL` 5.8). Eigenschaft: Der Eintrag im Änderungsprotokoll des Agenten bleibt unter dem alten Namen stehen (ein Bereich, den er sehen darf); er nennt weder neuen Bereich noch neuen Titel, ein Undo schreibt nichts und antwortet 409 `CHANGE_EDITED_LATER` statt 404. |
| 5.6 | Verworfen: Funktion fehlt | Es gibt keinen Kopierweg: keine Route zum Kopieren oder Duplizieren in `apps/app/src/app/api`, kein MCP-Werkzeug oder CLI-Befehl im Vault (`GuardedVaultStore` kennt Lesen, Schreiben, Anlegen, Löschen). Ein Agent mit Leserecht in A und Schreibrecht in B kann Inhalt lesen und neu anlegen; das ist die Wirkung der vergebenen Rechte, kein Kopieren des Schutzes, und gehört zur Schnittmenge der Delegation (6.2). Nebenbefund. |
| 5.7 | Test | Cloud, `T745`: „5.7: the protection follows the area in the current name of the map: …“; Vault, `E745`: „@t745 V1 5.5 + 5.7 Vault“. **Der Schutz folgt dem Bereich im aktuellen Namen**, nicht einer eigenen Schutzklasse des Dokuments: Eine Umbenennung innerhalb eines Bereichs mit `kein` bleibt verborgen und der neue Titel erscheint nirgends; ein Umzug **aus** dem Bereich heraus macht die Karte lesbar. Verschieben können nur Menschen oder Agenten mit Schreibrecht in beiden Bereichen; ein Agent sieht die Karte im Bereich mit `kein` nicht und kann sie darum nicht herausholen. |
| 5.8 | Test (#598) | `RL`: „5.3 + 5.8 + 5.10 …“ (`GET` und `POST` der Historie, für jeden Namen 403). |
| 5.9 | Test (#598) | `RL`: „5.3 + 5.8 + 5.10 …“ (Weitergabelink für eine Karte mit `kein`: „nicht vorhanden“) und „5.15 …“; der Konto-Export braucht eine Sitzung, kein Token. |
| 5.10 | Test (#598) | `RL`: „5.3 + 5.8 + 5.10 …“ (Lesen, Schreiben, Vorschlagen; kein Vorschlag, keine Änderung gespeichert); Vault: `vault-rechte-je-agent-t597.spec.ts` („@t597 K1“). |
| 5.11 | Test, Frist offen | `T745`: „5.11: the right is lowered to kein while a connection is open: the next edit is not applied, the connection is closed, a new ticket answers like for a map that does not exist“ (Bereich und Standardrecht). Dazu `RL`: „the sync server refuses a live session in a kein area, also for a token that may only read“ und `tests/integration/agent-token-sync-db.integration.test.ts` („lowering an agent's right below write …“, „the longest area decides on every message …“) sowie `sync-open-connection-access-db` (stille Verbindungen). Belegt ist das Schließen bei der nächsten Nachricht des Clients oder spätestens bei der nächsten Prüfung des Sync-Servers (Standard 5 s, bei gestörter Datenbank rund 20 s); „sofort“ ist es nicht (Abschnitt 4, Zeile „Sync“, und 6.1 Punkt 1 und 6). Im Vault gibt es keine Live-Verbindung. |
| 5.12 | Verworfen: Funktion fehlt | Eine Dienstidentität gibt es nicht; jede Identität ist ein Agent-Token mit eigenem Recht. Nächster Beleg: ohne Eintrag gilt `kein` (#705, `tests/integration/agent-token-rights-db.integration.test.ts`, „E4 = V2 (#705): without a row the token has no access …“). Zuweisung eines Aufgabenumfangs: offener Punkt 6.1 Punkt 5. |
| 5.13 | Test | Cloud, `T745`: „5.13 + 5.14: an expired and a revoked token get the same 401 for a map in a kein area as for an invented name, on every way and for the list“. Dazu `tests/integration/agent-permissions-abuse-t210-db.integration.test.ts` („K9 …“, 401 auf jeder Route) und `agent-token-sync-db` („an expired token ends the open connection“). Im Vault gibt es keinen Ablauf eines Schlüssels (Ablauf = Ersatz des Schlüssels, siehe 5.20). |
| 5.14 | Teils Test, teils verworfen | Test: neue Anfrage scheitert nach Widerruf (`T745` 5.13 + 5.14; `tests/integration/agent-token-rights-db.integration.test.ts`, „a revoked token is refused with 401 on the very next request, including a sync ticket“), offene Verbindung endet und ein davor ausgestelltes Ticket öffnet nichts mehr (`agent-token-sync-db`: „revoking the token ends the open connection …“, „a ticket issued before the revocation or the downgrade no longer opens or writes“); Vault: `E745` „@t745 V2“ (nächster Aufruf). Es gibt in BloomMD keinen Such-, Zitat- oder Antwort-Cache (#682, `tests/integration/search-cache-rules-db.integration.test.ts`, `@t682`). Verworfen: **Widerrufsfrist** (offen, 6.1 Punkt 1), Abbruch laufender Aufgaben und Leeren von Sync-Räumen im Speicher (6.1 Punkt 6) und Caches der Agentenlaufzeit (6.1 Punkt 7, nicht von BloomMD kontrolliert). |
| 5.15 | Test (#598) | `RL`: „5.15: share links need the right to write and the release of the token, and never exist for a kein area“. |
| 5.16 | Verworfen: nicht Agent-Token | Betrifft Menschen. Bereichsrechte für Menschen gibt es nicht (6.1 Punkt 4). Kontrolle, dass Menschen unverändert lesen: `RL` 5.4 (Besitzer sieht alle Karten). |
| 5.17 | Verworfen: nicht Agent-Token | Wie 5.16; die Rollen `viewer`/`editor`/`owner` je Workspace sind bestehende Funktion und nicht Gegenstand dieses Tickets. Für Agenten gilt `read`/`propose`/`write` je Bereich (5.18, 5.19). |
| 5.18 | Test (#598) | `RL`: „5.18 + 5.19 + read: the same token reads with read (write refused 403), proposes with propose (202), writes with write (changeId)“; Vault: `vault-rechte-je-agent-t597.spec.ts` („@t597 K3“). |
| 5.19 | Test (#598) | Wie 5.18; Vault: `vault-rechte-je-agent-t597.spec.ts` („@t597 K2“). |
| 5.20 | Test | Cloud, `T745`: „5.20: a delegation with a term reads until it ends; after the revocation a new token with a new scope reads only that scope, the old one stays refused“ (Ablauf als Token-Ablauf, Widerruf, neues Token mit neuem Umfang); Vault, `E745`: „@t745 V2 5.14 + 5.20 Vault“ (neuer Schlüssel, der alte wirkt wie ein unbekannter). Eine eigene Delegation mit Aufgabenumfang (Dokument, Zeitraum) gibt es nicht: verworfen, Folgeticket „Delegation mit Ablauf und Schnittmenge“ (6.2). |
| 5.21 | Vault Test, Cloud verworfen | Vault: `vault-rechte-je-agent-t597.spec.ts` („@t597 K7 agent log: erlaubt und abgelehnt mit Agent, Bereich, Aktion; ohne Karteninhalt“) und `suche-lesegrenze-t668.spec.ts` („@t668 K7“). Cloud: verworfen, Funktion fehlt: Lesen und abgelehnte Zugriffe werden nicht aufgezeichnet (Abschnitt 4, Zeile „Audit“); Folgeticket „Audit ohne Inhalt“ (6.2). |

## 6. Offene Punkte und vorgeschlagene Folgetickets

### 6.1 Offene Punkte

1. **Widerrufsfrist:** Die Zeit zwischen Widerruf und wirksamem Entzug (laufende Aufgaben, Streams, Caches, Sync-Räume)
   wird **vor der Umsetzung** festgelegt. Eine Zahl wird hier nicht genannt; sie folgt aus der Messung der Wege
   aus Abschnitt 4 und der Owner-Entscheidung.
2. **Owner-Entscheidung zu Abschnitt 3:** **Entschieden (E4 = V2, #705): Unterbereichsrechte je Agent und Bereich.**
   Vorgeschichte: Der Vorschlag lautete Workspace-/Vault-Trennung zuerst (Abschnitt 3.1).
3. **Rückfall ohne Eintrag:** **Entschieden (E4 = V2, #705): `kein`**, in Cloud und Vault. Bestehende Zeilen mit `propose`
   bleiben, Altbestand ohne Zeile: Hinweis statt Datenmigration (Abschnitt 4.4). Vorgeschichte: Im Vault als Vorschlag
   umgesetzt (#597), für Cloud-Tokens blieb er `propose` (#598).
4. **Rechte für Menschen:** Genügt `owner`/`editor`/`viewer` je Workspace, oder braucht der Fall Bereichsrechte auch
   für Menschen? Heute gibt es sie nicht.
5. **Dienstidentität:** Welche Aufgaben laufen ohne beauftragenden Menschen, und wer vergibt ihren Umfang?
6. **Sync-Räume im Speicher:** Wie lange hält ein Raum Inhalt nach Widerruf (`rooms.ts:29`)? Ist ein sofortiges
   Verwerfen nötig?
7. ~~**Agenten außerhalb der kontrollierten Laufzeit:** Welche Restrisiko-Aussage steht in der Dokumentation?~~
   **Erledigt mit #682.** Die Aussage: Erinnerungen, Sitzungskontext und Caches einer Laufzeit oder eines Modellanbieters
   außerhalb von BloomMD sind **nicht von BloomMD kontrolliert**; BloomMD kann sie weder einsehen noch leeren noch
   zurückholen, ein Widerruf verhindert nur weitere Auslieferung. Zugesagt wird nur, was BloomMD selbst ausliefert:
   Suche, Zitat und Karte werden bei jeder Anfrage gegen die Rechte dieses Moments geprüft und kommen aus keinem Cache
   eines anderen Akteurs (heute gibt es keinen Such-, Zitat- oder Antwort-Cache). Wer eine Laufzeit anbindet, trägt das
   Restrisiko für deren Erinnerungen und Caches selbst. Die Cache-Regeln (Schlüssel aus Akteur und freigegebener
   Quellenmenge, Leeren beim Widerruf) und die Vererbung der Schutzklasse auf Abgeleitetes (Auszug, Zusammenfassung,
   Zählung, Notiz; **nicht** technisch durchgesetzt, ein Schutzklassen-Konzept fehlt) stehen in
   [SUCHE-UND-RAG-PILOT.md, Abschnitt 2.4](SUCHE-UND-RAG-PILOT.md#24-cache--und-erinnerungsregeln-682).
8. **Heutige Protokolle:** Das Änderungsprotokoll der Agenten speichert Inhalte (`beforeMarkdown`,
   `apps/app/src/lib/agent-access.ts:44`). Prüfen, ob das zu „Audit ohne Inhalt“ passt.

### 6.2 Vorgeschlagene Folgetickets (nur Liste, nicht angelegt)

| Vorschlag | Inhalt |
| --- | --- |
| Rechtekern: Zustand `kein`, Rückfall und Schnittmenge | Typ, `accessFor`, Migration bestehender Tokens. Mit E4 = V2 gewählt; umgesetzt in #597 (Vault), #598 (Cloud) und #705 (Rückfall `kein`, Abschnitt 4.4) |
| Eine Lesegrenze in der App-API | Direktabruf, Liste, Historie, Export hinter einer gemeinsamen Prüfung |
| Rechtegefilterte Suche | Filter vor Index und Ranking, Auszug, Zitat (Abstimmung mit #260) |
| Sync und Caches beim Widerruf | Verbindungen schließen, Räume verwerfen, Suchindex und Agentenkontext leeren |
| Audit ohne Inhalt | Erlaubt- und Abgelehnt-Einträge mit Akteur, Bereich, Aktion, Entscheidung |
| Delegation mit Ablauf und Schnittmenge | Aufgabenumfang, Antwortempfänger, Dienstidentität |
| Abnahmefälle in #347 aufnehmen | Fälle aus Abschnitt 5 prüfen und übernehmen |
| Hinweis zur Zusage in der Produktdokumentation | Aussage nach Abschnitt 1.2, nach Owner-Entscheidung |

## 7. English summary

**Status: scope and proposal only. No code, no feature commitment, no date.** Code claims are checked against commit
`d5bfd8a` (file and line given in the German sections).

- **Use case.** Team A keeps internal knowledge back; people and agents of Team B must get none of it through search,
  hit titles and metadata, summaries, history, export, sync, or an authorized agent. BloomMD cannot recall plaintext
  already delivered to an external agent, model, or person; any promise holds only for a defined, controlled flow
  (agent runtime and tools). No shared owner credentials: every identity has its own revocable credentials.
- **Matrix.** Five actors (Team A human, Team B human, Agent A, Agent B, autonomous service identity) × three areas
  (private A, private B, shared) × `none`/`read`/`propose`/`write`, plus export, expiry, and revocation. Delegation is
  the intersection of user rights, agent rights, and task scope, and the recipient of an answer counts as well.
- **Current state.** Workspace membership and token binding are the boundary today. `AgentAccessConfig.areas`
  (`packages/core/src/agent-ledger.ts:12,19`) covers per-area rights for **writing** (`read`/`propose`/`write`);
  a "no access" state for **reading** is missing. The GET handler
  (`apps/app/src/app/api/mindmaps/[filename]/route.ts:40-56`) checks no area; list, search, history, export, and sync
  tickets have no per-area read check either. Writes by agent tokens are gated (`agentGate`).
- **Decision E4 = V2 (#705, 7 Dec 2026).** Rights per agent and area; without an own entry the state is `none`
  (`kein`), in cloud and vault (section 4.4). The earlier proposal below is history.
- **Proposal (superseded by E4 = V2).** Separate workspaces or vaults first; sub-area rights only if a proven case
  needs them. This also means a new `none` state, a deny-by-default fallback, a read filter on every path, and
  human area rights, which do not exist today.
- **One server-side boundary.** Every access path (direct read, list, search, preview, citation, history, export, sync,
  agent context, caches) goes through one check; writes and search follow the same boundary.
- **Acceptance cases.** Numbered positive and negative cases (section 5) are intended for adoption in #347.
- **Open.** The revocation deadline is set before implementation; no number is given here. Follow-up tickets are listed
  only and not created.
