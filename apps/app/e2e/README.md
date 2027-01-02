# E2E-Tests (Playwright)

## Gegen das Testsystem

`playwright.testsystem.config.ts` testet ein bereits laufendes System (z. B. `bloommd-test`). Sie startet
keinen Server (`webServer`) und kein `globalSetup`; nur das Projekt `chromium` (Desktop Chrome) läuft.
Das Testsystem muss im Testmodus laufen: `BLOOMMD_REQUIRE_AUTH=1`, `BLOOMMD_E2E_AUTH_BYPASS=1`,
`BLOOMMD_E2E_TEST_MODE=1`, `BLOOMMD_LOCAL_DEPLOYMENT=1` (seit #169; ohne die dritte Variable ist der Bypass im
Produktionsbuild aus).

```bash
cd apps/app
PLAYWRIGHT_BASE_URL=http://<testsystem-host>:3000 bunx playwright test -c playwright.testsystem.config.ts --grep @t<nr>
# oder: PLAYWRIGHT_BASE_URL=… bun run test:e2e:testsystem --grep @t<nr>
```

Umgebungsvariablen:

- `PLAYWRIGHT_BASE_URL` — **Pflicht**. Fehlt sie oder ist sie leer bzw. keine URL, bricht das Laden der Config sofort mit einer Meldung ab.
  `<testsystem-host>` in den Beispielen ist ein Platzhalter. Den echten Hostnamen des Testsystems nennen die Umgebung bzw. das GitOps-Repo; er gehört nicht in dieses öffentliche Repo.
- `PLAYWRIGHT_ARTIFACTS_DIR` — optional, Standard `./test-results-testsystem`. Darin liegen `results/` (Artefakte) und `report/` (HTML-Bericht).

## Über http auf einer IP (#894)

Der Proxy lässt HSTS und `upgrade-insecure-requests` nur bei nachweislich http weg. Lokal entsteht der Aufbau so
(Produktionsbuild, kein Flag, kein Durchreicher; Build und Start über `scripts/team-lauf`):

```bash
IP=$(hostname -I | awk "{print \$1}")        # eine Adresse, die nicht localhost ist
bun run build:app                              # Produktionsbuild, einmal
cd apps/app
BLOOMMD_REQUIRE_AUTH=1 BLOOMMD_AUTH_SECRET=<mind. 32 Zeichen> BLOOMMD_E2E_AUTH_BYPASS=1 BLOOMMD_E2E_TEST_MODE=1 BLOOMMD_LOCAL_DEPLOYMENT=1 \
  NEXT_PUBLIC_APP_URL=http://$IP:3000 NEXT_PUBLIC_SITE_URL=http://$IP:3000 bunx next start -H 0.0.0.0 -p 3000 &
PLAYWRIGHT_BASE_URL=http://$IP:3000 bunx playwright test --grep "@t894|@t563|@t564"   # Standard-Config: reuseExistingServer, kein Browser-Flag
```

`@t894` (`http-ip-header-t894.spec.ts`, App und Marketing) setzt `launchOptions.args` selbst zurück, damit auch die
Testsystem-Config das Flag `--unsafely-treat-insecure-origin-as-secure` nicht wirksam macht; ohne http-IP-URL wird nur der
Fall „echte http-IP“ übersprungen, die Fälle mit `x-forwarded-proto` laufen immer. `@t394` löst das Einfügen über ein
synthetisches `paste`-Event aus und braucht `navigator.clipboard` nicht.

Der https-Fall (`x-forwarded-proto: https`) prüft `upgrade-insecure-requests` an jedem Produktionsbuild (`PLAYWRIGHT_SERVER_MODE=production`
oder `next start`). Ein Dev-Server kennt die Direktive nicht (die CSP hat dort `unsafe-eval`): der Fall wird sichtbar übersprungen,
nicht stillschweigend grün. Hinter einem Proxy, der die CSP umschreibt (Testsystem: nginx-Sidecar `csp-proxy`), setzt
`PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY=<Grund>` nur diese eine Prüfung aus; HSTS und alle übrigen Header werden weiter geprüft.
Belegt ist die Direktive dort durch die Unit-Tests `src/proxy.test.ts` (App, Marketing).

In CI läuft Full E2E in parallelen Teil-Jobs (`e2e-core`, `e2e-offline-file`, `e2e-offline-cloud`, `e2e-agent-gate` in
`.github/workflows/ci.yml`); der Job `full-e2e` ist nur grün, wenn alle Teile grün sind. Wo unten „Job `full-e2e`“ steht,
ist einer dieser Teile gemeint.

Ausgeschlossen sind (Projekt `chromium`):

| Spec | Grund |
| --- | --- |
| `wiki.spec.ts`, `wiki-timelapse-demo.spec.ts` | braucht einen eigenen Server (`playwright.wiki.config.ts`) |
| `wiki-proposals-t533.spec.ts` (#533) | braucht einen eigenen Server mit `BLOOMMD_WIKI_PROPOSALS_DIR`/`BLOOMMD_WIKI_DIR` auf Temp-Ordnern (`playwright.wiki-proposals-t533.config.ts`, `bun run test:e2e:wiki-proposals-t533`), nur K1–K3 (Review-Ansicht); K4–K7 stehen in `wiki-proposals-t533-cli.spec.ts` (ohne Server, läuft mit der Testsystem-Config, `--grep @t533`) |
| `wiki-abnahme-t698.spec.ts` (#698, 5 Fälle: K3b, K4f, K6b, K9b, K10d, `@t698`) | braucht eigenen Server mit einem Bestand (Referenz + 994 Lastseiten, freigegebener und gesperrter Bereich) (`playwright.wiki-abnahme-t698.config.ts`, Port 3315, `bun run test:e2e:wiki-abnahme-t698`; in der Config laufen auch die sechs Specs @t531–@t537 ohne eigenen Server, zusammen 39 Fälle). Gegen das Testsystem läuft die Spec mit `playwright.testsystem.config.ts`; fehlt dort die Wiki-Konfiguration (K3b und K4f gibt es dort nie), überspringt der Fall mit Anmerkung `nicht-messbar` (nie grün; der Nachtlauf führt ihn als „nicht messbar“). Zeilen aus dem Bericht: `bun run wiki:abnahme --e2e-bericht`; Bedarf des Testsystems: `docs/LLM-WIKI-ABNAHME.md` §6 |
| `beta-gate.spec.ts` | braucht eigene Server-Umgebung (`playwright.beta.config.ts`) |
| `open-signup.spec.ts` | braucht eigene Server-Umgebung (`playwright.open-signup.config.ts`) |
| `trial-readonly-t378.spec.ts` | braucht eigene Server-Umgebung mit Postgres (`playwright.trial-readonly.config.ts`, `bun run test:e2e:trial-readonly`; `BLOOMMD_TRIAL_READONLY=1`, Testende und Tarif per SQL gesetzt); läuft in der CI (Job `full-e2e`, eigene Wegwerf-Datenbank, `db:migrate`; siehe „Testkonto“ unten) |
| `pilot-messlauf-t665.spec.ts` (#665 K1–K5) | keine Klickoberfläche, kein Server: führt `bun run pilot:messlauf` aus (MCP, Agenten-CLI und `bloommd-wiki workspace search` gegen Temp-Vaults, Dateimodus; Befehl `scripts/pilot/messlauf.ts`, Referenzsatz `scripts/pilot/referenzsatz.ts`) und prüft die Tabelle T1–T8, T1 = T2 = T7 = T8 = 0, Exit 0 und dass keine Testdaten übrig sind; zweiter Fall mit eingeschleustem Leck (`--leck AG-B=A`): T1 > 0, Exit 1, Fundstelle ohne Karteninhalt (`--grep @t665`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`; der volle Lauf dauert etwa 4 Minuten, deshalb über `scripts/team-lauf`). Die Logik (Leck-Erkennung, Auswertung, Referenzsatz) hat Unit-Tests in `scripts/pilot/*.test.ts` (`bun run test:qa`) |
| `pilot-zitate-t773.spec.ts` (#773 K1–K6, `@t773`) | keine Klickoberfläche, kein Server, kein Modellaufruf: `bun run pilot:messlauf --stichprobe` zweimal mit gleicher Saat gibt dieselben 50 Zitate (Quelle, Abschnitt, Aussage, Spalte „trägt“ leer; die Datei im Repo hat denselben Stand); die Zeilen T4 und T5 mit Bewertungsdateien der Proben (`--bewertung`): unbewertet „nicht messbar — Bewertung fehlt (0/50 bewertet)“ ohne Fehler, 46 × ja gibt 0,92 bestanden, unter 0,90 nicht bestanden mit Exit 3, T5 ≥ 0,80 bestanden mit Zahl der Aussagen, `--t5-ohne-zitate` nicht bestanden mit Exit 3, Falltabelle mit S3, S4, S6, S7 „dauerhaft nicht messbar“ (#1012) und S9 (#771). Aufruf: `PLAYWRIGHT_BASE_URL=http://127.0.0.1:9 bunx playwright test -c playwright.testsystem.config.ts --grep @t773` (der volle Lauf dauert etwa 20 Minuten, deshalb über `scripts/team-lauf`). Unit-Tests: `scripts/pilot/zitate.test.ts`, `scripts/pilot/referenzantworten.test.ts` |
| `pilot-zitat-leck-t801.spec.ts` (#801 K1–K3, `@t801`) | keine Klickoberfläche, kein Server, kein Netz: Temp-Vault mit den erfundenen Quellen des Referenzsatzes, `agent setup` je Akteur (AG-A, AG-B, DI, P-V), `bloommd_search` über `agent mcp --vault`. Prüft Treffer mit vollständigem Zitat, 0 Lecks (Leck-Teil von T1, ein Lauf; T2 = Entzug bleibt bei @t665), die Gegenprobe (AG-B mit absichtlichem Leserecht auf A: die Prüfung findet das Leck) und den Hinweis „Mit Stichwörtern suchen“. Aufruf: `PLAYWRIGHT_BASE_URL=http://127.0.0.1:9 bunx playwright test -c playwright.testsystem.config.ts --grep @t801` (die Config verlangt die Variable, die Spec spricht die URL nie an). Der Cloud-Workspace des Pilots ist damit nicht geprüft (dafür braucht es Zugänge zum Testsystem); die Messung dort steht in den Berichten zu #827 |
| `pilot-modellkontext-t685.spec.ts` (#685 K1–K6) | keine Klickoberfläche, kein Server: `bun run pilot:messlauf` mit Aufzeichnung des Modellkontexts (Kanal „Modellkontext“, S10 gemessen, T1 = 0, Exit 0, nichts übrig); mit `--leck AG-B=A` Exit 1 und Fund im Kanal „Modellkontext“ nur mit der Canary-Marke; ohne Schalter keine Aufzeichnungsdatei; Schalter plus `NODE_ENV=production`: keine Datei, Hinweis auf stderr; Datei 0600 ohne Schlüssel (`--grep @t685`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`; der volle Lauf dauert etwa 4 Minuten, deshalb über `scripts/team-lauf`). Unit-Tests: `packages/wiki-cli/src/modellkontext.test.ts`, `scripts/pilot/kontext.test.ts` |
| `embedding-dienst-t692.spec.ts` (#692 K1–K3) | keine Klickoberfläche, kein Server der App: führt `bun run pilot:embedding-probe` (`scripts/pilot/embedding-probe.ts`, Adapter `packages/core/src/embedding.ts`) gegen den Embedding-Dienst aus und prüft Modell-ID `bge-m3-int8:1024`, Dimension 1024, Anzahl 2, Exit 0, keine Vektorwerte in der Ausgabe und dass nichts übrig bleibt. Aufruf: `--grep @t692`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`. Env: `PLAYWRIGHT_EMBEDDING_URL` — **Pflicht** für `@t692`, z. B. `http://<embedding-host>:7997` (Platzhalter; den echten Wert nennen die Umgebung bzw. das GitOps-Repo), lokal z. B. `http://127.0.0.1:7997`. Fehlt sie oder ist sie leer bzw. keine URL, ist K1 rot mit der Meldung „PLAYWRIGHT_EMBEDDING_URL is not set …“ (nie übersprungen); ein eigener Fall prüft diese Meldung. **Voraussetzung: der Dienst ist ausgerollt und erreichbar** (im Testsystem vom Betrieb, lokal aus `deploy/local/embedding/`, siehe dessen README). Ist er es nicht, ist der Test rot und meldet „Dienst nicht erreichbar: <URL>“; er wird nie übersprungen. Ein zweiter Fall prüft diese Meldung gegen einen freien lokalen Port (ohne Dienst). Die Standard-Config (`playwright.config.ts`, CI-Job `full-e2e`) nimmt die Spec aus (`testIgnore`), weil dort kein Dienst läuft |
| `suche-lesegrenze-t668.spec.ts` (#668, 8 Fälle: K1, K2, K3, K3b, K4, K5, K6, K7) | keine Klickoberfläche, kein Server: Agenten-CLI, MCP und `bloommd-wiki workspace search` gegen Temp-Vaults (`--grep @t668`, Testsystem-Config, Dateimodus). Die Cloud-Fälle stehen in `tests/integration/search-read-boundary-db.integration.test.ts` (Postgres, CI) |
| `zitat-lesegrenze-t667.spec.ts` (#667 K1–K5) | keine Klickoberfläche, kein Server: MCP (`agent mcp --vault`) und `bloommd-wiki workspace search` gegen Temp-Vaults (`--grep @t667`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`, Dateimodus). Die Cloud-Fälle stehen in `tests/integration/search-read-boundary-db.integration.test.ts` (Postgres, CI) |
| `zeitfilter-t666.spec.ts` (#666 K1–K6) | keine Klickoberfläche, kein Server: MCP (`agent mcp --vault`) und `bloommd-wiki workspace search` (mit `--include-stale`) gegen Temp-Vaults (`--grep @t666`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`, Dateimodus). Das Werkzeug `workspace_search` bedient kein MCP-Server dieses Repos; es ist in `packages/core/src/workspace-agent.test.ts` belegt |
| `agent-gate-start-cloud-t599.spec.ts` (#599 K6) | braucht eigene App, migrierte Postgres-Datenbank und Mail-Outbox-Datei (Konto per Bestätigungsmail, `playwright.agent-gate-t599.config.ts`, `bun run test:e2e:agent-gate`); am Testsystem ohne Outbox nicht lauffähig. K1–K5 und K7 (Agenten-CLI/MCP gegen Temp-Vault) laufen dort mit `--grep @t599`; gegen eine Instanz mit echter Anmeldung: `playwright.testsystem-auth.config.ts` (`bun run test:e2e:testsystem-auth`, Abschnitt „Cloud-Fälle gegen die Auth-Instanz“) |
| `agent-gate-finish-cloud-t600.spec.ts` (#600 K8) | braucht eigene App, migrierte Postgres-Datenbank und Mail-Outbox-Datei (Konto per Bestätigungsmail, `playwright.agent-gate-t599.config.ts`, `bun run test:e2e:agent-gate`); am Testsystem ohne Outbox nicht lauffähig, läuft in der CI im Job `full-e2e`. K1–K7, K9, Z1 und Z2 (Agenten-CLI/MCP gegen Temp-Vault) laufen dort mit `--grep @t600`; gegen eine Instanz mit echter Anmeldung: `playwright.testsystem-auth.config.ts` (`bun run test:e2e:testsystem-auth`, Abschnitt „Cloud-Fälle gegen die Auth-Instanz“) |
| `team-init-cloud-t743.spec.ts` (#743) | braucht eigene App, migrierte Postgres-Datenbank und Mail-Outbox-Datei (`playwright.agent-gate-t599.config.ts`, `bun run test:e2e:agent-gate`); am Testsystem ohne Outbox nicht lauffähig, läuft in der CI im Job `full-e2e`. Am Testsystem gibt es damit keinen `@t743`-Fall mehr (`--grep @t743` findet nichts) |
| `agent-vorschlaege-sichtbar-t1298.spec.ts` (#1298 K1–K8, `@t1298`) | braucht ein echtes Konto, echten Workspace, zwei Agent-Tokens (A propose, B read im selben Bereich) und den Sync-Server; legt alles über die API an und räumt es weg. Lokal und in der CI: `playwright.agent-gate-t599.config.ts`, `bun run test:e2e:agent-gate`. Am Testsystem mit Auth-Bypass nicht lauffähig (keine Registrierung, keine Bestätigungsmail; die Testsystem-Config schließt ihn aus); gegen die Auth-Instanz: `PLAYWRIGHT_BASE_URL=… PLAYWRIGHT_MAIL_OUTBOX=… bun run test:e2e:testsystem-auth --grep @t1298`. Prüft: K1 Suche findet den eigenen Vorschlag, markiert; K2 Liste und Lesen mit Marke; K3 Verweis auf den offenen Vorschlag wird angenommen, einer ins Leere nicht; K4 `bloommd_my_proposals`; K5 Agent B sieht nichts (Suche, Liste, Lesen 404); K6 Badge mit Zahl, sinkt, bei 0 weg; K7 Auswahl, Vorschau, Sammelfreigabe, danach ohne Marke; K8 Sammelablehnung, A sieht sie nicht mehr offen |
| `freigabe-verifiziert-cloud-t1596.spec.ts` (#1596 K1–K7, `@t1596`) | braucht ein echtes Konto, echten Workspace, einen Agent-Token (`write` in `Team/ops`) und den Sync-Server; legt alles über die API an und räumt es in `afterEach` immer weg (auch nach Fehler oder Zeitüberschreitung: Token widerrufen, Konto samt Workspace und Karten gelöscht). Lokal und in der CI: `playwright.agent-gate-t599.config.ts`, `bun run test:e2e:agent-gate`. Am Testsystem mit Auth-Bypass nicht lauffähig (die Testsystem-Config schließt ihn aus); gegen die Auth-Instanz: `PLAYWRIGHT_BASE_URL=… PLAYWRIGHT_MAIL_OUTBOX=… bun run test:e2e:testsystem-auth --grep @t1596`. Prüft: K1 Agent legt Startseite, Skill-Karte ohne Wissens-Frontmatter und eine selbst verifizierte Karte an, `agent context` lädt nichts (`startseite_nicht_freigegeben`); K2 Token gibt nicht frei (403 `nur_menschen`), eigene Freigabe wird zur Anfrage; K3 Owner gibt die Startseite in `/freigabe` frei, nur sie wird geladen; K4 Owner gibt die Skill-Karte an der Karte frei (Stand „freigegeben“, `status: stable`, `verified`); K5 `agent context` liefert beide, die selbst verifizierte bleibt Hinweis; K6 nach einer Textänderung durch den Agenten steht die freigegebene Skill-Karte nur noch unter `hinweise`; K7 eigene Karte des Owners (`autor` = Owner): Status `darfFreigeben: false` (`selbstfreigabe`), kein Banner, kein Button, nicht geladen. |
| `agent-bereich-unbekannt-t1297.spec.ts` (#1297 K1–K5, `@t1297`) | braucht ein echtes Konto (Bestätigungsmail über die Mail-Outbox), echten Workspace und echtes Agent-Token; legt alles über die API an und räumt es weg (Token widerrufen, Konto samt Workspace und Karten gelöscht). Lokal und in der CI mit eigener App und Postgres: `playwright.agent-gate-t599.config.ts`, `bun run test:e2e:agent-gate` (CI-Job `full-e2e`). Am Testsystem mit Auth-Bypass nicht lauffähig (die Sitzungs-ID ist dort die E-Mail-Adresse, keine UUID: kein Workspace, kein Token); gegen die Auth-Instanz: `PLAYWRIGHT_BASE_URL=… PLAYWRIGHT_MAIL_OUTBOX=… bun run test:e2e:testsystem-auth --grep @t1297`. Prüft: K1 Unterbereich „Recherche/Quellen“ ohne Regel → 404 `AREA_UNKNOWN` mit `allowedAreas`; K2 ausdrückliches `kein` → 403, gleich mit und ohne Owner-Karten; K3 Bereich ohne Regel → dieselbe 404 mit und ohne Owner-Karten, ohne Hinweis auf sie; K4 Eintrag `agent-area-request` (Agent, Bereich, Begründung, Recht), Rechte unverändert; K5 Annehmen → 201, Ablehnen → 404 |
| `agent-karte-doppelt-409-t1310.spec.ts` (#1310, `@t1310`) | braucht ein echtes Konto (Bestätigungsmail über die Mail-Outbox), echten Workspace und echtes Agent-Token; legt alles über die API an und räumt es weg (Token widerrufen, Konto samt Workspace und Karten gelöscht). Lokal und in der CI mit eigener App und Postgres: `playwright.agent-gate-t599.config.ts`, `bun run test:e2e:agent-gate` (CI-Job `e2e-agent-gate`). Am Testsystem mit Auth-Bypass nicht lauffähig (die Sitzungs-ID ist dort die E-Mail-Adresse, keine UUID: kein Workspace, kein Token); gegen die Auth-Instanz: `PLAYWRIGHT_BASE_URL=… PLAYWRIGHT_MAIL_OUTBOX=… bun run test:e2e:testsystem-auth --grep @t1310`. Prüft: Agent-Token mit write in „A“ legt `A/Titel.md` an → 201, noch einmal (auch `a/titel.md`) → 409 `MAP_EXISTS` mit `filePath` der vorhandenen Karte, genau eine Karte „Titel“ in der Liste; mit propose in „B“ → 409 statt Vorschlag; der angemeldete Mensch bekommt weiter die Kopie mit Suffix |
| `remote-mcp-t1301.spec.ts` (#1301 K1–K8, `@t1301`; #1587 K1–K5 und U1–U3, `@t1587`: `bloommd_update_map` mit `markdown`; U1–U3 ist die Oberfläche des Besitzers: Vorschlag in „Agenten verwalten“, Freigabe, write ersetzt sofort) | braucht ein echtes Konto (Bestätigungsmail über die Mail-Outbox), echte Workspaces und echte Agent-Tokens; der Agent ruft nur `POST /mcp` auf (kein Browser), alles entsteht über die API und wird in `afterEach` immer weggeräumt (auch nach Fehler oder Zeitüberschreitung: Token widerrufen, Konto samt Workspaces und Karten gelöscht). Lokal und in der CI mit eigener App und Postgres und niedrigen Grenzwerten (`BLOOMMD_MCP_RATE_LIMIT=12`, `BLOOMMD_MCP_MAX_RESPONSE_BYTES=8000`): `playwright.agent-gate-t599.config.ts`, `bun run test:e2e:agent-gate` (CI-Job `e2e-agent-gate`). Am Testsystem mit Auth-Bypass nicht lauffähig (kein Workspace, kein Token, keine Mail-Outbox; die Testsystem-Config schließt ihn aus); gegen die Auth-Instanz: `PLAYWRIGHT_BASE_URL=… PLAYWRIGHT_MAIL_OUTBOX=… [BLOOMMD_MCP_RATE_LIMIT=… BLOOMMD_MCP_MAX_RESPONSE_BYTES=…] bun run test:e2e:testsystem-auth --grep @t1301`. Die Grenzwerte einer fremden Instanz kennt der Test nicht: Er liest sie aus diesen Variablen (dieselben Werte wie an der Instanz); ohne `BLOOMMD_MCP_RATE_LIMIT` entfällt K6, ohne `BLOOMMD_MCP_MAX_RESPONSE_BYTES` (oder außerhalb 2000–100000) K7, jeweils als „übersprungen: …“ mit Begründung in Schrittliste und Bericht, nicht rot. Prüft: K1 `initialize`/`tools/list` = Werkzeugnamen des CLI-MCP (`agent mcp --cloud`), GET/DELETE → 405; K2 mit propose Suchen und Lesen, `bloommd_update_map` → Vorschlag beim Owner, nichts angewendet; K3 mit read kein Schreiben, ohne Recht 403; K4 fremder Workspace → 403; K5 ohne/mit ungültigem Token → 401 mit `WWW-Authenticate: Bearer`; K6 über der Aufrufgrenze → 429 mit `Retry-After`, andere Tokens unberührt; K7 zu große Antwort → Werkzeugfehler mit Hinweis statt Daten; K8 Einrichtung in `docs/REMOTE-MCP.md` je höchstens 5 Zeilen |
| `agent-stand-vault-t1299.spec.ts` (#1299 K1–K7, `@t1299`) | Agenten-CLI gegen Temp-Vault, ohne Server und Konto; jeder Fall legt seinen Vault an und räumt ihn weg. Läuft in der Standard-Config (Nachtlauf und Tester); die PR-CI führt nur die Dateien aus, die `ci.yml` nennt, diese gehört nicht dazu. Für sich: `--grep @t1299`. Prüft: K1 `agent stand anlegen/liste/zeigen` (Manifest und Kopien unter `Staende/<name>/`); K2 `agent context --stand` liefert nach einer Änderung den festgeschriebenen Text, ohne `--stand` seit #1300 der Start-Kontext (`bereich_fehlt` ohne Team-Bereich); K3 mit Agentenschlüssel `nur_owner` bei anlegen, zuruecksetzen, import (nichts geschrieben); K4 `vergleich` (neu, entfernt, geaendert, gleich); K5 `zuruecksetzen` mit Änderungslog und `agent undo`; K6 `export`, `lint` ohne Befund und `import` mit denselben Hashes; K7 Bereich mit `kein` bleibt auch im Stand verborgen |
| `agent-kontext-vault-t1300.spec.ts` (#1300 K1–K8, `@t1300`) | Agenten-CLI und MCP (`agent mcp --vault`) gegen Temp-Vault, ohne Server und Konto; jeder Fall legt seinen Vault an und räumt ihn weg. Läuft in der Standard-Config (Nachtlauf und Tester); die PR-CI führt nur die Dateien aus, die `ci.yml` nennt, diese gehört nicht dazu. Für sich: `--grep @t1300`. Prüft: K1 `agent context --bereich Team/x` liefert Startseite zuerst und freigegebene verlinkte Karten mit Version und Hash (ohne `--bereich` der Team-Bereich des Agenten, ohne Startseite `startseite_fehlt`); K2 unverifizierte, `generated` und nach `verified` geänderte Karten nur unter `hinweise`, ohne Inhalt; K3 `type: skill` ergibt `typ: skill`; K4 Link in einen Bereich mit `kein` erhöht nur `ausgeblendet`, Pfad und Inhalt stehen nirgends; K5 selbst angelegte und selbst verifizierte Karte steht nicht im Kontext (auch nicht nach dem Aktualisieren); K6 `--max-zeichen`: übrige Karten ganz unter `abgeschnitten`, keine halb; K7 CLI und MCP liefern dasselbe, `--stand` unverändert; K8 nicht freigegebene Startseite ergibt `startseite_nicht_freigegeben`, zu kleines Limit `limit_zu_klein`, jeweils Exit 1 ohne Karten |
| `agent-stand-rest-t1299.spec.ts` (#1299 K8, `@t1299`) | Standard-Config (Dateimodus, Konto wie `cross-map-save-target-t882.spec.ts`), nicht in der PR-CI (`ci.yml` nennt die Dateien einzeln); jeder Fall legt Konto und Karte `e2e-stand-t1299-*` an und löscht die Karte am Ende. Prüft `GET /api/mindmaps/<datei>?format=markdown` (200, `text/markdown`, Frontmatter), das unveränderte JSON ohne Parameter und mit `format=json`, 400 `UNKNOWN_FORMAT`, 401 ohne Sitzung und 404 für eine fehlende Karte |
| `palette-inhaltssuche-cloud-t835.spec.ts` (#835 K2, `@t835`) | braucht eigene App, migrierte Postgres-Datenbank und Mail-Outbox-Datei (echte Konten für die Rechtegrenze der Befehlspalette; `playwright.agent-gate-t599.config.ts`, `bun run test:e2e:agent-gate`); läuft in der CI im Job `full-e2e` |
| `account-abuse-protection.spec.ts` (#277) | läuft gegen ein System per `PLAYWRIGHT_BASE_URL` (Testsystem-Config, `--grep @t277`; `PLAYWRIGHT_MAIL_OUTBOX` für K1–K5) oder lokal mit eigenem Server und Postgres: `bun run test:e2e:account-abuse` (`playwright.account-abuse.config.ts`, Mail-Outbox als Datei); ohne `PLAYWRIGHT_BASE_URL` bricht er ab, in der Standard-Config also nicht mitlaufen lassen; mit Auth-Instanz und HTTP-Outbox: `bun run test:e2e:testsystem-auth` (Abschnitt „Cloud-Fälle gegen die Auth-Instanz“) |
| `collaboration.spec.ts` | braucht eigene Server-Umgebung (`playwright.collaboration.config.ts`); läuft in CI im Teil-Job `e2e-offline-file` von `full-e2e` (6 Fälle, streng, #993) |
| `visual-regression.spec.ts` | eigene Config und Snapshots (`playwright.visual.config.ts`) |
| `plausible-tracking-local.spec.ts` | startet Gegenstelle und App selbst, braucht den Produktions-Build (`playwright.plausible.config.ts`, `bun run test:e2e:plausible`, CI-Schritt „Run Plausible tracking end-to-end tests“) |
| `mobile-smoke.spec.ts`, `mobile-matrix.spec.ts` | Mobile-Projekt (`chromium-mobile`, Pixel 5); die Testsystem-Config hat nur Desktop Chrome. Die Matrix und ihre manuelle Liste: `docs/MOBILE-MATRIX.md` |

`theme-matrix.spec.ts` bleibt drin: Die Standard-Config führt es auch im Projekt `chromium` aus (nicht nur im Mobile-Projekt), hier läuft es entsprechend nur in Desktop Chrome.

Die beiden Mobile-Specs laufen mit der Testsystem-Config nicht (sie hat nur Desktop Chrome). Gegen ein laufendes
System starten sie mit der Standard-Config und dem Projekt `chromium-mobile`, solange `CI` nicht gesetzt ist (dann
nutzt Playwright den erreichbaren Server unter `PLAYWRIGHT_BASE_URL` statt einen eigenen zu starten):

```bash
cd apps/app
PLAYWRIGHT_BASE_URL=http://<testsystem-host>:3000 bunx playwright test --project=chromium-mobile --grep @t66
```

`--grep @t66` wählt die Matrix; für `mobile-smoke.spec.ts` stattdessen den Dateinamen angeben.

Die CI führt davon bisher nur `mobile-smoke.spec.ts` aus (`.github/workflows/ci.yml`).

## Cloud-Fälle gegen die Auth-Instanz (#776)

Die Fälle, die echte Konten anlegen und die Bestätigungsmail brauchen (`agent-gate-start-cloud-t599.spec.ts` @t599 K6 (die Cloud-Spec enthält nur K6),
`agent-gate-finish-cloud-t600.spec.ts` @t600 K8, `agent-bereich-unbekannt-t1297.spec.ts` @t1297 K1–K5, `agent-karte-doppelt-409-t1310.spec.ts` @t1310, `agent-vorschlaege-sichtbar-t1298.spec.ts` @t1298 K1–K8, `remote-mcp-t1301.spec.ts` @t1301 K1–K8, `freigabe-verifiziert-cloud-t1596.spec.ts` @t1596 K1–K7, `account-abuse-protection.spec.ts` @t277 K1–K5), laufen nicht gegen das
normale Testsystem: Dort ist der Auth-Bypass aktiv, die Testsystem-Config schließt sie aus (Nachtlauf unverändert). Der Betrieb stellt dafür
eine zweite Instanz mit echter Anmeldung bereit (App, Sync, Mail-Outbox nur per HTTP, nicht als Datei erreichbar).
`playwright.testsystem-auth.config.ts` startet nichts, nimmt nur diese acht Specs (`team-init-cloud-t743.spec.ts` nicht) und verlangt beide Variablen;
fehlt eine, bricht das Laden der Config mit einer Meldung ab.

```bash
cd apps/app
PLAYWRIGHT_BASE_URL=http://<auth-instanz-host>:3000 \
PLAYWRIGHT_MAIL_OUTBOX=http://<auth-instanz-host>:3000/_outbox/mail-outbox.jsonl \
  bun run test:e2e:testsystem-auth
# je Ticket einzeln (kein Sammellauf):
#   … bun run test:e2e:testsystem-auth --grep @t599
#   … bun run test:e2e:testsystem-auth --grep @t600
#   … bun run test:e2e:testsystem-auth --grep @t1297
#   … bun run test:e2e:testsystem-auth --grep @t1310
#   … bun run test:e2e:testsystem-auth --grep @t1298
#   … bun run test:e2e:testsystem-auth --grep @t1301   # optional mit BLOOMMD_MCP_RATE_LIMIT=… BLOOMMD_MCP_MAX_RESPONSE_BYTES=… (Werte der Instanz)
#   … bun run test:e2e:testsystem-auth --grep @t1596
#   … bun run test:e2e:testsystem-auth --grep @t277
```

Hostnamen und URLs der Instanz nennt der Betrieb bzw. das GitOps-Repo; sie gehören nicht in dieses Repo.

- `PLAYWRIGHT_BASE_URL` — **Pflicht**: App der Auth-Instanz.
- `PLAYWRIGHT_MAIL_OUTBOX` — **Pflicht**: `http(s)`-URL der Outbox (JSON-Zeilen `{to,subject,text}`; 404 = noch keine Mail) oder Dateipfad. Ohne Variable gilt in den lokalen Suiten der Temp-Pfad (`MAIL_OUTBOX_PATH`); Helfer `fixtures/mail-outbox.ts`.
  Links aus Mails werden nur als Pfad plus Query auf `PLAYWRIGHT_BASE_URL` angewendet, nie auf den Host aus der Mail.
- `PLAYWRIGHT_MARKETING_URL` — optional. Nur damit läuft K6 von @t277 (Datenschutzerklärung auf App und Marketing); die Auth-Instanz hat keine Marketing-Seite, sonst entfällt K6.
- `BLOOMMD_MCP_RATE_LIMIT`, `BLOOMMD_MCP_MAX_RESPONSE_BYTES` — optional, nur für @t1301: die Grenzwerte, mit denen die Instanz läuft (Aufrufe je Minute und Token; Byte je Werkzeugantwort). Der Test kann sie an einem fremden System nicht lesen. Fehlt ein Wert, wird der Schritt, der ihn braucht (K6 429, K7 Größenlimit), übersprungen und im Bericht begründet; die übrigen Schritte laufen. Gesetzt müssen sie zur Instanz passen, sonst scheitern K6/K7.
- `PLAYWRIGHT_ARTIFACTS_DIR` — optional, Standard `./test-results-testsystem-auth`.

Hinweise:

- **Die Fälle je Ticket einzeln starten** (`--grep @t599`, `--grep @t600`, `--grep @t1297`, `--grep @t1310`, `--grep @t1298`, `--grep @t1301`, `--grep @t1587`, `--grep @t1596`, `--grep @t277`), nicht in einem Sammellauf über die ganze Config. @t277 verbraucht das Login-Limit der Instanz (`login`, 10 Versuche je 15 Minuten); danach scheitern @t599 K6 und @t600 K8 mit „Zu viele Versuche“. Abhilfe: nach @t277 mindestens 15 Minuten warten oder die Instanz neu starten (Wegwerf-DB).
- Ein gescheiterter Login lässt das Konto des Falls zurück (der Fall kann es dann nicht mehr über `/account` löschen).
- Auch das Löschen ist begrenzt: 5 Konto-Löschungen je voller Stunde und IP. Ein Durchlauf aller drei Tickets braucht alle 5 (@t277: 3, @t599 und @t600: je 1). Eine Wiederholung kann ihre Konten deshalb erst in der nächsten vollen Stunde löschen.
- Scheitert beim Aufräumen von @t599, @t600 oder @t743 das Löschen, meldet der Fall „Aufräumen: Konto gelöscht“.
- Die Datenbank der Instanz wird beim Pod-Neustart oder bei einem Dev-Release leer. Testkonten, Tokens und Mails sind danach weg; ein Lauf legt alles selbst an und braucht keinen Vorlauf.
- Die Fälle räumen ihre bestätigten Konten selbst über `/account` auf. Unbestätigte Konten (@t277 K3 `d`) können sich nicht anmelden und daher nicht löschen; die App entfernt sie nach 7 Tagen (`purgeUnconfirmedAccounts`).
- Die lokalen CI-Stufen bleiben: `bun run test:e2e:agent-gate` (@t599, @t600, @t743, @t835) und `bun run test:e2e:account-abuse` (@t277).
- Neue Fälle im Lauf `test:e2e:agent-gate` löschen ihre Konten nur, wenn die Löschung Teil der Prüfung ist: Die Datenbank ist ein Wegwerf-Stand, und Kontolöschungen sind je Stunde begrenzt.

## Nächtliche Regression gegen das Testsystem (#687)

Alle Fälle mit `@t<nr>` im Titel laufen jede Nacht gegen das Testsystem: `bun run test:e2e:testsystem --grep "@t[0-9]" --retries=1` mit dieser Config (339 Fälle). Ein Fall, der erst im zweiten Versuch besteht, zählt als flaky und erzeugt kein Issue.

**Geprüft wird der Stand des Testsystems, nicht main (#1245):** Vor der Suite liest das Skript `GET <PLAYWRIGHT_BASE_URL>/api/version` (`getBuildInfo`: `gitSha`, `gitTag`). Die Specs, die laufen, sind genau die dieses Stands. So erzeugt eine Korrektur, die erst auf main und noch in keinem Dev-Release ist, keine falschen Bug-Issues (so am 27.12. #1224–#1242 aus #1205/#1210), und ein neuer `@t`-Fall auf main wird erst geprüft, wenn das Testsystem ihn ausgerollt hat.

- Steht der Checkout schon auf diesem SHA, läuft alles dort wie bisher.
- Sonst legt das Skript einen temporären `git worktree` des ausgerollten SHA (bei fehlendem SHA des Tags) an, führt dort `bun install --frozen-lockfile` aus und startet die Suite aus ihm (`apps/app`). Fehlt der Stand im Checkout, holt es einmal `git fetch --tags origin`. Der Worktree liegt unter `$TMPDIR` (Standard `/tmp`) und wird am Ende wieder entfernt, auch bei Fehler oder Abbruch. Schwärzung, Leck-Sperre und Issue-Schritt kommen weiter aus dem Checkout, in dem das Skript läuft, weil der ausgerollte Stand älter sein kann als diese Logik. Der Pfad des Worktrees wird wie der des Checkouts aus öffentlichen Texten geschnitten.
- Die geprüfte Version (Dev-Release-Tag, sonst die ersten 7 Zeichen des SHA) steht im Log (`Geprüfte Version: …`), in `public/summary.md` (Zeile „Geprüfte Version“), in `public/report.redacted.json` (`testedVersion`) und in jedem Issue und Kommentar, auch im Sammel-Issue. Sie besteht nur aus Buchstaben, Ziffern und `. _ + -` (höchstens 64 Zeichen) und übersteht deshalb die Schwärzung unverändert.
- Lässt sich die Version nicht lesen (`/api/version` nicht erreichbar, nicht HTTP 200, weder `gitSha` noch `gitTag` im Antworttext), ist der Stand nicht im Checkout zu finden (auch nicht nach `git fetch`), oder scheitern Worktree oder `bun install`, endet der Lauf mit **Exit 4**, ohne Suite und ohne Issues; die Meldung steht im Log.
- Das Playwright-Chromium muss zur Playwright-Version im `bun.lock` des ausgerollten Stands passen. Weicht sie von der des Images ab, fehlt der Browser: `playwright install` im Worktree wäre nötig, und der Lauf zeigt es als Fehler außerhalb der Tests (Exit 4).

**Wo der Lauf stattfindet (Entscheidung Max 07.12., #687):** als CronJob im Cluster, intern gegen das Testsystem, jede Nacht um 03:00 Uhr Berliner Zeit. Das Repository ist öffentlich und das Testsystem läuft mit Auth-Bypass. Deshalb erreicht kein GitHub-Runner das Testsystem, und das Testsystem wird nicht öffentlich erreichbar gemacht. Den CronJob richtet der Betrieb GitOps-seitig ein. Dieses Repository enthält dafür nur den Einstieg `scripts/qa/e2e-regression-run.sh`, keine Cluster-Manifeste.

`.github/workflows/e2e-regression.yml` („E2E regression (self-test)“, nur von Hand: Actions → Run workflow) ist ein **Selbsttest** der Skripte: Unit-Tests, Shell-Lint und Trockenläufe mit den Fixtures in `scripts/qa/fixtures` (Platzhalter-Host), dazu die Leck-Sperre. Er greift auf kein Testsystem zu, nutzt keine Secrets, hat nur `contents: read` und legt keine Issues an.

### Befehl im Container

Im Checkout dieses Repositorys (nach `bun install --frozen-lockfile`):

```bash
scripts/qa/e2e-regression-run.sh
```

Der Befehl prüft, ob `/api/config` mit HTTP 200 antwortet, liest die Version des Testsystems (siehe oben), startet die Suite, schreibt den geschwärzten Report und legt für rote Fälle Bug-Issues an. Er braucht keine GitHub-Actions-Umgebung. `--from-report <report.json>` überspringt Prüfung und Suite und verarbeitet einen vorhandenen Playwright-JSON-Report (Issue-Schritt erneut, Selbsttest). Dann gibt es keine Abfrage des Testsystems: Die Version nennt `E2E_REGRESSION_VERSION` (Dev-Release-Tag oder Kurz-SHA); ohne sie steht „unbekannt“ in den Texten.

**Werkzeuge im Image:** bash, curl, Node (Version aus `.nvmrc`; der Playwright-Befehl läuft unter Node), Bun 1.4.4, die Workspace-Abhängigkeiten (`bun install --frozen-lockfile`), Chromium für Playwright mit Systempaketen (in `apps/app`: `./node_modules/.bin/playwright install --with-deps chromium`; das volle Chromium, nicht nur die Headless-Shell), `gh` (GitHub CLI; nur ohne Dry-run nötig: Im Dry-run ohne `gh` gelten die offenen Issues als nicht lesbar, und es wird angenommen, dass keine offen sind). `getent` (glibc) ist optional: Damit löst `scripts/qa/e2e-regression-ips.sh` die IP-Adressen des Testsystems auf, damit sie geschwärzt als `<E2E_TEST_SYSTEM_IPS>` erscheinen. Ohne `getent` werden sie wie jede andere IP-Adresse zu `<ip>`.

**Umgebungsvariablen** (nur Namen; die Werte setzt der CronJob, sie stehen nicht im Repository):

| Name | Pflicht | Bedeutung |
| --- | --- | --- |
| `PLAYWRIGHT_BASE_URL` | ja, auch mit `--from-report` | URL des Testsystems im Testmodus (siehe oben, „Gegen das Testsystem“). Fehlt sie oder ist sie leer: Exit 2. Auch mit `--from-report` Pflicht, weil die Schwärzung sonst den Host nicht kennt |
| `E2E_REGRESSION_REPO` | ja, außer im Dry-run | Repository der Issues, `owner/name` |
| `GH_TOKEN` | ja, außer im Dry-run | Token mit `issues: write` für dieses Repository. Kommt vom Betrieb (Secret im Cluster), liegt nicht im Repository |
| `E2E_REGRESSION_OUT_DIR` | nein | Ausgabeordner, Standard `./e2e-regression`: `report.json`, `results/` (Screenshots, Traces), `public/` (`report.redacted.json`, `summary.md`) |
| `E2E_REGRESSION_RUN_URL` | nein | Link oder Bezeichnung des Laufs in den Issues, Standard `Cluster-Lauf <UTC-Zeit>`. Darf nichts Internes enthalten; sonst greift die Leck-Sperre |
| `E2E_REGRESSION_VERSION` | nein, nur mit `--from-report` | Version des Stands, zu dem der Report gehört (Dev-Release-Tag oder Kurz-SHA). Ohne Wert: `unbekannt`. Ein Wert, der kein einfaches Token ist, ergibt Exit 2. Ohne `--from-report` ignoriert, die Version kommt dann von `/api/version` |
| `E2E_REGRESSION_DRY_RUN` | nein | `1` = Issues nur ausgeben, nichts anlegen |
| `PLAYWRIGHT_MARKETING_URL`, `PLAYWRIGHT_RESEND_API_KEY`, `PLAYWRIGHT_T274_DATABASE_URL`, `PLAYWRIGHT_T274_RESEND_FROM_EMAIL`, `PLAYWRIGHT_T274_MAIL_BASE` | nein | für einzelne Fälle (z. B. `@t274`); fehlen sie, überspringen sich diese Fälle mit Grund |
| `PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY` | nein | Grund, warum die CSP vor der App umgeschrieben wird; `@t894` überspringt dann nur die Prüfung auf `upgrade-insecure-requests` (HSTS und übrige Header bleiben). Standard, wenn nicht gesetzt oder leer: `Testsystem: nginx-Sidecar csp-proxy entfernt upgrade-insecure-requests`. Ein von außen gesetzter Wert bleibt erhalten. Im Log steht nur „gesetzt“ bzw. „Standard“ |
| `PLAYWRIGHT_MAIL_OUTBOX` | nein | Pfad der Mail-Outbox-Datei oder `http(s)`-URL der Outbox des Testsystems (`@t277` K1–K5); nur sinnvoll, wenn die Datei im Container lesbar ist |

Leere optionale Variablen setzt das Skript zurück. Das Skript selbst schreibt keine Werte ins Log, auch nicht die Basis-URL; es nennt nur „gesetzt“ oder „nicht gesetzt“. Die Playwright-Ausgabe (`list`-Reporter) kann die URL in Fehlermeldungen enthalten; deshalb bleibt das Log im Cluster. `PLAYWRIGHT_ARTIFACTS_DIR`, `PLAYWRIGHT_JSON_OUTPUT_NAME`, `E2E_TEST_SYSTEM_IPS` und `E2E_REGRESSION_ROOT` setzt das Skript selbst. `E2E_REGRESSION_ROOT` ist der Pfad des Checkouts; liegt der Checkout hinter einem Symlink, stehen zwei Zeilen darin: der physische Pfad (so steht er in Stacktraces) und der logische.

**Zeitlimit:** Das Skript gibt Playwright `--global-timeout` mit (`E2E_REGRESSION_GLOBAL_TIMEOUT_MIN`, Standard 135 Minuten, ganze Zahl von 1 bis 9999, sonst Exit 2; mit `--from-report` ohne Wirkung und ohne Prüfung). Playwright hält dann rechtzeitig an und schreibt den Report noch. Der beim Zeitlimit laufende Fall und die nicht gestarteten Fälle zählen als übersprungen, nicht als rot; sie bekommen kein Issue. Das Zeitlimit steht in der Zusammenfassung unter „Fehler außerhalb der Tests“. Gab es vorher keinen roten Fall, endet der Lauf mit Exit 4 (keine Issues); rote Fälle von vor dem Zeitlimit ergeben wie sonst Exit 1 und ihre Issues. Das gilt auch für einen Fall, dessen erster Versuch rot war und dessen Wiederholung das Zeitlimit abgebrochen hat: Er zählt rot, mit dem Fehler des letzten gelaufenen Versuchs. Der CronJob braucht zusätzlich ein hartes Limit darüber (`activeDeadlineSeconds`, z. B. 9000 s = 150 min). Bricht dieses den Lauf ab, entstehen keine Issues.

**Exit-Codes:**

| Code | Bedeutung |
| --- | --- |
| 0 | Suite grün (flaky zählt als grün), keine Issues |
| 1 | rote Fälle; ihre Issues sind angelegt bzw. kommentiert (im Dry-run nur ausgegeben) |
| 2 | Aufruf- oder Konfigurationsfehler (Variable oder Werkzeug fehlt, Ausgabeordner nicht nutzbar); nichts gelaufen |
| 3 | Schwärzung oder Leck-Sperre hat angehalten; nichts veröffentlicht |
| 4 | Infrastrukturfehler: Testsystem nicht erreichbar oder `/api/config` nicht 200, Version nicht lesbar (`/api/version`), ihr SHA nicht im Checkout zu finden, Worktree oder `bun install` des Stands gescheitert, kein Report, oder nur Fehler außerhalb der Tests; keine Issues |
| 5 | Issue-Schritt fehlgeschlagen (z. B. `gh`-Fehler, offene Issues nicht lesbar) |

### Was öffentlich wird

Nur die Bug-Issues im öffentlichen Repository, und nur geschwärzt. Log des Containers, Playwright-Rohdaten (`report.json`, HTML-Report, `results/` mit Screenshots und Traces) und `public/` bleiben im Cluster. Alles, was als Issue angelegt wird, läuft durch die Schwärzung, ohne Rücksicht auf Groß-/Kleinschreibung: Wert, Origin, Host mit Port und Hostname ohne Port der Basis-URL und der optionalen Variablen, Werte von `*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_API_KEY`, `*DATABASE_URL` → `<NAME>`; die IP-Adressen des Testsystems → `<E2E_TEST_SYSTEM_IPS>`, jede andere IPv4-/IPv6-Adresse → `<ip>`. Ausgenommen sind Loopback und unspezifizierte Adressen (`127.0.0.0/8`, `0.0.0.0`, `::1`, `::`) und Versionsnummern nach einem bekannten Produktnamen (`HeadlessChrome/131.0.0.0`, `Safari/537.36`, `v1.2.3.4`); nach jedem anderen Wort mit `/` ist es eine Adresse (`/proxy/10.244.1.7` → `/proxy/<ip>`). Absolute Pfade werden repo-relativ (`<Checkout>/apps/app/e2e/x.spec.ts` → `apps/app/e2e/x.spec.ts`): der Checkout-Pfad aus `E2E_REGRESSION_ROOT` und der eines GitHub-Runners überall; ein Pfad unter einer Systemwurzel (`/home`, `/Users`, `/opt`, `/private`, `/tmp`, `/var`, `/root`, `/srv`, `/workspace`, `/builds`, `/runner`, `/mnt`, `/usr`, `/etc`, `/data`, `/Volumes`, `/__w`) überall bis zum ersten `apps/`, `packages/` oder `scripts/`, auch ohne Dateiendung und Zeilennummer (`ENOENT: open '/home/<user>/<repo>/apps/app/test-results/x'` → `apps/app/test-results/x`); jeder andere absolute Pfad nur in Stacktrace-Zeilen (`…:<Zeile>`), damit App-Routen wie `/maps/1`, `/app/settings` oder `/docs/apps/x` stehen bleiben. Übrige Pfade unter einer Systemwurzel werden `<pfad>` bzw. `<pfad>/<Dateiname>` (nur bei Dateiendung, ohne folgenden `/` und mit mindestens einem Ordner dazwischen, damit kein Benutzername stehen bleibt). Namen mit Leerzeichen zählen als ein Stück, wenn die weiteren Wörter groß oder mit Ziffer beginnen und ein `/` folgt (beim Benutzerordner auch ein Anführungszeichen oder das Zeilenende): `/Users/Max Mustermann/x.txt` → `<pfad>/x.txt`. Bekannte Grenze: Klein geschriebene weitere Wörter, Dateinamen mit Leerzeichen und ein Ordner am Pfadende mit folgendem Text werden nur bis zum ersten Leerzeichen geschwärzt. Dazu ANSI-Codes entfernt und Fehlertexte gekürzt. `redact` schreibt `public/` nicht, wenn darin noch ein Secret-Wert, Host, Hostname, eine IP-Adresse oder ein absoluter Pfad steht; dieselbe Leck-Prüfung läuft vor jeder Ausgabe von `summary`.

### Issue-Regel

- **Issues bei Rot:** `scripts/qa/e2e-regression-issues.ts` legt je rotem Fall (`failed`, `timedOut`, `interrupted`; flaky zählt nicht) ein Issue mit Label `bug` an: Titel „E2E-Regression: <Testname mit @t-Marke>“, im Text Datei:Zeile, gekürzter geschwärzter Fehler, Lauf, geprüfte Version (`--version`) und die Marke `<!-- e2e-regression-id: e2e-… -->`. Das gilt immer, für jeden roten Fall, bis zur Grenze von 20 neuen Issues je Lauf. Hat ein offenes `bug`-Issue dieselbe Marke oder denselben Titel, kommt ein Kommentar statt eines neuen Issues; Kommentare zählen nicht gegen die Grenze. Sind die offenen Issues nicht lesbar, legt das Skript nichts an (Exit 5).
- **Leck-Sperre:** Vor jedem `gh issue create`/`gh issue comment` und vor der Dry-run-Ausgabe prüft das Skript Titel und Text auf Secret-Werte, Hosts, IP-Adressen und absolute Pfade nach den Regeln der Schwärzung (ohne Rücksicht auf Groß-/Kleinschreibung). Erst werden alle Texte des Laufs geprüft, dann wird angelegt. Bei einem Treffer legt es nichts an, nennt nur Fall und Variablennamen (nie den Wert) und endet mit Exit 3.
- **Sammel-Issue (zusätzlich, nie statt der Einzel-Issues):** „E2E-Regression: Sammel-Issue <Datum>“ (Label `bug`) entsteht, wenn (a) mehr als 20 neue Issues nötig wären: Es listet dann alle roten Fälle ohne eigenes Issue; oder (b) mehr als die Hälfte der gelaufenen Fälle rot ist und mindestens 20 Fälle gelaufen sind: Hinweis auf einen möglichen Ausfall des Testsystems. Es verlinkt die Einzel-Issues dieses Laufs (neu und kommentiert). Ist ein Sammel-Issue offen (Marke `<!-- e2e-regression-collective -->` oder Titelanfang), kommt ein Kommentar dorthin. Beispiele: 1 von 1 rot → 1 Einzel-Issue; 11 von 339 rot → 11 Einzel-Issues; 25 rot ohne offene Issues → 20 neue Einzel-Issues und ein Sammel-Issue mit den übrigen 5; 12 von 13 rot (unter 20 gelaufen) → 12 Einzel-Issues, kein Sammel-Issue.

### Lokal prüfen (ohne Testsystem)

```bash
E2E_REGRESSION_DRY_RUN=1 PLAYWRIGHT_BASE_URL=http://app.e2e-target.example.test:3000 \
  scripts/qa/e2e-regression-run.sh --from-report scripts/qa/fixtures/e2e-regression-report.json
```

Ergebnis: Exit 1, drei Einzel-Issues als Dry-run (mit `E2E_REGRESSION_VERSION=dev-v0.8.0-develop.79` davor nennt jedes die Version), `e2e-regression/public/` mit dem geschwärzten Report. Mit `scripts/qa/fixtures/e2e-regression-mass-failure.json` sind es 12 Einzel-Issues ohne Sammel-Issue, mit `scripts/qa/fixtures/e2e-regression-uppercase-host.json` (Host in Großschreibung und IP-Adressen) ein geschwärztes Einzel-Issue, mit `scripts/qa/fixtures/e2e-regression-checkout-paths.json` (Stacktraces aus fremden Checkouts) ein Einzel-Issue mit nur repo-relativen Pfaden, mit `scripts/qa/fixtures/e2e-regression-cut-retry.json` (erster Versuch im Test-Timeout, Wiederholung vom Zeitlimit abgebrochen) ein Einzel-Issue. `gh` ist dafür nicht nötig. Die Fixtures nutzen den Platzhalter-Host `app.e2e-target.example.test` und IP-Adressen aus Dokumentationsbereichen. Unit-Tests der Skripte (`scripts/qa/e2e-regression-issues.test.ts`, `scripts/qa/e2e-regression-run.test.ts`) laufen in `bun run test:qa`.

Nicht ausgewählt sind Fälle ohne `@t<nr>` im Titel und die Specs, die diese Config ausschließt (Tabelle oben).

## Blockiert-Marke: Folgebefunde (#526)

`blocked-followups-t526.spec.ts` (`@t526`) belegt die sichtbaren Kriterien des Tickets: K1 Touch (Pixel 5, `pointer: coarse`): Ein Tipp auf den Haken einer blockierten Aufgabe schaltet sie um, auch dort, wo die Marke liegt; K2 Maus: Die Marke fängt den Zeiger, Tooltip „Blockiert durch: …“ bzw. „Blockiert“; K3 Ablage-Linie „danach“ liegt über der Marke (z-Index und Pixelprobe); K4 Aktionsleiste überlappt die Marke nicht. Die Presence-Punkte bei blockierten Knoten sind hier nicht prüfbar (sie brauchen Sync-Server und zweiten Client); Mirror und CLI stehen in den Unit-Tests. Läuft mit der Testsystem-Config (`--grep @t526`); K1 setzt Touch selbst per `test.use`.

## Sync-Persistenz am Testsystem (#46)

`sync-persistence-t46.spec.ts` (`@t46`) läuft mit der Testsystem-Config (`--grep @t46`) gegen ein System mit Sync-Server (`/api/config` nennt `syncUrl`). Vier Fälle: Reload bei zwei Clients samt Weiterbearbeiten, Wiederverbindung nach getrennter WebSocket, Raumabbau nach Weggang aller Clients (`/health` des Sync-Servers: `rooms` 0, `persistenceFailures` 0), Tab-Schluss im Debounce-Fenster. Der Knoten „Overloads“ wird je Fall auf ein eindeutiges `T46 …` umbenannt und am Ende zurückgesetzt. Vor jedem Fall werden übrig gebliebene `T46 …`-Knoten (Präfix-Suche) auf „Overloads“ zurückgesetzt (#1107), damit ein einmal gescheiterter Reset nicht jeden folgenden Lauf an der Vorbedingung scheitern lässt. Die Konten `e2e-t46-…@bloommd.local` bleiben (Löschen liefert dort 401). Ohne Sync-Server und Datei: `collaboration.spec.ts` mit `playwright.collaboration.config.ts`.

## Testkonto: Testzeitraum und Hinweis-Mails (#274)

`offline-first-sync-t529.spec.ts` (`@t529`) belegt den ersten Abgleich eines Geräts, das offline vor dem ersten Sync geändert hat (Fix #539): Gerät 1 öffnet die Datei ohne Verbindung zum Sync-Server und ändert Knoten A, Gerät 2 ändert Knoten B; nach dem ersten Sync zeigt B den Stand von Gerät 2 ohne Konfliktkopie (dreimal, der Fehler trat vorher in etwa jedem zweiten Lauf auf), und haben beide denselben Knoten geändert, bleibt die Konfliktkopie mit Gerätenamen (#261). Lokal mit `bun run --cwd apps/app test:e2e:offline` (Config `playwright.offline.config.ts`), am Testsystem mit `playwright.testsystem.config.ts --grep @t529`; die Standard-Config schließt sie aus.

`offline-first-sync-t551.spec.ts` (`@t551`) belegt dasselbe für die Metadaten eines Knotens (Ticket 551): Gerät 2 setzt Knoten B auf „Blockiert“ (dreimal) oder eine Frist an A, während Gerät 1 offline A umbenennt; nach dem ersten Sync zeigen beide Geräte die Metadaten von Gerät 2 ohne Konfliktkopie. Gegenprobe: Ändert nur Gerät 1 den Status, bleibt er. Gleiche Läufe wie `@t529` (`--grep @t551`).

`sync-first-edits-t1060.spec.ts` (`@t1060`) belegt am Oberflächentest, was PR #1056 (Ticket 861, `SyncProvider.ts`) bisher nur in Integrations- und Unit-Tests hatte. Fall 1: Die Antworten des Sync-Servers werden per WebSocket-Route zurückgehalten (`openClient(..., { holdServerFrames: true })`, `holdServerFrames()`/`releaseServerFrames()`; es werden nur Frames des echten Servers verzögert, nichts erfunden); währenddessen tippt die Person einen neuen Titel in einen Knoten, dann trifft die Antwort ein und nach dem Neuladen steht der Text noch im Knoten (auch gespeichert, nicht doppelt). Fall 2: A ist offline und ändert den Status eines Knotens, B ändert online die Fälligkeit desselben Knotens; nach dem Wiederverbinden zeigen A und B Status von A und Fälligkeit von B, ohne Konfliktkopie und ohne Hinweis „File changed externally“. Nicht hier: andere Knoten-IDs im Datei-Modus (bleibt bei der Integration). Lokal mit `bun run --cwd apps/app test:e2e:offline` (zusammen mit `@t261`, `@t529`, `@t551`; CI erwartet 15 Fälle), am Testsystem mit `playwright.testsystem.config.ts --grep @t1060`.

`offline-collaboration.spec.ts` (`@t261`) läuft zusätzlich im Cloud-Modus (#492): `bun run --cwd apps/app test:e2e:offline-cloud` (Config `playwright.offline-cloud.config.ts`, eigener Sync-Server und App auf Ports 4614/3614, migrierte Wegwerf-Postgres aus `PLAYWRIGHT_OFFLINE_CLOUD_DATABASE_URL` (ohne Rückfall auf `DATABASE_URL`; fehlt sie, bricht der Lauf mit Meldung ab), echte Anmeldung über die Mail-Outbox statt Sitzungs-Bypass). Belegt: Ein Offline-Konflikt fügt der Versionshistorie genau zwei Einträge hinzu (Stand des Servers und Stand des Geräts), erneute Zustellung keine weiteren, und beide Fassungen lassen sich wiederherstellen.

`sync-shared-history-t861.spec.ts` (`@t861`) belegt am Oberflächentest die Sync-Umsetzung von Ticket 861 (gemeinsame Historie von Raum und Geräten, Teil 1–4), die bisher nur Integrations- und Unit-Tests hatte. Vier Fälle: (1) Eingabe vor der ersten Antwort des Servers (Antwort per `holdServerFrames` zurückgehalten): Umbenennung und neuer Knoten stehen nach dem Neuladen und im gespeicherten Stand. (2) Verbindungsabbruch nach dem Tippen, bevor der Server antwortet (`dropConnection`), danach verbindet der Provider selbst neu: Eingabe bleibt nach Wiederverbinden, Neuladen und im Server-Stand. (3) Zwei Geräte ändern verschiedene Knoten derselben Notiz, A offline: danach haben beide Geräte und der Server alle Änderungen, ohne Konfliktkopie und ohne Hinweis „File changed externally“. (4) Große Notiz (43 Knoten mit je rund 16 KB Text, zusammen rund 600 KB, die Spec legt sie selbst an und prüft die Größe): Der volle Abgleich-Frame läge über dem Nachrichtenlimit des Sync-Servers (1 MiB, wie in Produktion), die Differenz nicht. Eingabe vor der ersten Antwort und nach dem Wiederverbinden bleibt erhalten, kein Knoten geht verloren oder doppelt, jeder Text bleibt unverändert, die Anzahl der Verbindungen steigt im Leerlauf nicht (keine Abbruchschleife). `routeWebSocket` verzögert nur Frames des echten Servers oder trennt; es wird nichts gefälscht. Nicht hier: der Mitschnitt der Frames (die Spec belegt für die große Notiz Eingabe, Knoten, Text und ruhige Verbindung, nicht, welchen Frame das Gerät sendet), „gleiches Feld, Abbruch“ (PR 5), fremde Knoten-IDs alter Clients, Datei-Modus/Obsidian. Lokal mit `bun run --cwd apps/app test:e2e:offline` (CI erwartet 22 Fälle), am Testsystem mit `playwright.testsystem.config.ts --grep @t861`.

`offline-textloeschung-voll-speichern-t1567.spec.ts` (`@t1567`, zwei Fälle) belegt am Oberflächentest, was Ticket 1567 im Unit-Test (`offline-conflict.test.ts`, „#1567“) belegt: Gerät A ist offline und löscht nur Text am Ende des Textes von Alpha (Tastatur, nichts getippt); Gerät B ist geschlossen und der Raum leer, dann wird die ganze Notiz über die API neu gespeichert (`PUT /api/mindmaps/<datei>` mit `overwrite`, jeder Eintrag des Raums ist neu, wie bei einer Wiederherstellung). Fall K1: Inhalt unverändert gespeichert, nach dem Wiederverbinden zeigt Alpha den gekürzten Text, Beta und Gamma bleiben gleich, keine Konfliktkopie, kein Knoten zusätzlich, auch der gespeicherte Stand ist gekürzt. Fall K2: der Raum hat den Text von Alpha selbst geändert, Alpha zeigt den Text des Raums, die Karte „Konflikt: Alpha (Gerät A, …)“ den gekürzten Text des Geräts, Beta und Gamma bleiben ohne Kopie. Die Startdatei mit Text unter jedem Knoten kommt über `startRun(..., { alphaMarkdown })`. Lokal mit `bun run --cwd apps/app test:e2e:offline` (Teil des Offline-Laufs, CI erwartet dort 43 Fälle), am Testsystem mit `playwright.testsystem.config.ts --grep @t1567`.

`trial-reminders-t274.spec.ts` (`@t274`) belegt die sichtbaren Kriterien des Testkontos (30 Tage ab Bestätigung, Hinweis-Mails nach 15 und 23 Tagen, Bestandskonten, Sperre am Testende, Datenschutzseite; K1–K10): echte Registrierung, echte Mails, der echte Job `db:trial-reminders`. Tag 15 und Tag 23 werden nicht abgewartet: Die Spec startet den Job als Kindprozess mit `--jetzt <Bestätigung + n Tage>` und `--konto <id>`; so wird nur das Konto der Spec angesehen, beansprucht und angeschrieben, nie ein anderes Konto einer geteilten Datenbank. Der Job bekommt eine eigene, kleine Umgebung (kein `.env`, `BLOOMMD_TRIAL_REMINDERS_EXISTING` aus, lokal kein Mailanbieter).

| K | Fall | Wie geprüft |
| --- | --- | --- |
| K1 | Bestätigungsmail kommt an; nach dem Bestätigen „Testzeitraum bis <Bestätigung + 30 Tage>“ | Mail lesen, Link folgen; `/account` (`account-trial-end`, DE und EN) und `trial_ends_at` |
| K2 | unbestätigt: kein Testende, nach dem Job keine Mail | Job mit `--jetzt` +16 und +40 Tage |
| K3 | Tag 15: genau eine Mail „noch 15 Tage“ mit Link auf `https://bloommd.app`; Tag 14 keine | Job mit `--jetzt` +14 Tage, dann +15 Tage (+1 s, siehe unten) |
| K4 | Tag 23: genau eine zweite Mail „noch 7 Tage“; Tag 22 keine | Job +22, dann +23 Tage |
| K5 | Job erneut: keine weitere Mail | Job dreimal wiederholt, Zahl der Mails und Zeilen in `bloom_trial_reminders` unverändert |
| K6 | EN-Konto: englische Mail; DE-Konto: deutsche | Registrierung mit `lang=en`, Betreff und Text der Mail |
| K7 | Bestandskonto (Schalter aus) und gelöschtes Konto: keine Mail | `trial_legacy` per SQL, Job am 30.12.2026 (`heldBackExisting: 1`); danach Löschung über `POST /api/account/delete`, Job findet nichts |
| K8 | Bestandskonto mit `BLOOMMD_TRIAL_REMINDERS_EXISTING=1`: je genau ein Hinweis am 30.12.2026 und am 07.01.2027, am Vortag keiner | drittes Konto per SQL als Bestand markiert (`trial_ends_at` 14.01.2027); Job nur für diesen Lauf mit dem Schalter, `--jetzt` 29.12. 23:59:59 / 30.12. 00:00 / 06.01. 23:59:59 / 07.01. 00:00 UTC, je Termin ein zweiter Lauf ohne Mail; Betreff „endet in 15 Tagen“ / „in 7 Tagen“, Zeilen in `bloom_trial_reminders` |
| K9 | Mit `BLOOMMD_TRIAL_READONLY=1`: neues Konto ab Tag 30 nur lesbar (Hinweis, Export geht), an Tag 29 schreibbar; Bestandskonto ebenso zum Testende 14.01.2027 00:00 UTC | nur lokale Config (Server mit Schalter). Es gibt keine Uhr-Übersteuerung: Bestätigung und Testende werden per SQL um die Uhr des Servers gelegt (Tag 29: Ende in 1 Tag, Tag 30: Ende vor 2 s); Schreibzugriff `POST /api/workspaces` (201 / 403 `TRIAL_EXPIRED`), `GET /api/workspaces`, `GET /api/account/export`, Hinweis `trial-expired-banner`. Der Augenblick 14.01.2027 00:00:00 UTC selbst wird mit `isTrialOver` (der Funktion der Sperre) an der Grenze belegt. Ohne Schalter nichts gesperrt: `tests/integration/trial-lock-entitlement-db.integration.test.ts` |
| K10 | Die Datenschutzseite nennt die Hinweis-Mails (DE und EN, auch 30.12./07.01.) | `/datenschutz?lang=de` und `?lang=en` |

Die Spec lässt den Job eine Sekunde nach dem Hinweis-Zeitpunkt laufen: Die Datenbank speichert Mikrosekunden, ein `Date` nur Millisekunden, und die Vorauswahl in SQL vergleicht genau.

### Lokal (Postgres, Datei-Outbox)

```bash
cd apps/app
PLAYWRIGHT_TRIAL_REMINDERS_DATABASE_URL=postgres://… bun run test:e2e:trial-reminders   # oder DATABASE_URL
```

Eigener Server wie bei `open-signup` und `trial-readonly` (`playwright.trial-reminders.config.ts`, Port 3513, `PLAYWRIGHT_TRIAL_REMINDERS_PORT`; ohne Bypass, Mails in `MAIL_OUTBOX_PATH`). Die Datenbank muss migriert sein (`bun run db:migrate`) und ist eine Wegwerf-Datenbank: Die Spec löscht die Konten ihres Testpostfachs. Läuft auch in der CI (Job `full-e2e`, Schritt „Run trial period and reminder end-to-end tests“): eigene Wegwerf-Datenbank `bloommd_trial_reminders` im Postgres-Dienst des Jobs, `db:migrate` davor, Mails nur in die Datei-Outbox (`RESEND_*` leer), Seitenstände fehlgeschlagener Fälle im Job-Log. `@t378` läuft dort im Schritt danach mit der Datenbank `bloommd_trial_readonly`.

### Gegen das Testsystem (Resend-Abruf)

```bash
cd apps/app
PLAYWRIGHT_BASE_URL=http://<testsystem-host>:3000 PLAYWRIGHT_RESEND_API_KEY=… PLAYWRIGHT_T274_DATABASE_URL=postgres://…   bunx playwright test -c playwright.testsystem.config.ts --grep @t274
```

- `PLAYWRIGHT_RESEND_API_KEY` — Key der Resend-Umgebung mit **Vollzugriff** (ein reiner Sende-Key kann nicht lesen). Er kommt aus der Umgebung des Testlaufs, steht nie im Code und wird nie ausgegeben. Die Spec liest damit `GET /emails` und `GET /emails/{id}` (Betreff und Text der Mails an ihr Testpostfach, höchstens 2 Anfragen je Sekunde) und gibt ihn dem Job zum Senden der Hinweis-Mails mit.
- `PLAYWRIGHT_T274_DATABASE_URL` — Datenbank **dieses** Testsystems. Gebraucht für den Bestätigungszeitpunkt, den Job (`--konto`), die Bestandskonto-Prüfung und das Aufräumen.
- `PLAYWRIGHT_T274_RESEND_FROM_EMAIL` — optional, Absender für den Job (Standard `BloomMD Accounts <account@bloommd.app>`, wie der Standard der App); muss für den Key freigegeben sein.
- `PLAYWRIGHT_T274_MAIL_BASE` — optional, Testpostfach (Standard `delivered@resend.dev`; erlaubt sind nur `…@resend.dev` und `…@bloommd.local`). Jedes Konto bekommt `delivered+<kurzel>-<lauf>@resend.dev`: Resend nimmt die Mails an, stellt sie aber niemandem zu.
- Das Testsystem muss **ohne** `BLOOMMD_E2E_AUTH_BYPASS=1` laufen und seine Mails über Resend senden (nicht in eine Outbox-Datei schreiben): Mit Bypass legt die Anmeldung kein Konto an und sendet nichts; die Spec überspringt dann alle Tests mit diesem Grund.
- Ohne `PLAYWRIGHT_T274_DATABASE_URL` oder ohne Key wird jeder Test mit klarem Grund übersprungen (Teil von `--grep @t274`, kein Fehler).

Das Testkonto: Alle Konten eines Laufs teilen ein Postfach (`+label` zählt nicht zur kanonischen Adresse, #277), deshalb entstehen sie nacheinander: DE-Konto (K2–K5), dann gelöscht über die App, dann EN-Konto (K6, K7), ebenfalls gelöscht, dann ein Konto für K8/K9, am Ende über die App gelöscht (K9). Reste eines abgebrochenen Laufs entfernt der nächste Lauf am Anfang (`delete from bloom_users where email_canonical = …`, nur für das Testpostfach). Pro Lauf gehen 8 Mails raus (3 Bestätigungen, 5 Hinweise) und 3 Registrierungen zählen gegen das Limit je Postfach (6 je Stunde): höchstens zwei Läufe pro Stunde. Das globale Mailbudget (60/Stunde) bleibt unangetastet; ist es aufgebraucht, meldet der Job `deferred` und die Spec schlägt mit dieser Zahl fehl.

Kein Versand und kein POST gegen Produktion; `--apply` mit erfundener Uhrzeit nie gegen die Produktionsdatenbank.

## Tests einem Ticket zuordnen

Neue Specs für ein Ticket tragen `@t<nr>` im Testtitel, z. B. `test("Einladung bleibt sichtbar @t147", …)`.
Ausgewählt wird nur auf der Kommandozeile mit `--grep @t<nr>`; die Config setzt kein `grep`.

## Missbrauchsfälle: Link-Vorschau und Agent-Berechtigungen (#210)

Zwei Sicherheitsgrenzen haben ausdrückliche Abdeckung. Was im Playwright-Stack nicht geht, liegt in Bun-Tests, die die
echten Routen aufrufen; nichts davon braucht Internet oder fremde Dienste, und Produktivcode wurde nicht geändert.
Die Testtitel tragen `@t210` und eine K-Nummer.

| K | Fall | Wo | Läuft in der CI |
| --- | --- | --- | --- |
| K1, K2, K5 | private/reservierte IPv4/IPv6, ungültige/bösartige URLs, Form jeder Ablehnung | `e2e/link-preview-abuse-t210.spec.ts` (Playwright) und `src/app/api/link-preview/route.abuse-t210.test.ts` (Bun) | `full-e2e` (Spec-Liste in `ci.yml`), `verify` (`bun run test`) |
| K3 | Übermaß: 429 mit `Retry-After`, danach kein ausgehender Abruf | Bun-Test `route.abuse-t210.test.ts`; die Begrenzung selbst zusätzlich im Playwright-Lauf ohne Bypass (`@t208`, siehe unten) | `verify`, `full-e2e` |
| K4 | Weiterleitung auf interne Adresse, DNS-Rebinding, gemischte Antwort | **nur** Bun-Test `route.abuse-t210.test.ts` (im Spec als `test.fixme` mit Begründung) | `verify` |
| K6–K9 | Scope `read`, `propose`, Bereichs- vor Gesamtrecht, fremder Workspace, unbekannter/widerrufener/abgelaufener Token | `tests/integration/agent-permissions-abuse-t210-db.integration.test.ts` (Bun, echtes Postgres, echter Sync-Server) | `verify` (Postgres-Dienst; Schritt „DB tests ran without skips“ lässt keine Überspringung zu) |

Warum nicht alles in Playwright:

- **Das Rate-Limit (K3) ist im Playwright-Stack aus.** Der Stack läuft mit `BLOOMMD_E2E_AUTH_BYPASS=1`, und der Bypass
  schaltet `assertRateLimit` ab (`src/lib/request-security.ts`). Ein 429 ist dort nicht erreichbar; der Bun-Test ruft den
  echten Handler mit dem echten Zähler (im Speicher) auf und zählt die ausgehenden Verbindungen über
  `setLinkPreviewTransportForTests`.
  Für die Begrenzung selbst gibt es einen eigenen Lauf **ohne Bypass** (#208, `@t208`): `bun run test:e2e:link-preview-rate-limit`
  (`playwright.link-preview-rate-limit.config.ts`, Port 3515, `PLAYWRIGHT_LINK_PREVIEW_RATE_LIMIT_PORT`; ohne Datenbank, der
  Zähler liegt im Speicher). Er prüft gegen den echten Endpunkt: 30 Anfragen je Client-Adresse werden bearbeitet, die 31. ist
  429 mit `Retry-After` und ohne Adresse im Body, nach Ablauf des Fensters wird der Client wieder angenommen; die Begrenzung zählt vor der URL-Prüfung; Clients werden über den letzten
  `X-Forwarded-For`-Eintrag unterschieden (ein vorangestellter, wechselnder Eintrag umgeht sie nicht, ein zweiter Client ist
  nicht betroffen). Es gehen nur abgelehnte private Ziele über die Leitung, also kein Zugriff nach außen. Nicht abgedeckt:
  ein echter Proxy davor (der Test setzt den Header selbst) und die Variante mit Konto (Bun-Test `route.test.ts`). Die Spec
  steht in den `testIgnore`-Listen von `playwright.config.ts` und `playwright.testsystem.config.ts`, weil sie auf Systemen mit
  Bypass nicht laufen kann. CI: Job `full-e2e`, Schritt „Run link preview rate limit end-to-end tests (@t208)“ (verlangt
  genau 4 bestandene Fälle).
- **Weiterleitung/DNS-Rebinding (K4)** braucht eine kontrollierte Gegenstelle oder einen Resolver. Localhost ist per Design
  gesperrt, example.com/httpbin.org sind in der CI tabu, und ein Testmodus-Hook im Produktivcode ist nicht erwünscht.
- **Agent-Berechtigungen (K6–K9)** brauchen Access-Tokens, und die liegen in Postgres. Der Playwright-Stack hat keine
  Datenbank (und der Playwright-Job der CI auch nicht); der Docker-Stack `bun run test:e2e:agent` deckt Kopplung, Pairing und
  Widerruf mit echtem OpenClaw ab, nicht die Rechte-Matrix je Route. Die DB-Tests laufen im Job `verify`, der Postgres hat.
  Lokal laufen sie nur mit `BLOOMMD_TEST_DATABASE_URL` (Wegwerf-Datenbank).

Befund: Ein Token mit Scope `read` wird bei einer ändernden Methode mit **401** abgewiesen (nicht 403): `accessTokenAllows`
macht ihn für die Anfrage zur Nicht-Identität (`src/lib/auth.ts`). Geschützt ist es, die Statuscodes sind nur anders als in
der Anforderung vermutet; K6 prüft 401 und dass nichts gespeichert wird.

Befund (Folge-Ticket-Kandidat, kein Produktfix in #210): `PUT /api/mindmaps/:datei` mit einem Workspace, auf den der Token
keinen Zugriff hat, antwortet **500** „Mindmap could not be saved.“ statt 404. Die Workspace-Auflösung (`getMindmapStorage`) steht im
`try` der Route, und dessen `catch` bildet „Workspace not found or access denied.“ nicht ab (`GET` und `POST /api/mindmaps` nutzen
`workspaceErrorResponse` und antworten 404). Geschützt ist es (nichts wird geschrieben, kein Vorschlag); K8 prüft deshalb „abgelehnt
(Status >= 400) und nichts geschrieben“ und pinnt den Status nicht.

## Obsidian-Plugin (echtes Obsidian)

`obsidian-navigator-t57.spec.ts` (`@t57`) testet das Obsidian-Plugin, nicht die Web-App: Der Spec startet ein echtes
Obsidian (Electron) mit eigenem Profil, kopiert den Test-Vault `obsidian-test-vaults/BloomMD Plugin Test Vault` samt
gebautem Plugin in ein Temp-Verzeichnis und steuert es per Playwright über CDP (Vorlage: `scripts/qa/obsidian-ink-smoke.ts`).
`PLAYWRIGHT_BASE_URL` wird nicht benutzt (die Config verlangt sie trotzdem). Ohne `OBSIDIAN_BIN` ist der Spec übersprungen.

```bash
bun run --cwd plugins/obsidian build                  # main.js, shared-runtime.js, styles.css
# Linux ohne Bildschirm: virtuelles Display (Xvfb)
Xvfb :97 -screen 0 1600x1000x24 &
cd apps/app
DISPLAY=:97 OBSIDIAN_BIN=/pfad/zu/obsidian PLAYWRIGHT_BASE_URL=http://localhost:3000 \
  bunx playwright test -c playwright.testsystem.config.ts e2e/obsidian-navigator-t57.spec.ts --grep @t57
```

- `OBSIDIAN_BIN`: Linux das entpackte `obsidian-<version>.tar.gz` (Datei `obsidian`), macOS `…/Obsidian.app/Contents/MacOS/Obsidian`.
  Der Spec startet mit `--no-sandbox --disable-gpu` (Container ohne SUID-Sandbox). Auf Linux braucht Electron u. a. `libgtk-3`.
- Obsidian öffnet nach dem Vertrauensdialog ein eigenes Einstellungsfenster; der Spec schließt es, sonst erscheinen
  Hinweise (`Notice`) in diesem Fenster statt im Hauptfenster.
- Anfragen des Obsidian-Hauptprozesses (Update-Prüfung) sind für den Spec nicht sichtbar, nur die des Renderers.

## Specs mit Mock-API

Diese Specs ersetzen eine API per `page.route` durch eine feste Antwort, weil das Dev-System die Testdaten nicht hat. Sie laufen mit jeder Config (auch `playwright.config.ts` und der Testsystem-Config).

| Spec | Marke | Was der Mock ersetzt, was offen bleibt |
| --- | --- | --- |
| `wiki-sources-t87.spec.ts` | `@t87` | `GET /api/wiki` mit Quellenstatus `ok`/`changed`/`missing`/`unmonitored`; prüft nur die Darstellung (K1–K5). K4 (Englisch) läuft über `?lang=en` (`app/wiki/layout.tsx`, #709). In CI läuft der Spec in der Wiki-Suite (`playwright.wiki.config.ts`). Das echte Erkennen geänderter oder gelöschter Quelldateien im Pod ist nicht geprüft (`route.test.ts`, `wiki-sources.test.ts`, `watch.test.ts`) |
| `wiki-comments-t432.spec.ts` | `@t432` | `GET /api/wiki` mit Markdown im Format nach `agent decide` (Überschrift mit `bloommd:id`, `bloommd:meta`, „Entscheid: bestätigt“, „Wer: …“); prüft nur, dass die Artikelansicht die Kommentare ausblendet. Nicht geprüft: dass `agent decide` echt in eine Datei im Pod schreibt und `/api/wiki` sie liefert, und dass die Datei unverändert bleibt. Das deckt lokal `learnings-w0-t432.spec.ts` ab (echter Vault, eigene Config; am Testsystem per `testIgnore` ausgeschlossen) |
| `wiki-badge-t435.spec.ts` | `@t435` | `GET /api/wiki` mit einem ersetzten Learning (`deprecated`, Vertrauensstufe `verified`) und einem bestätigten; prüft nur die Darstellung (Artikel und Knowledge Map: kein Vertrauens-Badge bei `deprecated`, Regression `verified` bei `stable`). Nicht geprüft: Frontmatter und `trustTier` aus echter Berechnung; das deckt lokal `learnings-w0-t435.spec.ts` ab (echter Vault, eigene Config; am Testsystem per `testIgnore` ausgeschlossen) |
| `wiki-verification-t532.spec.ts` | `@t532` | `GET /api/wiki` mit einer Seite der Stufe `outdated` („Prüfung überholt“) und einer `verified`; prüft nur die Darstellung (Badge in Artikel und Knowledge Map, Zähler in der Kopfzeile, DE/EN, Regression `verified`). Nicht geprüft: die Berechnung der Stufe (Unit-Tests in `wiki.test.ts`, `index.test.ts` des wiki-cli) |
| `wiki-citations-t433.spec.ts` | `@t433` | `GET /api/wiki` mit einer Seite mit Quelle (ein Zitat) und einer ohne; prüft nur die Darstellung („Zitate (n)“, Quelle gelistet bzw. Hinweis „Diese Seite nennt keine Quelle“, „ohne Quelle“ in Seitenliste und Knowledge Map). Nicht geprüft: die Zählung der Quelle aus dem Frontmatter-Feld `source` auf dem Server; das deckt lokal `learnings-w0-t433.spec.ts` ab (echter Vault, eigene Config; am Testsystem per `testIgnore` ausgeschlossen) und der Unit-Test `wiki.test.ts` |

## Wiki-Demo als Video / Wiki demo video

Die Demo zeigt Suche, Quellen, Problemfilter und Wissenskarte mit den lokalen Wiki-Fixtures.
Sie läuft separat; Standard- und Testsystem-Suite schließen sie aus.

The demo records search, citations, the problem filter and the knowledge map using local Wiki fixtures.
It runs separately and is excluded from the default and test-system suites.

```bash
scripts/team-lauf bun run --cwd apps/app test:e2e --config playwright.wiki.timelapse-demo.config.ts
```

720p-WebM: `/tmp/bloommd-e2e-timelapse/raw/`.

## updatedAt: Folgebefunde (#528)

`updated-at-folgebefunde-t528.spec.ts` (`@t528`) hat keine Klickoberfläche und braucht keinen Server: K1, K2, K5, K6 laufen über die Agenten-CLI/MCP (`bloommd-wiki agent …`) gegen einen Temp-Vault, K3 und K4 über `planOfflineMerge` (Core, Yjs) in einem Bun-Skript, K7 über die Markdown-Quellen der Doku `agent-wissen*.md`. Jeder Fall legt seine Daten selbst an und räumt sie weg; die Spec läuft mit der Testsystem-Config (`--grep @t528`, `PLAYWRIGHT_BASE_URL` wird nur zum Laden der Config gebraucht). Nicht geprüft: die gerenderte Doku-Seite, der Sync-Server und der Obsidian-Mirror (braucht `rsync`, CI).
