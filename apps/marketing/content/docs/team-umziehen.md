---
title: Team umziehen
description: "Ein Team zieht mit seinem Wissen in einen eigenen Bereich Team/<team>: Bereich anlegen, alte Learnings nachziehen, Rechte je Agent setzen, Gate und Freigabe nutzen und einen Widerruf prüfen."
order: 7.5
draft: true
---

# Team umziehen

Dieser Leitfaden zeigt, wie ein Team mit seinem bisherigen Wissen in einen eigenen **Team-Bereich** umzieht: `Team/<team>/` mit Übersicht und Vorlagen, Rechten nur für das eigene Team, Preflight und Abschluss je Aufgabe und einer Freigabe durch Prüfer. Die Beispiele laufen auf einem Vault (lokaler Ordner) mit der Kommandozeile `bloommd-wiki`. Dieselben Schritte gibt es für den Cloud-Workspace mit `--cloud <url> [--workspace <id>]` statt des Ordners; die Rechte setzt dort die Seite „Agenten verwalten“. Die Grundlagen stehen unter [Notizen vom Agenten ablegen lassen](/docs/agent-wissen) und [Optionale Kommandozeilen-Tools](/docs/command-line-tools).

Als Beispiel ziehen die Teams `dev-team`, `ops` und `chief-of-staff` um. `<vault>` steht für den Ordner deines Vaults.

## 1. Bereiche anlegen

Ein Befehl je Team legt die Übersicht, die vier Vorlagen Entscheidung, Runbook, Learning und Protokoll und die Datei `index.md` mit der Prüferliste an:

```bash
bloommd-wiki agent team init <vault> dev-team
bloommd-wiki agent team init <vault> ops --reviewer ops-reviewer
bloommd-wiki agent team init <vault> chief-of-staff --owner "team-lead"
```

Der Teamname besteht nur aus `a-z`, `0-9` und `-`. Ohne `--owner` ist der Owner der Teamname. Mit `--reviewer <id>` trägst du die Prüfer in die Liste `reviewers` der `index.md` ein; der Schalter lässt sich mehrfach angeben (`--reviewer ops-reviewer --reviewer max`), ohne ihn steht dort `reviewers: []`. Ein zweiter Aufruf ändert nichts: vorhandene Maps, auch eine vorhandene `index.md` (mit oder ohne `--reviewer`), werden nie überschrieben, die Ausgabe nennt sie als `übersprungen`.

Eine Map aus einer Vorlage bekommt automatisch `owner`, `template` und `review_by`. Die Frist ist je Vorlage fest: Entscheidung 365, Runbook 180, Learning 90 und Protokoll 365 Tage; je Bereich überschreibst du sie mit `review_by_tage` im Kopf der Übersicht.

## 2. Alte Learnings nachziehen

Bestehende Learnings haben oft weder `owner` noch `review_by` und kein `template`. Das geht in drei Schritten:

1. **Finden.** Diese Maps haben keinen Owner:

   ```bash
   bloommd-wiki agent stale <vault> --ohne-owner
   ```

2. **Owner und Frist setzen.** Der Befehl `agent set` arbeitet im Bereich `Learnings`, also setzt du die Angaben, bevor du die Datei verschiebst:

   ```bash
   bloommd-wiki agent set "Learnings/ops/Backup zuerst.md" --owner ops --review-by 2027-03-01 --name Mensch --vault <vault>
   ```

3. **Verschieben und `template` ergänzen.** Verschiebe die Datei nach `Team/ops/` und trage im Kopf `template: learning` ein. Ohne `template` meldet `bloommd-wiki workspace lint <vault>` in einem Team-Bereich den Fehler `team-map-without-template` (Exit-Code 1). Danach ist der Lauf sauber (Exit-Code 0).

Eine Frist verlängerst du später nur mit Beleg (`--beleg <text>`).

## 3. Rechte je Agent setzen

Ohne eigenes Recht hat ein Agent keinen Zugriff. Gib jedem Agenten nur den Bereich seines Teams. Jeder Agent bekommt einen eigenen Schlüssel, der einmal angezeigt wird:

```bash
bloommd-wiki agent setup <vault> --agent ops --access kein --area Team/ops=write
bloommd-wiki agent setup <vault> --agent chief-of-staff --access kein --area Team/chief-of-staff=write
```

Der Agent bekommt den Schlüssel in `BLOOMMD_AGENT_KEY`. Die Rechte zeigt `bloommd-wiki agent rights <vault>`. Das Ergebnis:

- `ops` liest und schreibt in `Team/ops`. Jede Änderung hat eine Änderungs-ID und lässt sich zurücknehmen.
- In `Team/chief-of-staff` findet `ops` nichts: Der Abruf antwortet wie bei einer Map, die es nicht gibt, die Suche hat keinen Treffer, die Übersicht nennt weder Titel noch Bereich, Schreiben und Anlegen werden abgelehnt.
- Umgekehrt gilt dasselbe für `chief-of-staff` in `Team/ops`.

## 4. Gate und Freigabe

Vor der Arbeit holt der Agent das freigegebene Wissen seines Bereichs, danach schließt er die Aufgabe ab:

```bash
bloommd-wiki agent gate start <vault> --task T-101 --area Team/ops
# … Arbeit, neue Learnings anlegen …
bloommd-wiki agent gate finish <vault> --task T-101
```

Im MCP heißen die Werkzeuge `bloommd_gate_start` und `bloommd_gate_finish`. `gate start` liefert nur **freigegebene** Maps. Fragt ein Agent einen Bereich an, für den er kein Recht hat, antwortet der Befehl mit „kein Zugriff“ und Exit-Code 1. `gate finish` stellt neue oder geänderte Wissens-Maps auf `freigabe: zur-freigabe`.

Freigeben dürfen nur **Prüfer**. Sie stehen in `Team/ops/index.md`; `team init` hat die Datei in Schritt 1 mit `--reviewer` angelegt. Gib den Prüfern außerdem das Recht `write` im Bereich. Die Datei sieht so aus:

```markdown
---
title: "index"
reviewers: [ops-reviewer]
---
```

Eine bereits vorhandene `index.md` ändert `team init` nicht; einen weiteren Prüfer trägst du dann in der Datei selbst ein.

```bash
bloommd-wiki agent freigabe liste <vault> --area Team/ops
bloommd-wiki agent freigabe freigeben <vault> "Team/ops/Backup zuerst.md"
```

Der Autor einer Map gibt sie nie selbst frei (Antwort `selbstfreigabe`). Ohne Prüferliste geben nur Menschen in der App frei. Danach liefert `gate start` die Map, aber nur im eigenen Bereich. Mehr dazu steht unter „Freigabe“ in [Notizen vom Agenten ablegen lassen](/docs/agent-wissen).

## 5. Einen Widerruf prüfen

Ein Recht entziehst du mit demselben Befehl wie beim Setzen. Der Schlüssel des Agenten bleibt gleich, die Rechte gelten ab dem nächsten Aufruf:

```bash
bloommd-wiki agent setup <vault> --agent ops --access kein --area Team/ops=kein
bloommd-wiki agent log <vault> --agent ops
```

Das Protokoll zeigt erlaubte (`allowed`) und abgelehnte (`denied`) Zugriffe mit Agent, Bereich und Aktion, aber ohne Karteninhalt, Titel oder Dateinamen. Ein bereits ausgeliefertes Ergebnis lässt sich damit nicht zurückholen.

## Was dieser Leitfaden nicht abdeckt

- Cloud: Rechte setzt der Workspace-Besitzer unter „Agenten verwalten“; der Server erzwingt sie. Die Befehle oben gelten dort mit `--cloud`.
- Der Umzug eines echten Teams im Betrieb ist ein Rollout, kein Teil dieser Anleitung. Prüfe vorher jeden Schritt in einem Test-Vault.
- Rechteentzug bei einer offenen Verbindung ist hier nicht geprüft; der Vault-Weg wirkt ab dem nächsten Aufruf.
