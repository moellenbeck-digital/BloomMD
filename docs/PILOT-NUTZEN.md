# Pilot nutzen: Stichwortsuche (Semantik nach dem Pilot)

Kurzanleitung zum Pilot (Tickets #801, #821). Im Pilot läuft nur die Stichwortsuche; die semantische Suche ist ausgeschaltet (E11, siehe unten). Hintergrund: [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md), Regeln des Piloten: [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md). Englische Fassung mit gleichem Aufbau: [PILOT-USAGE.md](PILOT-USAGE.md).

## 1. Wozu der Pilot da ist

Der Pilot startet am 22.12.2026 und läuft nach Entscheidung E11 (Nachtrag 10.12.2026, [#689](https://github.com/moellenbeck-digital/BloomMD/issues/689)) **rein lexikalisch: es ist nur die Stichwortsuche aktiv, die semantische Suche ist aus.** Er prüft, ob die Stichwortsuche echte Belege mit Zitat findet und die Rechte einhält. Er läuft **nur mit erfundenen Testquellen**, nie mit echten Inhalten. Die Suche nach Bedeutung (Embeddings, Modell BGE-M3 im eigenen Cluster, kein Datenabfluss) ist gebaut, bleibt aber aus: je Workspace ein Schalter (`semantic_search_enabled`), Standard aus. Alles dazu in dieser Anleitung (2.1, 2.3, 2.4 und Abschnitt 3) gilt erst **nach dem Pilot / bei eingeschaltetem Schalter**.

## 2. Für Nutzer

### Vorbereitung: Zugang für Person und Agent

1. **Konto und Workspace.** Konto anlegen (Passwort: mindestens 10 Zeichen, mit Buchstaben und Zahlen), E-Mail bestätigen, anmelden. In der Workspace-Auswahl oben einen Team-Workspace anlegen.
2. **Karten mit Bereich hochladen.** Der Bereich steht im Dateinamen: `Bereich – Titel.md` (Halbgeviertstrich „–“ mit Leerzeichen davor und danach; Unterbereich: `A › B – Titel.md`). Beispiel: `Finanzen – Reisekosten.md`. Dateien so benennen und über „Markdown oder OPML importieren“ hochladen. „Neue Mindmap“ legt eine Karte ohne Bereich an.
3. **Agent-Token erzeugen.** Konto-Seite, „Desktop- und Agenten-Zugriff“: Für „KI-Agent“, Recht **„Nur lesen“**, Workspace **der Pilot-Workspace** (die Vorgaben sind weiter gefasst). Das Token sofort kopieren; es wird nur einmal angezeigt.
4. **Rechte vergeben (Owner).** Ein neuer Agent sieht nichts. In der App „OpenClaw beauftragen“ öffnen, unter „Agent-Zugriff“ beim Token „Bereich hinzufügen“, den Bereich genau wie im Dateinamen eintragen, „Nur lesen“ wählen, „Rechte speichern“.
5. **CLI laden:** [Anleitung](https://bloommd.io/docs/command-line-tools). Version prüfen mit `bloommd-wiki --version`.
6. **Adresse und Workspace-ID.** `<url>` ist die Adresse der App ohne `/app`. `<id>` steht in der Adresszeile hinter `?workspace=`, wenn der Team-Workspace gewählt ist. `--workspace` immer angeben, sonst sucht der Agent in einem anderen Workspace.
7. **Agent verbinden (MCP).** Im MCP-Client diesen Befehl eintragen, das Token als Umgebungsvariable `BLOOMMD_TOKEN` (nie in den Befehl selbst):

   ```bash
   bloommd-wiki agent mcp --cloud <url> --workspace <id> --name <agent>
   ```

### 2.0 Im Pilot: Stichwortsuche (E11)

**a) Mit Stichwörtern suchen.** 2–3 Wörter, keine ganze Frage, keine Satzzeichen. **Jedes** Wort der Eingabe muss in derselben Karte vorkommen (Teilwort genügt, Reihenfolge und Groß-/Kleinschreibung egal); eine ausformulierte Frage findet deshalb meist nichts. Getrennt wird nur an Leerzeichen: ein Komma oder Fragezeichen hängt am Wort und muss dann so in der Karte stehen.

Dieselbe Regel gilt in der Web-App für Karteninhalte: Die Befehlspalette (Strg+K, am Mac Cmd+K) findet auch Text aus Karten, die nicht geöffnet sind; ein Treffer öffnet die Karte beim Knoten. Kartennamen und Knotentitel der geöffneten Karte sucht sie wie bisher mit der ganzen Eingabe als einer Zeichenkette. Desktop- und Mobil-App durchsuchen keine Karteninhalte.

- Richtig: `Fahrkarten Dienstreisen`
- Falsch: `Welche Fahrkarten zahlt die Firma?` (ganze Frage) und `Fahrkarten, Dienstreisen` (Komma)

Wer eine Frage stellt und 0 Treffer bekommt, sieht den Hinweis „Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)“: in der App (Befehlspalette, Strg+K) unter „Keine Treffer gefunden.“, in der CLI als Feld `hinweis`, im MCP als Feld `hint`. Als Frage gilt eine Eingabe mit „?“ oder mit mehr als 3 Wörtern. Die Dateisuche `bloommd-wiki workspace search` sucht die ganze Eingabe als eine zusammenhängende Zeichenkette: dort ein einzelnes Wort oder eine wörtliche Wortfolge eingeben.

**Der Agent sucht im Pilot über MCP:** Werkzeug `bloommd_search` mit `query`. Per CLI geht dasselbe mit `bloommd-wiki agent search "<Stichwörter>" --alle-bereiche --cloud <url> --workspace <id> --name <agent>` (Token aus `BLOOMMD_TOKEN`): Er durchsucht alle Bereiche, die der Agent lesen darf, und zeigt je Treffer ein `citation`. Ohne `--alle-bereiche` sucht der Befehl nur im Bereich `Learnings`.

**Stand 10.12.2026:** Die veröffentlichte CLI 0.4.5 liefert über MCP noch kein `citation` und keinen Hinweis `hint`/`hinweis` ([#836](https://github.com/moellenbeck-digital/BloomMD/issues/836)). Für den Pilot braucht es eine neuere Version.

**b) Was ein Zitat zeigt.** Jeder Treffer von `bloommd_search` hat ein Zitat (`citation`) aus dem Text **von jetzt**:

- die **Karte** (`source`: Pfad),
- der **Abschnitt** (`section`: Überschrift und `nodeId`),
- die **Version** (dieselbe wie bei `bloommd_get_map`; ändert sich die Karte, ist das Zitat veraltet, nicht falsch),
- der **wörtliche Auszug** (`excerpt`), wie er in der Karte steht,
- der Hinweis **„veraltet“** (`stale`, mit Status und Prüfdatum), nur bei abgelaufenen oder als `veraltet`, `ersetzt` oder `verworfen` markierten Karten. Solche Karten erscheinen in der Agentensuche nur auf Wunsch: im MCP mit `includeStale: true`, in der CLI mit `--include-stale`, oder mit einem passenden Statusfilter (`status` bzw. `--status`).

`rang` und `gefunden_durch` sind nur im Modus `hybrid`/`semantic` relevant, also im Pilot nicht (Einzelheiten: 2.2).

**c) Warum ein Agent nur seine Bereiche sieht.** Ein Agent bekommt nur Treffer aus Bereichen, die sein Token lesen darf (`kein` liefert weder Treffer noch Zitat). Fehlt ein erwarteter Treffer, kann das am Recht liegen, nicht am Inhalt. Das Recht für einen Bereich vergibt der Workspace-Owner („OpenClaw beauftragen“, „Agent-Zugriff“): dort nachfragen. Ein entzogenes Recht wirkt sofort.

**d) Befunde melden.** In der App über „Hilfe und Einstellungen“, „Feedback senden“ (Screenshot freiwillig), oder als Issue im öffentlichen Repository [moellenbeck-digital/BloomMD](https://github.com/moellenbeck-digital/BloomMD/issues) mit: Suchtext, Werkzeug (App, CLI oder MCP), erwarteter Karte und erhaltener Antwort. Keine echten Inhalte, keine Tokens (auch nicht in Auszügen oder Logs).

### 2.1 Nach dem Pilot / bei eingeschaltetem Schalter: Fragen stellen (Modus `hybrid`)

Der Parameter heißt `mode` (CLI: `--mode`) und kennt `keyword` (Standard), `semantic` und `hybrid` (beides, nach Rang zusammengeführt). Die Frage steht in eigenen Worten im Suchtext und darf nicht leer sein.

- **CLI** (Cloud; Token aus `BLOOMMD_TOKEN`; sucht im Bereich `Learnings`):

  ```bash
  bloommd-wiki agent search "Wer bezahlt meine Bahnfahrt zum Kunden?" --mode hybrid --cloud <url> --workspace <id> --name <agent> --limit 5
  ```

- **MCP** (`bloommd-wiki agent mcp --cloud <url> --workspace <id> --name <agent>`, Token aus `BLOOMMD_TOKEN`): Werkzeug `bloommd_search` mit `query` und `mode: "semantic"` oder `"hybrid"` (optional `limit`).
- **API** (Ticket #805): `POST /api/workspaces/<id>/semantic-search` mit `Authorization: Bearer <Token>` und Body `{ "query": "<Frage>" }` liefert nur die semantische Seite: `{ "available": true, "modelId": "…", "hits": [{ "path", "nodeId", "chunkNo", "contentHash" }] }`, ohne Text und ohne Zitat. CLI und MCP rufen sie selbst auf und bilden daraus Rang, `foundBy` und Zitat; wer die Treffer-Liste mit Zitat will, nutzt CLI oder MCP. Gesucht wird nur, was das Token lesen darf; `"available": false` heißt: keine semantische Seite (siehe 2.3).

**Reine Stichwortsuche** (`keyword`, oder bei `semantisch nicht verfügbar`): es gilt die Regel aus 2.0 a (Stichwörter, keine ganze Frage, keine Satzzeichen).

### 2.2 Treffer und Zitate

Einzelheiten zu 2.0 b. `rang` und `gefunden_durch` gibt es nur in den Modi `hybrid` und `semantic`.

Die Antwort enthält höchstens 5 Knoten (`limit`, Standard 5) und `mode`. Jeder Treffer hat `rank` (CLI: `rang`) und `foundBy` (CLI: `gefunden_durch`) mit dem Wert `lexikalisch`, `semantisch` oder `beides`. Das Zitat (`citation`) entsteht aus dem Text **von jetzt** und enthält:

- `source`: Pfad der Karte,
- `section`: `heading` und `nodeId`,
- `version`: die Version, die `bloommd_get_map` zeigt (ändert sich die Karte, ist das Zitat veraltet, nicht falsch),
- `chunkNo` und `excerpt`: der Textabschnitt wörtlich, wie er in der Karte steht,
- `stale`: nur bei abgelaufenen, `veraltet`, `ersetzt` oder `verworfen` markierten Karten (mit Status und Prüfdatum).

Zahlenwerte der Ähnlichkeit erscheinen nie.

### 2.3 Was „kein Beleg“ bedeutet (nach dem Pilot / bei eingeschaltetem Schalter)

Liegt kein Knoten über der Mindestähnlichkeit τ (`BLOOMMD_SEMANTIC_MIN_SIMILARITY`), kommt eine **leere Trefferliste** (`"hits": []`, CLI: `"treffer": []`): nicht gefunden. Es gibt keinen „nächsten Nachbarn“ als Notlösung. Wer ohne Beleg trotzdem antwortet, erfindet. Davon zu unterscheiden ist der Hinweis `semantisch nicht verfügbar` (CLI: `hinweis`): Dann ist die semantische Seite aus (Schalter aus, kein Embedding-Dienst, kein τ oder ein Fehler). `hybrid` liefert in diesem Fall nur die Stichworttreffer, `semantic` eine leere Liste.

### 2.4 Grenzen des Piloten

- Nur erfundene Testquellen; keine echten Inhalte.
- Es zählen nur Karten, die der Anfragende lesen darf (Mitgliedschaft bzw. Bereichsrecht des Agent-Tokens; `kein` liefert weder Treffer noch Zitat). Die Antwort geht an den Anfragenden; Weitergabe oder Delegation an Dritte gehört nicht zum Pilot.
- Neue oder geänderte Karten sind erst nach der Indexierung semantisch auffindbar (Ziel p95 ≤ 60 s); bis dahin nur über die Stichwortseite. Ein Chunk einer älteren Kartenversion wird nie geliefert.
- Ohne τ bleibt die semantische Seite leer. Ein Vault hat keine semantische Suche.
- Stand im Code (Ticket #805, "Stand W12-15" in [SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md)): `createSemanticBackend` hängt im Server (Route `semantic-search`); CLI und MCP rufen sie im Cloud-Modus auf. Ein Vault hat keine semantische Seite. Ist der Schalter aus oder der Embedding-Dienst nicht erreichbar, antworten `hybrid` und `semantic` mit `semantisch nicht verfügbar`, ohne Absturz.
- Es gibt keine Antwortbildung und keine Zitatquote; die Suche liefert nur Treffer mit Zitat.

## 3. Für den Betrieb (Semantik: nach dem Pilot / bei eingeschaltetem Schalter)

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
