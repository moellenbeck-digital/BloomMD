# Pilot nutzen: semantische Suche

Kurzanleitung zum Pilot der semantischen Suche (Ticket #801; Hintergrund: [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md), Regeln des Piloten: [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md)). Englische Fassung mit gleichem Aufbau: [PILOT-USAGE.md](PILOT-USAGE.md).

## 1. Wozu der Pilot da ist

Der Pilot prüft, ob die Suche nach Bedeutung (Embeddings, Modell BGE-M3 im eigenen Cluster, kein Datenabfluss) zusätzlich zur Stichwortsuche echte Belege findet. Er läuft **nur mit erfundenen Testquellen**, nie mit echten Inhalten. Die semantische Suche ist je Workspace ein Schalter (`semantic_search_enabled`), Standard aus.

## 2. Für Nutzer

### 2.1 Fragen stellen (Modus `hybrid`)

Der Parameter heißt `mode` (CLI: `--mode`) und kennt `keyword` (Standard), `semantic` und `hybrid` (beides, nach Rang zusammengeführt). Die Frage steht in eigenen Worten im Suchtext und darf nicht leer sein.

- **CLI** (Cloud; Token aus `BLOOMMD_TOKEN`; sucht im Bereich `Learnings`):

  ```bash
  bloommd-wiki agent search "Wer bezahlt meine Bahnfahrt zum Kunden?" --mode hybrid --cloud <url> --workspace <id> --name <agent> --limit 5
  ```

- **MCP** (`bloommd-wiki agent mcp --cloud <url> --workspace <id> --name <agent>`, Token aus `BLOOMMD_TOKEN`): Werkzeug `bloommd_search` mit `query` und `mode: "semantic"` oder `"hybrid"` (optional `limit`).
- **API** (Ticket #805): `POST /api/workspaces/<id>/semantic-search` mit `Authorization: Bearer <Token>` und Body `{ "query": "<Frage>" }` liefert nur die semantische Seite: `{ "available": true, "modelId": "…", "hits": [{ "path", "nodeId", "chunkNo", "contentHash" }] }`, ohne Text und ohne Zitat. CLI und MCP rufen sie selbst auf und bilden daraus Rang, `foundBy` und Zitat; wer die Treffer-Liste mit Zitat will, nutzt CLI oder MCP. Gesucht wird nur, was das Token lesen darf; `"available": false` heißt: keine semantische Seite (siehe 2.3).

**Reine Stichwortsuche** (`keyword`, oder bei `semantisch nicht verfügbar`): mit Stichwörtern suchen, nicht mit ganzen Fragen. **Jedes** Wort der Eingabe muss in derselben Karte vorkommen (Teilwort genügt, Reihenfolge und Groß-/Kleinschreibung egal); eine ausformulierte Frage findet deshalb meist nichts. **Ohne Satzzeichen** eingeben: Getrennt wird nur an Leerzeichen, ein Komma oder Fragezeichen hängt am Wort und muss dann so in der Karte stehen. Beispiel: `Fahrkarten Dienstreisen`, nicht `Welche Fahrkarten zahlt die Firma?` und nicht `Fahrkarten, Dienstreisen`. Die Dateisuche `bloommd-wiki workspace search` sucht die ganze Eingabe als eine zusammenhängende Zeichenkette: dort ein einzelnes Wort oder eine wörtliche Wortfolge eingeben.

### 2.2 Treffer und Zitate

Die Antwort enthält höchstens 5 Knoten (`limit`, Standard 5) und `mode`. Jeder Treffer hat `rank` (CLI: `rang`) und `foundBy` (CLI: `gefunden_durch`) mit dem Wert `lexikalisch`, `semantisch` oder `beides`. Das Zitat (`citation`) entsteht aus dem Text **von jetzt** und enthält:

- `source`: Pfad der Karte,
- `section`: `heading` und `nodeId`,
- `version`: die Version, die `bloommd_get_map` zeigt (ändert sich die Karte, ist das Zitat veraltet, nicht falsch),
- `chunkNo` und `excerpt`: der Textabschnitt wörtlich, wie er in der Karte steht,
- `stale`: nur bei abgelaufenen, `veraltet`, `ersetzt` oder `verworfen` markierten Karten (mit Status und Prüfdatum).

Zahlenwerte der Ähnlichkeit erscheinen nie.

### 2.3 Was „kein Beleg“ bedeutet

Liegt kein Knoten über der Mindestähnlichkeit τ (`BLOOMMD_SEMANTIC_MIN_SIMILARITY`), kommt eine **leere Trefferliste** (`"hits": []`, CLI: `"treffer": []`): nicht gefunden. Es gibt keinen „nächsten Nachbarn“ als Notlösung. Wer ohne Beleg trotzdem antwortet, erfindet. Davon zu unterscheiden ist der Hinweis `semantisch nicht verfügbar` (CLI: `hinweis`): Dann ist die semantische Seite aus (Schalter aus, kein Embedding-Dienst, kein τ oder ein Fehler). `hybrid` liefert in diesem Fall nur die Stichworttreffer, `semantic` eine leere Liste.

### 2.4 Grenzen des Piloten

- Nur erfundene Testquellen; keine echten Inhalte.
- Es zählen nur Karten, die der Anfragende lesen darf (Mitgliedschaft bzw. Bereichsrecht des Agent-Tokens; `kein` liefert weder Treffer noch Zitat). Die Antwort geht an den Anfragenden; Weitergabe oder Delegation an Dritte gehört nicht zum Pilot.
- Neue oder geänderte Karten sind erst nach der Indexierung semantisch auffindbar (Ziel p95 ≤ 60 s); bis dahin nur über die Stichwortseite. Ein Chunk einer älteren Kartenversion wird nie geliefert.
- Ohne τ bleibt die semantische Seite leer. Ein Vault hat keine semantische Suche.
- Stand im Code (Ticket #805, "Stand W12-15" in [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md)): `createSemanticBackend` hängt im Server (Route `semantic-search`); CLI und MCP rufen sie im Cloud-Modus auf. Ein Vault hat keine semantische Seite. Ist der Schalter aus oder der Embedding-Dienst nicht erreichbar, antworten `hybrid` und `semantic` mit `semantisch nicht verfügbar`, ohne Absturz.
- Es gibt keine Antwortbildung und keine Zitatquote; die Suche liefert nur Treffer mit Zitat.

## 3. Für den Betrieb

Arbeiter, Konfiguration und Schalter auf dem Testsystem setzt der Betreiber. Alle Befehle laufen im Repository mit `DATABASE_URL`.

1. **Voraussetzungen:** `BLOOMMD_EMBEDDING_URL` (Embedding-Dienst) gesetzt, τ in `BLOOMMD_SEMANTIC_MIN_SIMILARITY`, der Arbeiter läuft: `bun run --cwd apps/app embedding:worker` (einmalig: `bun run --cwd apps/app embedding:worker --once`). **Stand 10.12.2026:** Es gibt derzeit kein regelkonformes τ ([SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md), „Nachkalibrierung 10.12.2026“, #689). Frühere Werte nicht einsetzen.
2. **Einschalten:**

   ```bash
   bun run --cwd apps/app embedding:switch --workspace <id> --on
   ```

   Die Ausgabe nennt den nächsten Schritt. Ein zweiter Aufruf meldet „war schon an“ (Exit 0). Exit 2 bei falschem Aufruf, ohne `DATABASE_URL` oder bei unbekannter Workspace-ID; dann ist nichts geändert.
3. **Neuaufbau** (bettet die vorhandenen lebenden Karten ein; ohne Schalter bricht er mit Exit 2 ab):

   ```bash
   bun run --cwd apps/app embedding:rebuild --workspace <id>
   ```

   Neue Karten nach dem Einschalten reiht der Arbeiter selbst ein.
4. **Bericht** (nur lesend, eine JSON-Zeile; Exit 1 bei Warnungen):

   ```bash
   bun run --cwd apps/app embedding:report
   ```

   Für den Workspace zeigt `perWorkspace` `semanticSearchEnabled`, `chunks` und `queueRows`; `warnings` nennt `queue_lag`, `queue_errors`, `service_down`, `quota_reached`.
5. **Ausschalten:**

   ```bash
   bun run --cwd apps/app embedding:switch --workspace <id> --off
   ```

   Setzt den Schalter zurück und löscht die Queue-Zeilen und Chunks **dieses** Workspace; danach liefert `semantic` für ihn keine Treffer. Ein zweiter Aufruf meldet „war schon aus“. Läuft der Arbeiter noch, kann eine schon begonnene Zeile in seltenen Fällen nach dem Löschen schreiben: danach `embedding:report` prüfen und `--off` wiederholen, falls `chunks` nicht 0 ist.
