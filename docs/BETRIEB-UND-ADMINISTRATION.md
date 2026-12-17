# Betrieb und Administration: Scope und Vorschlag (Ticket #268)

**Status: Scope-Dokument, keine Funktions- und keine Release-Zusage. Kein Produktivcode, keine Alarmkonfiguration, kein
Termin, keine SLA.** Das Dokument bewertet die sieben Bereiche aus Thema 10 der Roadmap
([WISSENSPLATTFORM-ROADMAP.md](WISSENSPLATTFORM-ROADMAP.md), Zeile „Betrieb und Administration“) gegen **ein**
Nutzungsszenario: den **internen Pilot ab 22.12.2026**, wie er in
[SICHERHEIT-UND-GOVERNANCE.md, Abschnitt 1](SICHERHEIT-UND-GOVERNANCE.md#1-szenario-interner-pilot-ab-22122026) (#263)
beschrieben ist. Das Szenario wird dort gepflegt und hier **nicht neu erfunden**. Die Scope-Entscheidung in Abschnitt 11
ist ein **Vorschlag** und wartet auf die Entscheidung des Owners. Planung: W3/Backlog,
[#415](https://github.com/moellenbeck-digital/BloomMD/issues/415) hat weiter Vorrang.

Leitfrage der Roadmap: *Welche Messwerte und Wiederherstellungsproben sind für die nächste Ausbaustufe Pflicht?*
Die Antwort dieses Dokuments steht in Abschnitt 2 (Übersicht), Abschnitt 10 (Restore-Probe) und Abschnitt 11 (Vorschlag).

Stand der Code- und Doc-Aussagen: **Commit `f06e1d9`** (`main`, 11.12.2026). Jede Aussage zum Ist-Zustand nennt Datei und
Zeile; ändert sich der Code, gilt die Zeile dieses Commits. „Belegt“ heißt: gefunden und gelesen (der Code wurde nicht
ausgeführt, kein Testsystem wurde abgefragt). „Fehlt“ heißt: dort nicht gefunden, mit den Suchbegriffen im Text. Gesucht
wurde, soweit nicht anders genannt, in `apps`, `packages`, `plugins`, `scripts` und `docs` ohne Testdateien, E2E-Dateien
und `node_modules`. Alle **Zahlen in den Alarmgrenzen sind Startwerte zur Entscheidung**, keine gemessenen Werte: Das
Repository enthält keine Messreihe, aus der man sie ableiten könnte (Abschnitt 11, offene Frage 4).

Die Grundlagen werden **verlinkt, nicht kopiert**: [ARCHITECTURE.md](ARCHITECTURE.md) (Speicher, Sync, Sicherheitsgrenze,
Restore-Drill offen), [BETA-SCOPE.md](BETA-SCOPE.md) (keine Restore-SLA, `SYNC_REPLICA_COUNT=1`),
[BLOOMMD-SYNC-KONZEPT.md](BLOOMMD-SYNC-KONZEPT.md) (Einzelinstanz, Sicherung des Speichers), [QUOTA.md](QUOTA.md)
(Konto-Quote und `db:quota-report`), [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md) (`embedding:report`),
[RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md) (Grenze, Agenten) und [LEARNINGS-ABLAGE.md](LEARNINGS-ABLAGE.md)
(Vault auf Volume, [#112](https://github.com/moellenbeck-digital/BloomMD/issues/112)). Das Sync-Produktionsproblem
[#46](https://github.com/moellenbeck-digital/BloomMD/issues/46) liefert den Anlass für die Persistenz-Messwerte.
Aufbau und Belegstil folgen [SICHERHEIT-UND-GOVERNANCE.md](SICHERHEIT-UND-GOVERNANCE.md) (#263). Die Tickets #112 und #46
bleiben unverändert.

**Grundsatz.** Ein Bereich wird nur dann „Pflicht im Pilot“, wenn der Pilot ohne ihn sein Ziel nicht belegen kann, ein
Ausfall unbemerkt bliebe und dadurch Testdaten oder die Rechtegrenze betroffen wären, oder wenn ein Betriebsnachweis
ausdrücklich aussteht. Was erst bei einem anderen Szenario gebraucht wird, ist „später“ und nennt seinen **Auslöser**.
Was für den Pilot keinen Nutzen hat, ist „nicht“ und sagt warum.

## Inhalt

1. [Szenario und Betriebsfragen des Piloten](#1-szenario-und-betriebsfragen-des-piloten)
2. [Übersicht der Bewertungen](#2-übersicht-der-bewertungen)
3. [Sync-, Konnektor-, Index- und Importzustand](#3-sync--konnektor--index--und-importzustand)
4. [Agentengesundheit](#4-agentengesundheit)
5. [Modell- und API-Kosten](#5-modell--und-api-kosten)
6. [Rate Limits und Quotas](#6-rate-limits-und-quotas)
7. [Admin-Ansicht](#7-admin-ansicht)
8. [Berechtigungssimulation](#8-berechtigungssimulation)
9. [Backup und Wiederherstellung](#9-backup-und-wiederherstellung)
10. [Restore-Probe](#10-restore-probe)
11. [Scope-Entscheidung (Vorschlag)](#11-scope-entscheidung-vorschlag)
12. [Folgearbeit](#12-folgearbeit)
13. [English summary](#13-english-summary)

## 1. Szenario und Betriebsfragen des Piloten

Wer, welche Daten, wo gespeichert und welche Datenwege: siehe
[SICHERHEIT-UND-GOVERNANCE.md, Abschnitt 1](SICHERHEIT-UND-GOVERNANCE.md#1-szenario-interner-pilot-ab-22122026).
Aus Sicht des Betriebs zählt davon nur, **was laufen muss und was ausfallen kann**:

| Baustein | Rolle im Pilot | Beleg |
| --- | --- | --- |
| App (Next) mit Postgres (CloudNativePG) | Konten, Mitglieder, Dokumente, Agent-Token und Rechte, Audit | `ARCHITECTURE.md:111-129` |
| Sync-Server, **eine** Instanz | Live-Bearbeitung und Speichern der Dokumente | `BETA-SCOPE.md:80` (`SYNC_REPLICA_COUNT=1`); `BLOOMMD-SYNC-KONZEPT.md:209-210` |
| Learnings-Vault auf Volume (PVC) | Karten der Brand-Cluster, Sicherung per Velero | [#112](https://github.com/moellenbeck-digital/BloomMD/issues/112) (Umfang Phase 1); `LEARNINGS-ABLAGE.md:8-20` |
| Agenten mit Token (je Team) | Lesen und Vorschlagen im eigenen Bereich | `PILOT-USAGE.md:21-24` |
| Suche | **Nur lexikalisch**: Schlagwortsuche; semantische Suche und Embeddings sind im Pilot aus (E11, [#689](https://github.com/moellenbeck-digital/BloomMD/issues/689)) | `PILOT-USAGE.md:7` |
| Externe Dienste | E-Mail (Resend), Fehlerberichte (Sentry), Messung (PostHog) | `apps/app/src/lib/production-config.ts:169-170`, `:194-195` |

Der Pilot hat **keinen** Konnektor, **keinen** Massenimport und **keine** gehosteten Agenten
([#90](https://github.com/moellenbeck-digital/BloomMD/issues/90), `BETA-SCOPE.md:32`). Die Pilotinhalte sind erfundene
Testquellen (`PILOT-USAGE.md:7`); ein Datenverlust kostet damit Pilotzeit, keine Geschäftsdaten. Ein Fund bei den Schwellen
T1, T2, T7 oder T8 stoppt den Pilot (`SUCHE-UND-RAG-PILOT.md:442`). Betrieb muss deshalb vor allem melden, **wenn die
Persistenz stockt, wenn ein Agent ausfällt oder sich staut, und wenn sich nichts wiederherstellen lässt**.

## 2. Übersicht der Bewertungen

| # | Bereich | Empfehlung | Kurz |
| --- | --- | --- | --- |
| 3.1 | Synczustand | **Pflicht im Pilot** | `/health`, `/ready`, `/metrics` vorhanden; Alarmgrenzen und Rolle fehlen |
| 3.2 | Konnektorzustand | **nicht** | Es gibt keinen Konnektor; Auslöser: erster Konnektor mit Schreibzugriff |
| 3.3 | Indexzustand | **später** | `embedding:report` vorhanden; Pflicht erst mit eingeschalteter semantischer Suche |
| 3.4 | Importzustand | **nicht** | Kein Importstatus im Code; Pilot nutzt nur erfundene Testquellen |
| 4 | Agentengesundheit | **Pflicht im Pilot** | `last_used_at`, Ablauf und offene Vorschläge in der Datenbank, aber kein Bericht |
| 5 | Modell- und API-Kosten | **später** | Modellkosten entstehen außerhalb von BloomMD; Embeddings im Pilot aus |
| 6 | Rate Limits und Quotas | **Pflicht im Pilot (Rate Limits, Konfigurationsprüfung)** · Quota: **später** | Proxy-Warnung in `/api/health/ready`; Quota-Erzwingung ist aus |
| 7 | Admin-Ansicht | **nicht** | Berichte per Kommandozeile und JSON genügen im Pilot |
| 8 | Berechtigungssimulation | **später** | Fehlt vollständig; Grenze wird im Pilot durch Leckmessung belegt |
| 9 | Backup und Wiederherstellung | **Pflicht im Pilot** | Backup nachgewiesen, aber Restore-Drill laut Architektur offen und keine Restore-SLA |

„Pflicht im Pilot“ heißt: **Vorschlag**, dass der Pilot ohne den Nachweis oder die Messung nicht startet oder nicht
ausgewertet wird. Es ist keine Zusage, dass die Messung schon umgesetzt ist (siehe Abschnitt 12).

## 3. Sync-, Konnektor-, Index- und Importzustand

Die vier Zustände der Roadmap haben im Repository sehr verschiedene Reife und werden einzeln bewertet.

### 3.1 Synczustand (Empfehlung: Pflicht im Pilot)

**Begründung aus dem Szenario.** Wenn der Sync-Server Änderungen nicht speichert, gehen Pilotkarten verloren, ohne dass
Nutzer es sehen. Genau dieser Fehler war das Produktionsproblem [#46](https://github.com/moellenbeck-digital/BloomMD/issues/46)
(WebSocket-Änderungen erreichen Clients, werden aber nicht persistiert). Es läuft nur **eine** Instanz
(`BETA-SCOPE.md:80`), also kein zweiter Server, der einspringt.

**Ist-Stand**

- Drei Endpunkte am Sync-Server: `/health` (Status `ok`/`degraded`/`draining`, Räume, Clients, `persistenceFailures`),
  `/metrics` (Prometheus-Text, nur mit Bearer-Schlüssel) und `/ready` (503 bei `draining` oder `degraded`)
  (`packages/sync/src/server.ts:323-362`).
- Zähler und Verteilungen: `sync_degraded_rooms`, `sync_pending_persistence_rooms`, `sync_active_rooms`,
  `sync_active_clients`, `sync_persistence_errors_total`, `sync_persistence_retries_total`,
  `sync_persistence_recoveries_total`, `sync_room_flush_errors_total`, `sync_messages_dropped_total`,
  `sync_handshake_guarded_total`, `sync_handshake_repaired_total` (alte Clients ohne Verlaufs-Angabe, `docs/offline-konflikt.md`),
  `sync_persistence_duration_ms` (Verteilung) (`packages/sync/src/observability.ts:3-17`, Beschreibungen `:59-73`).
- Die Quote-Ablehnung wird getrennt gezählt (`sync_persistence_quota_rejections_total`) und macht den Raum nicht
  „degraded“ (`QUOTA.md:43`).
- Die App hat ihre eigene Bereitschaftsprüfung `/api/health/ready` (Konfiguration und Datenbank; Warnungen getrennt)
  (`apps/app/src/app/api/health/ready/route.ts:8-37`).
- Fehlerberichte: Laut `ARCHITECTURE.md:190` verlangt die Produktionsprüfung Sentry; der Code prüft die DSN auf HTTPS,
  wenn sie gesetzt ist (`apps/app/src/lib/production-config.ts:169-170`). Sentry meldet Fehler der App, nicht den Zustand
  der Persistenz im Sync-Server.
- **Fehlt:** Eine Sammelstelle, die diese Werte abfragt, speichert oder alarmiert. Gesucht: `prometheus`, `alert`,
  `alarm`, `grafana`, `scrape` in `deploy`, `scripts`, `docs`, `apps/app/src` und `packages`: nur der Sync-Code und
  `deploy/local/README.md:111` (Abfrage der Metriken mit dem Sync-Schlüssel); keine Sammel- oder Alarmkonfiguration. Ob das
  Testsystem die Werte sammelt, steht in keinem Dokument des Repositorys.

**Pflicht-Messwerte (Vorschlag)**

| Messwert | Alarmgrenze (Startwert) | Messort / Quelle | Verantwortliche Rolle |
| --- | --- | --- | --- |
| Räume mit unbestätigtem Speicherfehler: `sync_degraded_rooms` | **> 0 für mehr als 5 Minuten** | Sync-Server `/metrics` (und `/health`, Feld `persistenceFailures`) | Betrieb |
| Erreichbarkeit: `/ready` liefert nicht 200 | **länger als 2 Minuten**, außerhalb eines Rollouts | Sync-Server `/ready`; App `/api/health/ready` | Betrieb |
| Dauer des Speicherns: 95. Perzentil von `sync_persistence_duration_ms` | **> 2000 Millisekunden über 5 Minuten** | Sync-Server `/metrics` (Verteilung) | Betrieb |
| Fehlgeschlagene Speichervorgänge: Zunahme von `sync_persistence_errors_total` | **≥ 3 Fehler in 10 Minuten** | Sync-Server `/metrics` | Betrieb |

Die Quote-Ablehnung zählt **nicht** mit (kein Fehler, sondern Regel).

**Verantwortlichkeit (Rolle).** Betrieb: Abfrage, Alarm, Reaktion. Owner: nimmt eine Alarmgrenze an oder ändert sie
(Abschnitt 11).

### 3.2 Konnektorzustand (Empfehlung: nicht)

Der Pilot hat keinen Konnektor (Abschnitt 1). Im Code gibt es keinen Konnektor-Zustand. **Fehlt**; gesucht: `connector`,
`konnektor` in `apps/app/src`, `packages/*/src`: kein Treffer; `webdav` nur in
`apps/app/e2e/offline-t346.spec.ts`. Die WebDAV-Quelle ist eine Desktop-Idee
([#50](https://github.com/moellenbeck-digital/BloomMD/issues/50), Todo; die Roadmap nennt sie im Fokus als Test mit einer
Nextcloud-Ablage, [#264](https://github.com/moellenbeck-digital/BloomMD/issues/264)).

**Auslöser für „später“.** Der Owner beschließt den ersten Konnektor mit **Schreibzugriff** auf eine externe Quelle
(Roadmap Thema 6). Dann gehören Messwerte dazu: Alter des letzten erfolgreichen Abgleichs und Zahl der offenen
Konflikte je Quelle. Die Zahlen entstehen erst mit dem Konnektor.

### 3.3 Indexzustand (Empfehlung: später)

**Begründung.** Die semantische Suche ist im Pilot **aus** (`PILOT-USAGE.md:7`). Ein Index, dessen Zustand überwacht werden
müsste, entsteht erst mit dem Schalter (`embedding:switch`).

**Ist-Stand.** Der Bericht `bun run --cwd apps/app embedding:report` ist vorhanden: Warteschlange (Tiefe, Alter der ältesten
Zeile, Zeilen mit Fehlversuchen), Probeaufruf des Embedding-Dienstes, Zahl der Teile und Größe des Index, je Workspace
Schalter und Grenze; Warnungen `queue_lag`, `queue_errors`, `service_down`, `quota_reached`; Ausgabe eine JSON-Zeile ohne
Inhalte; Ende mit Code 1 bei Warnungen (`apps/app/src/lib/embedding-report.ts:1-20`). Die Warteschlange meldet ab
**900 Sekunden** Verzug (`apps/app/src/lib/embedding-report.ts:23-24`, über `BLOOMMD_EMBEDDING_LAG_WARN_S` änderbar).
Der Betriebsablauf steht in `PILOT-USAGE.md`, Abschnitt 3, und `SEMANTISCHE-SUCHE.md` („Stand W12-10“). Für den Index der
**Schlagwortsuche** ist kein eigener Zustand belegt; sie arbeitet auf den gespeicherten Dokumenten (nicht weiter geprüft).

**Auslöser für „Pflicht“.** `embedding:switch --on` für den Pilot-Workspace
([#801](https://github.com/moellenbeck-digital/BloomMD/issues/801)). Dann gelten als Pflichtwerte der vorhandene Bericht:
Warnungen `queue_lag` (Alter der ältesten Zeile **> 900 Sekunden**) und `service_down` (Probeaufruf **fehlgeschlagen**),
Messort `embedding:report` (täglich, und nach jeder Umschaltung), Rolle: Betrieb.

### 3.4 Importzustand (Empfehlung: nicht)

Der Pilot importiert nichts: Er nutzt erfundene Testquellen (`PILOT-USAGE.md:7`). Im Code gibt es keinen Importstatus
(**Fehlt**; gesucht: Tabellen oder Felder mit `import` in `apps/app/db/*.sql`: kein Treffer; die Import-Wege laufen über
die normalen Schreibwege, `QUOTA.md:33`). **Auslöser für „später“:** der Owner beschließt einen Massenimport echter Inhalte;
dann gehört ein Fortschrittsstatus (angelegt, fehlgeschlagen) mit Zahl der abgelehnten Dateien dazu.

## 4. Agentengesundheit

**Empfehlung: Pflicht im Pilot.** Der Pilot ist ein Test der Rechtegrenze **mit Agenten** (je Team ein Agent,
`SICHERHEIT-UND-GOVERNANCE.md`, Abschnitt 1.1). Ein stiller Ausfall würde die Messung (T1 bis T8) verfälschen: kein Fund
heißt dann „Agent läuft nicht“ statt „Grenze hält“.

**Ist-Stand**

- Die Pilot-Agenten laufen mit **Agent-Token**: ein persönliches Zugriffstoken (`bloom_access_tokens`) mit Namen
  (`agent_name`), Ablaufdatum (`expires_at`) und Rechten je Bereich (`bloom_agent_token_area_rights`, Verweis über
  `access_token_id`) (`apps/app/db/004_access_tokens.sql:9-10`; `apps/app/db/009_agent_token_rights.sql:7`, `:18`;
  `apps/app/src/lib/db.ts:3944`).
- Jede Token-Prüfung setzt `last_used_at`, höchstens alle 5 Minuten (`apps/app/src/lib/db.ts:3905-3909`). Das ist das
  einzige Lebenszeichen eines Agenten, das BloomMD selbst sieht.
- Vorschläge der Agent-Token haben Status `pending`, `approved`, `rejected`, `stale`
  (`apps/app/db/009_agent_token_rights.sql:42-48`).
- Der gehostete Workspace-Agent (`bloom_workspace_agents` mit `last_seen_at`, Aufträge `bloom_agent_tasks` mit Status
  `failed`) ist **nicht Teil des Piloten** (keine gehosteten Agenten, `BETA-SCOPE.md:32`); seine Werte werden erst mit
  [#90](https://github.com/moellenbeck-digital/BloomMD/issues/90) Pflicht (`apps/app/db/007_workspace_agents.sql:14`, `:47`).
- **Fehlt:** ein Bericht über diese Daten nach Art von `db:quota-report`. Gesucht: `agent` in `apps/app/scripts`: kein
  Treffer. Die Werte lassen sich nur mit einer Abfrage von Hand lesen.
- **Fehlt:** ein Audit-Ereignis für **abgelehnte** Lesezugriffe der Agenten in der Cloud
  (`SICHERHEIT-UND-GOVERNANCE.md`, Abschnitt 8). Ein Agent, der abgewiesen wird, ist deshalb nicht als Zähler sichtbar.
- Die Agentenlaufzeit selbst (Container, Modellanbieter) ist **außerhalb** von BloomMD
  (`RECHTE-UND-DELEGATION.md:50-56`); ihre Gesundheit sieht nur, wer sie betreibt.

**Pflicht-Messwerte (Vorschlag)**

| Messwert | Alarmgrenze (Startwert) | Messort / Quelle | Verantwortliche Rolle |
| --- | --- | --- | --- |
| Zeit seit letzter Nutzung eines aktiven Agent-Tokens (`last_used_at`) | **> 24 Stunden** an einem Pilot-Arbeitstag | Tabelle `bloom_access_tokens` (Abfrage, bis ein Bericht besteht) | Betrieb |
| Restlaufzeit eines Agent-Tokens (`expires_at`) | **< 72 Stunden** | Tabelle `bloom_access_tokens` | Workspace-Owner (erneuern), Betrieb (Meldung) |
| Alter des ältesten Agent-Vorschlags mit Status `pending` | **> 3 Tage** | Tabelle `bloom_agent_token_proposals` | Workspace-Owner (Review), Betrieb (Meldung) |

**Verantwortlichkeit (Rolle).** Betrieb: Agentenlaufzeit und Abfrage. Workspace-Owner: Rechte, Erneuerung der Token und
Review der Vorschläge. Der Rückstau von Vorschlägen ist **kein** technischer Ausfall, sondern ein Prozessalarm.

**Betrieb im Pilot (Entscheidung des Owners, 13.12.2026).** Die Rolle „Betrieb“ hat im Pilot ein benannter Agent, kein
Mensch: der **Chief-of-Staff-Agent der Brand** (Betriebsagent). Er fragt die Messwerte dieses Abschnitts und von
Abschnitt 3.1 ab, meldet Alarme an die Owner und gibt Aufträge an das Dev-Team. Ohne diese Benennung bliebe jeder Alarm in
diesem Dokument ohne Empfänger.

## 5. Modell- und API-Kosten

**Empfehlung: später.**

**Begründung aus dem Szenario.** Die Modellkosten des Piloten entstehen in der **Agentenlaufzeit und beim Modellanbieter**
und damit außerhalb von BloomMD (`RECHTE-UND-DELEGATION.md:50-56`; Weg W4 in `SICHERHEIT-UND-GOVERNANCE.md`,
Abschnitt 1.4). Die semantische Suche, bei der BloomMD selbst ein Modell aufruft (Embeddings, eigener Cluster, kein Datenabfluss),
ist im Pilot aus (`PILOT-USAGE.md:7`). Die Dienste Dritter (E-Mail, Fehlerberichte, Messung) werden vom Anbieter abgerechnet.

**Ist-Stand.** **Fehlt:** Zähler oder Tabelle für Modellaufrufe, Token oder Kosten. Gesucht: `token_usage`, `usage_log`,
`llm_usage`, `tokens_used`, `api_cost`, `model_cost` in `apps/app/db`, `apps/app/src`, `packages/*/src` ohne Tests:
kein Treffer. Der
Kostenbezug des Produkts ist die **Speicher-Quote**: `db:quota-report` heißt in `QUOTA.md` „Kostenobergrenze / Monitoring
für Ops“ (`QUOTA.md:51`).

**Auslöser für „Pflicht“.** (a) Gehostete Agenten ([#90](https://github.com/moellenbeck-digital/BloomMD/issues/90)),
bei denen BloomMD selbst Modellaufrufe auslöst; (b) die semantische Suche mit externem Embedding-Dienst; (c) ein Budget je
Workspace (Roadmap Thema 8: „Budgets und Limits“). Dann gehört je Workspace und Tag die Zahl der Modellaufrufe und
Token zum Messwert, mit einer Obergrenze, die der Owner festlegt. **Keine** Zahl wird hier angenommen.

## 6. Rate Limits und Quotas

### 6.1 Rate Limits (Empfehlung: Pflicht im Pilot, begrenzt auf die Konfigurationsprüfung)

**Ist-Stand**

- Jede Route zählt Anfragen je Zeitfenster in `bloom_rate_limits` (Datenbank), mit Rückfall auf den Speicher des Prozesses;
  gezählt wird je Client-Adresse und, wo bekannt, je Konto (`apps/app/src/lib/request-security.ts:230-252`;
  `apps/app/src/lib/db.ts:520-529`, `:4861`). Beispiele: Anmeldung 10 je 15 Minuten
  (`apps/app/src/app/api/auth/login/route.ts:25`), Sync-Ticket 60 je Minute (`apps/app/src/app/api/sync-ticket/route.ts:25`),
  Verwaltung der Agent-Rechte 120 je Stunde (`apps/app/src/lib/agent-review.ts:67`).
- Die Client-Adresse stimmt nur hinter genau einem Proxy oder mit gesetztem `BLOOMMD_TRUSTED_PROXY_HEADER`; sonst warnt
  `/api/health/ready` im Feld `warnings` (`apps/app/src/lib/production-config.ts:206-210`;
  `apps/app/src/app/api/health/ready/route.ts:31-33`). Die Warnung nimmt die Instanz **nicht** aus dem Betrieb.
- Die Wartung löscht Zähler nach 7 Tagen (`apps/app/scripts/maintenance.ts:23`).
- **Fehlt:** ein Zähler für abgelehnte Anfragen (`429`). Gesucht: `RateLimitError` und `429` in `apps/app/src` ohne Tests
  und `sync_`-Metriken: es gibt keinen Zähler oder Bericht.

**Pflicht-Messwert (Vorschlag)**

| Messwert | Alarmgrenze (Startwert) | Messort / Quelle | Verantwortliche Rolle |
| --- | --- | --- | --- |
| Warnungen in `/api/health/ready` (Feld `warnings`), insbesondere `BLOOMMD_TRUSTED_PROXY_HEADER` | **≥ 1 Eintrag**, geprüft je Rollout und einmal täglich | App `/api/health/ready`; `bun run --cwd apps/app release:check` | Betrieb |

Begründung: Ohne richtige Client-Adresse zählen alle Pilotnutzer hinter dem Proxy als **eine** Adresse; dann blockiert die
Grenze alle gemeinsam oder keinen. Das ist billig zu prüfen und entscheidet über die Brauchbarkeit der Grenze.

**Später:** Zahl der `429`-Antworten je Stunde (Auslöser: erster Hinweis auf legitime Nutzer, die blockiert werden, oder
öffentlicher Zugang).

### 6.2 Quotas (Empfehlung: später)

**Ist-Stand.** Die Konto-Quote von 100 MB ist gebaut, aber **aus**, solange `BLOOMMD_ACCOUNT_QUOTA` nicht `1` ist
(`QUOTA.md:3-5`; Warnung in `apps/app/src/lib/production-config.ts:216-220`). Der Bericht `db:quota-report` liefert
`accounts`, `totalBytes`, `over80`, `over100` und die Konten ab 80 % (`QUOTA.md:51-64`); `GET /api/account/quota`
liefert `level` (`ok`/`warning` ab 80 %/`reached`) (`QUOTA.md:48`). Embeddings zählen im Pilot nicht gegen die Quote
(`QUOTA.md:66-70`); eine eigene Grenze je Workspace ist ein Schalter (`BLOOMMD_EMBEDDING_QUOTA_CHUNKS`, Standard aus).
Die Pilotinhalte sind erfundene Karten und nehmen die 100 MB nicht annähernd ein; ein Wert dazu ist nicht belegt.

**Auslöser für „Pflicht“.** `BLOOMMD_ACCOUNT_QUOTA=1` auf dem Testsystem (Admin-Go, `QUOTA.md`, Abschnitt „Einschalten“)
oder erste echte Inhalte. Dann: `over80` **≥ 1** oder `over100` **≥ 1** (Messort `db:quota-report`, täglich, Rolle: Betrieb)
und `sync_persistence_quota_rejections_total` **Zunahme > 0** (Messort Sync-`/metrics`).

## 7. Admin-Ansicht

**Empfehlung: nicht** (im Pilot).

**Begründung.** Der Pilot hat wenige Betreiber, die Kommandozeile und Datenbank beherrschen. Die vorhandenen Berichte
(`db:quota-report`, `embedding:report`, `/health`, `/api/health/ready`) liefern JSON-Zeilen ohne Inhalte; eine
Oberfläche brächte dem Pilot keinen zusätzlichen Beleg.

**Ist-Stand.** In `apps/app` gibt es keine Betreiberansicht für Zustand, Berichte oder Rechte. **Fehlt**; gesucht: Pfade mit
`admin` im Namen unter `apps/app/src/app`: kein Treffer. Die
**Betreiberoberfläche des CMS** ([#206](https://github.com/moellenbeck-digital/BloomMD/issues/206), Backlog) ist ein
anderer Gegenstand: Benutzerliste, Testzeitraum und Zugänge, Blog, News, Medien (`docs/adr/0001-payload-cms.md`). Sie
zeigt weder Sync- noch Agentenzustand und bleibt hier **unberührt**.

**Auslöser für „später“.** (a) Der Betrieb geht an Personen ohne Datenbankzugang; (b) es gibt mehr als einen Betreiber
und die Berichte müssen geteilt werden; (c) Rechte oder Zustand sollen Workspace-Ownern sichtbar werden (Roadmap Thema 9).

## 8. Berechtigungssimulation

**Empfehlung: später.**

**Ist-Stand.** **Fehlt** vollständig. Gesucht: `simulat`, `simulier` in `docs`, `apps/app/src`, `packages/*/src`: kein
Treffer, der Rechte meint (die Treffer betreffen Zeichnen und Plattform-Emulatoren). Der Pilot belegt die Grenze anders:
durch Leckmessung (`bun run pilot:messlauf`, `SUCHE-UND-RAG-PILOT.md:447-455`; Lauf gegen das Testsystem
[#772](https://github.com/moellenbeck-digital/BloomMD/issues/772)) und durch `db:verify` gegen die echte Datenbank
(`apps/app/scripts/verify-database.ts:59-107`). Eine Simulation („was sähe Agent X, wenn ich sein Recht ändere?“) prüft
**vor** einer Änderung; die Leckmessung prüft **nach** der Änderung. Für den Pilot genügt Letzteres.

**Auslöser für „Pflicht“.** Rechte je Bereich für **Menschen** oder Gruppen (`RECHTE-UND-DELEGATION.md`, Abschnitt 6.1,
Punkt 4) oder Rechte, die sich öfter ändern, als eine Leckmessung begleiten kann. Das Ziel der Simulation ist dann
ein Vorab-Lauf mit **Erwartung** (soll sichtbar/unsichtbar sein) und **Ist**, ohne Änderung zu schreiben.

## 9. Backup und Wiederherstellung

**Empfehlung: Pflicht im Pilot.**

**Begründung aus dem Szenario.** Auf dem Testsystem liegen Konten, Rechte, Agent-Token, Audit und die Pilotkarten. Ein
Verlust ohne Rückweg stoppt den Pilot, auch wenn die Inhalte erfunden sind. Die Dokumente widersprechen sich im
**Reifegrad** (Ist-Stand, erster und zweiter Punkt); das allein ist ein Grund, die Probe verbindlich zu machen.

**Ist-Stand**

- **Backup.** `BETA-SCOPE.md:66-69` nennt einen Plattform-Restore-Drill und ein explizites CloudNativePG-S3-Backup-Ziel als
  „für M1 technisch nachgewiesen“ ([Archiv #14](https://github.com/moellenbeck-digital/BloomMD-archiv/issues/14),
  [#79](https://github.com/moellenbeck-digital/BloomMD-archiv/issues/79),
  [#99](https://github.com/moellenbeck-digital/BloomMD-archiv/issues/99)).
- **Widerspruch.** `ARCHITECTURE.md:190` sagt dagegen: „Public operation still needs a database restore drill“. Die Zeile
  stammt aus einer Fassung, die mit Stand 24.11.2026 geprüft wurde (`ARCHITECTURE.md:3`); die Aussage in `BETA-SCOPE.md` ist
  nicht datiert. Der Pilot ist **kein** öffentlicher Betrieb, beide Sätze widersprechen sich also nicht zwingend, aber das
  Repository sagt nirgends, **wann** der Drill zuletzt lief und mit welchem Ergebnis. **Fehlt:** Datum, Dauer und Ergebnis.
  Entschieden am 13.12.2026: Abschnitt 11, Punkt 5. Ohne Protokoll im Repository gilt der Drill hier als nicht belegt.
- **Keine Zusage.** `BETA-SCOPE.md:71`, `:75`: keine individuelle Wiederherstellungszusage und keine Restore-SLA; Tester
  laden nichts hoch, dessen Verlust ein Problem wäre. Dieses Dokument ändert das **nicht**.
- **Werkzeuge im Repository.** `scripts/restore-drill.sh` (Probelauf gegen den lokalen Compose-Stack: Daten anlegen, Dump,
  Rückspielen in eine getrennte Datenbank, Prüfung; nie gegen Produktion), `bun run --cwd apps/app db:restore-drill-marker`
  (legt einen Marker mit Konten, Workspace, Dokument, Ansicht, Sitzung, Token, Audit-Ereignis und erfundenen Agent-Rechten
  an, Aktion `seed`, Rückbau mit `cleanup`) und `bun run --cwd apps/app db:verify-restore` (verweigert, wenn
  `RESTORE_DATABASE_URL` die primäre Datenbank ist; prüft sieben Tabellen und fünf Tabellen der Agent-Rechte, Waisen, den
  Marker, die Agent-Rechte, Export und Löschung)
  (`scripts/restore-drill.sh`; `apps/app/scripts/restore-drill-marker.ts:30`, `:115-145`;
  `apps/app/scripts/verify-restore.ts:4-5`, `:10-26`, `:79-90`, `:145-176`).
- **Lücke der Prüfung (erledigt mit [#927](https://github.com/moellenbeck-digital/BloomMD/issues/927)).** `verify-restore.ts`
  prüft das Vorhandensein von `bloom_users`, `bloom_workspaces`, `bloom_workspace_members`, `bloom_documents`,
  `bloom_document_views`, `bloom_sessions`, `bloom_stripe_events` und über den Marker Konten, Token und ein Audit-Ereignis.
  Seit #927 gehören die Tabellen der **Agent-Rechte** dazu: `bloom_access_tokens` (Token-Metadaten),
  `bloom_agent_token_rights`, `bloom_agent_token_area_rights`, `bloom_agent_token_proposals` und
  `bloom_agent_token_changes` (Protokoll der Agent-Zugriffe). Geprüft wird (1) das Vorhandensein, eine fehlende Tabelle
  macht den Lauf rot und wird namentlich genannt; (2) eine Waisenprüfung (Recht, Vorschlag oder Protokolleintrag ohne Token
  oder ohne Workspace); mit Marker außerdem (3) die Zeilenzahl jeder dieser Tabellen gegen die Zahlen, die der Marker beim
  Anlegen in seinen Payload geschrieben hat (Abweichung: Tabelle, Soll, Ist) und (4) die Stichprobe: Standardrecht und
  Bereichsrecht des Drill-Tokens, sein Vorschlag und sein Protokolleintrag müssen genau so vorhanden sein. Die Ausgabe
  nennt die geprüften Tabellen (`agentRightsTablesChecked`). Die Rechtelogik und das Schema der Tabellen sind unverändert
  (`apps/app/scripts/verify-restore.ts`, `apps/app/scripts/restore-agent-rights.ts`; Test
  `tests/integration/restore-agent-rights-db.integration.test.ts`).

**Pflicht-Messwerte (Vorschlag)**

| Messwert | Alarmgrenze (Startwert) | Messort / Quelle | Verantwortliche Rolle |
| --- | --- | --- | --- |
| Alter des letzten erfolgreichen Datenbank-Backups | **> 26 Stunden** (bei täglichem Backup) | Backup-Status der Plattform (CloudNativePG, Ziel S3) | Betrieb |
| Alter des letzten erfolgreichen Vault-Backups | **> 26 Stunden** | Velero-Zeitplan des Volumes (#112) | Betrieb |
| Alter der letzten **bestandenen** Restore-Probe | **> 35 Tage** während des Pilots | Protokoll der Restore-Probe (Abschnitt 10) | Betrieb; Abnahme Owner |
| Ergebnis der Restore-Probe | **Exit-Code ≠ 0** von `db:verify-restore` oder RTO-Überschreitung (Abschnitt 10) | `db:verify-restore`; Zeitmessung im Protokoll | Betrieb |

Der Wert 26 Stunden ist 24 Stunden plus 2 Stunden Toleranz; ein anderer Zeitplan ändert ihn.

## 10. Restore-Probe

Eine Wiederherstellung, die nie geprobt wurde, ist eine Annahme (`scripts/restore-drill.sh`, Kopfkommentar). Dieser
Abschnitt beschreibt die Probe **für das Testsystem des Piloten**. Er legt kein Werkzeug fest und führt nichts aus.

**Gegenstand (was gesichert und geprüft wird)**

1. **App-Datenbank** (Postgres): alle `bloom_*`-Tabellen, darunter Konten, Mitglieder, Dokumente, Agent-Token und Rechte,
   Audit-Ereignisse.
2. **Learnings-Vault** (Volume): die Karten und `.bloommd/agents.json` (#112).
3. **Nicht** Gegenstand: CMS-Datenbank und Medien ([#207](https://github.com/moellenbeck-digital/BloomMD/issues/207), anderer
   Gegenstand), Sync-Legacy-Verzeichnis, Daten bei der Agentenlaufzeit und beim Modellanbieter (außerhalb von BloomMD).

**Ablauf**

1. **Vorbereiten.** Marker in der **laufenden** Datenbank des Testsystems anlegen
   (`bun run --cwd apps/app db:restore-drill-marker seed`; Kennung des Markers notieren). Eine Pilotkarte im Vault und
   einen Agent-Token-Eintrag mit bekanntem Recht notieren (Name und Recht, kein Tokenwert). Der Marker legt außerdem ein
   Drill-Token mit erfundenen Agent-Rechten an (Standardrecht, ein Bereichsrecht, ein Vorschlag, ein Protokolleintrag) und
   schreibt die Zeilenzahlen der fünf Agent-Tabellen in seinen Payload. Die Zahlen gelten für den Zeitpunkt des Markers:
   die Datenbank bis zur Sicherung nicht mit Agent-Zugriffen beschreiben lassen (oder Abweichungen im Protokoll erklären),
   sonst meldet die Prüfung zu Recht rot.
2. **Sicherung wählen.** Das jüngste erfolgreiche Backup nach dem Marker bestimmen; **Zeitpunkt des Markers** und
   **Zeitpunkt des Backups** festhalten (Grundlage für RPO).
3. **Zurückspielen in eine getrennte Umgebung**: neue Datenbank in einem separaten Cluster oder Namespace, **nie** in die
   primäre Datenbank. Startzeit notieren (Grundlage für RTO).
4. **Prüfen.** `RESTORE_DATABASE_URL=<getrennte Datenbank> RESTORE_EXPECT_EVENT_ID=<Kennung des Markers> bun run --cwd apps/app db:verify-restore`.
   Die Prüfung deckt die Tabellen der Agent-Rechte ab (Vorhandensein, Zeilenzahl gegen den Marker, Rechte des Drill-Tokens,
   Waisen; Abschnitt 9). Zusätzlich von Hand: die notierte Agent-Token-Zeile und ihr Recht (das Drill-Token ist erfunden,
   das notierte Token echt); der Vault enthält die notierte Karte und gleich viele Karten wie vorher.
5. **Messen und protokollieren.** Endzeit, RPO, RTO, Ergebnis je Prüfpunkt, Abweichungen. Das Protokoll gehört in das
   Ticket des Piloten, **ohne** Zugangsdaten, Hostnamen und Tokenwerte.
6. **Aufräumen.** Nur selbst Angelegtes entfernen: die getrennte Datenbank und im Original
   `bun run --cwd apps/app db:restore-drill-marker cleanup`.

**Erfolgskriterium (Vorschlag, interne Zielwerte, keine Zusage)**

| Kriterium | Zielwert | Messung |
| --- | --- | --- |
| `db:verify-restore` | **Exit 0**, keine fehlende Tabelle (auch keine der Agent-Rechte), keine Waisen, Zeilenzahlen der Agent-Tabellen und Rechte des Drill-Tokens wie im Marker, Marker und Export bestätigt | Ausgabe des Befehls |
| **RPO**: Alter der jüngsten wiederhergestellten Änderung zum Zeitpunkt des Ausfalls | **≤ 24 Stunden** | Zeit des Markers gegen Zeit des Backups |
| **RTO**: Zeit vom Start des Zurückspielens bis `db:verify-restore` Exit 0 | **≤ 4 Stunden** | Zeitstempel im Protokoll |
| Vault | notierte Karte vorhanden, Kartenzahl unverändert | Vergleich vorher/nachher |
| Agent-Rechte | Drill-Token samt Rechten, Zeilenzahlen und Waisenfreiheit: `db:verify-restore`; notierter echter Eintrag samt Recht vorhanden | Ausgabe des Befehls; Handprüfung für den echten Eintrag |

RPO und RTO sind **Zielwerte für die Probe**, keine Zusage an Nutzer: `BETA-SCOPE.md:71` bleibt unverändert, es gibt keine
Restore-SLA. Fällt ein Kriterium durch, ist das ein Befund für den Owner, kein Grund für eine stillschweigende Änderung der
Zielwerte.

**Rhythmus (Vorschlag).** Einmal **vor dem Pilotstart**; danach **einmal je Kalendermonat**, solange der Pilot läuft;
zusätzlich nach einem Wechsel des Backup-Ziels, der Postgres-Hauptversion oder einer Migration, die Tabellen aus der
Prüfliste ändert. Der Alarm aus Abschnitt 9 („letzte bestandene Probe älter als 35 Tage“) hält den Rhythmus.

**Verantwortliche Rolle.** **Betrieb** führt die Probe durch und protokolliert; **Owner** nimmt das Ergebnis ab (bestanden,
mit Befund, nicht bestanden). Der Workspace-Owner wird nur informiert, wenn Daten seines Workspace betroffen waren.

## 11. Scope-Entscheidung (Vorschlag)

Vorschlag an den Owner, entschieden am 13.12.2026 (siehe „Entscheidung des Owners“ unten). Es folgt weiterhin kein Termin,
keine Release- und keine SLA-Zusage.

**Pflicht im Pilot**

1. **Synczustand (3.1):** vier Messwerte mit Alarmgrenzen; Voraussetzung ist, dass jemand `/metrics` und `/health` des
   Testsystems abfragt (Betrieb).
2. **Agentengesundheit (4):** drei Messwerte aus der Datenbank (Agent-Token); ein Bericht dazu fehlt.
3. **Rate Limits (6.1):** Prüfung der Proxy-Warnung je Rollout und täglich.
4. **Backup und Wiederherstellung (9, 10):** Restore-Probe vor Pilotstart und monatlich; Backup-Alter überwachen.

**Später (jeweils mit Auslöser)**

| Bereich | Auslöser |
| --- | --- |
| Konnektorzustand (3.2) | Erster Konnektor mit Schreibzugriff |
| Indexzustand (3.3) | Semantische Suche im Pilot-Workspace eingeschaltet (#801) |
| Importzustand (3.4) | Massenimport echter Inhalte |
| Modell- und API-Kosten (5); Aufträge und `last_seen_at` des gehosteten Agenten (4) | Gehostete Agenten (#90); Embeddings über externen Dienst; Budget je Workspace |
| Quotas (6.2); Zahl der `429` (6.1) | `BLOOMMD_ACCOUNT_QUOTA=1`; echte Inhalte; legitime Nutzer werden blockiert |
| Berechtigungssimulation (8) | Rechte je Bereich für Menschen oder Gruppen; häufige Rechteänderungen |

**Nicht**

| Bereich | Grund |
| --- | --- |
| Admin-Ansicht für Betrieb (7) | Wenige Betreiber, vorhandene Berichte genügen; Auslöser in Abschnitt 7 |

**Entscheidung des Owners (13.12.2026, Kommentar in #268)**

1. Die Pflichtliste und die Rollen (Betrieb, Workspace-Owner, Owner) sind angenommen.
2. **Betrieb** im Pilot ist ein benannter Agent, kein Mensch: der Chief-of-Staff-Agent der Brand (eingetragen in Abschnitt 4).
3. RPO ≤ 24 Stunden und RTO ≤ 4 Stunden gelten als Zielwerte der Probe. Es gibt **keine Nutzerzusage**
   (`BETA-SCOPE.md:71`).
4. Die Alarmgrenzen sind Startwerte. Sie werden in der ersten Pilotwoche mit echten Werten bestätigt oder geändert, bevor
   ein Alarm sie nutzt.
5. **Restore-Drill:** Ein Protokoll (Datum, Dauer, Ergebnis) liegt **nicht** im Repository; `docs/nachweise/` enthält keines,
   und die Archivtickets sind nicht Teil dieses Repositorys. „Nachgewiesen“ steht deshalb nicht mehr in `BETA-SCOPE.md`;
   `ARCHITECTURE.md:190` („Public operation still needs a database restore drill“) bleibt gültig. Erst ein Protokoll im
   Repository erlaubt wieder „nachgewiesen“.
6. Ja: `db:verify-restore` schließt die Tabellen der Agent-Rechte vor Pilotstart ein
   ([#927](https://github.com/moellenbeck-digital/BloomMD/issues/927)). **Erledigt** (PR
   [#939](https://github.com/moellenbeck-digital/BloomMD/pull/939)): Abschnitt 9, „Lücke der Prüfung“, und Abschnitt 10.
7. **Ist-Stand Testsystem (13.12.2026):** Der Sync-Server antwortet auf `/ready` mit 200 (`{"status":"ready"}`) und auf
   `/health` mit 200 (Zähler `rooms`, `clients`, `persistenceFailures`, `inFlightRoomOperations`,
   `pendingPersistenceRooms`); `/metrics` verlangt ein Token (401 ohne). Die App hat kein `/ready` und kein `/metrics`
   (404). Ein Prometheus oder gleichwertiger Sammler ist nicht aufgebaut; er ist dafür nicht nötig, solange der Betriebsagent
   `/health` und `/metrics` mit Token abfragt.

## 12. Folgearbeit

Dieses Dokument legt **keine neuen Tickets** an. Es verweist nur auf bestehende; für den Rest steht „kein bestehendes
Ticket gefunden“, dann entscheidet der Owner. Durchsucht wurden die offenen Tickets (`team-ticket liste`, 11.12.2026) nach
`monitor`, `backup`, `restore`, `betrieb`, `alarm`, `metrik`, `kosten`, `admin`, `webdav`, `import`; geschlossene Tickets
wurden nicht durchsucht.

| Thema | Bestehendes Ticket oder Dokument |
| --- | --- |
| Lokaler Pilotbetrieb, Learnings-Vault mit Backup und Restore-Test | [#112](https://github.com/moellenbeck-digital/BloomMD/issues/112) (unverändert), [LEARNINGS-ABLAGE.md](LEARNINGS-ABLAGE.md) |
| Sync-Persistenz, Nachweis nach Wiederverbindung | [#46](https://github.com/moellenbeck-digital/BloomMD/issues/46) (unverändert), [#346](https://github.com/moellenbeck-digital/BloomMD/issues/346) |
| Sync-Konzept, Einzelinstanz, Self-Hosting | [#42](https://github.com/moellenbeck-digital/BloomMD/issues/42), [BLOOMMD-SYNC-KONZEPT.md](BLOOMMD-SYNC-KONZEPT.md) |
| Restore von Datenbank und Medien des CMS (anderer Gegenstand) | [#207](https://github.com/moellenbeck-digital/BloomMD/issues/207) |
| Betreiberoberfläche des CMS (anderer Gegenstand) | [#206](https://github.com/moellenbeck-digital/BloomMD/issues/206) |
| Semantische Suche auf dem Testsystem, Bericht, Betrieb | [#801](https://github.com/moellenbeck-digital/BloomMD/issues/801), [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md) |
| Messlauf gegen Server und Cloud des Testsystems | [#772](https://github.com/moellenbeck-digital/BloomMD/issues/772) |
| E2E-Abnahme für Lebenszyklus, Agenten-Workflow und Betrieb | [#348](https://github.com/moellenbeck-digital/BloomMD/issues/348) |
| Sicherheit und Governance (Aufbewahrung, Verschlüsselung ruhend) | [#263](https://github.com/moellenbeck-digital/BloomMD/issues/263), [SICHERHEIT-UND-GOVERNANCE.md](SICHERHEIT-UND-GOVERNANCE.md) |
| WebDAV-Quelle | [#50](https://github.com/moellenbeck-digital/BloomMD/issues/50), [#264](https://github.com/moellenbeck-digital/BloomMD/issues/264) |
| Gehostete Agenten (nicht Pilot) | [#90](https://github.com/moellenbeck-digital/BloomMD/issues/90), [HOSTED-AGENT-EXECUTION.md](HOSTED-AGENT-EXECUTION.md) |
| Bericht und Alarme für Sync und Agenten (Abschnitte 3.1, 4) | kein bestehendes Ticket gefunden; Owner entscheidet |
| `db:verify-restore` um Agent-Rechte erweitern | **erledigt:** [#927](https://github.com/moellenbeck-digital/BloomMD/issues/927), PR [#939](https://github.com/moellenbeck-digital/BloomMD/pull/939) |
| Protokoll des letzten Restore-Drills, Zielwerte RPO/RTO | kein bestehendes Ticket gefunden; Owner entscheidet |
| Zähler für abgelehnte Anfragen (`429`) | kein bestehendes Ticket gefunden; Owner entscheidet |
| Modell- und API-Kosten je Workspace | kein bestehendes Ticket gefunden; Owner entscheidet |
| Admin-Ansicht für Betrieb, Berechtigungssimulation | kein bestehendes Ticket gefunden; Owner entscheidet |

**Befund außerhalb des Auftrags (nicht geändert).** Die Roadmap nennt für Thema 10 als Grundlage nur `ARCHITECTURE.md`,
#112 und das Sync-Konzept; der Restore-Drill-Nachweis liegt in Archivtickets und ist im Repository nur als Satz in
`BETA-SCOPE.md` sichtbar. `ARCHITECTURE.md:3` trägt den Prüfstand 24.11.2026 und kann neuere Aussagen nicht kennen.

## 13. English summary

**Status: scope document, no commitment to build, no release promise, no date, no SLA.** It rates the seven areas of
theme 10 (operations and administration) of the [platform roadmap](WISSENSPLATTFORM-ROADMAP.md) against **one** scenario:
the **internal pilot starting 22 December 2026**, taken from
[#263, section 1](SICHERHEIT-UND-GOVERNANCE.md#1-szenario-interner-pilot-ab-22122026) and not re-invented (invented test
sources only, lexical search only, one sync instance, no connector, no import). Code statements refer to commit `f06e1d9`
(`main`, 11 December 2026); each cites file and line or is marked *missing* with the search terms. All alarm limits are
**starting values for a decision**, not measured numbers.

| Area | Recommendation | Note |
| --- | --- | --- |
| Sync state | required in the pilot | `/health`, `/ready`, `/metrics` exist; limits, collector and owner role do not |
| Connector state | not | no connector exists; trigger: first connector with write access |
| Index state | later | `embedding:report` exists; required once semantic search is switched on (#801) |
| Import state | not | no import status in the code; the pilot imports nothing |
| Agent health | required in the pilot | agent-token `last_used_at`, expiry and pending proposals exist in the database, no report |
| Model and API cost | later | model cost arises outside BloomMD; no usage counter exists |
| Rate limits and quotas | rate limits: required (configuration check) · quotas: later | proxy warning in `/api/health/ready`; quota enforcement is off |
| Admin view | not | JSON reports on the command line suffice; CMS admin (#206) is a different subject |
| Permission simulation | later | missing; the pilot proves the boundary with a leak measurement |
| Backup and restore | required in the pilot | backup is documented as proven, the restore drill is open in the architecture document, no restore SLA |

**Restore probe (proposal).** Subject: the app database and the learnings vault of the test system. Procedure: seed a
marker, pick the newest backup, restore into a separate database (never the primary one), run `db:verify-restore`
with the marker (it now also checks the agent-rights tables: presence, row counts against the marker, the rights of the
drill token, orphans; #927), check the real agent token entry and the vault by hand, log times, clean up only what was created. Success:
`db:verify-restore` exits 0, **RPO ≤ 24 hours, RTO ≤ 4 hours** as internal targets for the probe, not promises to users.
Rhythm: once before the pilot, then monthly while it runs, and after a change of backup target, Postgres major version or
affected tables. Role: operations runs it, the owner accepts the result.

Section 11 lists what is required for the pilot, what is deferred with its trigger, what is not recommended, and seven
open questions for the owner (who is "operations", RPO/RTO targets, which statement about the restore drill is current,
whether metrics are already collected; the question whether `db:verify-restore` should cover agent rights is answered and
done, #927). Follow-up work points only
to existing tickets (#112, #46, #801, #772, #348, #207, #206); where none exists, the owner decides. No new tickets are
created. #112 and #46 are unchanged.
