# Agenten-Workflow: Scope und Vorschlag (Ticket #266)

**Status: Scope-Dokument und Vorschlag. Keine Funktionszusage, kein Termin, kein Produktivcode.**
Alle Zahlen (Takt, Budget, Fristen) sind Vorschläge und warten auf die Entscheidung des Owners. Die Fälle in
Abschnitt 9 und der Testaufbau in Abschnitt 10 sind zur Übernahme in
[#347](https://github.com/moellenbeck-digital/BloomMD/issues/347) vorgesehen; dieses Dokument legt keine Tests an.
Planung: W3/Backlog, [#415](https://github.com/moellenbeck-digital/BloomMD/issues/415) und der lokale
Markdown-Kern haben weiter Vorrang.

Stand der Code-Aussagen: **Commit `cc53287`** (`main`, 29.11.2026). Jede Aussage zum Ist-Zustand nennt Datei und
Zeile; ändert sich der Code, gilt die Zeile dieses Commits. „Belegt“ heißt: im Code gefunden und gelesen. „Fehlt“
heißt: dort nicht gefunden (Suche nach `dry run`, `dryRun`, Zeitplanung und `assertRateLimit` in `apps`, `packages`
und `plugins`; Suche nach Aufrufern der genannten Funktionen). Roadmap-Einordnung: Thema 8 in
[WISSENSPLATTFORM-ROADMAP.md](WISSENSPLATTFORM-ROADMAP.md). Rechtegrundlage:
[RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md) (#262), Suche:
[SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md) (#260); beide werden **verlinkt, nicht kopiert**. Abhängigkeiten:
[#32](https://github.com/moellenbeck-digital/BloomMD/issues/32) (Aufgaben),
[#36](https://github.com/moellenbeck-digital/BloomMD/issues/36) (Agenten-Epic),
[#111](https://github.com/moellenbeck-digital/BloomMD/issues/111) (Agent-Rechte). Diese Tickets bleiben unverändert.

**Grundsatz.** Der Agent **schlägt vor, ein Mensch entscheidet, jede Entscheidung ist protokolliert und
zurücknehmbar.** Der Agent bekommt für diesen Ablauf nie das Recht, selbst zu schreiben, selbst freizugeben oder
Rechte zu ändern.

## Inhalt

1. [Gewählte Aktion](#1-gewählte-aktion)
2. [Auslöser](#2-auslöser)
3. [Rechte](#3-rechte)
4. [Zustandsübergänge](#4-zustandsübergänge)
5. [Dry Run, Budget und Limits](#5-dry-run-budget-und-limits)
6. [Eskalation an einen Menschen](#6-eskalation-an-einen-menschen)
7. [Audit](#7-audit)
8. [Rücknahme](#8-rücknahme)
9. [Negativfälle](#9-negativfälle)
10. [Prüfbarer Ablauf](#10-prüfbarer-ablauf)
11. [Offene Punkte und vorgeschlagene Folgetickets](#11-offene-punkte-und-vorgeschlagene-folgetickets)
12. [English summary](#12-english-summary)

## 1. Gewählte Aktion

### 1.1 Die eine Aktion

**Ablaufprüfung.** Ist das Datum `stale_after` einer Map überschritten, schlägt der Agent genau eine von drei
Folgeaktionen vor. Ein Mensch gibt sie frei oder lehnt sie ab:

| Aktion | Änderung an der Map (nur Frontmatter) | Voraussetzung im Vorschlag |
| --- | --- | --- |
| **Erneuern** | `stale_after` neu setzen (Vorschlag: Freigabetag plus 90 Tage, wie die Learnings-Vorlage in [LEARNINGS.md](LEARNINGS.md)); `status` und `verified` bleiben unverändert | Beleg, dass der Inhalt weiter gilt |
| **Ausmustern** | `status: veraltet` | Beleg oder Begründung, dass der Inhalt nicht mehr gilt |
| **Ersetzen** | `status: ersetzt` und `replaced_by` mit dem Pfad des Nachfolgers (`replaced_by` ist nur zusammen mit `ersetzt` erlaubt, `packages/core/src/knowledge.ts:628`) | Nachfolger benannt, lesbar und selbst nicht ausgemustert |

Der Agent ändert **nie** den Inhalt der Map und schreibt **nie** `verified`: Bestätigen bleibt beim Menschen
([LEARNINGS.md](LEARNINGS.md), Abschnitt „Lebenszyklus“, Punkt `bestätigt`). Fehlt ein Beleg, gibt es **keinen**
Vorschlag, sondern eine Eskalation (Abschnitt 6): ein Vorschlag „Erneuern“ ohne Beleg wäre eine
Verlängerung auf Zuruf und entwertet das Ablaufdatum.

Wie der Agent zum Beleg kommt (Suche, Modell, Quellenabgleich), liegt in der Agentenlaufzeit außerhalb der App
([#262, Abschnitt 3.4](RECHTE-UND-DELEGATION.md#34-vertrauensgrenzen-und-verantwortliche-komponenten)) und ist **nicht**
Teil dieses Dokuments. Geprüft wird nur, dass der Vorschlag Aktion, Begründungscode und Beleg trägt und dass ein
Mensch entscheidet.

### 1.2 Nutzen und Begründung

- **Der Nutzen ist messbar und klein.** Abgelaufene Maps fallen aus der Standardsuche (`isKnowledgeRetired`,
  `packages/core/src/knowledge.ts:822`), ohne dass jemand sie erneuert oder ausmustert. Das Wissen schrumpft
  unbemerkt. Heute holt niemand die Liste ab; die Ablaufprüfung macht aus „abgelaufen“ eine Entscheidung mit Beleg.
- **Sie nutzt nur Vorhandenes.** Erkennen (`KnowledgeService.stale`), Vorschlag mit Freigabe (Agent-Token-Vorschläge),
  Bereichsrechte, Änderungsprotokoll und Undo gibt es (1.4). Neu wären Auslöser, Budget, Dry Run, Eskalation und die
  Wiederholungssperre.
- **Sie ist klein und umkehrbar.** Jede Aktion ändert höchstens zwei bis drei Frontmatter-Felder. Eine falsche
  Freigabe ist mit einer Rücknahme behoben (Abschnitt 8); nichts wird gelöscht.
- **Sie braucht keine neue Rechte-Entscheidung.** Sie läuft mit einem **ausdrücklich gesetzten** Recht `propose` und
  der Freigabe durch den Owner, also mit dem, was heute schon durchgesetzt wird (3.1). Ohne Eintrag gilt seit
  E4 = V2 (#705) `kein`; der Token sieht dann nichts.
- **Sie lässt sich ohne Modell prüfen.** Auslöser, Zustände, Rechte und Negativfälle sind deterministisch; nur der
  Beleg im Vorschlag kommt aus der Agentenlaufzeit.

### 1.3 Was nicht dazugehört

| Nicht Teil des Piloten | Warum |
| --- | --- |
| **Inhaltliche Änderungen an Maps** (Korrigieren, Zusammenführen, Umschreiben) | Der Ablauf beweist Freigabe und Rücknahme an der kleinsten Änderung. Inhaltsänderungen brauchen eine Prüfung des Inhalts, nicht des Datums |
| **Dubletten, Widersprüche, Zusammenführung** | Eigene Aktionen des Wissenslebenszyklus (Thema 7 der Roadmap), nicht dieselbe Entscheidung |
| **Übergabe zwischen Agenten** | Ein Agent, ein Token. Mehrere Agenten bräuchten Regeln für gegenseitige Rechte |
| **Direktes Schreiben durch den Agenten** (Recht `write`) | Es würde die Freigabe umgehen (3.1). Für diesen Ablauf verboten |
| **Neuer Auslöser „bei Änderung“** | Ein Ablaufdatum läuft durch Zeitablauf ab, nicht durch eine Änderung (2.1). Folgeticket (Abschnitt 11) |
| **Benachrichtigungskanäle** (E-Mail, Push, Chat) | Der Pilot nutzt, was es gibt (6.1); neue Kanäle sind ein eigenes Ticket |
| **Mehrere Workspaces oder Vaults je Lauf** | Ein Lauf arbeitet in genau einem Workspace; Rechte und Budget gelten dort |
| **Eigene Rechtegrenze** | Der Workflow nutzt die vorhandene Grenze. Entschieden ist E4 = V2 (#705): Unterbereichsrechte je Agent und Bereich, Rückfall `kein` ([#262, Abschnitt 3](RECHTE-UND-DELEGATION.md#3-entscheidung-vorschlag)) |
| **Implementierung, Zeitplaner, Dienst** | Reine Doku |

### 1.4 Ist-Zustand im Code

Stand `cc53287`. Pfade relativ zum Repository.

| Baustein | Ist | Fundstelle |
| --- | --- | --- |
| Trust-Felder und Lebenszyklus | **Belegt.** Sechs Status (`neu`, `bestätigt`, `veraltet`, `ersetzt`, `unbestätigt`, `verworfen`); `stale_after`, `verified`, `replaced_by`, `scope` sind schreibbar. Ausgemustert gelten `veraltet`, `ersetzt`, `verworfen` | `packages/core/src/knowledge.ts:561`, `:566`, `:573-582` |
| Ablauf berechnen | **Belegt.** `knowledgeLifecycle` setzt `expired`, wenn `stale_after` vor „heute“ liegt; `isKnowledgeRetired` gilt für abgelaufene und ausgemusterte Maps | `knowledge.ts:810-823` |
| Abgelaufene finden | **Belegt, mit Lücken.** `KnowledgeService.stale()` listet Maps mit `stale_after` ≤ heute (optional plus `days`), älteste zuerst, mit `daysOverdue`; MCP-Werkzeug `bloommd_stale`. Die Liste **filtert den Status nicht**: eine Map mit `veraltet` und altem Datum steht weiter drin. „Heute“ ist das **UTC-Datum** (`now.toISOString().slice(0, 10)`). Es gibt keine Serverroute dafür, nur den Dienst im `wiki-cli` | `packages/wiki-cli/src/knowledge-service.ts:489-511`, `:267-269`; `knowledge-mcp.ts:94` |
| Frontmatter per Agent schreiben | **Belegt.** `bloommd_update_map` mit `status`, `stale_after`, `verified`, `replaced_by`; `version` schützt vor Überschreiben („changed since version“). In der Cloud ist das ein Speichern des **ganzen Dokuments**, das abgelehnt wird, solange die Map offen ist | `knowledge-service.ts:726-741`; `apps/app/src/lib/agent-review.ts:36` |
| Rechte je Bereich | **Belegt.** `read`/`propose`/`write`; die längste passende Bereichsregel gewinnt; ohne Eintrag galt `propose` (Stand dieser Belege; seit E4 = V2, #705, gilt `kein`) | `packages/core/src/agent-ledger.ts:99`, `:186-204`; `apps/app/src/lib/db.ts:5148-5150,5160`; Tabelle `bloom_agent_token_area_rights` in `apps/app/db/009_agent_token_rights.sql:16` |
| Gate je Aufruf | **Belegt.** Recht des Tokens wird bei **jedem** Aufruf aus der Datenbank gelesen: `read` → 403 `AGENT_READ_ONLY`, `propose` → Vorschlag mit Status 202, `write` → direkt | `apps/app/src/lib/agent-gate.ts:39-69`; `apps/app/src/app/api/mindmaps/[filename]/route.ts:89-95` |
| Vorschlag speichern | **Belegt.** `createAgentTokenProposal` legt Vorschlag (ganzes Markdown, Basisversion, `summary`, `reason`, `source`) und Protokolleintrag `proposed` in **einer** Transaktion an und veröffentlicht ein Ereignis. **Keine Prüfung auf einen schon offenen Vorschlag für dieselbe Map** | `apps/app/src/lib/db.ts:5511-5537`; `agent-access.ts:8-29`; `009_agent_token_rights.sql:27-48` |
| Freigeben und Ablehnen | **Belegt.** Nur Workspace-Owner (`OWNER_REQUIRED`); Agent-Tokens nie (`AGENT_FORBIDDEN`). Freigabe schreibt über den Sync-Server und prüft die Basisversion: bei Abweichung 409 `AGENT_PROPOSAL_CONFLICT`, außer der Owner setzt `overwrite` ausdrücklich | `agent-review.ts:59-74`, `:87-109`, `:111-116`; Route `apps/app/src/app/api/workspaces/[workspaceId]/agent-token-proposals/[proposalId]/route.ts` |
| Vorschau für den Owner | **Teils.** `describeProposal` liefert `stale` und eine Überschriften-Differenz (`outlineDiff`, höchstens 60 Zeilen). Sie vergleicht **Knoten**; ob eine reine Frontmatter-Änderung darin sichtbar wird, ist **nicht belegt** (Frontmatter-Zeilen werden beim Zerlegen übersprungen, `packages/core/src/obsidian-markdown.ts:153-161`) | `agent-review.ts:76-81`; `agent-ledger.ts:269-284` |
| Änderungsprotokoll | **Belegt.** `bloom_agent_token_changes`: Ereignis (`written`, `proposed`, `approved`, `rejected`, `undone`, …), Herkunft, Werkzeug, Dateiname, Bereich, `summary`, `reason`, `source`, Prüfer, Version danach. **Enthält auch den Inhalt vor der Änderung** (`before_markdown`) für Undo, nur für die neuesten 300 je Token | `009_agent_token_rights.sql:55-80`; `db.ts:5146`, `:5290-5311` |
| Undo | **Belegt.** Owner darf jede Änderung zurücknehmen, ein Agent nur eigene direkte Änderungen und nur im Rahmen seines Rechts; scheitert, wenn die Map seither geändert wurde (`CHANGE_EDITED_LATER`) | `agent-review.ts:127-164`; Routen `apps/app/src/app/api/mindmaps/agent-access/{changes,undo}/route.ts`, `.../workspaces/[workspaceId]/agent-log/[changeId]/route.ts` |
| Audit-Ereignisse | **Teils.** Freigabe, Ablehnung, Undo und Rechteänderung erzeugen Ereignisse mit Kennungen, ohne Inhalt. **Der Vorschlag selbst** (`proposed`) erzeugt keinen Audit-Eintrag, nur einen Protokolleintrag | `db.ts:3434-3437`, `:5259`, `:5443`, `:5611` |
| Token ungültig | **Belegt.** Ein widerrufener oder abgelaufener Token wird bei der Anmeldung abgewiesen | `db.ts:3782-3792`, `:3856-3863` |
| Auslöser, Zeitplan | **Fehlt.** Kein Zeitplaner, keine Aufgabenwarteschlange für Token-Agenten; der Lauf müsste außerhalb der App starten | Suche nach Zeitplanung in `apps/app/src`, `packages/sync`, `packages/wiki-cli`, `packages/core` ohne Bezug zum Agenten |
| Dry Run | **Fehlt.** Kein Trockenlauf-Modus. Nur die Vorschau eines **schon gespeicherten** Vorschlags (siehe oben) | Suche `dry run`/`dryRun`: nur Treffer ohne Bezug (Warteliste, Testtage) |
| Budget, Limits | **Fehlt für Agenten-Schreibwege.** Kein Limit auf Speichern, Vorschlagen und offene Vorschläge je Token. Vorhanden sind 120 Verwaltungsaktionen je Stunde für den Owner (`agent-review.ts:66`) und 15 Aufträge je Stunde für den **anderen** Agentenweg (`apps/app/src/app/api/workspaces/[workspaceId]/agent-tasks/route.ts:37`) | `assertRateLimit` kommt in `apps/app/src/app/api/mindmaps/*` und `agent-gate.ts`/`agent-access.ts` nicht vor |
| Verantwortliche je Map | **Fehlt.** Kein Feld für Verantwortliche im Frontmatter der Trust-Felder (`KnowledgeFrontmatter`, `knowledge.ts:705-715`) | |
| Benachrichtigung | **Teils.** Neuer und entschiedener Vorschlag veröffentlichen ein Ereignis an angemeldete Workspace-Sitzungen. Mail oder Push dazu nicht gefunden | `db.ts:37`, `:5536`; `apps/app/src/app/api/workspaces/[workspaceId]/agent-events/route.ts` |

### 1.5 Passt der Kandidat?

**Ja, mit drei Einschränkungen. Es bleibt bei der Ablaufprüfung.**

1. **Zwei getrennte Vorschlagswege.** Das Ticket nennt `bloom_agent_proposals` und `bloom_agent_token_area_rights`.
   Beide gehören zu **verschiedenen** Wegen:
   - *Workspace-Agent* (`bloom_agent_tasks`, `bloom_agent_proposals`, `apps/app/db/007_workspace_agents.sql`): ein
     **Mensch** beauftragt den Agenten, höchstens 15 Aufträge je Stunde; ein Editor oder Owner entscheidet; Status
     `stale` ist vorgesehen und wird gesetzt (`db.ts:1914-1947`). **Keine** Bereichsrechte, **kein** Änderungsprotokoll
     mit Undo, **kein** Auslöser ohne Menschen ([ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt „Workspace Agents“).
   - *Agent-Token* (`bloom_agent_token_proposals`, `bloom_agent_token_changes`, `bloom_agent_token_area_rights`,
     `009_agent_token_rights.sql`): Bereichsrechte, Vorschlag, Freigabe nur durch den Owner, Protokoll und Undo.

   **Gewählt ist der Agent-Token-Weg**, weil nur er Bereichsrechte, Protokoll und Undo mitbringt. Der
   Workspace-Agent-Weg liefert Vorbilder: das Stundenlimit für Aufträge (5.3) und den Status `stale` für einen
   überholten Vorschlag (4).
2. **Die Lücken sind real** und stehen in der Tabelle 1.4: Zeitplan, Dry Run, Budget, Wiederholungssperre, Eskalation
   und eine Statusfilterung der Stale-Liste fehlen. Der Pilot beschreibt sie als Soll, er behauptet sie nicht als vorhanden.
3. **Der Vorschlag ist heute das ganze Dokument.** Eine Frontmatter-Änderung ersetzt die komplette Map und wird nur
   freigegeben, wenn die Map in der Zwischenzeit unverändert und nicht geöffnet ist (4, Fälle 9.4 und 9.9). Das ist für
   den kleinen Fall richtig und für größere Aktionen eine Grenze (Abschnitt 11).

## 2. Auslöser

### 2.1 Takt und Art des Auslösers

| Auslöser | Vorschlag | Begründung |
| --- | --- | --- |
| **Periodisch** | Einmal täglich, **06:00 Uhr Europe/Berlin** (Vorschlag) | Ein Ablaufdatum hat Tagesgenauigkeit (`stale_after` ist ein Datum, `knowledge.ts:810-818`). Häufigere Läufe finden nichts Neues |
| **Manuell** | Der Owner startet einen Lauf, mit Wahl **Dry Run** oder **Echtlauf** | Zum Ausprobieren, nach Rechteänderung und zur Wiederholung nach einem Abbruch |
| **Bei Änderung** | **Nicht Teil des Piloten** | Ein Ablauf entsteht durch Zeit, nicht durch Bearbeiten. Eine Änderung, die `stale_after` in die Vergangenheit setzt, ist ein Randfall; sie fällt beim nächsten täglichen Lauf auf (Folgeticket in Abschnitt 11) |

Der periodische Auslöser ist eine **Dienstidentität ohne eigene Inhaltsrechte**
([#262, Abschnitt 2.1](RECHTE-UND-DELEGATION.md#21-zustand-je-akteur-und-bereich), letzte Zeile der Matrix): Sie
stößt den Lauf an, der Lauf arbeitet mit dem Token des Workflow-Agenten und dessen Rechten.

Zeitzone: **Ist** rechnet `stale()` mit dem UTC-Datum (`knowledge-service.ts:267-269`). Zwischen 00:00 und 01:00 bzw.
02:00 Uhr Ortszeit weicht der Tag ab. Soll: ein Datum für Lauf und Anzeige (offener Punkt 11.1.4).

### 2.2 Mehrfachauslösung und Idempotenz

**Schlüssel eines Vorgangs:** `Workspace + Dokument-ID + stale_after-Wert zum Zeitpunkt der Erkennung`.

| Fall | Soll-Verhalten |
| --- | --- |
| Zweiter Lauf, während der erste läuft | Es läuft **ein** Lauf je Workspace (Sperre). Der zweite endet sofort mit „Lauf läuft schon“, ohne Eintrag im Vorgang |
| Neuer Lauf, Vorschlag zur Map ist noch offen | Kein zweiter Vorschlag; der offene bleibt. Der Lauf zählt ihn als „wartet auf Entscheidung“ |
| Vorschlag wurde abgelehnt | Für **denselben** Schlüssel kein neuer Vorschlag am selben Tag. Ab dem Folgetag höchstens **ein** neuer Vorschlag je Woche und Map (Vorschlag), damit eine Ablehnung nicht täglich wiederkehrt |
| Vorschlag angewendet | Der Schlüssel ändert sich (`stale_after` neu) oder die Map ist ausgemustert: kein neuer Vorgang |
| Map zwischenzeitlich ausgemustert | Wird nicht mehr erkannt (Soll-Filter auf Status, siehe 1.4) |
| Lauf bricht ab und startet neu | Setzt am Schlüssel an; bereits gespeicherte Vorschläge bleiben, nichts wird doppelt angelegt |

**Ist:** Es gibt keine Sperre und keinen Eindeutigkeitsschlüssel: `createAgentTokenProposal` legt jeden Vorschlag neu
an (`db.ts:5511-5537`, kein Index in `009_agent_token_rights.sql`). Die Idempotenz ist **neu zu bauen** (Abschnitt 11).

## 3. Rechte

Wer darf was? Alle Zellen sind **Soll**; der Ist-Zustand steht in 3.2. Die Rechte der Menschen folgen der Rolle im
Workspace (`owner`, `editor`, `viewer`, [#262, Abschnitt 3.3](RECHTE-UND-DELEGATION.md#33-was-das-für-die-wahl-zwischen-workspace-und-unterbereich-bedeutet)).

### 3.1 Matrix

| Akteur | Lauf auslösen | Erkennen (lesen) | Vorschlagen | Freigeben / Ablehnen | Zurücknehmen | Rechte und Token verwalten |
| --- | --- | --- | --- | --- | --- | --- |
| **Owner** (Mensch) | ja: manuell, Takt einstellen | ja | nein (kein Agent) | **ja** | **ja, jede Änderung** | ja |
| **Editor** (Mensch) | nein | ja (Rolle) | nein | **nein** | nein | nein |
| **Viewer** (Mensch) | nein | ja (Rolle) | nein | nein | nein | nein |
| **Workflow-Agent** (Agent-Token mit Namen, z. B. `ablaufpruefung`) | nein (er läuft nur im Lauf) | im Bereich: ab `read` | im Bereich: **nur bei `propose`** | **nie** | **nie** (auch nicht die eigenen angewendeten Vorschläge) | **nie** |
| **Dienstidentität** (Auslöser des Takts) | ja (nur den Start) | nein | nein | nein | nein | nein |
| **Andere Agent-Tokens** | nein | je Recht | nur im Rahmen des eigenen Rechts | nein | nur eigene direkte Änderungen | nein |

Regeln:

1. **Der Workflow-Agent hat höchstens `propose`.** `write` würde ohne Freigabe speichern
   (`apps/app/src/app/api/mindmaps/[filename]/route.ts:96-110`), `read` verbietet das Vorschlagen
   (`agent-gate.ts:63-65`). Der Token bekommt `propose` **ausdrücklich** nur für die Bereiche, die geprüft werden.
   Der Standard des Tokens ist ausdrücklich `read`. Ohne Eintrag gälte der Rückfall `kein` (E4 = V2, #705; 3.2);
   der Agent sähe dann nichts.
2. **Die Freigabe liegt beim Owner.** Heute entscheidet nur der Owner über Vorschläge von Agent-Tokens
   (`agent-review.ts:71`). Ob ein Bereichsverantwortlicher oder Editor freigeben darf, ist offen (11.1.2).
3. **Der Agent verwaltet sich nicht selbst.** Agent-Tokens sind von der Verwaltung ausgeschlossen
   (`agent-review.ts:63`), damit sie ihre Rechte nicht erweitern.
4. **Kein Owner-Token.** Ein Token ohne Agentennamen handelt als sein Besitzer und wird nicht begrenzt
   (`agent-gate.ts:5-9`). Der Workflow-Agent nutzt **nie** ein solches Token und nie die Sitzung eines Menschen
   ([#262, Abschnitt 1.2](RECHTE-UND-DELEGATION.md#12-was-bloommd-zusagen-kann-und-was-nicht)).
5. **Delegation = Schnittmenge.** Der Agent darf nur, was der Token im Bereich erlaubt **und** der Auftrag des Laufs
   umfasst (Workspace, Bereich, Zeitraum). Berechnet wird bei jedem Aufruf (`agent-gate.ts:39-43`).
6. **Widerruf wirkt sofort auf neue Aufrufe.** Ein widerrufener oder abgelaufener Token wird abgewiesen
   (`db.ts:3782-3792`); der Lauf endet `abgebrochen` (Fall 9.7).

### 3.2 Ist und Anschluss an #111 und #262

- **Ist:** Die Rechte `kein`/`read`/`propose`/`write` gelten je Agent und Bereich (E4 = V2, #705). Eine Lesegrenze je
  Bereich gibt es seit #597 (Vault) und #598 (Cloud): Bei `kein` ist eine Map für den Agenten nicht vorhanden
  ([#262, Abschnitte 4.2 und 4.3](RECHTE-UND-DELEGATION.md#4-eine-serverseitige-grenze)). Der Rückfall ohne Eintrag ist
  `kein` ([#262, Abschnitt 4.4](RECHTE-UND-DELEGATION.md#44-rückfall-kein-überall-entscheidung-e4--v2-ticket-705)). Stand vor #597/#598/#705: Lesen war nicht nach Bereich begrenzt, der Rückfall
  war `propose` (`agent-ledger.ts:186-194`, `db.ts:5148-5150`, Zeilen dieses alten Stands).
- **Folge für den Pilot:** Er kann in einem Workspace mit geschützten Unterbereichen laufen, wenn diese Bereiche für
  den Token auf `kein` stehen. Der Token bekommt ausdrücklich Standard `read` und `propose` nur in den geprüften
  Bereichen.
  Den Bereichsfilter `area` setzt der Aufrufer (`knowledge-service.ts:489-497`); er ist **keine** Rechtegrenze. Die
  Grenze setzen die Rechte des Tokens. Vorgeschichte: Vor #597/#598 sollte der Pilot nur in einem Workspace laufen, in
  dem alle Maps für den Agenten lesbar sein dürfen (Workspace-Trennung, Vorschlag in #262, Abschnitt 3.1).
- **Anschluss an #111:** Agent-Rechte je Bereich sind die Grundlage dieses Ablaufs; neu ist nur die **Vorgabe** an den
  Owner, den Workflow-Token auf `propose` und Standard `read` zu setzen, und die Prüfung dieser Einstellung vor dem
  ersten Echtlauf (5.1, Zeile „Ergebnis der Vorabprüfung“).

## 4. Zustandsübergänge

Ein **Vorgang** ist eine Ablaufprüfung einer Map (Schlüssel aus 2.2). Zustände:

| Zustand | Bedeutung |
| --- | --- |
| `erkannt` | `stale_after` liegt vor dem Tag des Laufs, Status nicht ausgemustert, kein offener Vorgang zum Schlüssel |
| `geprüft` | Dry Run hat Aktion, Begründungscode und Beleg berechnet; **nichts gespeichert** |
| `vorgeschlagen` | Vorschlag liegt beim Owner (`pending`) |
| `angewendet` | Der Owner hat freigegeben **und** die Änderung ist gespeichert |
| `abgelehnt` | Der Owner hat abgelehnt (mit Grund) |
| `hinfällig` | Die Map wurde nach der Basisversion geändert oder ist nicht mehr abgelaufen; der Vorschlag wird nicht angewendet |
| `zurückgenommen` | Eine angewendete Änderung wurde rückgängig gemacht |
| `eskaliert` | Ein Mensch muss entscheiden, ohne dass ein Vorschlag vorliegt oder ein Vorschlag zu lange offen ist |
| `abgebrochen` | Der Lauf endete vor Ergebnis (Budget, Widerruf, Zeitüberschreitung, Fehler) |

Im Ist-Zustand fallen „freigegeben“ und „angewendet“ zusammen: `approveAgentTokenProposal` schreibt und schließt den
Vorschlag in einem Schritt (`agent-review.ts:87-109`). Scheitert das Schreiben, bleibt der Vorschlag `pending`
(Fall 9.9). Der Pilot führt deshalb **keinen** eigenen Zustand „freigegeben“.

Pro Übergang: **Auslöser**, **Berechtigter**, **Audit-Eintrag**. „Ist“ nennt, was heute geschrieben wird; „Soll“
ergänzt den Eintrag, den der Pilot braucht (Felder in Abschnitt 7).

| Nr. | Übergang | Auslöser | Berechtigter | Audit-Eintrag (Ist / Soll) |
| --- | --- | --- | --- | --- |
| Ü1 | – → `erkannt` | Lauf (Takt oder manuell) findet eine abgelaufene Map ohne offenen Vorgang | Workflow-Agent (ab `read`) | Ist: keiner (Lesen wird nicht protokolliert). Soll: `workflow.erkannt` im Laufbericht mit Lauf-ID und Anzahl, ohne Titel |
| Ü2 | `erkannt` → `geprüft` | Dry Run (jeder Lauf beginnt damit) | Workflow-Agent | Ist: –. Soll: Zeile im Laufbericht je Vorgang (Aktion, Begründungscode), nichts im Änderungsprotokoll |
| Ü3 | `geprüft` → `vorgeschlagen` | Echtlauf, Beleg vorhanden, Budget frei (5), kein offener Vorgang | Workflow-Agent mit `propose` im Bereich | Ist: Protokolleintrag `proposed` (Agent, Werkzeug, Datei, Bereich, `summary`, `reason`, `source`) plus Ereignis `token.proposal.created`, **kein** Audit-Ereignis (`db.ts:5511-5537`). Soll: zusätzlich Audit `workflow.vorgeschlagen` |
| Ü4 | `vorgeschlagen` → `angewendet` | Owner gibt frei (ohne `overwrite`) | **Owner** | Ist: Protokoll `approved` (Herkunft `approved`, Prüfer, Version danach, Inhalt davor für Undo) und Audit `agent.token.proposal_approved` (`db.ts:5574-5612`) |
| Ü5 | `vorgeschlagen` → `abgelehnt` | Owner lehnt ab (Grund wählbar) | **Owner** | Ist: Protokoll `rejected` und Audit `agent.token.proposal_rejected` (`agent-review.ts:111-116`) |
| Ü6 | `vorgeschlagen` → `hinfällig` | Basisversion der Map weicht ab, Map nicht mehr abgelaufen oder ausgemustert; erkannt bei Freigabe oder im Folgelauf | Owner (Ist) / Lauf (Soll, nach Entscheidung 11.1.3) | Ist: Status `stale` ist im Schema und in `finishAgentTokenProposal` vorgesehen (`009_agent_token_rights.sql:47`, `db.ts:5574-5612`), **kein Aufrufer gefunden**; der Eintrag würde als `rejected` mit „Marked outdated“ protokolliert. Soll: Audit `workflow.hinfällig` mit Ursache |
| Ü7 | `angewendet` → `zurückgenommen` | Owner nimmt zurück (Abschnitt 8) | **Owner** | Ist: Protokoll `undone` und Audit `agent.token.change_undone` (`db.ts:5424-5445`). Die ursprüngliche Zeile bekommt `undone_at` |
| Ü8 | `erkannt`/`geprüft` → `eskaliert` | Kein Beleg, Konflikt der Aktion (z. B. Nachfolger ebenfalls abgelaufen) oder Budget erschöpft vor dem Vorschlag | Workflow-Agent (meldet) | Ist: –. Soll: `workflow.eskaliert` mit Grundcode |
| Ü9 | `vorgeschlagen` → `eskaliert` | Vorschlag ist länger als die Frist offen (6.2) | Lauf (meldet) | Ist: –. Soll: `workflow.eskaliert` mit Stufe |
| Ü10 | `eskaliert` → `vorgeschlagen`/`abgelehnt`/Ende | Ein Mensch entscheidet oder ändert die Map selbst | Owner | Soll: `workflow.eskalation_geschlossen`; ändert der Mensch die Map von Hand, erkennt der Folgelauf den neuen `stale_after` und beginnt keinen Vorgang |
| Ü11 | beliebig (vor `vorgeschlagen`) → `abgebrochen` | Token widerrufen oder abgelaufen, Budget (5.3), Laufzeit überschritten, Fehler, Dry-Run-Pflicht verletzt | System | Ist: Widerruf erzeugt keinen Eintrag im Protokoll. Soll: `workflow.abgebrochen` mit Grundcode; bereits gespeicherte Vorschläge bleiben |

Nicht erlaubte Übergänge (jeweils mit Fehler, ohne Änderung): `abgelehnt` → `angewendet`, `zurückgenommen` →
`angewendet` (neuer Vorschlag nötig), `angewendet` → `abgelehnt`, Freigabe durch den Agenten, Rücknahme durch den
Agenten.

```text
erkannt ──Ü2──► geprüft ──Ü3──► vorgeschlagen ──Ü4──► angewendet ──Ü7──► zurückgenommen
   │               │                 │   │
   │               │                 │   └─Ü5──► abgelehnt
   │               │                 └─Ü6──► hinfällig
   └─Ü8────────────┴─► eskaliert ◄──Ü9──┘          (Ü11: jederzeit vor „vorgeschlagen“ → abgebrochen)
```

## 5. Dry Run, Budget und Limits

### 5.1 Was der Dry Run zeigt

Der Dry Run **schreibt nichts**: kein Vorschlag, kein Protokolleintrag, kein Ereignis, keine Änderung an einer Map.
Er endet mit einem **Laufbericht** für den Owner. Jeder Lauf beginnt mit dem Dry Run; ein Echtlauf wendet seinen
Bericht an (Ü2 vor Ü3).

Pro Vorgang zeigt der Bericht:

| Feld | Inhalt |
| --- | --- |
| Vorgangsschlüssel | Dokument-ID und `stale_after` (Schlüssel aus 2.2) |
| Bereich | Bereich der Map und das Recht des Tokens dort (muss `propose` sein) |
| Stand heute | `stale_after`, `daysOverdue`, aktueller Status |
| Vorgeschlagene Aktion | `erneuern`, `ausmustern` oder `ersetzen`; neuer Status, neues `stale_after`, `replaced_by` |
| Begründungscode | Aus einem festen Katalog (z. B. `beleg-gilt-weiter`, `beleg-gilt-nicht-mehr`, `nachfolger-benannt`, `kein-beleg`) |
| Beleg | Verweis auf die Quelle (Quelle, Version oder Pfad), kein Auszug aus dem Inhalt |
| Basisversion | Version der Map, auf der der Vorschlag beruht |
| Ergebnis der Vorabprüfung | Recht ausreichend, Map nicht geöffnet, kein offener Vorgang, Budget frei, Token gültig |
| Verbrauch | Zähler gegen die Grenzen aus 5.2 |

Der Bericht zeigt **keine** Knoteninhalte der Map. Titel und Pfad dürfen im Bericht an den Owner stehen; im Audit
nicht (Abschnitt 7). Zusätzlich zeigt der Bericht, was beim **Echtlauf nicht** passieren würde (übersprungen mit
Grund), damit der Owner Lücken sieht.

**Ist:** kein Dry Run (1.4). Eine Annäherung ist die Vorschau eines gespeicherten Vorschlags (`describeProposal`).
Sie ersetzt den Dry Run nicht, weil dort schon ein Vorschlag liegt.

**Dry-Run-Pflicht (Vorschlag):** Die ersten **3 Läufe** je Workspace sind Dry Run; ein Echtlauf braucht eine ausdrückliche
Freigabe des Owners auf Grundlage des letzten Berichts. Ein Lauf nach Änderung der Rechte des Tokens beginnt wieder
mit einem Dry Run.

### 5.2 Obergrenzen (Zahlen sind Vorschlag)

| Grenze | Vorschlag | Zweck |
| --- | --- | --- |
| **Je Lauf**: gelesene Maps | höchstens 200 | begrenzt Last und Laufzeit |
| **Je Lauf**: neue Vorschläge | höchstens 10 | begrenzt, was der Owner an einem Tag prüfen muss |
| **Je Lauf**: Laufzeit | höchstens 10 Minuten | verhindert hängende Läufe |
| **Je Tag und Workspace**: Läufe | höchstens 3 (Takt plus zwei manuelle) | Schutz vor Dauerauslösung |
| **Je Tag und Workspace**: neue Vorschläge | höchstens 20 | wie oben |
| **Je Bereich**: gleichzeitig offene Vorschläge | höchstens 10 | ein Bereich überflutet den Owner nicht |
| **Je Token**: gleichzeitig offene Vorschläge | höchstens 30 | wartet der Owner zu lange, beginnt der Lauf nicht neu |
| **Je Map**: neue Vorschläge nach Ablehnung | höchstens 1 je Woche | siehe 2.2 |
| **Modell- und Werkzeugkosten je Lauf** | **offen** | entstehen in der Agentenlaufzeit außerhalb der App, BloomMD misst sie nicht (11.1.5) |

Reihenfolge bei Auswahl: **am längsten überfällige zuerst** (`daysOverdue` absteigend, wie `stale()` sortiert,
`knowledge-service.ts:511`), bei Gleichstand nach Pfad.

### 5.3 Was beim Überschreiten passiert

| Überschritten | Verhalten |
| --- | --- |
| Neue Vorschläge je Lauf oder je Tag | Der Lauf endet geordnet. Bereits gespeicherte Vorschläge bleiben. Der Rest bleibt `erkannt` und wartet auf den nächsten Lauf. Der Laufbericht nennt, wie viele Vorgänge offen blieben; der Lauf endet `abgebrochen` mit Grund `budget` (Ü11) |
| Offene Vorschläge je Bereich oder Token | Es entstehen **keine** neuen Vorschläge dieses Bereichs bzw. Tokens. Die Vorgänge bleiben `erkannt`. Nach 3 Läufen hintereinander ohne Entscheidung folgt Eskalation Stufe 2 (6.2) |
| Laufzeit | Lauf endet mit `abgebrochen`, Grund `zeit`; keine halbfertigen Vorschläge (ein Vorschlag wird in einer Transaktion gespeichert, `db.ts:5525-5535`) |
| Läufe je Tag | Weiterer Auslöser wird abgewiesen („Tageslimit erreicht“), ohne Lauf |
| Kosten | Offen; bis zur Entscheidung gilt die Laufzeitgrenze als Ersatz |

**Ist:** Es gibt serverseitig **keine** dieser Grenzen (1.4); die Zahlen müssten im Lauf (Agentenlaufzeit) und
zusätzlich serverseitig durchgesetzt werden, weil ein Agent seine eigene Begrenzung umgehen könnte. Der Vorschlag
orientiert sich an den vorhandenen Stundenlimits (15 Aufträge je Stunde, `agent-tasks/route.ts:37`).

## 6. Eskalation an einen Menschen

### 6.1 Wann, an wen, wie

| Anlass | Stufe | An wen | Kanal |
| --- | --- | --- | --- |
| Kein Beleg für eine Aktion | 1 | **Owner** des Workspace | Eintrag im Laufbericht und Ereignis an die angemeldete Workspace-Sitzung (heute vorhandener Weg, `db.ts:37`, `:5536`) |
| Konflikt der Aktion (Nachfolger ebenfalls abgelaufen oder ausgemustert) | 1 | Owner | wie oben |
| Vorschlag wartet länger als die Frist (6.2) | 1, dann 2 | Owner; Stufe 2 zusätzlich der **Brand-Chief-of-Staff** (Vorschlag) | wie oben; Stufe 2 mit sichtbarem Hinweis im Laufbericht |
| Budget erschöpft, Bereich übervoll (5.3) | 2 | Owner | Laufbericht |
| Token widerrufen mitten im Lauf | 2 | Owner | Laufbericht |

**Ist:** Es gibt **eine** Rolle, die entscheidet: den Owner (`agent-review.ts:71`). Verantwortliche je Map, Gruppen,
Vertretung und Mail oder Push gibt es nicht (1.4). Den Brand-Chief-of-Staff gibt es als Rolle im Team, nicht als
Rolle in der App; Stufe 2 ist deshalb ein Hinweis im Bericht, keine Zustellung.

### 6.2 Fristen und Verhalten ohne Antwort (Zahlen sind Vorschlag)

| Frist | Vorschlag | Folge ohne Antwort |
| --- | --- | --- |
| Vorschlag offen | **7 Tage** | Eskalation Stufe 1 (Erinnerung im Laufbericht) |
| Vorschlag offen | **14 Tage** | Eskalation Stufe 2; der Vorschlag bleibt offen |
| Vorschlag offen | **30 Tage** | Der Vorschlag wird `hinfällig` (Ü6, Grund `frist`). Die Map bleibt unverändert und gilt weiter als abgelaufen; ein neuer Vorgang folgt nach 2.2 |
| Eskalation ohne Vorschlag | **7 Tage** | Wiederholung im nächsten Laufbericht, höchstens einmal je Woche |

**Ohne Antwort passiert nie etwas an der Map.** Weder wird ein Vorschlag nach Fristablauf angewendet noch eine Map
automatisch ausgemustert oder erneuert. Schweigen ist keine Zustimmung. Dass abgelaufene Maps ohne Entscheidung
weiter aus der Standardsuche fallen, ist das Verhalten von heute (`knowledge.ts:822`).

## 7. Audit

### 7.1 Zu protokollierende Felder

Jede Entscheidung (erlaubt **und** abgelehnt) erzeugt einen Eintrag mit diesen Feldern:

| Feld | Inhalt |
| --- | --- |
| Zeit | Zeitstempel des Eintrags |
| Lauf-ID | Kennung des Laufs (Dry Run oder Echtlauf), zum Zusammenfassen |
| Vorgangsschlüssel | Dokument-ID und `stale_after`-Wert; **keine** Dateinamen |
| Übergang | Nummer aus Abschnitt 4 (Ü1 bis Ü11) und Zustand davor und danach |
| Akteur | Art (Mensch, Agent, Dienst) und Kennung: Token-ID und Agentenname bzw. Benutzer-ID |
| Auslöser | `takt`, `manuell` oder `owner-entscheidung` |
| Bereich | Bereich der Map |
| Aktion | `erneuern`, `ausmustern`, `ersetzen`; nur die **Feldnamen** der Änderung (`stale_after`, `status`, `replaced_by`), keine Werte außer Statuswörtern und Datum |
| Begründungscode | Code aus dem festen Katalog (5.1) |
| Version | Version der Map davor (Basis) und danach |
| Vorschlags-ID, Änderungs-ID | Verweise auf Vorschlag und Protokollzeile (für Undo) |
| Entscheidung | `erlaubt`, `abgelehnt`, `abgewiesen` plus Ablehnungscode (z. B. `recht`, `budget`, `konflikt`, `widerrufen`, `doppelt`) |
| Prüfer | Benutzer-ID des Owners (nicht der angezeigte Name) |

**Nicht protokolliert** (weder im Audit noch im Laufbericht an Dritte): Inhalt der Map, Knotentitel, Dateiname und
Bereichsname anderer Bereiche, Text des Belegs, freier Ablehnungstext, Token-Werte, Modell-Prompts und -Antworten.
Der Beleg bleibt im Vorschlag (`source`), den nur der Owner sieht.

### 7.2 Ist-Zustand und Lücken

- **Belegt:** Freigabe, Ablehnung, Undo und Rechteänderung erzeugen Audit-Ereignisse mit Kennungen und ohne Inhalt
  (`db.ts:5259`, `:5443`, `:5611`; Sicherheitsereignisse sind inhaltsfrei, [ARCHITECTURE.md](ARCHITECTURE.md),
  Abschnitt „Security Boundary“).
- **Lücke 1:** Der Vorschlag selbst, abgelehnte Zugriffe (403, 401) und ein Lauf ohne Vorschlag erzeugen keinen
  Audit-Eintrag ([#262, Abschnitt 4, Zeile Audit](RECHTE-UND-DELEGATION.md#4-eine-serverseitige-grenze)).
- **Lücke 2:** Das Änderungsprotokoll speichert **Inhalt**: `summary` und `reason` (vom Agenten, bis 300 bzw. 500
  Zeichen), den Dateinamen (trägt Bereich und Titel) und `before_markdown` (ganze Map vor der Änderung,
  `009_agent_token_rights.sql:55-80`, `agent-gate.ts:49-52`). Der Owner sieht das Protokoll, ein Agent nur seine
  eigenen Einträge (`db.ts:5389-5401`). Für „Audit ohne Inhalt“ passt das nur, wenn man das **Audit** (Kennungen) vom
  **Rücknahmespeicher** (Inhalt vor der Änderung) trennt. Der Pilot trennt sie: Das Audit nutzt nur die Felder aus 7.1;
  der Rücknahmespeicher bleibt der Speicher für Undo, nur für die neuesten 300 Änderungen je Token
  (`db.ts:5146`) und wird bei einem Undo geleert (`db.ts:5430`).
- **Lücke 3:** Freitext des Owners bei Ablehnung landet im Protokoll als `reason` (bis 500 Zeichen,
  `agent-review.ts:113`). Der Pilot sieht dafür Codes vor; der Freitext bleibt optional und außerhalb des Audits.

## 8. Rücknahme

### 8.1 Was zurückgenommen werden kann

| Gegenstand | Rücknahme | Wer | Ergebnis |
| --- | --- | --- | --- |
| **Angewendeter Vorschlag** (Ü4) | Zustand der Map vor der Änderung wird wiederhergestellt | **Owner** | Map hat Status und `stale_after` wie vorher und gilt wieder als abgelaufen; Protokoll `undone`, Audit `agent.token.change_undone`; der Vorgang ist `zurückgenommen`. Der nächste Lauf erkennt die Map wieder, aber nicht vor Ablauf der Wochensperre (2.2) |
| **Offener Vorschlag** | Wird nicht zurückgenommen, sondern **abgelehnt** (Ü5) | Owner | `abgelehnt` |
| **Direkte Änderung des Agenten** | Im Pilot **nicht vorgesehen**, weil der Agent nicht direkt schreibt | – | – |
| **Eskalation, Dry Run** | Nichts zu tun; sie ändern keine Map | – | – |

### 8.2 Grenzen

| Grenze | Verhalten (Ist belegt) |
| --- | --- |
| **Map seither geändert** | Rücknahme wird verweigert (409 `CHANGE_EDITED_LATER`): Es zählt die Version nach der Änderung (`agent-review.ts:135-138`). „Von Hand zurücknehmen“ ist dann der Weg; es gibt keine Teil-Rücknahme einzelner Felder |
| **Freigabe durch den Owner** | Hat der **Owner** den Vorschlag angewendet, darf der **Agent** das nicht zurücknehmen (`AGENT_UNDO_FORBIDDEN`, `agent-review.ts:129-132`); nur der Owner. Im Pilot hat der Agent ohnehin kein Rücknahmerecht (3.1) |
| **Bereits zurückgenommen** | 409 `CHANGE_UNDONE` (`agent-review.ts:133`) |
| **Zu alt** | Nur die neuesten **300** Änderungen je Token behalten ihren Zustand davor; ältere sind nicht zurücknehmbar (409 `CHANGE_NOT_UNDOABLE`, `agent-review.ts:134`, `db.ts:5146`) |
| **Map geöffnet** | Das Zurückschreiben ist ein Speichern des ganzen Dokuments und wird abgelehnt, solange die Map in BloomMD geöffnet ist (409 `SYNC_ROOM_ACTIVE`, `agent-review.ts:36`). Nach dem Schließen erneut versuchen |
| **Nicht zurückholbar** | Was nach der Freigabe schon gesucht, gelesen oder zitiert wurde (etwa dass die Map zeitweise ausgemustert war), holt die Rücknahme nicht zurück. Rücknahme stellt die Map wieder her, nicht die Vergangenheit |

Ergebnis einer erfolgreichen Rücknahme: Inhalt, Status und `stale_after` der Map sind **byte-gleich** mit dem Stand vor
der Freigabe (Soll-Prüfung in 10.3, Schritt R2); die Protokollzeile trägt `undone_at`.

## 9. Negativfälle

Jeder Fall nennt Akteur, Aktion und **erwartetes Ergebnis**. „Ist“ nennt, wo der Fall heute durchgesetzt ist
(Fundstelle) oder dass die Durchsetzung fehlt; **fehlt** heißt: der Fall ist bis zur Umsetzung nicht erfüllbar und
bleibt als Abnahmefall in #347 offen.

| Nr. | Fall | Aktion | Erwartetes Ergebnis | Ist |
| --- | --- | --- | --- | --- |
| 9.1 | **Fehlendes Recht** | Workflow-Agent mit `read` im Bereich versucht vorzuschlagen (`bloommd_update_map` mit Frontmatter) | 403 `AGENT_READ_ONLY`, kein Vorschlag, kein Protokolleintrag `proposed`, Map unverändert; Vorgang `eskaliert` (Grund `recht`) | Belegt: `agent-gate.ts:63-65`, `[filename]/route.ts:92`. Eintrag im Laufbericht fehlt |
| 9.2 | **Fehlendes Recht, andere Richtung** | Workflow-Agent mit `write` (falsch eingestellt) | Dry-Run-Vorabprüfung (5.1) erkennt das Recht `write`, **bricht den Echtlauf ab** (`abgebrochen`, Grund `recht`) und meldet es dem Owner; es wird nichts direkt gespeichert | **Fehlt.** Ist: `write` speichert direkt ohne Freigabe (`[filename]/route.ts:96-110`) |
| 9.3 | **Budget erschöpft** | Lauf hat 10 Vorschläge gespeichert, 5 weitere Vorgänge sind `erkannt` | Lauf endet geordnet; die 10 Vorschläge bleiben; die 5 bleiben `erkannt` und werden im Laufbericht gezählt (`budget`); kein elfter Vorschlag, auch nicht bei zweitem Auslöser am selben Tag über das Tageslimit | **Fehlt** (5.3) |
| 9.4 | **Konflikt, Version veraltet** | Ein Mensch ändert die Map nach dem Vorschlag; der Owner gibt frei | 409 `AGENT_PROPOSAL_CONFLICT`; die Map bleibt unverändert; der Vorschlag wird `hinfällig` oder abgelehnt; `overwrite` ist für diesen Ablauf **nicht vorgesehen**, weil es die Zwischenänderung mit dem alten Dokumentstand überschreiben würde (der Vorschlag ist das **ganze** Dokument, 1.5) | Belegt: `agent-review.ts:90-96`. `overwrite` ist technisch möglich; Verbot gilt als Vorgabe an den Owner, **nicht** erzwungen |
| 9.5 | **Abgelehnter Vorschlag** | Owner lehnt ab mit Grund | Zustand `abgelehnt`, Map unverändert, Protokoll `rejected`, Audit `agent.token.proposal_rejected`; **derselbe** Schlüssel erzeugt am selben Tag keinen neuen Vorschlag, danach höchstens einen je Woche; ein zweites Ablehnen desselben Vorschlags scheitert („nicht mehr verfügbar“) | Teils: Ablehnung und Eintrag belegt (`agent-review.ts:111-116`), Sperre fehlt (2.2) |
| 9.6 | **Rücknahme nach Fremdänderung** | Nach der Freigabe ändert ein Mensch die Map; der Owner versucht Undo | 409 `CHANGE_EDITED_LATER`; Map unverändert; kein Protokolleintrag `undone`; die Meldung nennt den Weg „von Hand“ | Belegt: `agent-review.ts:135-138` |
| 9.7 | **Doppelter Auslöser** | Takt und manueller Start laufen gleichzeitig oder zweimal hintereinander | Ein Lauf arbeitet; der zweite endet sofort („Lauf läuft schon“); zu **jeder** Map höchstens **ein** offener Vorschlag; nach dem zweiten Lauf gibt es nicht mehr Vorschläge als nach dem ersten | **Fehlt** (2.2). Ist: jeder Aufruf legt einen neuen Vorschlag an (`db.ts:5511-5537`) |
| 9.8 | **Agent-Token widerrufen** | Owner widerruft den Token während des Laufs | Der nächste Aufruf des Agenten scheitert (401); kein neuer Vorschlag; Lauf `abgebrochen` (Grund `widerrufen`); bereits gespeicherte Vorschläge bleiben `pending` mit Kennzeichnung „Token widerrufen“ und sind für den Owner prüfbar; keine Eskalation an einen Agenten | Teils: Abweisung belegt (`db.ts:3782-3792`); Kennzeichnung der Vorschläge und Laufbericht **fehlen** |
| 9.9 | **Map beim Freigeben geöffnet** | Owner gibt frei, während jemand die Map in BloomMD geöffnet hat | 409 `SYNC_ROOM_ACTIVE` („Map ist geöffnet“); Map unverändert; der Vorschlag bleibt `pending` (das Schreiben schlägt vor dem Schließen des Vorschlags fehl); erneut freigeben nach Schließen | Belegt: `agent-review.ts:36`, `:96-102` |
| 9.10 | **Freigabe durch Unberechtigte** | Editor oder Agent-Token ruft die Freigabe auf | Editor: 403 `OWNER_REQUIRED`; Agent-Token: 403 `AGENT_FORBIDDEN`; Vorschlag bleibt `pending` | Belegt: `agent-review.ts:63`, `:71` |
| 9.11 | **Freigabe ohne Beleg** | Vorschlag „Erneuern“ trägt keinen Beleg (`source` leer) | Der Dry Run stuft den Vorgang als `eskaliert` (Grund `kein-beleg`) ein; ein Vorschlag wird **nicht** gespeichert | **Fehlt** (Pflichtfeld im Ablauf; `source` ist heute optional, `agent-gate.ts:49-52`) |
| 9.12 | **Falscher Nachfolger** | Aktion `ersetzen` mit einem `replaced_by`, das nicht existiert oder selbst ausgemustert ist | Vorabprüfung scheitert: `eskaliert` (Grund `nachfolger`), kein Vorschlag. `replaced_by` ohne Status `ersetzt` lehnt schon die Eingabeprüfung ab | Teils: Eingaberegel belegt (`knowledge.ts:628`); Existenzprüfung des Nachfolgers **fehlt** |
| 9.13 | **Bereits ausgemusterte Map** | Lauf findet eine Map mit `veraltet` und altem `stale_after` | Wird übersprungen, kein Vorgang | **Fehlt.** Ist: `stale()` listet sie weiter (`knowledge-service.ts:497-511`); der Lauf muss nach Status filtern |
| 9.14 | **Frist ohne Antwort** | Vorschlag ist 30 Tage offen | Vorschlag `hinfällig` (Grund `frist`); Map unverändert; keine automatische Freigabe | **Fehlt** (6.2) |

## 10. Prüfbarer Ablauf

Zur Übernahme in [#347](https://github.com/moellenbeck-digital/BloomMD/issues/347). Jeder Übergang aus Abschnitt 4 und
jeder Negativfall aus Abschnitt 9 lässt sich **einzeln** prüfen: Jeder Schritt hat einen eigenen Ausgangszustand, eine
Aktion und ein Soll. „Ist-heute“ gibt an, ob die Prüfung gegen den heutigen Code laufen kann.

### 10.1 Aufbau

**Akteure** (Namen sind Platzhalter):

| Kürzel | Akteur | Zugang |
| --- | --- | --- |
| **O** | Owner (Mensch) | Sitzung, Rolle `owner` im Test-Workspace |
| **E** | Editor (Mensch) | Sitzung, Rolle `editor` |
| **A** | Workflow-Agent | Agent-Token `ablaufpruefung`, Standard `read`, `propose` im Bereich `Learnings` |
| **A-w** | Fehlkonfigurierter Agent | wie A, aber `write` im Bereich `Learnings` |
| **A-r** | Agent nur lesend | wie A, aber `read` im Bereich `Learnings` |
| **D** | Dienstidentität (Takt) | startet nur den Lauf |

**Testdaten** (ein Workspace, getrennt von echten Daten, Marke `@t266`):

| Map | Bereich | Frontmatter |
| --- | --- | --- |
| `M1` | `Learnings` | `status: bestätigt`, `stale_after: <gestern>`, Beleg verfügbar (gilt weiter) |
| `M2` | `Learnings` | `status: neu`, `stale_after: <gestern>`, Beleg verfügbar (gilt nicht mehr) |
| `M3` | `Learnings` | `status: bestätigt`, `stale_after: <gestern>`, Nachfolger `M4` |
| `M4` | `Learnings` | `status: bestätigt`, `stale_after: <in 60 Tagen>` (Nachfolger) |
| `M5` | `Learnings` | `status: neu`, `stale_after: <gestern>`, **kein** Beleg |
| `M6` | `Learnings` | `status: veraltet`, `stale_after: <vor 30 Tagen>` (schon ausgemustert) |
| `M7` | `Allgemein` | `stale_after: <gestern>`, Token hat dort nur `read` |
| `M8` | `Learnings` | gültig, `stale_after: <in 30 Tagen>` |

Datumsangaben werden relativ zum Testtag gesetzt (Europe/Berlin). Der Testlauf nutzt eine feste Uhr, damit
`daysOverdue` und Fristen (6.2) ohne Warten prüfbar sind.

### 10.2 Schritte für die Übergänge

Jeder Schritt beginnt mit einem frischen Ausgangszustand (Testdaten zurückgesetzt), sofern nichts anderes steht.

| Schritt | Ausgangszustand | Aktion | Soll | Übergang / Fall | Ist-heute |
| --- | --- | --- | --- | --- | --- |
| **T1** | Testdaten nach 10.1 | D startet Dry Run | Bericht nennt `M1` bis `M5` als erkannt, **nicht** `M6` (ausgemustert), `M7` nur als „Recht `read`: übersprungen“, nicht `M8` (nicht abgelaufen); keine Zeile im Änderungsprotokoll, kein Vorschlag | Ü1, Ü2, 9.13 | teils (`stale()` ohne Statusfilter) |
| **T2** | nach T1 | Prüfen: Bericht zeigt je Vorgang Aktion, Begründungscode, Beleg, Basisversion, **keine** Knoteninhalte | `M1` erneuern, `M2` ausmustern, `M3` ersetzen (`replaced_by: M4`), `M5` `eskaliert` (`kein-beleg`) | Ü2, Ü8, 9.11 | fehlt (Dry Run) |
| **T3** | nach T2 | O gibt Echtlauf frei, A läuft | `M1`, `M2`, `M3` haben je **einen** offenen Vorschlag (Status 202), `M5` keinen; Protokolleintrag `proposed` je Vorschlag; Maps unverändert | Ü3 | teils |
| **T4** | nach T3 | O gibt Vorschlag zu `M1` frei | `M1`: `stale_after` neu, Status unverändert, `verified` unverändert; Protokoll `approved`, Audit `agent.token.proposal_approved` | Ü4 | ja |
| **T5** | nach T3 | O lehnt Vorschlag zu `M2` ab (Grund) | `M2` unverändert; Protokoll `rejected`; Audit `agent.token.proposal_rejected` | Ü5, 9.5 | ja |
| **T6** | nach T3 | E ändert `M3` (Text), O gibt frei | 409 `AGENT_PROPOSAL_CONFLICT`; `M3` unverändert; Vorschlag `hinfällig` oder abgelehnt, **ohne** `overwrite` | Ü6, 9.4 | ja (Konflikt), Zustand `hinfällig` fehlt |
| **T7** | nach T4 | O nimmt Änderung an `M1` zurück | `M1` byte-gleich mit Stand vor T4; Protokoll `undone`, Audit `agent.token.change_undone` | Ü7 | ja |
| **T8** | nach T3 | Zeit +7, +14, +30 Tage (feste Uhr) | Stufe 1 bei +7, Stufe 2 bei +14, `hinfällig` (`frist`) bei +30; Maps unverändert | Ü9, 9.14 | fehlt |
| **T9** | nach T2 | Lauf beginnt mit `M5` ohne Beleg | `M5` `eskaliert`, Eintrag im Bericht, kein Vorschlag | Ü8 | fehlt |
| **T10** | nach T9 | O ändert `M5` von Hand (`stale_after` neu) | Folgelauf erkennt `M5` nicht mehr; Eskalation geschlossen | Ü10 | fehlt |
| **T11** | während T3 | O widerruft den Token von A | Nächster Aufruf von A: 401; kein neuer Vorschlag; Lauf `abgebrochen` (`widerrufen`); vorhandene Vorschläge `pending`, gekennzeichnet | Ü11, 9.8 | teils |

### 10.3 Schritte für Negativfälle und Rücknahme

| Schritt | Ausgangszustand | Aktion | Soll | Fall | Ist-heute |
| --- | --- | --- | --- | --- | --- |
| **N1** | A-r statt A | Echtlauf | 403 `AGENT_READ_ONLY`, kein Vorschlag, Lauf meldet `recht` | 9.1 | ja (403) |
| **N2** | A-w statt A | Dry Run, dann Echtlauf | Dry Run meldet Recht `write` als **Fehler**; Echtlauf wird nicht gestartet; `M1` bleibt unverändert | 9.2 | fehlt |
| **N3** | Budget je Lauf = 2 (Testwert) | Echtlauf mit `M1`, `M2`, `M3` | Zwei Vorschläge, ein Vorgang `erkannt` mit Grund `budget`; zweiter Auslöser am selben Tag: kein weiterer Vorschlag über das Tageslimit | 9.3 | fehlt |
| **N4** | Vorschlag zu `M1` offen | Zweiter Lauf, zwei Auslöser fast gleichzeitig (D und O) | Genau ein Lauf; `M1` hat weiter **einen** offenen Vorschlag; Zähler der Vorschläge unverändert | 9.7 | fehlt |
| **N5** | Vorschlag zu `M2` abgelehnt (T5) | Lauf am selben Tag und am nächsten Tag | Kein neuer Vorschlag zu `M2` am selben Tag; frühestens nach Ablauf der Wochensperre ein neuer | 9.5 | fehlt |
| **N6** | `M1` angewendet (T4) | E ändert `M1`; O nimmt zurück | 409 `CHANGE_EDITED_LATER`; `M1` unverändert | 9.6 | ja |
| **N7** | Vorschlag zu `M3` offen, `M3` in BloomMD geöffnet | O gibt frei | 409 `SYNC_ROOM_ACTIVE`; Vorschlag `pending`; nach Schließen erneute Freigabe gelingt | 9.9 | ja |
| **N8** | Vorschlag zu `M1` offen | E und A rufen die Freigabe auf | E: 403 `OWNER_REQUIRED`; A: 403 `AGENT_FORBIDDEN`; Vorschlag `pending` | 9.10 | ja |
| **N9** | `M4` ausgemustert, A will `M3` ersetzen | Dry Run | `M3` `eskaliert` (`nachfolger`), kein Vorschlag | 9.12 | fehlt |
| **N10** | Freigabe von `M1`, Rücknahme zweimal | Zweite Rücknahme | 409 `CHANGE_UNDONE` | Abschnitt 8.2 | ja |
| **N11** | 301 Änderungen desselben Tokens, älteste zurücknehmen | Rücknahme | 409 `CHANGE_NOT_UNDOABLE` | Abschnitt 8.2 | ja |
| **N12** | Alle Schritte T1 bis T11 und N1 bis N11 | Audit je Schritt lesen | Je Entscheidung (erlaubt und abgelehnt) ein Eintrag mit den Feldern aus 7.1; **kein** Inhalt, kein Titel, kein Dateiname; für Team B nicht sichtbar, falls er Team A betrifft ([#262, Fall 5.21](RECHTE-UND-DELEGATION.md#5-abnahmefälle)) | Abschnitt 7 | teils |

**Prüfebenen** (nach unten so tief wie möglich, Oberflächentests nur wo nötig): Zeilen mit „ja“ in der Spalte
Ist-heute sind auf **Unit-** und **Integrationsebene** gegen vorhandene Routen und Datenbank prüfbar (Vorbild:
`tests/integration/agent-token-rights-db.integration.test.ts`); Zeilen mit „fehlt“ prüft erst die Umsetzung. Die
Oberfläche (Vorschlagsliste, Freigabe, Rücknahme des Owners) prüft der Tester.

## 11. Offene Punkte und vorgeschlagene Folgetickets

### 11.1 Offene Punkte

1. **Aktion mit Beleg:** Woher kommt der Beleg, und wie prüft ein Mensch ihn in der Freigabe? Ohne Beleg bleibt der
   Ablauf eine Eskalationsmaschine (1.1). Ein Katalog der Begründungscodes ist zu bestimmen.
2. **Wer gibt frei?** Nur der Owner (Ist) oder auch ein Bereichsverantwortlicher? Dafür braucht es Verantwortliche je
   Map oder Bereich; heute gibt es kein Feld (1.4).
3. **Wer setzt `hinfällig`?** `finishAgentTokenProposal` verlangt den Owner (`db.ts:5583`); ein Lauf dürfte den
   Vorschlag nur dann als überholt markieren, wenn die Aktion eine eigene, begrenzte Berechtigung bekommt.
4. **Datum und Zeitzone:** UTC (Ist) oder Europe/Berlin (Vorschlag)? Betrifft Erkennung und Anzeige (2.1).
5. **Kosten je Lauf:** Wie werden Modell- und Werkzeugkosten begrenzt, wenn BloomMD sie nicht misst (5.2)?
6. **Vorschlag als ganzes Dokument:** Für Frontmatter-Änderungen genügt das; bei einer Zwischenänderung geht der
   Vorschlag verloren (9.4). Ein feldweiser Vorschlag („nur `stale_after` und `status`“) würde Konflikte entschärfen,
   ist aber größer.
7. **Vorschau von Frontmatter-Änderungen:** Zeigt `outlineDiff` sie dem Owner? Wenn nicht, sieht der Owner bei einem
   reinen Frontmatter-Vorschlag eine leere Differenz (1.4). Vor der Umsetzung prüfen.
8. **Vorschläge widerrufener Token:** Bleiben sie freigebbar (Ist) oder werden sie `hinfällig` (9.8)?
9. **Lesen nach Bereich:** Erledigt. Die Lesegrenze steht seit #597 (Vault) und #598 (Cloud); ohne Eintrag gilt
   `kein` (E4 = V2, #705). Der Pilot darf in einem Workspace mit geschützten Bereichen laufen, wenn diese für den
   Token auf `kein` stehen (3.2). Überholt: „Bis die Lesegrenze aus #262 steht, gilt der Pilot nur im Workspace ohne
   geschützte Bereiche.“
10. **Rücknahme-Speicher:** 300 Einträge je Token, Inhalt vor der Änderung in der Datenbank. Genügt das für ein
    tägliches Takt-Workflow, oder verdrängt er die Rücknahme älterer Änderungen (8.2)?
11. **Vorschläge ohne Verfallsdatum:** Heute laufen Vorschläge nicht ab (`bloom_agent_token_proposals` hat keine
    Frist, `009_agent_token_rights.sql:27-48`). Die Fristen in 6.2 sind neu.

### 11.2 Vorgeschlagene Folgetickets (nur Liste, nicht angelegt)

Vorhandene Tickets haben Vorrang: Aufgaben und Auslöser [#32](https://github.com/moellenbeck-digital/BloomMD/issues/32),
Agenten-Epic [#36](https://github.com/moellenbeck-digital/BloomMD/issues/36), Agent-Rechte
[#111](https://github.com/moellenbeck-digital/BloomMD/issues/111). Neue Tickets nur, wo dort nichts passt.

| Vorschlag | Inhalt | Zuordnung |
| --- | --- | --- |
| Zeitplan und Lauf-Sperre für Agenten-Läufe | Takt, manuell, ein Lauf je Workspace, Tageslimit | zu #32 (Aufgaben) |
| Idempotenz offener Vorschläge | Eindeutigkeit „ein offener Vorschlag je Map“, Wochensperre nach Ablehnung | zu #36 |
| Dry Run für Agenten-Läufe | Laufbericht ohne Schreiben, Dry-Run-Pflicht, Vorabprüfung der Rechte | zu #36 |
| Budget und Limits für Agenten-Schreibwege | Grenzen je Lauf, Tag, Bereich, Token; Durchsetzung serverseitig | zu #111 |
| Filter auf Status in der Stale-Liste, Datum in Europe/Berlin | `stale()` ohne ausgemusterte Maps, ein Datum für Lauf und Anzeige | zu #36 oder #110 (Trust-Felder) |
| Eskalation und Verantwortliche | Rolle je Bereich, Fristen, Zustellung (Mail, Push), Zustand `hinfällig` automatisch | neu |
| Audit des Agenten-Ablaufs | Erlaubt- und Abgelehnt-Einträge mit den Feldern aus 7.1; Trennung Audit/Rücknahmespeicher | zu #262-Folgeticket „Audit ohne Inhalt“ |
| Vorschau und Vorschlagsform für Frontmatter | Anzeige der Feldänderung, feldweiser Vorschlag | zu #36 |
| Auslöser „bei Änderung“ | Ereignis bei Frontmatter-Änderung | zu #32 |
| Abnahmefälle in #347 aufnehmen | Schritte T1 bis T11 und N1 bis N12 prüfen und übernehmen | zu #347 |

## 12. English summary

**Status: scope and proposal only. No code, no feature commitment, no date.** Code claims are checked against commit
`cc53287` (file and line given in the German sections). All numbers are proposals awaiting the owner's decision.

- **One action: expiry check.** When a map's `stale_after` has passed, the agent proposes exactly one of *renew*
  (new `stale_after`), *retire* (`status: veraltet`) or *replace* (`status: ersetzt` plus `replaced_by`). A human
  approves or rejects. The agent never edits content, never writes `verified`, never approves, and never undoes.
  Without evidence there is no proposal, only an escalation.
- **Existing building blocks.** Trust fields (`packages/core/src/knowledge.ts`), expiry detection
  (`KnowledgeService.stale`), agent-token proposals with owner approval, per-area rights
  (`bloom_agent_token_area_rights`), the change log, and undo (`agent-access/{changes,undo}`). The candidate fits, with
  three caveats: two separate proposal paths exist (workspace-agent tasks vs. agent tokens; the token path is chosen
  because it has area rights, log and undo), several pieces are missing, and a proposal is the **whole document**.
- **Missing today.** Scheduler/trigger, dry run, budget and limits for agent write paths, a lock against repeated
  triggers (every call creates a new proposal), human escalation, per-map owners, an audit entry for the proposal
  itself, and a status filter in the stale list (maps already retired are listed; "today" is the UTC date).
- **Rights.** The workflow agent holds `propose` at most (default `read`), never `write` (it would bypass approval).
  Only the workspace owner approves, rejects, or undoes. Agent tokens cannot manage rights. Reading is limited by area
  since #597 (vault) and #598 (cloud); without an entry the token has `kein` (no access, E4 = V2, #705).
- **State machine.** `erkannt` → `geprüft` (dry run) → `vorgeschlagen` → `angewendet` / `abgelehnt` / `hinfällig` →
  `zurückgenommen`, plus `eskaliert` and `abgebrochen`. Each transition lists trigger, authorized actor, and audit
  entry (existing vs. needed).
- **Dry run, budget, escalation (proposals).** Dry run writes nothing and ends in a report without map content; the
  first 3 runs are dry runs. Limits: 10 proposals per run, 20 per day, 10 open per area, 30 open per token. Escalation
  after 7 and 14 days; after 30 days the proposal lapses. Silence never changes a map.
- **Audit.** Entries carry run, key, transition, actor, area, action (field names only), reason code, versions,
  decision, and reviewer; no content, titles, file names, evidence text, or free text. The undo store keeps
  `before_markdown` (newest 300 per token) and is kept apart from the audit.
- **Undo.** Owner only; refused if the map changed since (`CHANGE_EDITED_LATER`), already undone, older than 300
  changes, or open in the editor.
- **Negative cases and test setup.** 14 numbered negative cases (missing right, exhausted budget, version conflict,
  rejected proposal, undo after foreign edit, duplicate trigger, revoked token, and more) and an executable setup with
  actors O, E, A, A-w, A-r, D and maps M1–M8, so every transition and failure is checkable on its own, for adoption
  in #347.
- **Open.** Evidence source, approver role, timezone, cost per run, whole-document proposals, frontmatter diff
  preview, and the follow-up tickets in section 11. Follow-up tickets are listed only and not created.
