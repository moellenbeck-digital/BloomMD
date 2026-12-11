---
title: Optionale Kommandozeilen-Tools
description: Native BloomMD-Binaries für lokale Wiki-Workflows, CI und kontrollierte Agent-Automatisierung.
order: 7
---

# Optionale Kommandozeilen-Tools

Die BloomMD-Desktop-App und das OpenClaw-Plugin funktionieren ohne zusätzliche Kommandozeilen-Tools. Die beiden nativen Binaries sind für lokale Automatisierung, CI und Integrationsentwicklung gedacht:

- **`bloommd-wiki`** prüft Markdown-Ordner, verwaltet OKF/LLM-Wiki-Bundles und stellt einen MCP-Transport bereit.
- **`bloommd-agent`** ist die kontrollierte Agent-Runtime für Diagnose und Automatisierung. Bei normalem OpenClaw-Betrieb ist sie bereits im BloomMD-Plugin enthalten.

## Das passende Binary laden

Auf der [Download-Seite](/download) stehen aktuelle Binaries für macOS auf Apple Silicon sowie Linux auf x86_64 und ARM64 bereit. Für einen direkten, immer aktuellen Download kannst du auch diese URLs verwenden:

```bash
# macOS auf Apple Silicon
curl -fL https://bloommd.io/command-tools/bloommd-wiki-darwin-arm64 -o bloommd-wiki

# Linux auf Intel/AMD
curl -fL https://bloommd.io/command-tools/bloommd-wiki-linux-x64 -o bloommd-wiki

# Linux auf ARM64
curl -fL https://bloommd.io/command-tools/bloommd-wiki-linux-arm64 -o bloommd-wiki

chmod 755 bloommd-wiki
./bloommd-wiki --help
```

Für reproduzierbare Automatisierung lädst du das Asset mit der zugehörigen SHA-256-Prüfsumme aus dem Release `cli-v<version>` auf der [BloomMD-Release-Seite](https://github.com/moellenbeck-digital/BloomMD/releases). Lege die Binary in einen privaten Tool-Ordner, zum Beispiel `~/.local/bin`, statt sie in ein Workspace-Repository zu kopieren.

## Wiki und Markdown prüfen

```bash
bloommd-wiki workspace lint ./docs --format github --strict
bloommd-wiki workspace check ./vault
bloommd-wiki workspace index ./docs
bloommd-wiki init ./wiki "Projektwissen"
bloommd-wiki status ./wiki
bloommd-wiki mcp ./wiki
```

`workspace lint` prüft zusätzlich `owner` und `review_by` von Wissens-Maps (`type: learning` oder mit `status`, `stale_after`, `review_by`, `owner` oder `verified`). Mit `--team-bereich <ordner>` (wiederholbar, relativ zum geprüften Ordner) ist ein fehlender oder ungültiger Wert dort ein Fehler, sonst nur ein Hinweis; `stale_after` gilt als Alias für `review_by`.

Welche Wissens-Maps keinen `owner` haben, zeigt `bloommd-wiki agent stale --vault <ordner> --ohne-owner` (als Text: `agent stale <ordner> --ohne-owner`; im MCP `bloommd_stale` mit `withoutOwner`). Gesetzt wird `review_by` mit `agent set <pfad> --review-by <YYYY-MM-DD>`: Das Vorziehen und das erste Setzen gehen direkt, ein **Verlängern** (späteres Datum als das bisher gültige) nur mit Beleg (`--beleg <text>`, im MCP `source`). Ohne Beleg wird es abgelehnt und nichts geschrieben; der Beleg steht im Änderungsprotokoll (`agent log`).

Ein Team-Bereich mit festen Vorlagen entsteht mit `bloommd-wiki agent team init <ordner> <team> [--owner <name>] [--reviewer <id>]...` (Cloud: `--cloud <url> [--workspace <id>]` statt `<ordner>`; im MCP `bloommd_team_init`). `<team>` besteht nur aus `a-z`, `0-9` und `-` (sonst Exit-Code 2, nichts angelegt); ohne `--owner` ist der Owner der Teamname. Angelegt werden `Team/<team>/index.md` mit der Prüferliste `reviewers` (leer, oder die Namen aus `--reviewer`, mehrfach angebbar), `Team/<team>/Übersicht` (mit `owner`, Fristen-Tabelle und Links) und die Vorlagen `Entscheidung`, `Runbook`, `Learning` und `Protokoll` unter `Team/<team>/Vorlagen/`; in der Cloud heißen sie `Team › <team> – Übersicht` und `Team › <team> › Vorlagen – Runbook` usw. Vorhandene Maps werden nie überschrieben: die Ausgabe nennt `angelegt`, `vorgeschlagen` und `uebersprungen`, ein zweiter Aufruf ändert nichts (Exit-Code 0). Eine Map aus einer Vorlage im Bereich (`bloommd_create_map` mit `template` `entscheidung`, `runbook`, `learning` oder `protokoll`) bekommt den `owner` des Bereichs, `review_by` nach 365, 180, 90 bzw. 365 Tagen (je Bereich überschreibbar: `review_by_tage: {runbook: 120}` im Frontmatter der Übersicht) und `template: <Kennung>`. `workspace lint` behandelt einen Ordner mit einer Übersicht (`type: team-bereich`) von selbst als Team-Bereich und meldet eine Map darin ohne gültiges `template` als Fehler `team-map-without-template` (die Übersicht und `Vorlagen/` ausgenommen).

**Noch nicht veröffentlicht:** `agent team init`, `agent stale --ohne-owner` und `agent set --review-by` sind erst in der nächsten Version nach 0.4.5 enthalten. Das aktuelle Release `cli-v0.4.5` kennt sie noch nicht.

`workspace index` zeigt je Datei und je Überschrift, wer darauf verweist (ein Link mit Anker zählt für die Überschrift, einer ohne Anker für die Datei), und meldet drei Befunde: defekte oder mehrdeutige Links, veraltete Ziele (Anker ohne Überschrift; Zieldatei mit Status `veraltet`/`ersetzt` oder abgelaufenem `stale_after`, mit `replaced_by` als Nachfolger) und doppelte `bloommd:id`. Optionen wie bei `workspace lint`: `--format text|json|github`, `--strict`, `--quiet`; Fehler (defekte Links) ergeben Exit-Code 1, mit `--strict` auch Warnungen. `workspace lint` bleibt unverändert.

`init`, `index`, `log` und `apply` schreiben in den angegebenen Wiki-Ordner. `propose` schreibt die angegebene Vorschlagsdatei, `approve` trägt die Freigabe in die angegebene Vorschlagsdatei ein. Die Vorschlagsdatei kann auch außerhalb des Wiki-Ordners liegen. `status`, `lint` sowie `workspace lint`, `check`, `search` und `backlinks` lesen und berichten.

## Wiki-Änderungen vorschlagen

`propose` macht aus einer Liste von Änderungen einen Vorschlag. Der Vorschlag ändert noch keine Wiki-Seite. `approve` gibt ihn mit dem Namen der prüfenden Person frei. Erst danach schreibt `apply` ihn in den Wiki-Ordner.

```bash
bloommd-wiki propose ./wiki ./changes.json ./proposal.json
bloommd-wiki approve ./proposal.json "Name der prüfenden Person"
bloommd-wiki apply ./wiki ./proposal.json
```

Argumente von `propose <pfad> <changes.json> <proposal.json>`, alle drei Pflicht:

- **`<pfad>`**: der Wiki-Ordner. `propose` liest dort den aktuellen Stand jeder betroffenen Seite.
- **`<changes.json>`**: ein JSON-Array. Jeder Eintrag hat `path` (Seite relativ zum Wiki-Ordner, Endung `.md`), `content` (der vollständige neue Seiteninhalt) sowie optional `reason` und `sourceIds`. Der `content` jeder Seite muss mindestens eine Quelle tragen (`sources:` im Frontmatter, bei Learnings `source:`); `sourceIds` sind optional, jede angegebene id muss aber zu einer Quelle der Seite passen (`id` oder `resource`).
- **`<proposal.json>`**: die Zieldatei für den Vorschlag. Eine vorhandene Datei wird überschrieben.

```json
[
  {
    "path": "concepts/launch.md",
    "content": "---\ntype: concept\n---\n# Launch\n\nNeuer Plan.\n",
    "reason": "Plan aktualisiert",
    "sourceIds": ["docs:launch"]
  }
]
```

Die Vorschlagsdatei enthält `version: 1`, eine `id`, `createdAt` und die Änderungen. Jede Änderung trägt zusätzlich `beforeHash` (SHA-256 der Seite beim Vorschlag, `null` für eine neue Seite) und `afterHash`. Ein eigenes Statusfeld gibt es nicht: Ohne `approvedBy` und `approvedAt` ist der Vorschlag nicht freigegeben, und `apply` lehnt ihn ab. `apply` lehnt ihn auch ab, wenn sich eine Seite seit dem Vorschlag geändert hat.

Bei Erfolg gibt `propose` JSON aus, zum Beispiel `{ "ok": true, "command": "wiki propose", "proposalId": "…", "outputPath": "…" }`, und endet mit Exit-Code 0.

`propose` bricht mit Exit-Code 2 ab und schreibt keine Datei, wenn ein Argument fehlt, ein `path` absolut ist, `..` enthält oder nicht auf `.md` endet, ein `path` doppelt vorkommt oder ein `content` größer als 2.000.000 Bytes ist. Ebenso bricht `propose` mit Exit-Code 2 ab und schreibt keine Datei, wenn eine Seite keine Quelle trägt (`No source cited for <pfad>`) oder eine `sourceIds`-id zu keiner Quelle der Seite passt (`Unknown source id "<id>" cited for <pfad>`). `apply` prüft das erneut und schreibt bei einem Fehler nichts, auch bei einer von Hand erzeugten Vorschlagsdatei. Ein `type` im Frontmatter prüft erst `apply`: Fehlt er, bricht `apply` mit Exit-Code 2 ab.

## Agent-Runtime nur für Automatisierung

Das normale Pairing bleibt ein OpenClaw-Befehl:

```bash
openclaw bloommd pair --server https://bloommd.app \
  --bloommd-profile research \
  --pairing-code-file ~/.config/bloommd/pairing-code
```

Installiere `bloommd-agent` nur, wenn du die Runtime außerhalb des Plugins bewusst automatisieren oder diagnostizieren möchtest. Pairing-Codes gehören immer in eine private Datei, nie in die Shell-Historie, einen Prompt oder ein Repository:

```bash
# macOS auf Apple Silicon: darwin-arm64
# Linux auf Intel/AMD: linux-x64
# Linux auf ARM64: linux-arm64
curl -fL https://bloommd.io/command-tools/bloommd-agent-linux-x64 -o bloommd-agent
chmod 755 bloommd-agent

bloommd-agent status --profile research
bloommd-agent cron install --profile research --interval-seconds 60
```

Auch die Runtime startet ein Modell erst, nachdem sie einen eigenen, explizit zugewiesenen Auftrag beansprucht hat. Ergebnisse bleiben Vorschläge, bis ein Mensch sie in BloomMD übernimmt.

Als Nächstes: [OpenClaw-Agenten im Workspace](/docs/openclaw-agent) oder [LLM-Wiki](/docs/okf-wiki).
