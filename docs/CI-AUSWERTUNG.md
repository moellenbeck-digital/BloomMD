# CI vor dem Push prüfen und E2E-Aufwand messen

## Workspace-Audit lokal ausführen

Im Repository mit der in `package.json` festgelegten Bun-Version ausführen. Die Vorprüfung braucht das Lockfile und Netzwerkzugriff auf die Registry. Sie installiert keine Pakete und startet keinen GitHub-Runner.

```bash
bun scripts/qa/ci-preflight.ts
```

- **Exit 0** · Das Workspace-Audit ist sauber.
- **Exit 1 mit „Workspace advisories found“** · Befunde mit `bun audit --ignore GHSA-gcqx-w48m-w2h4` ansehen und betroffene Abhängigkeiten aktualisieren.
- **Exit 2** · Ergebnis unklar. Bun-Version, Registry und Lockfile prüfen. Ein Programmabbruch ist ebenfalls kein Prüfnachweis.

### Was im Pull Request passiert

Bei PRs mit E2E-Pflicht läuft die Vorprüfung im bestehenden Job `changes` ([#1539](https://github.com/moellenbeck-digital/BloomMD/issues/1539)). Für den Vergleich mit der PR-Basis reichen beim Checkout der Merge-Commit und seine Eltern. Auf Pushes bleibt die Historie vollständig. Der Job lädt nur das Prüfskript, Manifeste, Bun-Konfiguration, Lockfile und Patches in das Arbeitsverzeichnis. Der Git-Vergleich erfasst weiterhin alle Pfade. Der Pfadfilter berücksichtigt beim Verschieben auch den alten Namen.

Nur ein eindeutiger Befund nach derselben Ausnahmeregel wie in `verify` stoppt die abhängigen Jobs. Im CI-Aufruf mit zwei Commit-IDs signalisiert das Skript diesen Fall mit Exit 42. Dann wird `changes` rot. Die vier E2E-Gruppen und eine gegebenenfalls angeforderte `embedding-probe` starten nicht. Das Gate `full-e2e` braucht nur sein Prüfskript und meldet den fehlgeschlagenen Vorgänger als Fehler. Der unabhängige Job `verify` behält das Workspace-Audit und das separate Obsidian-Audit.

Bei einem fehlgeschlagenen Bun-Setup, einem Timeout des Audits (15 Sekunden), einer unvollständigen Antwort oder einem unerwarteten Exit-Code bleibt die reguläre Testauswahl erhalten. Gesunde PRs mit E2E-Pflicht tragen den Zusatzaufwand für Setup und Audit. Bei einem frühen Stopp können weitere Fehler erst nach der Korrektur oder mit einem manuellen Volltest sichtbar werden. Für `main`, manuelle Läufe und Releases gilt die frühe Sperre nicht.

## Laufzeiten und Testauswahl auswerten

Der lokale Bericht zu [#1530](https://github.com/moellenbeck-digital/BloomMD/issues/1530) nutzt eine angemeldete GitHub CLI mit Lesezugriff auf Actions-Protokolle, Commits und Pull Requests von `moellenbeck-digital/BloomMD`. Die CLI muss `gh api --allow-escape-sequences` unterstützen.

```bash
# Letzte 100 Läufe von ci.yml
bun scripts/qa/ci-shadow.ts > /tmp/bloommd-ci.md

# UTC-Tag nach Erstellungszeit, bis zu 1.000 Läufe
bun scripts/qa/ci-shadow.ts 2026-12-30 > /tmp/bloommd-ci-2026-12-30.md
```

Die Auswertung kann mehrere Minuten dauern und mehrere hundert lesende API-Aufrufe benötigen. Sie lädt keine Artefakte und führt keinen Code aus den geprüften Commits aus. Nur abgeschlossene PR- und main-Push-Läufe zählen, jeweils im ersten Versuch. Für Vergleiche über mehrere Tage getrennte Tagesberichte verwenden. Gleitende Stichproben können sich überschneiden.

### Wie der Bericht zu lesen ist

- **PR-Vorprüfung** · Der Bericht misst die Sekunden vom Beginn des Bun-Setups bis zum Ende der Vorprüfung. Bei einem Stopp zeigt er das Ergebnis des Workspace-Audits in `verify`. Bei Abweichungen zuerst beide Protokolle prüfen. Auch zwei rote Schritte können unterschiedliche Ursachen haben.
- **PR vorab** · Vor den E2E-Jobs schreibt `changes` die Prognose als `bloommd-e2e-plan-v1` mit Basis- und Merge-SHA ins Log. Der Bericht verwirft fehlende, doppelte oder unpassende Einträge. Die Prognose schaltet keine Tests ab.
- **PR rückblickend** · Bei alten Läufen ohne diesen Schritt rekonstruiert der Bericht den Vorschlag aus dem damals ausgecheckten Merge-Commit. Die Positivliste in `omittedForFiles` berücksichtigt einzelne Markdown-Inhalte und bekannte Playwright-Specs. E2E-Core bleibt immer dabei. Bei Umbenennung, Löschung, 100 oder mehr Dateien, unbekannten Pfaden oder gemeinsamem Code bleibt die Auswahl vollständig.
- **Wiederholung auf main** · Die rückblickende Zuordnung erfordert genau einen passenden internen PR im selben Zeitraum mit grünen Checks vor dem Merge. Workflow-ID und Pfad, Git-Tree, ausgecheckte Commits, Runner-Label und Ubuntu-Image-Version je Gruppe werden verglichen. Unterschiede bei Build-SHA, externen Diensten, Caches oder Berechtigungen sind weiterhin möglich.

Wartezeit ist die Zeit von der Job-Erstellung bis zur Zuteilung. Die Summe paralleler Laufzeiten misst Aufwand in Runner-Minuten. Die Rückmeldezeit zählt einmalig vom Erstellen des PR-Laufs bis zum späteren Erfolg von `verify` und `full-e2e`.

Das Potenzial umfasst nur Prognosen, bei denen alle zum Auslassen vorgeschlagenen Jobs tatsächlich erfolgreich liefen. Die Szenarien getrennt bewerten. Eine Kürzung im PR könnte den vollständigen Nachweis für den Vergleich auf `main` verhindern. Ein Fehlschlag zählt auch dann als übersehener Fehler, wenn er beim Einrichten des Runners auftrat. Abgebrochene und ausgelassene Jobs belegen keine Einsparung. Vor einer Umstellung Warnungen, unvollständige Vergleiche und verlinkte Fehler über mehrere normale Tage prüfen.

## Lokale Tests

```bash
scripts/team-lauf bun test ./scripts/qa/ci-preflight.test.ts ./scripts/qa/ci-shadow.test.ts ./scripts/qa/ci-full-e2e-gate.test.ts
```

Die Tests prüfen die Workflow-Shell, den Pfadfilter in einem temporären Git-Repository, die Gate-Bedingungen und den Bericht mit simulierten API-Antworten.
