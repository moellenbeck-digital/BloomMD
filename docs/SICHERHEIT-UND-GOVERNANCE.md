# Sicherheit und Governance: Scope und Vorschlag (Ticket #263)

**Status: Scope-Dokument, keine Funktions- und keine Release-Zusage. Kein Produktivcode, kein Termin.**
Das Dokument bewertet acht Kontrollen aus Thema 5 der Roadmap ([WISSENSPLATTFORM-ROADMAP.md](WISSENSPLATTFORM-ROADMAP.md),
Zeile „Sicherheit und Governance“) gegen **ein** konkretes Nutzungsszenario: den **internen Pilot ab 22.12.2026**
(Abschnitt 1). Die Scope-Entscheidung in Abschnitt 11 ist ein **Vorschlag** und wartet auf die Entscheidung des Owners.
Planung: W3/Backlog, [#415](https://github.com/moellenbeck-digital/BloomMD/issues/415) hat weiter Vorrang. Eine
Rechtsbewertung ist nicht Teil dieses Dokuments.

Stand der Code- und Doc-Aussagen: **Commit `0196456`** (`main`, 11.12.2026). Jede Aussage zum Ist-Zustand nennt Datei
und Zeile; ändert sich der Code, gilt die Zeile dieses Commits. „Belegt“ heißt: gefunden und gelesen (der Code wurde
nicht ausgeführt). „Fehlt“ heißt: dort nicht gefunden, mit den Suchbegriffen im Text. Gesucht wurde, soweit nicht anders
genannt, in `apps`, `packages` und `plugins` ohne Testdateien, E2E-Dateien und `node_modules`.

Die Grundlagen werden **verlinkt, nicht kopiert**: [ARCHITECTURE.md](ARCHITECTURE.md) (Sicherheitsgrenze, Speicher, Sync),
[BETA-SCOPE.md](BETA-SCOPE.md) (was die Beta zusagt und was nicht), [BLOOMMD-SYNC-KONZEPT.md](BLOOMMD-SYNC-KONZEPT.md)
(E2EE, Self-Hosting), [LOESCHKONZEPT.md](LOESCHKONZEPT.md) (Fristen und Konto-Löschung, [#199](https://github.com/moellenbeck-digital/BloomMD/issues/199))
und [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md) (Rechte, Grenze, Audit-Sollfälle,
[#262](https://github.com/moellenbeck-digital/BloomMD/issues/262)). Szenario: [PILOT-USAGE.md](PILOT-USAGE.md)
(deutsche Fassung [PILOT-NUTZEN.md](PILOT-NUTZEN.md)) und [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md). Aufbau und
Belegstil folgen [WISSENSLEBENSZYKLUS.md](WISSENSLEBENSZYKLUS.md) (#265). Die Tickets
[#116](https://github.com/moellenbeck-digital/BloomMD/issues/116) und
[#111](https://github.com/moellenbeck-digital/BloomMD/issues/111) bleiben unverändert, ebenso LOESCHKONZEPT.md und
RECHTE-UND-DELEGATION.md.

**Grundsatz.** Eine Kontrolle wird nur dann „erforderlich“, wenn der Pilot ohne sie sein Ziel nicht belegen kann oder ein
Datenfluss des Szenarios unkontrolliert bliebe. Was erst bei einem anderen Szenario gebraucht wird (externer Mandant,
echte Inhalte), ist „zurückgestellt“ und nennt seinen **Auslöser**. Was der Code schon leistet, ist „vorhanden“ und wird
nur beibehalten.

## Inhalt

1. [Szenario: interner Pilot ab 22.12.2026](#1-szenario-interner-pilot-ab-22122026)
2. [Übersicht der Bewertungen](#2-übersicht-der-bewertungen)
3. [Mandantentrennung](#3-mandantentrennung)
4. [SSO/SCIM mit Gruppenvererbung](#4-ssoscim-mit-gruppenvererbung)
5. [Datenklassifizierung und DLP](#5-datenklassifizierung-und-dlp)
6. [Aufbewahrung](#6-aufbewahrung)
7. [Löschung und DSGVO-Prozesse](#7-löschung-und-dsgvo-prozesse)
8. [Audit](#8-audit)
9. [Verschlüsselung (Transport, ruhend, E2EE)](#9-verschlüsselung-transport-ruhend-e2ee)
10. [Datenresidenz und selbst betreibbar](#10-datenresidenz-und-selbst-betreibbar)
11. [Scope-Entscheidung (Vorschlag)](#11-scope-entscheidung-vorschlag)
12. [Folgearbeit](#12-folgearbeit)
13. [English summary](#13-english-summary)

## 1. Szenario: interner Pilot ab 22.12.2026

### 1.1 Wer

| Rolle | Wer | Beleg |
| --- | --- | --- |
| Pilotnutzer (Mensch) | Mitglieder zweier Test-Teams (Alpha, Beta) mit Rolle `editor` und ein Gast mit `viewer`, je in ihrem Bereich und im gemeinsamen Bereich | `SUCHE-UND-RAG-PILOT.md:398-400` (Akteure P-A, P-B, P-V) |
| Agent | Je Team ein Agent mit eigenem Token, höchstens `read`/`propose`, eigenem Ablauf | `SUCHE-UND-RAG-PILOT.md:401-402` (AG-A, AG-B); Aufruf mit Token aus `BLOOMMD_TOKEN`: `PILOT-USAGE.md:21-24` |
| Dienstidentität | Eine Dienstidentität ohne zugewiesene Aufgabe, nur Vorschlagen im gemeinsamen Bereich | `SUCHE-UND-RAG-PILOT.md:403` (DI) |
| Workspace-Owner | Vergibt die Rechte der Agenten je Bereich | `PILOT-USAGE.md:36` |
| Betrieb | Richtet Worker, Konfiguration und Schalter auf dem Testsystem ein | `PILOT-USAGE.md:84` |
| Chief of Staff | Entscheidet im Learnings-Vault über `neu`/`bestätigt` | `WISSENSLEBENSZYKLUS.md` (Abschnitt „Automatische Änderungen“), `LEARNINGS-ABLAGE.md:8-20` |

Die Teilnehmerzahl und die Namen der Pilotgruppe stehen in keinem der beiden Szenario-Dokumente (**Fehlt**; gesucht:
`teilnehmer`, `pilotgruppe`, `participants`, `anzahl` in `PILOT-USAGE.md`, `PILOT-NUTZEN.md`,
`SUCHE-UND-RAG-PILOT.md`; einziger Treffer ist die Definition der Messgröße T1, Zeile 362). Dieses Dokument nimmt deshalb
**keine Zahl** an.

### 1.2 Welche Daten

| Datenklasse | Inhalt | Beleg |
| --- | --- | --- |
| **Pilotinhalte** | **Nur erfundene Testquellen, nie echte Inhalte.** Markdown-Karten mit Marken (`CANARY-…`) im Text | `PILOT-USAGE.md:7`, `:75`; Quellen `SUCHE-UND-RAG-PILOT.md:409-424` |
| **Kontodaten** der Pilotnutzer | E-Mail, Name, Passwort-Hash, Sitzungen, Zugriffstoken | `apps/app/src/lib/db.ts:351-366` (Tabelle `bloom_users`), `:469-490` |
| **Agent-Zugang** | Token (nur Hash), Rechte je Bereich, Änderungsprotokoll mit Inhalt der Vorgängerfassung | `apps/app/src/lib/db.ts:281`, `:687`; `apps/app/src/lib/agent-access.ts:44` |
| **Audit-Ereignisse** | Typ, Akteur, Ziel-UUID, Zeit; ohne Inhalt | `ARCHITECTURE.md:188`; `apps/app/src/lib/db.ts:532-543` |
| **Rückmeldungen** | Funde als Ticket im Repository, mit Suchtext, Werkzeug und erwarteter Karte; keine echten Inhalte, keine Token | `PILOT-USAGE.md:38` |

Der Pilot ist damit ein Test der **Rechtegrenze und der Zitate**, nicht der Verarbeitung echter Geschäftsdaten
(`PILOT-USAGE.md:7`). Die Beta-Regel „keine personenbezogenen Daten Dritter, keine Geschäftsgeheimnisse, keine Zugangsdaten“
gilt unverändert (`BETA-SCOPE.md:73-75`).

### 1.3 Wo gespeichert

| Ort | Was | Beleg |
| --- | --- | --- |
| **Gehosteter Cloud-Workspace** auf dem Testsystem: Postgres (CloudNativePG) | Dokumente, Mitglieder, Rechte, Token-Hashes, Audit | `ARCHITECTURE.md:111-129`; Testsystem: `PILOT-USAGE.md:84` |
| **Team-Bereiche** im Workspace oder Vault | `Team/<team>/` mit Übersicht und Vorlagen; die Rechte je Agent gelten je Bereich | `WISSENSLEBENSZYKLUS.md:151`; Entscheidung E4 = V2: `SUCHE-UND-RAG-PILOT.md:426-434` |
| **Lokaler Vault** (Dateien) | Learnings-Karten eines Brand-Clusters auf eigenem Volume; Rechte je Agent in `.bloommd/agents.json` | `LEARNINGS-ABLAGE.md:8-20`; `packages/wiki-cli/src/vault-agents.ts:9-13` |
| **Agentenlaufzeit und Modellanbieter** | Alles, was BloomMD einem Agenten übergibt. **Außerhalb** von BloomMD | `RECHTE-UND-DELEGATION.md:50-56` (Abschnitt 1.2), `:147-159` (Abschnitt 3.4) |

Ob das Testsystem eine eigene Datenbank hat und wo es betrieben wird, steht in keinem der Szenario-Dokumente
(**Fehlt**; gesucht: `Testsystem`, `Standort`, `Anbieter` in `PILOT-USAGE.md`, `SUCHE-UND-RAG-PILOT.md`).

### 1.4 Welche Wege (Datenfluss)

| Nr. | Weg | Was fließt | Beleg |
| --- | --- | --- | --- |
| W1 | Browser/App → App-API → Postgres | Sitzung (Cookie), Dokumente | `ARCHITECTURE.md:125-127` |
| W2 | Browser/App ↔ Sync-Server → Postgres | Yjs-Updates; Ticket mit Gültigkeit 5 Minuten | `ARCHITECTURE.md:159-169`; `apps/app/src/app/api/sync-ticket/route.ts:40` |
| W3 | Agent (CLI/MCP) → App-API | Suchtext, Treffer mit Zitat, Karten; Token im Kopf | `PILOT-USAGE.md:21-24`, `:26-32` |
| W4 | Agentenlaufzeit → Modellanbieter | Alles, was der Agent übergeben bekommt | `RECHTE-UND-DELEGATION.md:50-56`; nicht von BloomMD kontrolliert |
| W5 | Agent (stdio-MCP) → lokaler Vault | Karten als Dateien; täglicher statischer Export | `LEARNINGS-ABLAGE.md:8-20` |
| W6 | App → externe Dienste | E-Mail (Resend), Fehlerberichte (Sentry), Messung (PostHog), Feedback (GitHub, Objektspeicher) | `apps/app/src/lib/production-config.ts:135`, `:169-170`, `:194-195`, `:249`; `LOESCHKONZEPT.md:93-98` |
| W7 | Semantische Suche (Embeddings) | **Nichts:** im Pilot aus (E11, #689) | `PILOT-USAGE.md:7` |

### 1.5 Was das Szenario nicht ist

Kein externer Mandant, keine Organisation mit eigenem Identity Provider, keine echten personenbezogenen Daten oder
Geschäftsgeheimnisse, kein öffentlicher SaaS-Start (`BETA-SCOPE.md:28`), keine gehosteten autonomen Agenten
([#90](https://github.com/moellenbeck-digital/BloomMD/issues/90), `BETA-SCOPE.md:32`). Jede Bewertung unten
folgt aus diesen Grenzen; fällt eine davon, ändern sich die Bewertungen (Auslöser je Kontrolle).

## 2. Übersicht der Bewertungen

| # | Kontrolle | Bewertung | Kurz |
| --- | --- | --- | --- |
| 3 | Mandantentrennung | **vorhanden** | Workspace- und Dokumentgrenze belegt; Bereichsrechte für Menschen fehlen (nicht Teil des Piloterfolgs) |
| 4 | SSO/SCIM mit Gruppenvererbung | **zurückgestellt** | Fehlt vollständig; Auslöser: Organisation mit eigenem Identity Provider |
| 5 | Datenklassifizierung und DLP | **zurückgestellt** | Fehlt; Pilot schützt sich durch die Regel „nur erfundene Inhalte“ |
| 6 | Aufbewahrung | **erforderlich** | Code vorhanden, Zeitplan und Pilotende nicht belegt |
| 7 | Löschung und DSGVO-Prozesse | **vorhanden** | Konto-Löschung und Export belegt; Rechtsfragen offen, nicht hier |
| 8 | Audit | **erforderlich** | Vault vollständig; Cloud: Schreib- und Gate-Ereignisse vorhanden, Lesen und abgelehnte Lesezugriffe fehlen |
| 9 | Verschlüsselung | **Transport: vorhanden · ruhend: erforderlich (Nachweis) · E2EE: zurückgestellt** | TLS-Prüfung belegt; Ruhend ist Betrieb; E2EE passt nicht zum Pilot |
| 10 | Datenresidenz und selbst betreibbar | **zurückgestellt** | Standort nicht belegt; Auslöser: vertragliche Standortvorgabe |

## 3. Mandantentrennung

**Bewertung: vorhanden.** Für Trennung **zwischen Workspaces** und für die Rechte der Agenten je Bereich. Die Trennung
**innerhalb** eines Workspaces gegenüber Menschen ist offen (siehe Ist-Stand, letzter Punkt).

**Begründung aus dem Szenario.** Der Pilot prüft, ob die Suche die Rechte einhält (`PILOT-USAGE.md:7`); ein Fund bei T1
(Leck), T2, T7 oder T8 stoppt ihn (`SUCHE-UND-RAG-PILOT.md:442`). Team Alpha, Team Beta und ein Gast arbeiten im selben
System (1.1). Ohne tragfähige Trennung wäre der Pilot nicht auswertbar.

**Ist-Stand**

- Jede Speicherabfrage löst zuerst die Mitgliedschaft auf: `getWorkspaceForUser` verbindet `bloom_workspaces` mit
  `bloom_workspace_members` und verweigert sonst („Workspace not found or access denied“)
  (`apps/app/src/lib/db.ts:1376-1396`; `ARCHITECTURE.md:125`). Rollen `owner`, `editor`, `viewer`
  (`apps/app/src/lib/db.ts:623-631`).
- Ein zusammengesetzter Fremdschlüssel verhindert, dass eine gespeicherte Ansicht auf ein Dokument eines anderen
  Workspaces zeigt (`apps/app/src/lib/db.ts:968-978`; `apps/app/db/005_tenant_integrity.sql:11`; `ARCHITECTURE.md:127`).
- Geprüft wird das gegen die echte Datenbank: Zugriff auf einen fremden Workspace wird verweigert, Revisionen lecken nicht
  (`apps/app/scripts/verify-database.ts:59-107`; Aufruf `bun run --cwd apps/app db:verify`, `ARCHITECTURE.md:234`).
- Realtime: Das Ticket gilt 5 Minuten und ist an Nutzer, Workspace, Dokument und Recht gebunden; der Sync-Server prüft
  Mitgliedschaft bei jeder Nachricht und bei offenen Verbindungen zusätzlich alle 5 s (`apps/app/src/app/api/sync-ticket/route.ts:40`; `ARCHITECTURE.md:159-167`).
- Agenten: Token an Workspace gebunden, Rechte je Bereich, ohne Eintrag `kein`
  (`apps/app/db/022_agent_rights_default_kein.sql`; `packages/wiki-cli/src/vault-agents.ts:9-13`). Die Grenze, ihre
  Wege und ihre Fälle stehen in [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md), Abschnitt 4; die Suche fragt dieselbe
  Grenze ([SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md), Abschnitt 2). Das wird hier nicht wiederholt.
- Die Leckmessung des Pilots (`bun run pilot:messlauf`) läuft heute im Dateimodus mit einem Temp-Vault
  (`SUCHE-UND-RAG-PILOT.md:447-455`). Der Lauf gegen Server und Cloud des Testsystems ist ein eigenes Ticket
  ([#772](https://github.com/moellenbeck-digital/BloomMD/issues/772)); die Variante mit getrennten Workspaces hat einen
  Integrationstest (`tests/integration/search-read-boundary-db.integration.test.ts`).
- **Fehlt:** Rechte je Bereich für **Menschen**. Ein Mensch liest jedes Dokument seines Workspaces
  (`RECHTE-UND-DELEGATION.md:171`, Zeile „Direktabruf“; offen in `RECHTE-UND-DELEGATION.md`, Abschnitt 6.1, Punkt 4).
  Gesucht: Rollen außer `owner`/`editor`/`viewer` und Bereichsrechte für Mitglieder in `apps/app/src/lib/db.ts` und
  `apps/app/db`: keine.

**Datenfluss.** Anfrage mit Sitzung oder Token → Mitgliedschaft des Nutzers im Workspace → Rolle → Dokument. Agent: Token →
Workspace-Bindung → Recht im längsten passenden Bereich → Dokument. Ein Nein antwortet wie „nicht vorhanden“.

**Verantwortlichkeit (Rolle).** Workspace-Owner: Mitglieder, Rollen, Agent-Rechte. Betrieb: `db:verify` vor jedem Rollout.
Owner (Produktentscheidung): ob der Pilot Bereichsrechte für Menschen braucht (offen, Abschnitt 11).

## 4. SSO/SCIM mit Gruppenvererbung

**Bewertung: zurückgestellt.**

**Begründung aus dem Szenario.** Der Pilot hat eine überschaubare, namentlich bekannte Gruppe von Testkonten (1.1) und
keine Organisation, die ihre Konten aus einem Identity Provider verwaltet (1.5). Rechte gelten je Mitglied und je
Agent-Bereich, nicht je Gruppe (Abschnitt 3). SSO würde dem Pilot nichts beweisen, was er prüfen will.

**Auslöser.** (a) Eine Organisation oder ein externer Mandant verlangt Anmeldung über den eigenen Identity Provider.
(b) Die Zahl der Konten wächst so, dass manuelle Einladung und Entzug nicht mehr beherrschbar sind (Schwelle entscheidet
der Owner). (c) Der Owner entscheidet, dass Rechte je Gruppe statt je Person gelten
(`RECHTE-UND-DELEGATION.md`, Abschnitt 6.1, Punkt 4).

**Ist-Stand**

- **Fehlt (SSO, SCIM).** Gesucht: `saml`, `openid`, `oidc`, `scim`, `sso` in `apps`, `packages`, `plugins` ohne Tests:
  keine Treffer. `oauth` kommt nur in Kommentaren vor: `apps/app/src/lib/mobile-auth.ts:4` (eigene App-Anmeldung per
  Autorisierungscode mit PKCE, kein Fremd-Identity-Provider) und `apps/app/src/lib/db.ts:4034`.
- Die Anmeldung ist lokal: `auth_provider` hat den Standard `local` (`apps/app/src/lib/db.ts:353`), das Passwort wird mit
  PBKDF2-SHA256 und 310.000 Iterationen gehasht (`apps/app/src/lib/passwordAuth.ts:3-4`, `:20`).
- **Fehlt (Gruppen, Vererbung).** Gesucht: `group_id`, `workspace_groups`, `bloom_groups`, `user_groups` in
  `apps/app/src/lib/db.ts` und `apps/app/db/*.sql`: keine Treffer.
- Berührungspunkt, kein SSO: Das CMS soll die Plattform-Identität halten (`ARCHITECTURE.md:194`;
  [#365](https://github.com/moellenbeck-digital/BloomMD/issues/365)).

**Datenfluss.** Heute: Konto und Passwort-Hash in Postgres, Sitzung als HMAC-signierter Cookie
(`apps/app/src/lib/auth.ts:105-106`). Mit SSO käme eine Zusicherung des Identity Providers hinzu, mit SCIM die
Provisionierung der Mitglieder; beides ist nicht gebaut.

**Verantwortlichkeit (Rolle).** Owner (Entscheidung und Auslöser), Betrieb (Anbindung eines Identity Providers),
Workspace-Owner (Zuordnung der Gruppen zu Bereichen).

## 5. Datenklassifizierung und DLP

**Bewertung: zurückgestellt.**

**Begründung aus dem Szenario.** Die Pilotinhalte sind **erfunden** (`PILOT-USAGE.md:7`, `:75`). Eine Klassifizierung und
eine Abflusskontrolle haben nichts Schützenswertes zu unterscheiden. Die Kontrolle des Piloten ist **organisatorisch**
(Regel „keine echten Inhalte“, `PILOT-USAGE.md:38`), nicht technisch. Der Weg W4 (Inhalt → Agentenlaufzeit → Modellanbieter)
bleibt unkontrolliert, ist aber für erfundene Inhalte tragbar.

**Auslöser.** (a) Erste **echte** Inhalte in einem Workspace mit Agent-Zugang. (b) Ein Agent soll Inhalte an ein Modell
übergeben, das ein Dritter betreibt. (c) Ein externer Mandant. Die Entscheidung folgt dann dem Schutzklassen-Konzept
([#771](https://github.com/moellenbeck-digital/BloomMD/issues/771)).

**Ist-Stand**

- **Fehlt.** Gesucht: `dlp`, `classification`, `klassifi`, `schutzklasse`, `sensitivity`, `vertraulich`, `confidential`
  in `apps`, `packages`, `plugins` ohne Tests: nur Treffer ohne Bezug (Dateiprüfung im Wiki
  `apps/app/src/app/api/wiki/route.ts:34`, Sortierung `plugins/obsidian/src/navigator-model.ts:32`).
- **Fehlt (Inhaltsprüfung beim Speichern).** Gesucht: `pii`, `secret scan`, `content filter` in `apps/app/src`,
  `packages/core/src`, `packages/sync/src`, `packages/wiki-cli/src`: keine; `redact` nur für Telemetrie-Pfade
  (`apps/app/src/lib/telemetryPrivacy.ts:6`) und den Abo-Datensatz bei Konto-Löschung (`apps/app/src/lib/db.ts:5085`).
- Das Dokument [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md) sagt es selbst: BloomMD kennt beim Speichern keine
  Schutzklasse und erkennt Abgeleitetes nicht (`SUCHE-UND-RAG-PILOT.md:177-182`).
- Der einzige technische Trennmechanismus sind Bereichsrechte (Abschnitt 3); sie sind keine Klassifizierung.

**Datenfluss.** Inhalt → Suche/Karte → Agent → Modellanbieter (W3, W4). Zwischen Speicher und Agent prüft BloomMD nur das
Recht im Bereich, nicht den Inhalt.

**Verantwortlichkeit (Rolle).** Workspace-Owner: dass nur erfundene Inhalte hineinkommen. Owner: ob eine technische Sperre
nötig ist (offen, Abschnitt 11). Betrieb: Testsystem getrennt von echten Daten halten.

## 6. Aufbewahrung

**Bewertung: erforderlich.** Nicht als neue Funktion, sondern als **Nachweis und Festlegung**.

**Begründung aus dem Szenario.** Der Pilot legt Konten, Sitzungen, Token und Audit-Ereignisse an (1.2). Die Fristen dafür
gelten nur, wenn der Wartungslauf läuft. Für das Ende des Piloten (Test-Workspace, Agent-Token, Konten) steht keine Regel in
den Szenario-Dokumenten.

**Ist-Stand**

- Der Lauf `db:maintenance` löscht Auth-Tokens und Sitzungen 7 Tage nach Ablauf, Zugriffstoken 30 Tage, gelöschte
  Dokumente nach 30 Tagen (`BLOOMMD_DELETED_DOCUMENT_RETENTION_DAYS`), Audit-Ereignisse nach 365 Tagen
  (`BLOOMMD_AUDIT_EVENT_RETENTION_DAYS`) (`apps/app/scripts/maintenance.ts:13-26`; Tabelle in
  [LOESCHKONZEPT.md](LOESCHKONZEPT.md), Abschnitt 1). Sitzungen sind höchstens 30 Tage gültig
  (`apps/app/src/lib/auth.ts:80`).
- **Fehlt: Zeitplan.** Das Löschkonzept sagt: Im Repository gibt es keinen Zeitplan, ohne ihn gelten die Fristen nicht
  (`LOESCHKONZEPT.md:64-65`). Gesucht: `CronJob`, `schedule:` in `*.yml`, `*.yaml`, `*.md`, `*.json` außerhalb
  `node_modules`: nur Dependabot und der E2E-Regressionslauf (`apps/app/e2e/README.md:102`); `db:maintenance` kommt in `*.yml`, `*.yaml`,
  `*.sh`, `*.json` und `Dockerfile` nur als Skriptdefinition vor (`apps/app/package.json:18`), nie als Aufruf.
  Ob der Betrieb den Lauf auf dem Testsystem eingerichtet hat, ist aus dem Repository **nicht belegt**.
- **Fehlt: Frist für Inhalte.** Eine Karte lebt, bis jemand sie löscht; das Löschen ist weich, danach 30 Tage
  (`apps/app/src/lib/db.ts:704`; `apps/app/scripts/maintenance.ts:24`). `stale_after` blendet Karten nur aus der Standardsuche
  aus und löscht nichts (`WISSENSLEBENSZYKLUS.md`, Abschnitt 11, „Ausgeschlossen“).
- Rückmeldungs-Anhänge haben ein Ablaufdatum, aber nichts löscht sie (`LOESCHKONZEPT.md:23`). Der Pilot meldet Funde als
  Ticket im Repository, nicht über diese Funktion (`PILOT-USAGE.md:38`).
- Backups: Aufbewahrung nicht belegt (`LOESCHKONZEPT.md:99-100`).

**Datenfluss.** Zeilen in Postgres → nächtlicher Wartungslauf → Löschung nach Frist; Dokument: weiches Löschen → nach
30 Tagen hart. Vault: Dateien bleiben, bis jemand sie entfernt.

**Verantwortlichkeit (Rolle).** Betrieb: Zeitplan für `db:maintenance`, Backups. Workspace-Owner: Entfernen von
Test-Workspace und Agent-Token am Pilotende. Admins und Rechtsberatung: Fristen rechtlich (`LOESCHKONZEPT.md:3`).

## 7. Löschung und DSGVO-Prozesse

**Bewertung: vorhanden** (technischer Ablauf). Die rechtliche Bewertung ist **nicht** Teil dieses Dokuments.

**Begründung aus dem Szenario.** Auch bei erfundenen Inhalten haben die Pilotnutzer echte Konten mit E-Mail-Adresse und
Namen (1.2). Wer aussteigt, muss Konto und Daten löschen und exportieren können.

**Ist-Stand**

- Konto-Löschung durch die Nutzer: `deleteAccountData` in einer Transaktion, Fremdschlüssel `on delete cascade`
  (`apps/app/src/lib/db.ts:5037`; Ablauf und Ausnahmen in [LOESCHKONZEPT.md](LOESCHKONZEPT.md), Abschnitt 3). Die Route
  verlangt Sitzung, Bestätigung und Passwort und ist begrenzt auf 5 Versuche je Stunde
  (`apps/app/src/app/api/account/delete/route.ts:10-20`).
- Auskunft und Übertragbarkeit: `exportAccountData` liefert Konto, Tarif, Mitgliedschaften, Dokumente, Ansichten und
  Zugriffstoken; die Route verlangt eine Sitzung, kein Token (`apps/app/src/lib/db.ts:4968-5035`,
  `apps/app/src/app/api/account/export/route.ts:5-8`).
- Was bleibt: Audit-Ereignisse ohne Kontobezug bis 365 Tage, Abo-Datensatz geschwärzt, Feedback ohne Frist
  (`LOESCHKONZEPT.md:52-60`). Billing ist in der Beta aus (`BETA-SCOPE.md:29`).
- **Offen, nicht hier zu entscheiden** (`LOESCHKONZEPT.md`, Abschnitt 6): Hosting-Anbieter und Standort (Punkt 7),
  Auftragsverarbeitung und Drittland für Resend, Sentry, PostHog, GitHub, Objektspeicher (Punkt 8), Backups (Punkt 9),
  Feedback (Punkt 6). Das Löschkonzept ist ein **Entwurf, nicht freigegeben** (`LOESCHKONZEPT.md:3`).
- **Fehlt:** ein Verfahren für Betroffenenrechte außerhalb des Selbstbedienungswegs (Berichtigung, Einschränkung,
  Widerspruch). Gesucht: `berichtigung`, `restriction`, `einschränkung`, `widerspruch`, `data subject` in `apps/app/src`
  und `docs/LOESCHKONZEPT.md`: keine.

**Datenfluss.** Nutzer → `/account` → `POST /api/account/delete` → Transaktion über Konto, Sitzungen, Token, Mitgliedschaften,
persönlichen Workspace, Agenten und Einladungen → Ausnahmen laufen über den Wartungslauf (Abschnitt 6).

**Verantwortlichkeit (Rolle).** Betrieb: Löschungen ausführen und belegen. Admins und Rechtsberatung: Bewertung, offene
Punkte des Löschkonzepts. Owner: Freigabe des Löschkonzepts.

## 8. Audit

**Bewertung: erforderlich.** In kleinem Umfang: inhaltsfreie Einträge für erlaubte **und** abgelehnte **Lesezugriffe** der
Agenten in der Cloud. Im Vault ist das schon vorhanden.

**Begründung aus dem Szenario.** Der Pilot misst, ob ein Akteur etwas bekommt, was er nicht bekommen darf, und stoppt bei
einem Fund (`SUCHE-UND-RAG-PILOT.md:442`). Wer einen Fund einordnen soll, braucht Akteur, Bereich, Aktion, Entscheidung und
Zeit. Das Rechtedokument verlangt es als Pflichtfall 5.21 (`RECHTE-UND-DELEGATION.md:327-331`).

**Ist-Stand**

- **Belegt (Cloud).** Tabelle `bloom_audit_events` mit Akteur, Agent, Typ, Ziel-UUID, Zeit, Ergebnis
  (`apps/app/src/lib/db.ts:532-543`, `:689`); ein Einfügepunkt (`apps/app/src/lib/db.ts:3596-3603`). Ereignisarten: Sitzung,
  Passwort, Zugriffstoken, Einladung, Mitglied, Agent, Rechteänderung, Vorschlag, Freigabe-Link, `document.agent_write`
  (`apps/app/src/lib/db.ts:3525-3570`). Sie enthalten nie Markdown, Dateinamen, E-Mail-Adressen oder Token
  (`ARCHITECTURE.md:188`); Aufbewahrung 365 Tage (`apps/app/scripts/maintenance.ts:26`).
- **Belegt (Schreiben durch Agenten).** Jede Änderung mit Agent-Token wird protokolliert, gewöhnliche Speicherungen nicht
  (`apps/app/src/lib/agent-audit.ts:5-6`).
- **Belegt (Cloud, Agentenprotokoll).** Die Tabelle der Agent-Änderungen kennt die Ereignisse `written`, `proposed`,
  `approved`, `rejected`, `undone`, `renamed`, `deleted`, `gate_start` und `gate_denied`
  (`apps/app/db/019_agent_gate_start.sql:12`); die Routen schreiben `written`, `renamed` und `deleted`
  (`apps/app/src/app/api/mindmaps/[filename]/route.ts:107`, `:204`, `:265`). `agent gate start` schreibt auch bei „kein
  Zugriff“ einen Vermerk (`packages/wiki-cli/src/agent-cli.ts:37-41`).
- **Belegt (Vault).** Das Zugriffsprotokoll `.bloommd/access-log.jsonl` hält Zeit, Agent, Bereich, Aktion (`list`, `read`,
  `write`, `propose`) und Entscheidung (`allowed`, `denied`), ohne Inhalt, Titel und Dateinamen
  (`packages/wiki-cli/src/vault-agents.ts:28`, `:268`; `RECHTE-UND-DELEGATION.md:220`); lesbar mit `agent log`
  (`packages/wiki-cli/src/agent-cli.ts:100`).
- **Fehlt (Cloud: Lesen und Ablehnen).** Lesezugriffe (Direktabruf, Liste, Suche über die API) und deren Ablehnung werden im
  Cloud-Audit nicht aufgezeichnet (`RECHTE-UND-DELEGATION.md:182`, Zeile „Audit“, Stand dort `d5bfd8a`). Gesucht:
  `access.denied`, `read.denied`, `agent.read`, `event: "read` in `apps/app/src` (Ereignisarten in
  `apps/app/src/lib/db.ts:3525-3570`, Aufrufe von `logAgentChange`): keine Treffer.
- **Befund.** Das Änderungsprotokoll der Agenten speichert Inhalt (`beforeMarkdown`, `apps/app/src/lib/agent-access.ts:44`).
  Das passt nicht zu „Audit ohne Inhalt“ (`RECHTE-UND-DELEGATION.md`, Abschnitt 6.1, Punkt 8). Bei erfundenen Inhalten
  ist das tragbar; bei echten nicht (Auslöser wie in Abschnitt 5).

**Datenfluss.** Aktion → Ereignis (Akteur, Typ, Ziel-UUID, Zeit, kein Inhalt) → `bloom_audit_events` → Löschung nach
365 Tagen. Im Vault: Aktion → Eintrag in `.bloommd/access-log.jsonl` (erlaubt oder abgelehnt), lesbar mit `agent log`.

**Verantwortlichkeit (Rolle).** Workspace-Owner: Protokoll lesen und Funde melden. Betrieb: Zugriff auf die Tabelle und
Aufbewahrung. Owner: Umfang (nur Agenten, oder auch Menschen).

## 9. Verschlüsselung (Transport, ruhend, E2EE)

**Bewertung:**

| Teil | Bewertung |
| --- | --- |
| Transport | **vorhanden** |
| Ruhend (Datenbank, Volume, Backup) | **erforderlich**, aber als **Betriebsnachweis**, nicht als Funktion in BloomMD |
| Ende-zu-Ende (E2EE) | **zurückgestellt** |

**Begründung aus dem Szenario.** Der Pilot läuft über das Netz zwischen Clients, Agenten, App-API, Sync-Server und
Datenbank (W1 bis W3): Transport muss verschlüsselt sein. Dass die Datenbank und ihre Sicherungen im Ruhezustand
verschlüsselt sind, ist eine Eigenschaft des Clusters, die das Repository nicht belegt. E2EE verträgt sich **nicht** mit dem
Pilotzweck: Suche, Zitat und Agentenzugriff brauchen den Klartext auf dem Server (`BLOOMMD-SYNC-KONZEPT.md:184`, `:201-203`).

**Auslöser (E2EE).** Echte Inhalte, die auch vor dem Betreiber geschützt werden sollen, oder ein externer Mandant mit dieser
Vorgabe; dann Entscheidung 8 des Sync-Konzepts (`BLOOMMD-SYNC-KONZEPT.md:238`,
[#42](https://github.com/moellenbeck-digital/BloomMD/issues/42)).

**Ist-Stand**

- **Transport, belegt.** Die Produktionsprüfung verlangt für `DATABASE_URL` `sslmode=require` oder `verify-full`, für die
  Sync-URL `https:` oder `wss:`, für Website und App `https:`
  (`apps/app/src/lib/production-config.ts:55-62`, `:130-133`, `:173-181`, `:265-266`); der Lauf `release:check` ist bei
  jedem Rollout Pflicht und schlägt fehl, wenn etwas fehlt (`README.md:602`; `ARCHITECTURE.md:190`). Das ist eine
  **Konfigurationsprüfung vor dem Rollout**, keine Laufzeitüberwachung.
- **Geheimnisse, belegt.** Passwörter mit PBKDF2 (`apps/app/src/lib/passwordAuth.ts:3-4`), Zugriffs- und Agent-Token nur
  als SHA-256-Hash (`apps/app/src/lib/db.ts:484`, `:3499`; `ARCHITECTURE.md:127`, `:150-152`), Sitzungen HMAC-signiert
  (`apps/app/src/lib/auth.ts:105-106`). Token auf Mobilgeräten im Schlüsselspeicher, auf Android mit AES-GCM im Keystore
  (`packages/capacitor-keychain/src/index.ts:5`).
- **Ruhend, Fehlt im Anwendungscode.** Gesucht: `createCipher`, `aes-`, `encrypt`, `pgp_sym`, `decrypt`, `e2ee` in
  `apps/app/src`, `apps/app/db`, `packages/core/src`, `packages/sync/src`, `packages/wiki-cli/src`: keine Verschlüsselung
  von Inhalten; `pgcrypto` wird nur als Erweiterung angelegt (`apps/app/src/lib/db.ts:348`). Karten liegen als Klartext
  in Postgres (`BLOOMMD-SYNC-KONZEPT.md:184`). Verschlüsselung von Datenbank-Volume und Backup ist nirgends belegt
  (`BETA-SCOPE.md:66-71` nennt Backup und Restore-Drill, nicht die Verschlüsselung).
- **Vault.** Dateien liegen im Klartext auf dem Volume; Schutz leisten nur Betriebssystem und Container
  (`RECHTE-UND-DELEGATION.md:147-159`, Zeile „Prozess ↔ Datei“).
- **E2EE, Fehlt.** „Ende-zu-Ende gibt es im Quellstand nicht“ (`BLOOMMD-SYNC-KONZEPT.md:73`); Empfehlung dort: Phase 1 ohne
  E2EE (`BLOOMMD-SYNC-KONZEPT.md:201-205`), Entscheidung offen.

**Datenfluss.** Client → TLS → App-API/Sync-Server → TLS → Postgres (Klartext der Karten, Hashes der Geheimnisse).
Agent → TLS → App-API → Antwort im Klartext an die Agentenlaufzeit (W3, W4). Vault: Klartext auf dem Volume.

**Verantwortlichkeit (Rolle).** Betrieb: TLS, Verschlüsselung von Volume und Backup, Nachweis. Owner: E2EE-Entscheidung.
Entwicklung: Konfigurationsprüfung `release:check`.

## 10. Datenresidenz und selbst betreibbar

**Bewertung: zurückgestellt.**

**Begründung aus dem Szenario.** Der Pilot ist intern, ohne Mandanten mit Standortvorgabe und mit erfundenen Inhalten
(1.2, 1.5). Eine Zusage zu Standort oder Eigenbetrieb gibt es nicht und wird nicht gebraucht. Offen ist nur, **wohin** die
Wege W4 und W6 Daten tragen.

**Auslöser.** (a) Ein externer Mandant verlangt vertraglich einen Standort oder Eigenbetrieb. (b) Echte personenbezogene
Daten im gehosteten Workspace; dann gehören Standort, Auftragsverarbeitung und Drittland vorab geklärt
(`LOESCHKONZEPT.md:93-98`). (c) Der Owner entscheidet, selbst betriebene Komponenten als Angebot zu führen.

**Ist-Stand**

- **Standort nicht belegt.** Der Hosting-Anbieter und der Serverstandort sind aus dem Repository nicht belegt;
  „Hetzner“ wird nur erwähnt (`LOESCHKONZEPT.md:93-95`; `README.md:361`, `:602`). **Fehlt:** ein Schalter oder eine
  Konfiguration für Region oder Residenz. Gesucht: `residency`, `region`, `data location`, `datenstandort`: nur
  `BLOOMMD_FEEDBACK_S3_REGION` (`README.md:409`).
- **Externe Empfänger** der Wege W4 und W6: Auftragsverarbeitung, Standort und Drittland sind nicht belegt
  (`LOESCHKONZEPT.md:96-98`). Modellanbieter der Agenten liegen außerhalb von BloomMD (`RECHTE-UND-DELEGATION.md:50-56`).
- **Selbst betreibbar, teilweise belegt.** Lokal ohne Konto (`BETA-SCOPE.md:17`, `:57-61`); Dateispeicher
  (`ARCHITECTURE.md:107`); Sync-Binary neben dem Container (`README.md:311`); Docker-Ziele `app`, `marketing`, `sync`,
  `cms` (`Dockerfile:47`, `:80`, `:89`, `:140`); lokaler Stack `deploy/local/docker-compose.yml`; Postgres ist anbieterneutral
  (`apps/app/src/lib/production-config.ts:44-46`; `ARCHITECTURE.md:111`).
- **Grenzen des Eigenbetriebs.** Der Legacy-Dateisystem-Sync erfüllt Rechte und Audit nicht und ist keine Grundlage
  (`BLOOMMD-SYNC-KONZEPT.md:213-214`); die zweistufige Lösung „Solo“ und „Team/Hosted“ ist ein Vorschlag
  (`BLOOMMD-SYNC-KONZEPT.md:211-212`). Mehr-Instanz-Betrieb des Sync-Servers gibt es nicht (`BETA-SCOPE.md:80`).

**Datenfluss.** Wie in 1.4. Zusätzlich: Weg W6 führt zu Diensten Dritter, deren Standort das Repository nicht nennt.

**Verantwortlichkeit (Rolle).** Betrieb: Standort, Hosting, Verträge. Admins und Rechtsberatung:
Auftragsverarbeitung und Drittland. Owner: ob Eigenbetrieb ein Angebot wird.

## 11. Scope-Entscheidung (Vorschlag)

Vorschlag an den Owner. Eine Entscheidung ist **nicht** getroffen, und es folgt kein Termin und keine Release-Zusage.

**Erforderlich (für den Pilot)**

1. **Aufbewahrung (Abschnitt 6):** Nachweis, dass `db:maintenance` auf dem Testsystem täglich läuft; Festlegung, was am
   Pilotende mit Test-Workspace, Agent-Token und Konten geschieht.
2. **Audit (Abschnitt 8):** Inhaltsfreie Einträge für erlaubte und abgelehnte Lesezugriffe der Agenten **in der Cloud**
   (Sollfall 5.21 in `RECHTE-UND-DELEGATION.md`); der Vault hat sie schon. Der Umfang endet bei Agenten; Menschen sind nicht Teil.
3. **Verschlüsselung ruhend (Abschnitt 9):** Betriebsnachweis für Datenbank, Volume und Backup des Testsystems. Keine neue
   Funktion in BloomMD.

**Vorhanden (beibehalten, keine Entscheidung nötig)**

Mandantentrennung zwischen Workspaces und Agent-Rechte je Bereich (Abschnitt 3), Transportverschlüsselung samt
Konfigurationsprüfung (Abschnitt 9), Konto-Löschung und Export (Abschnitt 7).

**Zurückgestellt (jeweils mit Auslöser)**

| Kontrolle | Auslöser |
| --- | --- |
| SSO/SCIM mit Gruppenvererbung | Organisation mit eigenem Identity Provider; Kontenzahl nicht mehr manuell beherrschbar; Rechte je Gruppe (Abschnitt 4) |
| Datenklassifizierung und DLP | Erste echte Inhalte; Modell eines Dritten; externer Mandant (Abschnitt 5) |
| E2EE | Inhalte, die auch vor dem Betreiber geschützt sein sollen; externer Mandant (Abschnitt 9) |
| Datenresidenz und selbst betreibbar | Vertragliche Standortvorgabe; echte personenbezogene Daten im gehosteten Workspace (Abschnitt 10) |

**Offen (Owner entscheidet)**

1. Genügt die Regel „nur erfundene Inhalte“ (`PILOT-USAGE.md:7`), oder braucht der Pilot eine technische Sperre oder
   einen Hinweis in der Oberfläche?
2. Braucht der Pilot Bereichsrechte für **Menschen**, oder genügt `owner`/`editor`/`viewer` je Workspace
   (`RECHTE-UND-DELEGATION.md`, Abschnitt 6.1, Punkt 4)?
3. Ist der Lauf gegen Server und Cloud des Testsystems ([#772](https://github.com/moellenbeck-digital/BloomMD/issues/772))
   Voraussetzung dafür, die Mandantentrennung als belegt zu führen?
4. Wo läuft das Testsystem (Anbieter, Standort, Verträge)? Die Punkte 7 bis 9 des Löschkonzepts bleiben dort offen.
5. Darf das Agenten-Änderungsprotokoll im Pilot Inhalt speichern (Abschnitt 8, Befund)?

Die Aussage der Roadmap bleibt: SSO, DLP und E2EE sind ohne konkrete Entscheidung keine Release-Zusagen
([WISSENSPLATTFORM-ROADMAP.md:17](WISSENSPLATTFORM-ROADMAP.md)).

## 12. Folgearbeit

Dieses Dokument legt **keine neuen Tickets** an. Es verweist nur auf bestehende; für den Rest steht „kein bestehendes
Ticket gefunden“, dann entscheidet der Owner. Durchsucht wurden die offenen Tickets (`team-ticket liste`, 11.12.2026) nach
`sso`, `scim`, `dlp`, `audit`, `verschl`, `e2ee`, `resid`, `klassif`, `aufbewahr`, `lösch`; geschlossene Tickets wurden nicht
durchsucht.

| Thema | Bestehendes Ticket oder Dokument |
| --- | --- |
| Agent-Token, Rechte je Bereich, Grenze | [#34](https://github.com/moellenbeck-digital/BloomMD/issues/34), [#111](https://github.com/moellenbeck-digital/BloomMD/issues/111) (unverändert), [#262](https://github.com/moellenbeck-digital/BloomMD/issues/262), [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md) |
| Messlauf gegen Server/Cloud, nicht messbare Fälle | [#772](https://github.com/moellenbeck-digital/BloomMD/issues/772), [#773](https://github.com/moellenbeck-digital/BloomMD/issues/773), [#347](https://github.com/moellenbeck-digital/BloomMD/issues/347) |
| Schutzklassen für Abgeleitetes | [#771](https://github.com/moellenbeck-digital/BloomMD/issues/771), [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md) |
| Fristen, Konto-Löschung, Rechtliches | [#199](https://github.com/moellenbeck-digital/BloomMD/issues/199), [LOESCHKONZEPT.md](LOESCHKONZEPT.md) (Entwurf, unverändert) |
| Pilot auf dem Testsystem | [#801](https://github.com/moellenbeck-digital/BloomMD/issues/801), [PILOT-USAGE.md](PILOT-USAGE.md) |
| Wissenslebenszyklus (Ablauf, Archivierung) | [#265](https://github.com/moellenbeck-digital/BloomMD/issues/265), [WISSENSLEBENSZYKLUS.md](WISSENSLEBENSZYKLUS.md) |
| Betrieb, Backup und Wiederherstellung | [#268](https://github.com/moellenbeck-digital/BloomMD/issues/268) (Roadmap 10/10) |
| Transparenz (Quellen, Berechtigung, Modell) | [#267](https://github.com/moellenbeck-digital/BloomMD/issues/267) (Roadmap 9/10) |
| E2EE und Self-Hosting | [#42](https://github.com/moellenbeck-digital/BloomMD/issues/42), [BLOOMMD-SYNC-KONZEPT.md](BLOOMMD-SYNC-KONZEPT.md), Entscheidung 8 |
| Gehostete Agenten (nicht Pilot) | [#90](https://github.com/moellenbeck-digital/BloomMD/issues/90), [HOSTED-AGENT-EXECUTION.md](HOSTED-AGENT-EXECUTION.md) |
| SSO/SCIM, Gruppenvererbung | kein bestehendes Ticket gefunden; Owner entscheidet |
| Audit ohne Inhalt für Lesen und Ablehnen (Cloud) | kein bestehendes Ticket gefunden; Owner entscheidet (Testübernahme der Sollfälle: #347) |
| Verschlüsselung ruhend (Nachweis) | kein bestehendes Ticket gefunden; Owner entscheidet |
| Technische Sperre gegen echte Inhalte, DLP | kein bestehendes Ticket gefunden; Owner entscheidet |
| Datenresidenz, Betroffenenrechte außerhalb der Selbstbedienung | kein bestehendes Ticket gefunden; Owner entscheidet |

**Befund außerhalb des Auftrags (nicht geändert).** `exportAccountData` fragt Konto, Tarif, Rechte, Mitgliedschaften,
Dokumente, Ansichten und Zugriffstoken ab, aber keine Agenten-Aufträge, Agenten-Vorschläge, Änderungsprotokolle und
Audit-Ereignisse (`apps/app/src/lib/db.ts:4968-5035`). Ob das für die Auskunft genügt, ist eine Rechtsfrage und gehört in
den Rahmen von #199.

## 13. English summary

**Status: scope document, no commitment to build, no release promise, no date.** It rates eight security and governance
controls from theme 5 of the [platform roadmap](WISSENSPLATTFORM-ROADMAP.md) against **one** scenario: the **internal
pilot starting 22 December 2026** (hosted cloud workspace on the test system, team areas, agents with tokens, a local vault;
invented test sources only, no real content). Code statements refer to commit `0196456` (`main`, 11 December 2026); each
cites file and line or is marked *missing* with the search terms. Legal assessment is out of scope. #116 and #111 are
unchanged.

| Control | Rating | Note |
| --- | --- | --- |
| Tenant isolation | present | membership join per query, composite foreign key, `db:verify`; per-area rights for humans are missing |
| SSO/SCIM, group inheritance | deferred | nothing built; trigger: an organization with its own identity provider |
| Classification and DLP | deferred | nothing built; the pilot relies on the rule "invented content only"; trigger: first real content |
| Retention | required | purge job exists; no schedule in the repository, no end-of-pilot rule |
| Deletion and privacy processes | present | account deletion and export exist; legal questions stay open in #199 |
| Audit | required | vault complete; cloud has write and gate events, but reads and denied reads are missing |
| Encryption | transport present · at rest required (operator evidence) · E2EE deferred | TLS is checked before rollout; E2EE conflicts with server-side search and agents |
| Data residency and self-hosting | deferred | location not documented; trigger: a contractual location requirement |

The proposal in section 11 lists what is required for the pilot (retention evidence, content-free audit of agent reads in the cloud,
operator evidence for encryption at rest), what is present, what is deferred with its trigger, and what remains open for the
owner. Follow-up work points only to existing tickets; where none exists, the owner decides.
