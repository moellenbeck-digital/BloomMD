# CLI-Release 0.4.6: vorbereitet, nicht veröffentlicht (Ticket 836)

Zweck: Die ladbare CLI soll bei `bloommd_search` ein `citation` liefern und bei einer Frage ohne Treffer den Hinweis.
`cli-v0.4.5` kann beides nicht.

**Nur mit Freigabe des Eigentümers.** Der Tag `cli-v0.4.6` startet den Release-Workflow. Danach liefert der Download auf
bloommd.io ohne weiteren Schritt die neue Version (Zwischenspeicher etwa 60 Sekunden).

## Änderungen seit `cli-v0.4.5`

Betroffen ist `bloommd-wiki`. `bloommd-agent` hat außer der Versionsnummer keine Änderung.

**Vor dem Update beachten**

- Ein Agent ohne eigenes Recht hat keinen Zugriff (`kein`, vorher `propose`). Wer ohne gesetzte Rechte gearbeitet hat,
  setzt sie ausdrücklich: `agent setup … --access propose`. Siehe `docs/RECHTE-UND-DELEGATION.md`, Abschnitt 4.4 (#705).
- Im Vault gelten Rechte je Agent und Bereich; der Agent weist sich mit `BLOOMMD_AGENT_KEY` aus (#597).

**Suche (wichtig für den Pilot)**

- `bloommd_search` und `agent search` liefern zu Treffern ein Zitat mit Quelle, Abschnitt, Version und Auszug (#667, #770).
- Frage ohne Treffer: Hinweis „Mit Stichwörtern suchen“ (`hinweis` bzw. `hint`) (#821).
- Die Suche prüft das Leserecht, bevor sie Treffer bildet (#668).
- `agent search --alle-bereiche` durchsucht alle lesbaren Bereiche (#837). **Nur enthalten, wenn PR #846 vor dem
  Release gemergt ist.** Sonst diese Zeile aus den Release-Notizen streichen.
- Semantischer und hybrider Modus sind angebunden und bleiben ohne Konfiguration aus (#695, #805).

**Wissensablage**

- Wissens-Maps haben `owner`, `review_by` und einen Freigabestatus; neu: `agent freigabe` (#595, #636).
- Neu: `agent gate start` und `agent gate finish` (#599, #600).
- Neu: Team-Bereiche mit `agent team init` (#596, #743, #779).
- Korrekturen im Wiki-Lint und beim Schreiben der `index.md` (#749, #750, #751).
- Markdown wird ohne Knoten-ID-Kommentare gespeichert (#560).

## Release ausführen

Der Release-Commit liegt wie bei 0.4.5 **nur am Tag** und wird nicht nach `main` gemergt:

- Der Workflow verlangt dieselbe Version in `packages/agent-runtime` und `packages/wiki-cli`, passend zum Tag.
- Auf `main` trägt `wiki-cli` die Dev-Version, `agent-runtime` steht auf 0.4.4. Ein Tag direkt auf `main` bricht ab.
- `agent-runtime` auf `main` anzuheben, würde die Versionsprüfung des OpenClaw-Plugin-Releases verletzen
  (Plugin und Runtime müssen gleich sein).

1. Gewünschte PRs mergen (#846 für `--alle-bereiche`). CI auf `main` ist grün.
2. In einem sauberen Checkout:

   ```bash
   git fetch origin main
   git switch --detach origin/main
   ```

3. Drei Stellen auf `0.4.6` setzen:

   | Datei | Zeile |
   |---|---|
   | `packages/agent-runtime/package.json` | `"version"` |
   | `packages/agent-runtime/src/cli.ts` | `const VERSION` |
   | `packages/wiki-cli/package.json` | `"version"` |

4. Prüfen, committen, taggen:

   ```bash
   bun install --frozen-lockfile
   bun run --cwd packages/agent-runtime typecheck && bun run --cwd packages/agent-runtime test
   bun run --cwd packages/wiki-cli typecheck && bun run --cwd packages/wiki-cli test
   git commit -am "chore: release cli-v0.4.6"
   git tag cli-v0.4.6
   git push origin cli-v0.4.6   # veröffentlicht
   ```

## Nach der Veröffentlichung prüfen

1. `gh release view cli-v0.4.6`: 6 Binaries, `SHA256SUMS.txt`, zwei Lizenzdateien.
2. Download von `https://bloommd.io/command-tools/bloommd-wiki-darwin-arm64` (oder `linux-x64`, `linux-arm64`),
   Prüfsumme vergleichen, `--version` zeigt `0.4.6`.
3. Smoke-Test mit der geladenen Datei (`BIN` = Pfad zur Binary). Er arbeitet in einem Wegwerf-Vault:

   ```bash
   V=$(mktemp -d); mkdir "$V/Projekte"
   printf '# Plan\n\n## Termin\n\nDer Prototyp Seerose geht am Freitag raus.\n' > "$V/Projekte/plan.md"
   export BLOOMMD_AGENT_KEY=$("$BIN" agent setup "$V" --agent Smoke --area Projekte=read | sed -n 's/.*"schluessel": "\([^"]*\)".*/\1/p')
   printf '%s\n' \
     '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' \
     '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"bloommd_search","arguments":{"query":"Seerose"}}}' \
     '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"bloommd_search","arguments":{"query":"Wann geht der neue Prototyp an die Testgruppe?"}}}' \
     | "$BIN" agent mcp --vault "$V"
   rm -rf "$V"; unset BLOOMMD_AGENT_KEY
   ```

   Erwartet: Antwort `id 2` enthält `citation`, Antwort `id 3` enthält `hint`. Die Reihenfolge der Antworten kann
   abweichen.

## Zurücknehmen

`gh release edit cli-v0.4.6 --draft` blendet das Release aus. Der Download auf bloommd.io liefert dann wieder 0.4.5.

## Probelauf

Lokal auf `main` (`8a1b767d`) zusammen mit PR #846, Version 0.4.6, ohne Tag und ohne Upload:

| Schritt | Ergebnis |
|---|---|
| Typecheck `agent-runtime` und `wiki-cli` | ohne Fehler |
| Tests `agent-runtime` / `wiki-cli` | 5 / 673 bestanden, 0 Fehler |
| Release-Build, 6 Binaries | gebaut |
| `--version` (macOS arm64, Linux arm64) | `0.4.6` |
| Smoke-Test oben (macOS arm64) | `citation` und `hint` vorhanden |
| Bereich ohne Recht mit demselben Suchwort | kein Treffer |

Nicht geprüft: Linux x86_64 (prüft der Workflow), Cloud-Modus mit der Binary.

## Offen nach dem Release

- Die Doku-Seiten „command-line-tools“ und „okf-wiki“ sowie die News zum Obsidian-Plugin 0.7.0 nennen noch
  „nach 0.4.4 nicht veröffentlicht“. Eigenes kleines Doku-Ticket.
