---
title: Notizen vom Agenten ablegen lassen
description: Ein KI-Agent wie OpenClaw legt Gespräche, Besprechungen, Lernstoff und Projekte selbstständig als BloomMD-Maps ab – mit einstellbaren Rechten, Protokoll und Rückgängig.
order: 7
draft: true
---

# Notizen vom Agenten ablegen lassen

Ein Agent (z. B. OpenClaw oder Claude) bekommt Rohmaterial – ein Transkript, eine Chat-Mitschrift,
Unterrichtsnotizen – und legt daraus eine verständliche Map an: Themen, Entscheidungen, Aufgaben mit
Fälligkeit und Verantwortlichen, offene Fragen, Begriffe mit Erklärung und Lernfragen. Gibt es zum
Thema schon eine Map, ergänzt er sie, statt eine zweite anzulegen.

Abgelegt wird als normales Markdown:

- **Vault** (lokaler Ordner, z. B. ein Obsidian-Vault in iCloud) für Privates wie Schule und eigene
  Gespräche. Bereiche sind Ordner: `Schule/Physik`, `Gespräche`, `Projekte`.
- **BloomMD-Cloud-Workspace** für Arbeit und alles, was Kolleginnen und Kollegen sehen sollen.

## Einrichten

1. `bloommd-wiki` installieren (Release-Binary oder aus dem Quellcode).
2. Rechte festlegen – ohne Einstellung hat der Agent **keinen Zugriff** (`kein`):

   ```bash
   bloommd-wiki agent setup "~/…/Obsidian Vault" --access write --area Arbeit=propose
   ```

   | Recht | Bedeutung |
   |---|---|
   | `kein` | keinerlei Zugriff: die Map existiert für den Agenten nicht (Standard ohne Eintrag) |
   | `read` | nur lesen und suchen |
   | `propose` | Änderungen landen als Vorschlag; erst du übernimmst sie |
   | `write` | der Agent schreibt direkt, mit Protokoll und Rückgängig |

   Ein Bereich darf ein Unterbereich sein: `--area Learnings/dev-team=write` gilt für alles unter
   `Learnings/dev-team`. Es gilt immer der längste passende Bereich – Unterbereich vor übergeordnetem
   Bereich vor Standard. So kann `Learnings` auf `read` stehen und `Learnings/dev-team` auf `write`.

   Im Cloud-Workspace gelten die Rechte **je Agent-Token auf dem Server** (siehe unten): Du setzt sie
   im Browser unter **Agenten verwalten** oder mit `agent setup --cloud …`, und der Server erzwingt
   sie – auch gegen einen veränderten Client.

3. Den MCP-Server im Agenten eintragen, für OpenClaw:

   ```bash
   openclaw mcp add bloommd --command bloommd-wiki \
     --arg agent --arg mcp --arg --vault --arg "/Pfad/zum/Vault" --arg --name --arg OpenClaw
   openclaw mcp doctor bloommd --probe
   ```

   Für den Cloud-Workspace zusätzlich `--arg --cloud --arg https://… --arg --workspace --arg <id>`;
   das Zugriffstoken steht in der Umgebungsvariable `BLOOMMD_TOKEN`, nie im Befehl.

4. Für OpenClaw den Skill `bloommd-knowledge` installieren (liegt im OpenClaw-Plugin von BloomMD). Er
   erklärt dem Agenten, wie er ablegt, welche Vorlage passt und was in Vault oder Cloud gehört.

### Einrichtung in Claude Code

Claude Code startet den MCP-Server als lokalen Prozess (stdio). Die Rechte (Schritt 2) gelten
unverändert; `--name` erscheint im Protokoll.

Für einen **Vault** trägst du den Server für alle deine Projekte ein (`--scope user`) und prüfst ihn:

```bash
claude mcp add --scope user bloommd -- \
  bloommd-wiki agent mcp --vault "/Pfad/zum/Vault" --name "Claude Code"
claude mcp list
```

Für einen **Cloud-Workspace** (oder beides zusammen) kommt `--cloud` und `--workspace` dazu. Das
Zugriffstoken steht nie im Befehl und nie in der Konfiguration: Setze `BLOOMMD_TOKEN` in der Umgebung,
in der du Claude Code startest, und lass Claude Code die Variable beim Start einsetzen (die
einfachen Anführungszeichen verhindern, dass die Shell sie schon vorher ersetzt):

```bash
export BLOOMMD_TOKEN=…   # Zugriffstoken des Agenten, z. B. aus dem Passwortmanager
claude mcp add-json --scope user bloommd '{
  "type": "stdio",
  "command": "bloommd-wiki",
  "args": ["agent", "mcp", "--vault", "/Pfad/zum/Vault",
           "--cloud", "https://…", "--workspace", "<id>", "--name", "Claude Code"],
  "env": { "BLOOMMD_TOKEN": "${BLOOMMD_TOKEN}" }
}'
```

Ohne `--vault` arbeitet der Server nur mit der Cloud, ohne `--cloud` nur mit dem Vault; Werkzeuge
wählen mit `target` zwischen beiden. Läuft der Server, steht er in Claude Code unter `/mcp`. Teams
können denselben Eintrag mit `--scope project` in die `.mcp.json` des Projekts legen – auch dort steht
nur `${BLOOMMD_TOKEN}`, nie der Wert.

## Werkzeuge

Der Server bietet 30 Werkzeuge `bloommd_*`, davon 21 lesend und 9 schreibend. Lesend (ohne Änderung):

| Werkzeug | Zweck |
|---|---|
| `bloommd_overview` | Bereiche, Rechte und Maps |
| `bloommd_search` | Suche in Knoten, Tags und Frontmatter (Filter `status`, `tag`, `scope`) |
| `bloommd_get_map` | eine Map als Gliederung mit `version`; mit `nodeId` nur dieser Teilbaum |
| `bloommd_get_node` | **ein** Knoten: Titel, Inhalt, Metadaten, Eltern, Kinder-IDs, Beziehungen und `version` der Map |
| `bloommd_backlinks` | **Rückverweise**: Maps und Knoten, die auf eine Map oder Note verlinken |
| `bloommd_workspace_index` | **Link-Gesundheit**: defekte Links, veraltete Anker und Ziele, doppelte Knoten-IDs; mit `path` die Rückverweise je Überschrift einer Map |
| `bloommd_gate_start` | **Preflight vor der Arbeit**: `task`, `area`, `limit?`; prüft dein Recht im Bereich, liefert das freigegebene, nicht abgelaufene Wissen (Pfad, Titel, Version, `review_by`) und schreibt den Startvermerk ins Protokoll; bei `kein`: „kein Zugriff“ |
| `bloommd_agent_context` | **Start-Wissen in einem Aufruf**: `bereich?` (Vorgabe: dein Team-Bereich), `maxZeichen?` (Vorgabe 20000); liefert die Startseite `<bereich>/Übersicht` und die direkt verlinkten, freigegebenen Karten (Pfad, Titel, `typ`, Version, Hash, Gliederung), nicht freigegebene nur als `hinweise` ohne Inhalt, was nicht hineinpasst als `abgeschnitten`, Links in Bereiche ohne Leserecht nur als Zahl `ausgeblendet` |
| `bloommd_gate_finish` | **Gate nach der Arbeit**: `task`, `nothingNew?`; findet deinen Startvermerk zur Aufgabe und prüft die Maps, die du seitdem geschrieben oder vorgeschlagen hast: mindestens eine Wissens-Map oder ein Grund in `nothingNew`, je geänderter Wissens-Map `owner`, `review_by` und `source`, dein Recht im Bereich mindestens `propose`; Antwort `ok`, geprüfte `maps`, `zur_freigabe` und `findings` (`kein_startvermerk`, `kein_wissen`, `kein_recht`, `pflichtfeld`); stellt deine Wissens-Maps auf `zur-freigabe`; schreibt den Abschlussvermerk ins Protokoll |
| `bloommd_release_list`, `bloommd_release_request`, `bloommd_release_grant`, `bloommd_release_decline` | **Freigabe**: Liste „wartet auf Freigabe“ je Bereich, Freigabe beantragen, freigeben, ablehnen (nur Prüfer der `reviewers`-Liste, nie der Autor; siehe „Freigabe“) |
| `bloommd_changes` | Änderungsprotokoll des Agenten, mit `since` ab einem Zeitpunkt |
| `bloommd_my_proposals` | die eigenen offenen Vorschläge (noch nicht freigegeben); neue Karten daraus sind in Suche, Übersicht und beim Lesen einer Map mit `proposed: true` („nicht freigegeben“) zu finden, Verweise darauf sind erlaubt; nur Cloud |
| `bloommd_changed_maps` | **Geänderte Maps** seit einem Zeitpunkt, auch von Menschen geänderte (nur Vault, siehe unten) |
| `bloommd_tasks`, `bloommd_decisions`, `bloommd_stale`, `bloommd_templates`, `bloommd_requests` | Aufgaben, Entscheidungen, ablaufende Maps, Vorlagen, Anfragen |

Schreibend, nach den Rechten des Agenten: `bloommd_create_map`, `bloommd_ingest`, `bloommd_team_init` (Team-Bereich anlegen), `bloommd_update_map`,
`bloommd_update_node`, `bloommd_answer_request`, `bloommd_undo`, `bloommd_share_link` und `bloommd_propose_area` (einen Bereich beim Owner anfragen, nur Cloud).

### Unbekannter Bereich und Bereich anfragen

Hat ein Agent für einen Bereich keine eigene Regel, antwortet `bloommd_create_map` mit 404 `AREA_UNKNOWN`: „Bereich ‚X‘ existiert für dich nicht“, dazu `allowedAreas` (seine eigenen Bereiche mit Recht, ohne „kein Zugriff“). Ist der Bereich für ihn ausdrücklich auf „kein Zugriff“ gesetzt, bleibt es bei 403 `AGENT_NO_ACCESS` (ebenfalls mit `allowedAreas`). Beides hängt nur von den Rechten des Tokens ab, nie davon, ob dort Karten liegen.

Mit `bloommd_propose_area {area, reason, access?}` (`access`: `read`, `propose` oder `write`, Standard `propose`) bittet der Agent den Workspace-Owner um den Bereich. Der Owner sieht die Anfrage unter „Agenten verwalten“ bei den offenen Vorschlägen und kann sie annehmen (auch mit anderem Recht) oder ablehnen. Erst „Annehmen“ gibt dem Token eine Regel für den Bereich; vorher ändert die Anfrage nichts.

Beginnt der Titel einer neuen Map schon mit dem Bereich („Arbeit › Notizen – Plan“ im Bereich „Arbeit/Notizen“), wird das Präfix im Dateinamen nicht doppelt gesetzt. Titel über 80 Zeichen werden an einer Wortgrenze gekürzt; das Ergebnis trägt dann in `warnings` den Hinweis „Titel auf 80 Zeichen gekürzt“.

### Geänderte Maps seit

`bloommd_changed_maps {since, area?, limit?, cursor?}` (CLI: `bloommd-wiki agent changed <ordner> --since <iso>`)
nennt die Maps, die sich seit `since` geändert haben, älteste Änderung zuerst: `path`, `title`, `area`,
`changedAt`, `modifiedAt`, `version` und `origin`:

- `agent`: nur Schreibzugriffe von Agenten über BloomMD.
- `external`: keiner davon. Das war ein Mensch, ein Sync oder ein Werkzeug, das Dateien direkt schreibt.
- `mixed`: beides.
- `unknown`: Das Änderungsprotokoll reicht nicht, um es sicher zu sagen. Gleicher Text ist kein Beweis:
  Kopiert, verschiebt oder stellt jemand wieder her, was ein Agent geschrieben hatte, ist das `unknown`.
  Das gilt auch, wenn die Dateizeit nicht mehr zum Protokoll passt (etwa nach einem Sync) oder der
  Protokolleintrag keine Dateizeit hat (ältere Einträge, Freigaben aus dem Obsidian-Plugin).

Mit `cursor` in der Antwort folgt die nächste Seite (gleiches `since`), die letzte Seite nennt `nextSince`
für den nächsten Lauf. `changedAt` kann sich ohne Textänderung bewegen, deshalb zählt `version`.
Grenzen: nur Vault (nicht Cloud), gelöschte Maps fehlen, Bereiche mit `kein` erscheinen nicht, und auf
einem Gerät ohne das Änderungsprotokoll (`.bloommd/`) erscheinen Agenten-Änderungen als `external` oder
`unknown`.

### Einzelner Knoten, Rückverweise, Änderungen seit

- `bloommd_get_node {path, nodeId}` liest einen Knoten samt `version` der Map, ohne die ganze Map zu
  laden. Eine unbekannte `nodeId` wird abgelehnt.
- `bloommd_backlinks {path}` nennt je Treffer Map, Knoten (`nodeId`, `nodeTitle`), Zeile und den Link,
  wie er geschrieben steht (`[[Note]]` oder Markdown-Link). Es werden nur Maps durchsucht, die der Agent
  lesen kann; Treffer aus Maps, die der Speicher nicht lesen lässt, fehlen.
- `bloommd_workspace_index {path?}` prüft alle lesbaren Maps: ohne `path` Zusammenfassung und Befunde
  (`broken-link`, `ambiguous-link`, `stale-anchor`, `stale-document` mit Nachfolger aus `replaced_by`,
  `duplicate-node-id` mit allen Fundstellen); mit `path` die Map, ihre Überschriften und deren
  Rückverweise (Quelle, Quellüberschrift, Zeile, Link). Ein Link mit Anker zählt für die Überschrift,
  einer ohne Anker für die Map.
- In der Cloud heißt eine Map `Bereich – Titel.md` (Unterbereich: `Bereich › Unterbereich – Titel.md`).
  Rückverweise und Index lösen deshalb auch `[[Titel]]`, `[[Titel#Anker]]` und `[[Titel|Label]]` auf,
  wenn genau eine lesbare Map diesen Titel trägt. Ein gleichnamiger Dateiname geht vor. Bei mehreren
  gleichen Titeln meldet der Index `ambiguous-link`; dann den ganzen Namen verlinken
  (`[[Bereich – Titel]]`). Im Vault bleibt es beim Dateinamen.
- `bloommd_changes {since}` zeigt nur Änderungen ab einem ISO-Datum (`2026-10-27`, ab Tagesbeginn UTC)
  oder Zeitpunkt (`2026-10-27T08:30:00Z`; ohne Zeitzone gilt UTC). Ohne `since` bleibt alles wie bisher;
  `limit` begrenzt weiter. Ein ungültiges `since` wird abgelehnt.

Alle vier gelten für `target` `vault` und `cloud` und ändern nie etwas.

### Aufgaben und Entscheidungen abfragen

- `bloommd_decisions {area?, decision?}` liefert `{ "decisions": [...] }`. Jede Entscheidung hat `path`,
  `mapTitle`, `nodeId`, `title`, `decision` und `context`, dazu `assignee` und `citation`, wenn der Knoten
  sie hat. `decision` (`proposed`, `accepted`, `rejected`) lässt nur diesen Zustand übrig; eine
  Entscheidung ohne gespeicherten Zustand zählt als `proposed`. „Was ist offen, und woher stammt es?“
  beantwortet `{ "decision": "proposed" }` in einem Aufruf.
- `bloommd_tasks` nennt je Aufgabe ebenfalls `citation`, wenn der Knoten eine hat. Eine Checkbox erbt sie
  nicht. Filter und Felder stehen im Abschnitt „Routinen“.
- Beide Werkzeuge lehnen einen unbekannten Parameter (etwa `state`, `limit` oder `reason`), einen falschen
  Typ (etwa `includeDone: "true"`) und einen ungültigen Wert für `decision` oder `target` mit einem Fehler
  ab, statt ihn zu übergehen. Die Fehlermeldung zu einem unbekannten Parameter nennt die erlaubten.
  Genauso streng prüft `bloommd_stale` (siehe „Änderungsstand je Knoten“). Die übrigen Werkzeuge und die
  Befehle der CLI verhalten sich wie bisher.

### Blockierte Aufgaben

Wartet eine Aufgabe auf eine Person, eine Entscheidung oder eine andere Aufgabe, bekommt sie
`status: "blocked"`. So unterscheidet der Agent „kann ich jetzt tun“ von „wartet“. Die Zustände sind
`open`, `in_progress`, `blocked` und `done`.

- `blockedBy` nennt den Grund: kurzer Text (höchstens 120 Zeichen) oder die ID eines Knotens derselben
  Map. Ein `ref` aus demselben Aufruf wird zur ID des neuen Knotens. Alles andere bleibt Text; ob es den
  Knoten gibt, wird nicht geprüft. Das Feld ist freiwillig.
- `blockedBy` gilt nur zusammen mit `blocked`, im selben Aufruf oder schon gespeichert. Sonst gibt es einen
  Fehler, und nichts wird geschrieben.
- Ein Wechsel auf `open`, `in_progress` oder `done` entfernt den Grund. Ein leeres `blockedBy` ändert
  nichts.
- Blockierte Aufgaben zählen als offen und können überfällig sein.

```json
{ "path": "Arbeit/Antrag.md", "nodes": [
  { "ref": "unterschrift", "title": "Unterschrift holen", "status": "open" },
  { "title": "Antrag einreichen", "status": "blocked", "blockedBy": "unterschrift" }
] }
```

In Web, Desktop und Mobile wählst du **Blockiert** im Knoten-Editor und trägst bei **Blockiert durch** den
Grund ein; im Obsidian-Plugin heißen die Felder **Blocked** und **Blocked by**. Der Knoten zeigt Symbol und
Wort, dahinter den Grund auf einer Zeile gekürzt (vollständig im Tooltip). Die Präsentation (Obsidian) zeigt den
Zustand als Text. Die Freigabe-Ansicht nennt Zustand und Grund als Wörter in der **Gliederung**; ihr Tab **Map**
zeigt nur die Titel. Nennt `blockedBy` einen Knoten der Map, erscheint an diesen Stellen dessen Titel. Der Haken
am Knoten erledigt auch eine blockierte Aufgabe.

Der Grund ist wie `assignee` **in öffentlichen Freigabe-Links sichtbar**. Schreib nichts hinein, was Außenstehende
nicht lesen sollen.

**Ältere Versionen** kennen weder `blocked` noch `blockedBy`. Sie zeigen die Aufgabe als offen, nie als
erledigt. Speichert eine ältere App die Map oder ändert ein älteres Plugin oder CLI die Metadaten des
Knotens, gehen Status und Grund verloren. Aktualisiert deshalb App und Sync-Server gemeinsam mit CLI und
Obsidian-Plugin; arbeitet ihr zu mehreren an denselben Maps, aktualisiert alle.

### Änderungsstand je Knoten

Der Agent soll erkennen, wie alt das Wissen in einem Knoten ist. Dafür speichern seine Schreibwerkzeuge im
Knoten-Metadatum `updatedAt` den Kalendertag (`YYYY-MM-DD`, lokaler Tag des schreibenden Rechners oder
Servers).

- Gesetzt wird der Wert, wenn ein Knoten **neu entsteht** oder sich Titel, Inhalt oder Metadaten **wirklich
  ändern**: `bloommd_create_map` (auch Wurzel und Vorlagen-Knoten), `bloommd_update_map`,
  `bloommd_update_node`, `bloommd_answer_request`, `bloommd_ingest`, die Learning-Befehle, `agent update-node`
  und die Knoten-Routen des Servers. Ein neues Kind ändert den Elternknoten nicht. Ein Aufruf ohne echte
  Änderung lässt die Datei bytegleich.
- Bei einem **Agenten-Vorschlag** ist es der Tag des Vorschlags, auch wenn die Freigabe später kommt: Der
  Vorschlag bringt den Wert mit, und die Freigabe überschreibt ihn nicht. Bei einem **App-Vorschlag** (ein
  Vorschlag ohne diesen Wert) zählt der Tag der Freigabe: Bei der Freigabe bekommt jeder Knoten, dessen Text
  oder Metadaten der Vorschlag ändert, den Tag der Freigabe.
  `bloommd_undo` stellt den alten Stand samt altem Wert wieder her. Reine Frontmatter-Änderungen (etwa
  `verified`) setzen nichts.
- Beim Setzen kommt nur `updatedAt` im Metadatum-Kommentar der Überschrift dazu; alles andere darin bleibt,
  auch Felder, die diese Version nicht liest. Ist der Kommentar kein gültiges JSON, bleibt er unangetastet
  und der Knoten bekommt keinen Wert. Ändert ein Aufruf Metadatenfelder, wird das Metadatum wie bisher neu
  geschrieben.
- Bei einem Offline-Konflikt wandert der Wert mit dem Text: Die Konfliktkopie bekommt den Wert ihres Texts,
  der Knoten den des Texts, den er zeigt, oder keinen. Das gilt auch beim Übernehmen der Kopie.
- Den Wert kann niemand vorgeben: `updatedAt` als Eingabe ist ein unbekanntes Feld und wird abgelehnt.
- **Änderungen von Menschen setzen ihn nicht**, ebenso wenig Werkzeuge, die ganze Dateien schreiben. Der
  Wert ist deshalb nur eine Untergrenze: Der Knoten kann neuer sein als angegeben, wird aber nie frischer
  dargestellt. In Web, Desktop, Mobile und Obsidian ist er nicht sichtbar und bleibt beim Bearbeiten und
  Typwechsel unverändert; ein kopierter Knoten behält ihn.
- `bloommd_get_map` und `bloommd_get_node` liefern `updatedAt` je Knoten, wenn er bekannt ist. Sonst fehlt
  das Feld; das gilt auch für ein ungültiges Datum und eines in der Zukunft.

`bloommd_stale` findet alte Knoten über alle Maps, mit genau einem der beiden Filter:

```json
{ "nodesOlderThanDays": 90, "area": "Arbeit" }
{ "nodesUpdatedBefore": "2026-09-01", "tag": "release" }
```

Die Antwort enthält zusätzlich zu `stale`:

| Feld | Bedeutung |
|---|---|
| `nodesUpdatedBefore` | der verglichene Tag; gelistet wird, was **davor** liegt |
| `nodes` | `path`, `mapTitle`, `nodeId`, `title`, `updatedAt`; älteste zuerst, höchstens 200 |
| `nodeCount`, `truncated` | Zahl aller Treffer; `true`, wenn die Liste gekürzt ist (dann enger filtern) |
| `nodesWithoutUpdatedAt` | Knoten **ohne bekannten Stand**: weder alt noch frisch |
| `mapsNotRead` | Maps, die nicht gelesen werden konnten (nur wenn es welche gibt) |

Eine leere Liste `nodes` heißt also nicht „alles aktuell“. `NO_REPLY` kommt mit diesen Filtern nur, wenn keine
Map abläuft, kein Knoten alt ist, keiner ohne Stand ist und jede Map gelesen wurde. `area`, `tag` und `scope`
gelten auch für die Knoten. Ohne die beiden Parameter liefert `bloommd_stale` dasselbe wie bisher. Jeder
unbekannte Parameter (etwa `olderThanDays` oder `limit`; die Fehlermeldung nennt die erlaubten), ein falscher
Typ (etwa `days: "14"`), ein negatives `days`, ein ungültiges Datum und beide Filter zugleich werden mit einem
Fehler abgelehnt, statt übergangen zu werden. Die CLI (`agent stale`) hat diesen Filter nicht.

**Ältere Versionen** kennen `updatedAt` nicht. Sie zeigen den Inhalt der Map, behandeln aber auch ein Metadatum,
das nur den Wert trägt, als Metadatum. Bei einer vom Agenten neu angelegten Map trägt die Wurzel eines: Die
ältere Workspace-Map und die ältere Ordner-Vorschau fassen Datei und gleichnamige Überschrift dann nicht
zusammen und zeigen die Wurzel doppelt. Den Wert verlieren ältere Versionen, sobald sie das Metadatum des
Knotens oder die ganze Map neu schreiben; danach ist der Stand unbekannt, nie falsch. Ein älterer Sync-Server
entfernt ihn beim Speichern und setzt ihn nicht.

## Benutzen

- „Leg das Teammeeting in BloomMD ab“ und die Mitschrift einfügen.
- „Hier sind meine Notizen aus Physik, mach daraus eine Lernmap.“
- „Was steht diese Woche an?“ – der Agent liest alle offenen Aufgaben mit Fälligkeit.
- „Bereite mich auf das Gespräch mit Lea vor.“ – er sucht die passenden Maps und fasst zusammen.
- „Frag mich die Lernfragen zur Thermodynamik ab.“

Vorlagen: **Besprechung**, **Gespräch**, **Diskussion**, **Lerneinheit**, **Projekt**,
**Wochenrückblick**. Die Maps lassen sich in BloomMD präsentieren, im Lernmodus abfragen und als
PNG/PDF exportieren – so lassen sie sich gut erklären und teilen.

## Text als Map ablegen (Ingest)

Hat der Agent Rohtext (Transkript, Chat, Notiz) und daraus schon die Abschnitte gegliedert, legt
`bloommd_ingest` die Map nach Vorlage an und hält das Original als Quelle fest. Das Werkzeug erfindet
nichts und ruft kein Modell auf: die Gliederung kommt vom Agenten, es ist nur eine Anlege- und
Prüfschicht über `bloommd_create_map` mit denselben Rechten (lesen: abgelehnt, vorschlagen:
Vorschlag, den nur ein Mensch freigibt, schreiben: geschrieben), Protokoll und Undo.

```bash
bloommd-wiki agent ingest --vault ~/Vault --name coder --vorlage meeting \
  --titel "Wochenbesprechung Produktteam" --text transkript.txt \
  --quelle "Teams-Aufzeichnung 20.10." --quelle-datum 2026-10-20 \
  --abschnitte abschnitte.json          # Datei oder - für stdin
```

- **Eingabe:** Originaltext (`--text <datei|->`, MCP: `text`), Vorlage (`meeting`, `conversation`,
  `discussion`, `lesson`, `project`, `weekly`; `learning` nicht, dafür gibt es `agent create|append`),
  Titel, optional Bereich (Standard: der Bereich der Vorlage), Quellenverweis (`--quelle`, MCP: `source`;
  Pfad, URL oder Ticket) und Datum der Quelle (`--quelle-datum`, MCP: `sourceDate`, `YYYY-MM-DD`), dazu die
  Abschnitte als JSON-Array von Knoten im Format von `bloommd_create_map` (`--abschnitte`, MCP: `nodes`);
  `parent` ist ein Skelett-Ref der Vorlage (`themen`, `aufgaben`, …). Nur ein Eingang darf stdin (`-`) sein.
- **Quelle:** Der Originaltext steht wörtlich als Knoten „Originaltext“ (`kind: source`) unter „Quellen“,
  mit Verweis und Datum in `citation` (eine http(s)-URL auch als `url`) und in `source` der Map. Er steht in
  einem Codeblock, damit Überschriften, Listen und `---` im Text Text bleiben; nichts wird gekürzt oder
  umformuliert (einzige Änderung: Zeilenumbrüche werden als `\n` gespeichert). Hat die Vorlage keinen
  „Quellen“-Knoten (`weekly`), legt das Werkzeug ihn an. Ohne Originaltext oder Quellenverweis wird nichts
  geschrieben („Fehlende Quelle“).
- **Grenzen:** Originaltext höchstens **200 000 Zeichen**, Abschnitte höchstens **150 Knoten** (ohne
  Vorlagen-Skelett und Quellen-Knoten) und höchstens **5 Ebenen** unter dem Maptitel (Skelett-Knoten
  der Vorlage = Ebene 1, ein Abschnitt darunter = Ebene 2; Markdown kennt ohnehin nur sechs
  Überschriftenebenen). Darüber kommt eine Fehlermeldung mit Ist- und Grenzwert, nichts wird
  geschrieben. Die Tiefe gilt auch beim Ergänzen mit `--in-map`: dort zählt die Ebene des vorhandenen
  Elternknotens mit.
- **Ergänzen statt neu anlegen:** Mit `--in-map <pfad>` (MCP: `inMap`) kommen die Abschnitte in eine
  vorhandene Map, etwa die zweite Besprechung zum selben Projekt. Ein Abschnitt, dessen Elternknoten
  schon genau ein Kind mit gleichem Titel hat, wird nicht doppelt angelegt; seine neuen Kinder hängen
  darunter, sein Inhalt bleibt. `relations`-Ziele (Ref, Knoten-ID oder Titel) und `[[Notiz]]` werden
  verknüpft, wenn das Ziel eindeutig ist, sonst steht ein Hinweis in `hinweise`. Das Original wird ein
  weiterer Quellknoten „Originaltext <Datum>“; dieselbe Quelle zweimal ist ein Duplikat.
- **Bereichs-Hub:** Je Bereich (Schule, Arbeit, Projekte, Gespräche; bei einem eigenen Bereich der letzte
  Teil des Pfads) pflegt `ingest` eine Einstiegs-Map: die Map im Bereichsordner, die wie der Bereich heißt
  (z. B. `Schule/Schule.md`, Frontmatter `type: hub`). Fehlt sie, wird sie angelegt; sonst kommt unter dem
  festen Knoten „Maps“ ein Eintrag mit `[[Titel der Map]]` dazu. Ein zweiter Ingest in dieselbe Map
  ergänzt nichts doppelt. Der Hub folgt den Rechten der Map: bei „vorschlagen“ ist er ein zweiter
  Vorschlag, bei „lesen“ passiert nichts (auch die Map wird nicht angelegt), bei „schreiben“ steht er mit
  eigener Änderungs-ID im Protokoll und lässt sich mit `undo` zurücknehmen (der Undo der Map lässt den
  Hub stehen). Er erscheint in der Antwort als `hub` (Pfad, `angelegt`, `verlinkt`, Änderungs- oder
  Vorschlags-ID) und in `hinweise`. Der Hub zählt nicht zu den 150 Knoten, ist kein Duplikat einer Map mit
  dem Titel des Bereichs und lässt sich mit `--in-map` wie jede Map ergänzen (dann ohne eigenen Eintrag).
  Lässt er sich nicht schreiben, schlägt der Ingest nicht fehl: die Map ist gespeichert, `hinweise` nennt
  den Grund. Eigene Notizen im Hub bleiben unberührt; wer den Knoten „Maps“ löscht, bekommt ihn beim
  nächsten Ingest wieder.
- **Duplikate:** Gibt es im Zielbereich schon eine Map mit gleichem Titel (Groß-/Kleinschreibung und
  Satzzeichen zählen nicht), wird nichts angelegt; die Fehlermeldung nennt den Pfad. Gleicher Titel in
  einem anderen Bereich ist kein Duplikat. Ein `--force` gibt es nicht.
- **Exitcodes** (`agent ingest`): 0 ok, 1 Fehler (z. B. unbekannte Vorlage, keine Berechtigung), 2 Aufruf oder
  abgelehnte Eingabe (Grenzen, fehlende Quelle), 3 Duplikat (`{"duplicate":true,"pfad":…}`).
- **Keine Zugangsdaten und keine Personendaten** (Passwörter, Tokens, Schlüssel, private Angaben) in
  Originaltext oder Abschnitte: das Werkzeug filtert nichts. Was nicht in die Map gehört, vorher
  entfernen (wie bei den Learnings).

### Foto von einer Notiz, einer Tafel oder einem Heft

Ein Foto ist kein eigener Eingang: `bloommd_ingest` und `agent ingest` nehmen **Text** und rufen kein
Modell auf, das Bilder lesen könnte. Der Agent erledigt den Weg selbst:

1. Er liest das Foto (Handschrift, Tafelbild, Seite aus dem Heft) mit seinem eigenen Bildverständnis und
   schreibt es **Wort für Wort** ab; Unleserliches markiert er als `[unleserlich]`, statt zu raten.
2. Er gliedert die Abschrift nach der passenden Vorlage (z. B. `lesson` für eine Tafel) in Abschnitte.
3. Er legt beides mit `ingest` ab: Abschrift als `--text`, Gliederung als `--abschnitte`. Als
   `--quelle` nennt er das Foto (Dateiname oder Beschreibung wie „Foto Tafel Physik 8b“) und als
   `--quelle-datum` das Aufnahmedatum.

Das Bild selbst wird nicht gespeichert; die Abschrift steht als „Originaltext“ in der Map. Prüfe bei
Fotos besonders, ob Namen oder Angaben darauf nicht in die Map gehören (keine Personendaten, keine
Zugangsdaten).

## Einen Knoten gezielt ändern

Für die Teiländerung eines einzelnen Knotens – Status setzen, Text ergänzen, Verknüpfung ziehen, neue
Unterpunkte anhängen – gibt es `bloommd_update_node`. Nur die genannten Felder ändern sich, der Rest
des Knotens und der Map bleibt; die Map wird nie ersetzt. Die Änderung wirkt auch, während jemand die
Map gerade bearbeitet. Rechte, Vorschlag oder direktes Schreiben und das Protokoll sind dieselben wie
bei `bloommd_update_map`, im Vault wie im Cloud-Workspace:

```bash
bloommd-wiki agent update-node --cloud https://… --workspace <id> "Arbeit – Plan.md" <knoten-id> \
  --patch '{"status":"done","children":[{"title":"Folgeaufgabe","status":"open"}]}' \
  --reason "Aufgabe erledigt" --source "Teams-Transkript 27.10."
```

Statt `--cloud` geht ein Vault-Ordner; `--patch -` liest das JSON von stdin. Mit einem Agent-Token gelten
dessen Rechte, mit deinem Besitzer-Token schreibt der Befehl wie du.

Felder: `title`, `content` (wird angehängt, `contentMode: "replace"` ersetzt), `kind`, `status`,
`blockedBy` (nur bei `blocked`), `decision`, `due`, `assignee` (auch `owner` als Alias, gespeichert wird `assignee`), `note`, `citation`, `url`, `relations` und `children`. Neue
`children` stehen am Ende des Knotens (Felder wie bei den `nodes` von `bloommd_update_map`; mit `ref`
und `parent` entstehen auch Unterbäume). Metadaten lassen sich setzen, nicht leeren.

Über die Server-Schnittstelle (Agent-Token, Sitzung oder persönliches Token):

```http
PATCH /api/mindmaps/<datei>/nodes/<knoten-id>
{ "status": "done", "children": [{ "title": "Folgeaufgabe" }], "agentMeta": { "source": "Teams-Transkript 27.10.", "reason": "Aufgabe erledigt" } }
```

| Antwort | Bedeutung |
| --- | --- |
| 200 `{ ids, created, updated, version, mode, changeId }` | direkt geschrieben; `mode` und `changeId` (für Rückgängig) bei Agent-Tokens |
| 202 `{ mode: "proposed", proposalId }` | der Agent darf im Bereich nur vorschlagen; der Vorschlag trägt die Basisversion der Map |
| 403 `AGENT_READ_ONLY` | der Agent darf im Bereich nur lesen |
| 404 `NODE_NOT_FOUND` | die Knoten-ID gibt es in der Map nicht |
| 400 `INVALID_NODES` | ungültige oder unbekannte Felder, ungültiges Datum, `children` mit `id` |

`POST /api/mindmaps/<datei>/nodes` bleibt für mehrere Knoten auf einmal (anlegen und ändern per ID).

Die Antwort der Werkzeuge, die eine Map anlegen oder ändern, ist knapp: `status` (`applied` oder `proposed`), `changeId` bzw.
`proposalId`, die neue `version` und nur die angelegten und geänderten Knoten (`nodes`, `ids` ordnet deine `ref` zu).
Die ganze Map liest `bloommd_get_map`, einen Teilbaum `bloommd_get_map` mit `nodeId`.

## Mit Kolleg:innen teilen

Für Maps im Cloud-Workspace öffnet **Lese-Links** (Ketten-Symbol in der Werkzeugleiste) die Übersicht:
Dort erstellst du einen Link (1, 7, 30 oder 90 Tage gültig), mit dem andere die Map ohne Konto ansehen
können – als Map oder als Gliederung, nur lesend. Ebenda siehst du alle Links der Map und widerrufst
sie; ein widerrufener Link funktioniert sofort nicht mehr. Der Link zeigt nur Titel, sichtbaren Text
und Aufgaben-Infos – keine Frontmatter, Kommentare oder Zeichnungen. Suchmaschinen indexieren diese
Seiten nicht.

Auch der Agent kann Links erstellen („schick Lea einen Link zur Projekt-Map“), aber nur, wenn du das
für sein Token erlaubst: **Konto → Desktop- und Agenten-Zugriff → Darf Lese-Links erstellen**. Jeder
Link, den der Agent erstellt, steht mit seinem Namen im Audit-Log.

## In Obsidian: das Agent-Panel

Mit dem BloomMD-Plugin für Obsidian behältst du den Agenten direkt im Vault im Blick – auf dem Mac
wie auf dem iPad. Öffne das Panel über das Roboter-Symbol in der Seitenleiste oder den Befehl
**BloomMD: Open agent panel**. Das Symbol zählt offene Vorschläge; kommt ein neuer hinzu, erscheint
ein Hinweis.

- **Proposals** (Vorschläge): Agent, Zeitpunkt, Notiz, Grund und Quelle, dazu eine Gliederung der
  Änderung (+ neu, ~ geändert, − entfernt) und der volle Text. **Approve** übernimmt den Vorschlag;
  hat sich die Notiz seitdem geändert, zeigt das Panel den Unterschied, und du entscheidest:
  **Apply anyway** oder **Reject**. Beim Ablehnen kannst du dem Agenten einen Grund mitgeben.
- **Requests** (Anfragen): siehe unten.
- Auf der Map markiert ein kleiner violetter Punkt Knoten, die der Agent seit deinem letzten Öffnen
  der Map auf diesem Gerät geändert hat.
- **History** (Verlauf): wer hat wann was geändert. **Undo** stellt den Stand vor einer Änderung
  des Agenten oder einem übernommenen Vorschlag wieder her – nach Rückfrage und nur, wenn die
  Notiz seitdem niemand bearbeitet hat.
- **Rights** (Rechte): Standard und je Ordner der obersten Ebene `kein`, `read`, `propose` oder `write`,
  genau wie `bloommd-wiki agent setup`. Unterbereiche wie `Learnings/dev-team` setzt
  `agent setup --area …`. Für deinen eigenen Agenten ist `write` üblich.

Panel und `bloommd-wiki agent …` arbeiten mit denselben Dateien in `.bloommd/` und denselben
Regeln. Übernehmen kann nur ein Mensch; der Agent hat dafür kein Werkzeug.

## Den Agenten zu einem Knoten fragen

Im Knotenmenü der Map (Rechtsklick, auf dem iPad langer Druck) steht **Ask agent…**: Frage oder
Auftrag eintippen, etwa „Ergänze hier die nächsten Schritte“. Die Anfrage landet in
`.bloommd/requests/` und steht im Panel unter **Requests** mit ihrem Status. Der Agent holt offene
Anfragen mit dem Werkzeug `bloommd_requests` ab und beantwortet sie mit `bloommd_answer_request`.
Seine Antwort erscheint im Panel; Knoten, die er dabei ergänzt, folgen seinen Rechten – direkt
geschrieben oder als Vorschlag zum Freigeben. Ohne Map geht es auch: **Ask agent about current
note**.

Damit OpenClaw Anfragen von selbst abarbeitet, eine Routine anlegen, z. B. alle 15 Minuten:

```bash
openclaw cron add --name bloommd-anfragen --cron "*/15 * * * *" --tz Europe/Berlin \
  --message "Prüfe mit bloommd_requests offene BloomMD-Anfragen. Lies jeweils die Map, beantworte jede mit bloommd_answer_request und ergänze Knoten nur, wenn danach gefragt wurde. Ohne offene Anfragen: NO_REPLY."
```

## Routinen

`bloommd-wiki agent due <vault>` listet fällige und überfällige Aufgaben aller Maps und gibt
`NO_REPLY` aus, wenn nichts ansteht. Als OpenClaw-Automation meldet er sich so nur, wenn es etwas zu
tun gibt:

```bash
openclaw cron add --name bloommd-faellige-aufgaben --cron "50 7 * * *" --tz Europe/Berlin \
  --command-argv '["bloommd-wiki","agent","due","/Pfad/zum/Vault"]' \
  --announce --channel telegram --to <chat-id>
```

Für Auswertungen gibt `bloommd-wiki agent tasks <vault> [--owner <name>] [--faellig-bis <YYYY-MM-DD>] [--auch-ohne-frist] [--status <liste>]`
(auch `--vault <ordner>` oder `--cloud <url>`) alle offenen Aufgaben als JSON aus, genau wie das
MCP-Werkzeug `bloommd_tasks`: `{ "tasks": [...] }`, nach Fälligkeit sortiert (ohne Datum zuletzt, dann
Pfad und Reihenfolge im Dokument). Jede Aufgabe hat `path`, `mapTitle`, `nodeId`, `title`, `status`,
`blockedBy` (nur bei blockierten Aufgaben mit gespeichertem Grund), `due`, `owner`, `overdue` (Fälligkeit liegt vor heute), `citation` (Quelle, nur wenn der Knoten eine hat)
und `context`. Aufgaben sind Knoten mit `kind: task` (nicht erledigt) und offene `- [ ]`-Zeilen im Inhalt eines Knotens (ohne Codeblöcke); eine
Checkbox erbt weder Fälligkeit noch Verantwortliche noch Quelle des Knotens. `owner` ist der Name für das
gespeicherte Feld `assignee`; `--faellig-bis` nimmt auch Überfällige mit. Ohne Treffer ist `tasks` leer
(`[]`), der Exitcode ist 0.

`--status` (MCP: `status`, eine Liste) lässt nur die genannten Zustände übrig: `--status blocked` zeigt
die wartenden Aufgaben, `--status open,in_progress` (MCP: `["open","in_progress"]`) alles, was du jetzt tun
kannst. Ohne den Filter kommen alle nicht erledigten Aufgaben, auch blockierte. Steht `done` in der Liste,
kommen erledigte Aufgaben auch ohne `includeDone`; umgekehrt nimmt `includeDone` `done` zur Liste hinzu.
Checkboxen zählen als `open`. Eine leere Liste oder ein unbekannter Zustand ist ein Fehler. `agent due`
markiert blockierte Aufgaben mit `[blockiert: <Grund>]`; der Grund steht dort wie gespeichert, eine
Knoten-Referenz also als ID.

`--owner` (MCP: `owner` oder `assignee`) vergleicht ganze Namen ohne Beachtung der Groß- und
Kleinschreibung. Teilen sich mehrere eine Aufgabe, trennst du die Namen mit `+`, `,` oder `&`: Eine
Aufgabe mit `Ida + Tom` findest du unter `Ida` und unter `Tom`, „Tom“ trifft aber nicht „Tomke“. Der
Gesamtwert genau wie gespeichert (`Ida + Tom`) bleibt als Filter gültig; andere Kombinationen oder eine
andere Reihenfolge treffen nicht. Das Komma trennt auch bei „Nachname, Vorname“: `Muster, Erika` findest
du unter `Muster`, unter `Erika` und unter `Muster, Erika`, nicht unter `Erika Muster`. Die Ausgabe zeigt
das Feld unverändert, und an deinen Maps ändert sich nichts.

Aufgaben ohne Fälligkeit lässt `--faellig-bis` (MCP: `dueBefore`) weg. Die Antwort nennt dann ihre Zahl
als `undatedHidden` (auch `0`), gezählt nach allen übrigen Filtern: `{ "tasks": [], "undatedHidden": 3 }`
heißt nicht „nichts offen“. Mit `--auch-ohne-frist` (MCP: `includeUndated: true`) stehen die offenen
Aufgaben ohne Fälligkeit zusätzlich am Ende, auch Checkboxen, und `undatedHidden` entfällt. Erledigte
Aufgaben ohne Fälligkeit kommen dabei nie hinzu und zählen nicht mit, auch mit `includeDone`. Ohne
`dueBefore` ändert der Schalter nichts.

`--days 7` zeigt die ganze kommende Woche.

Ebenso meldet `bloommd-wiki agent stale <vault>` Maps, deren `stale_after` erreicht oder überschritten ist
(mit `--days 14` auch die der nächsten zwei Wochen), und gibt `NO_REPLY` aus, wenn nichts abläuft.

### Vertrauen und Veraltung

Der Agent kann `status` (`neu`, `bestätigt`, `veraltet`, `ersetzt`, `verworfen`), `stale_after`, `verified` (wird angehängt),
`scope` und `replaced_by` beim Anlegen und später gezielt setzen; `bloommd_update_map` ändert dann nur diese
Felder. `bloommd_search` findet zusätzlich Tags und Frontmatter-Werte und filtert nach `status`, `tag` und
`scope`. Abgelaufene sowie als `veraltet`, `ersetzt` oder `verworfen` markierte Maps liefert die Suche nur mit
`includeStale: true` (oder mit einem `status`-Filter). `bloommd_stale` listet die abgelaufenen Maps und auf
Wunsch alte Knoten (siehe „Änderungsstand je Knoten“).

### Freigabe: nur Freigegebenes gilt als verlässlich

Jede Wissens-Map hat im Frontmatter einen Freigabestatus `freigabe`: `entwurf`, `zur-freigabe`, `freigegeben` oder `abgelehnt`
(dazu `freigegeben_von` und `freigegeben_am`). Der Preflight `bloommd_gate_start` liefert nur freigegebene Maps. Eine bestehende Map
ohne `freigabe` zählt als freigegeben, wenn sie `status: bestätigt` hat und ihre Bestätigung (`verified`) zum aktuellen Text passt; sonst ist sie ein Entwurf.

- `bloommd_gate_finish` stellt deine neuen oder geänderten Wissens-Maps auf `zur-freigabe`; `bloommd_release_request` tut das für eine einzelne Map.
- `bloommd_release_list` zeigt, was in einem Bereich auf Freigabe wartet (je Map `autor` und `darfFreigeben`).
- `bloommd_release_grant` gibt frei, `bloommd_release_decline` lehnt ab. Das dürfen nur **Prüfer**: Du stehst unter `reviewers` im Kopf der `index.md` des Bereichs
  (für Unterbereiche gilt die nächste Liste nach oben) und hast das Recht `write`. Gibt es keine Liste, geben nur Menschen in der App frei, kein Agent.
- Du gibst nie eine Map frei, die du selbst geschrieben oder zuletzt inhaltlich geändert hast, auch wenn du auf der Liste stehst. Eine Ablehnung
  kommt als `ok: false` mit `code` (`selbstfreigabe`, `kein_pruefer`, `nur_menschen`, `kein_recht`); die Map bleibt unverändert.
- Ändert sich der **Text** einer freigegebenen Map, steht sie wieder auf `zur-freigabe`. Eine Änderung nur im Frontmatter ändert nichts.

In der App zeigt die Seite `/freigabe` (im Konto unter „Wissen freigeben“) die wartenden Maps je Bereich; ein berechtigter Mensch gibt dort frei oder lehnt ab.
Auf der Kommandozeile: `bloommd-wiki agent freigabe liste|beantragen|freigeben|ablehnen <ziel> [<pfad>]`.

## Kontrolle

```bash
bloommd-wiki agent log "/Pfad/zum/Vault"            # was hat der Agent geändert?
bloommd-wiki agent undo "/Pfad/zum/Vault" <change-id> # Änderung zurücknehmen
bloommd-wiki agent proposals "/Pfad/zum/Vault"       # offene Vorschläge
bloommd-wiki agent approve "/Pfad/zum/Vault" <id> --reviewer Max
bloommd-wiki agent reject "/Pfad/zum/Vault" <id> --reviewer Max --reason "Gehört nach Projekte"
```

Für den Cloud-Workspace steht statt des Ordners `--cloud <url> --workspace <id>` – dieselben Angaben
wie beim MCP-Server. Rechte, Vorschläge und Protokoll liegen dort **je Agent-Token auf dem Server**
und werden dort erzwungen, nicht mehr auf dem Rechner des Agenten; mehrere Pods oder Rechner mit
demselben Token haben also dieselben Rechte und dasselbe Protokoll. Alle Befehle mit `--cloud` brauchen
dein Besitzer-Token in `BLOOMMD_TOKEN`; `--agent <name|id>` wählt den Agent-Token (bei nur einem
entfällt es):

```bash
bloommd-wiki agent setup --cloud https://… --workspace <id> --agent OpenClaw --access propose \
  --area Learnings=read --area Learnings/dev-team=write
bloommd-wiki agent rights --cloud https://… --workspace <id>
bloommd-wiki agent proposals --cloud https://… --workspace <id>
bloommd-wiki agent approve --cloud https://… --workspace <id> <vorschlags-id>
bloommd-wiki agent log --cloud https://… --workspace <id> --agent OpenClaw
```

### Im Browser freigeben und Rechte setzen

Als Workspace-Besitzer öffnest du im Cloud-Workspace **Agenten verwalten** (Workspace-Menü) und
findest dort **Agent-Zugriff**:

- **Offene Vorschläge** mit Agent, Bereich, Zeitpunkt, Grund und einer Gliederung der Änderung
  (+ neu, ~ geändert, − entfernt). **Freigeben** übernimmt den Vorschlag, **Ablehnen** verwirft ihn
  (mit optionalem Grund). Hat sich die Map seitdem geändert, siehst du das und entscheidest, ob du
  trotzdem übernimmst. Im Protokoll steht, wer freigegeben oder abgelehnt hat – mit deinem
  angemeldeten Namen. `agent approve|reject` mit deinem Token läuft über denselben Serverweg; `--reviewer`
  ist dort nicht nötig.
- **Rechte** je Agent-Token: Standardrecht und Rechte je Bereich (auch Unterbereiche).
  Ohne Eintrag hat der Agent keinen Zugriff (`kein`).
- **Protokoll** der Änderungen mit **Rückgängig**.

Die Rechte gelten sofort. Ein abgelaufenes oder widerrufenes Token wird auf jedem Weg beim nächsten Aufruf
mit 401 abgelehnt (nur eine Live-Bearbeitung, die schon offen ist, behält das beim Öffnen vergebene Recht,
bis sie geschlossen wird). Ein Token mit Scope `read` schreibt nirgends, auch keine Vorschläge. Rechte,
Vorschläge, Protokoll und Rückgängig sind Werkzeuge des Workspace-Besitzers; ein Agent-Token erreicht sie nicht
und kann sich nicht selbst freigeben. Das Protokoll nennt zu jeder Änderung den Agenten, das Werkzeug und – wenn
der Agent sie nennt – Quelle und Grund; die Oberfläche zeigt sie an. Was der Server
im Einzelnen prüft: `kein` behandelt die Map, als gäbe es sie nicht (wie eine unbekannte Map: nicht in der Liste, beim Lesen und Ändern „nicht gefunden“); `read` lehnt jede Änderung mit einer Meldung ab, die den Bereich nennt; `propose`
legt nur einen Vorschlag an; `write` schreibt direkt und protokolliert. Auch Umbenennen, Löschen,
Lese-Links und die Live-Bearbeitung brauchen `write` im Bereich.

### Alte lokale Rechte

Früher lagen die Rechte eines Cloud-Workspace als `agent.json` unter
`~/.bloommd/agent-cloud/<host>-<workspace>/`. Beim ersten Start mit Cloud-Ziel weist `bloommd-wiki`
einmal darauf hin. **Lokale Rechte werden nie stillschweigend übernommen:** Bis du entscheidest, gilt
das Recht des Servers (ohne Eintrag: `kein`).

```bash
bloommd-wiki agent migrate --cloud https://… --workspace <id> --agent OpenClaw           # zeigt nur, was gilt
bloommd-wiki agent migrate --cloud https://… --workspace <id> --agent OpenClaw --apply   # genau die alten Rechte setzen
bloommd-wiki agent migrate --cloud https://… --workspace <id> --agent OpenClaw --discard # verwerfen
```

`--apply` setzt höchstens die bisherigen lokalen Rechte und nur, wenn für den Token auf dem Server noch
nichts gesetzt wurde. Alte lokale Protokolle und Vorschläge bleiben unverändert liegen; sie werden
weder auf den Server übernommen noch gelöscht.

- Der Agent schreibt nie ganze Dateien neu, sondern legt Knoten an oder ergänzt sie. Hat jemand die
  Map inzwischen geändert, bricht er ab und liest neu.
- Vorschläge kann nur ein Mensch übernehmen; der Agent hat dafür kein Werkzeug.
- Der Agent kann nur seine eigenen direkten Änderungen zurücknehmen, und nur im Rahmen seiner Rechte:
  In einem `propose`-Bereich wird daraus ein Vorschlag. Freigegebene Vorschläge nimmst nur du zurück
  (`agent undo`).
- Bereiche gelten unabhängig von der Schreibweise: Eine Regel für `Arbeit` gilt auch für `arbeit`.
  Im Cloud-Workspace steht der Bereich im Dateinamen (`Learnings › dev-team – Idee.md`).
- Ganze Maps lassen sich in der Cloud nur ersetzen (Rückgängig, übernommener Vorschlag), solange
  niemand sie geöffnet hat; sonst kommt eine Meldung, und du versuchst es nach dem Schließen erneut.
- Im Vault liegen Protokoll, Verlauf und Vorschläge unter `.bloommd/` und synchronisieren mit; im
  Cloud-Workspace liegen sie auf dem Server.
- Dateien, die iCloud nur in der Cloud vorhält, werden übersprungen und in der Übersicht gemeldet.
