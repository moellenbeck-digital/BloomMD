# Offline-Bearbeitung und Konfliktregel A (#261)

Zwei Web-App-Clients bearbeiten dieselbe Markdown-Datei getrennt offline und verbinden sich danach
wieder. Es geht kein Bearbeitungsstand verloren; ein echter Inhaltskonflikt wird sichtbar und lässt
sich auflösen.

## Fall (Ausgangslage)

Der Test legt beide Dateien selbst an (über die App-API, Namen mit Kennung je Lauf, z. B.
`offline-alpha-<kennung>.md`):

- Ausgangsdatei: Wurzel „Offline Alpha <kennung>“ mit den Knoten „Alpha“, „Beta“, „Gamma“.
- Vergleichsdatei „Offline Vergleich <kennung>“: bleibt während des Laufs unverändert (Inhalt und Version
  werden vorher und nachher über die App-API verglichen).

Beide Clients (Browser-Kontexte A und B) melden sich mit demselben Konto an, haben aber getrennten
Browser-Speicher (eigene Offline-Warteschlange).

Ablauf:

- A benennt offline „Alpha“ in „Alpha-A“ um und legt „Delta“ an. B benennt offline „Alpha“ in
  „Alpha-B“ um. Danach gehen beide online.

Ergebnis: Beide sehen „Delta“. Bei „Alpha“ ist ein Konflikt sichtbar; eine Fassung steht im Knoten,
die andere als Geschwisterknoten „Konflikt: …“ mit Gerät und Zeit.

## Konfliktregel A

- Führend ist der Server-Raum mit seiner Markdown-Datei. Der Client ist eine Replik.
- Konflikt: derselbe Knoten (Titel oder Inhalt) wurde seit dem gemeinsamen Stand auf beiden Seiten
  geändert. Erkannt wird das beim Reconnect.
- Im Knoten gewinnt der zuletzt beim Server angekommene Stand; der andere bleibt als
  „Konflikt: …“-Kopie erhalten.
- Nicht überlappende Änderungen werden ohne Hinweis gemischt.
- Metadaten (Status, Fälligkeit, Zuständige …) werden pro Feld gemischt: Hat nur eine Seite ein Feld
  geändert, gilt diese Änderung. Haben beide dasselbe Feld geändert, gilt der zuletzt beim Server
  angekommene Wert; dafür entsteht keine Kopie. Die Verbindungen eines Knotens zählen als ein Feld.
- Ein von jemand anderem gelöschter Knoten bleibt gelöscht. Was das Gerät daran geändert hat und
  nicht beim Raum ankam (Titel, Text, Angaben), bleibt als Kopie unter dem nächsten sichtbaren
  Vorfahren erhalten (Ticket 1418). Ohne Änderung des Geräts entsteht keine Kopie, außer der Raum hat
  den Text nur gekürzt und das Gerät hat das noch nicht als gemeinsamen Stand. Ein vom Gerät
  neu angelegter Knoten unter einem gelöschten Zweig bleibt sichtbar.
- Nach dem Merge ist die Karte ein Baum: jeder Knoten steht höchstens einmal, ohne Kreise
  (`yRepairTree`). Der CRDT-Merge nimmt jeden Knoteneintrag samt Kinderliste von nur einer Seite;
  die Einträge passen dann nicht immer zusammen. Ein neu angelegter Knoten, der so in keiner Liste
  steht, wird wieder eingetragen. Gelöschte Knoten werden nicht wieder eingetragen.
- Ein nicht gelöschter Knoten, dessen Elternknoten die andere Seite gelöscht hat (verschoben oder neu
  angelegt darunter), bleibt samt Unterbaum sichtbar (Ticket 1582). Er steht unter dem ersten noch
  sichtbaren Vorfahren, gesucht im zusammengeführten Stand, dann im Stand des Raums, dann in dem des
  Geräts, sonst unter der Wurzel. Wurde er auf dem Gerät verschoben, ist das meist nahe seinem alten
  Platz. Hat ein Geschwister eine tiefere Überschriftsebene, steht er dahinter, damit die
  gespeicherte Datei es nicht als sein Kind liest.
- Vor #1582 ging ein solcher Knoten über den Server nicht verloren: Die Baum-Prüfung des Raums
  (`yEnsureTree`) hängte ihn ans Ende unter die Wurzel. Er fehlte nur dort, wo ohne diese Prüfung
  zusammengeführt wird (ungesendete Änderungen im Web, `merge-unsent.ts`), bis der Server
  abgeglichen hatte. Damit die Prüfung den Zwischenstand nicht sieht, gibt der Merge dem Raum
  Übernahme und Reparatur als ein Update, auf einer Kopie gebaut. Nicht `applyUpdate` in eine eigene
  Transaktion schachteln: Yjs verwirft dann seine Listenpositionen nicht und löscht an falscher
  Stelle.
- Der Merge bricht nicht am Platz für eine Kopie oder einen Knoten ab. Markdown hat nur sechs
  Überschriftsebenen: Was tiefer läge, steht stattdessen weiter oben, hinter dem Zweig, zu dem es
  gehört (Konfliktkopien wie neu angelegte Knoten). Ist der Elternknoten eines Knotens im Konflikt
  nicht mehr da, steht der Knoten mit seiner Kopie unter dem nächsten sichtbaren Vorfahren, sonst
  unter der Wurzel.
- Bekannte Grenze: Verschieben, Umsortieren und Löschen einer Seite können weiterhin verloren gehen. Beispiel:
  Eine neue „Gruppe“ bleibt dann leer, der hineingeschobene Knoten steht noch am alten Platz.
  Wurde die Notiz getrennt doppelt aufgebaut (zwei Bäume) und liegt zugleich ein Knoten unter einem
  gelöschten, hängt der Raum ihn weiter ans Ende unter die Wurzel. Ohne gemeinsame Basis wird sonst nur wieder eingetragen, was der Raum zeigte; ein nur auf dem Gerät
  angelegter Knoten kann dann fehlen. Ist die Wurzel selbst eine Überschrift der Ebene 6, liest die
  gespeicherte Datei ihre Kopie als Knoten neben der Wurzel.
- Grenzen bei gelöschten Knoten: Eine Eingabe, die schon beim Raum angekommen ist (live oder
  unbeantwortet), erhält keine Kopie; nach einem Wiederherstellen im lokalen Ordner-Modus kann sie
  so verloren gehen. Ein offline gelöschter Knoten erscheint nach einem solchen Wiederherstellen
  wieder. Die Kopie einer reinen Löschung kann bei jeder erneuten Zustellung wieder entstehen, auch
  nach dem Verwerfen. War die reine Löschung schon angekommen, kann eine überflüssige Kopie
  entstehen. Hat das Gerät einen gelöschten Knoten nur verschoben oder umsortiert, entsteht keine
  Kopie; der neue Platz geht verloren.
- Auflösung: der Benutzer übernimmt eine Fassung oder löscht die Kopie. Was die Konfliktkopie erfasst, wird nicht still verworfen; die Grenzen davor gelten für die Fälle, die sie nicht erfasst. Gibt es den ursprünglichen Knoten nicht mehr, behält „Übernehmen“ die Kopie als normalen Knoten.

## Bausteine

| Teil | Ort |
| --- | --- |
| Regel A (Erkennung, Konfliktkopie) | `packages/core/src/offline-conflict.ts` |
| Server: Offline-Merge, Snapshot vor dem Mischen | `packages/sync/src/offline-merge.ts`, `snapshots.ts` |
| Client: lokale Warteschlange (IndexedDB), Reconnect | `packages/ui/src/sync/offline-queue.ts`, `SyncProvider.ts` |
| Konflikt-UI | `packages/ui/src/components/SyncStatus.tsx`, `useMindMapStore.ts` |

Der Reconnect läuft über den normalen Yjs-Sync (State-Vector-Abgleich) und ist idempotent:
erneute Zustellung erzeugt keine doppelten Knoten.

## Wann eine Eingabe als zugestellt gilt (#861)

Ob eine Eingabe beim Server ankam, weiß das Gerät erst mit der Antwort (`SyncStep2`). Reißt die Verbindung vorher ab, ist
offen, ob sie ankam. Das Gerät entscheidet danach nach der Lage, die es kennt:

- **Gerät benennt den Verlauf des Raums (`MSG_LINEAGE`) und führt ein vollständiges Änderungsprotokoll (#1099):**
  `base` rückt beim Abbruch nur bis zum letzten beantworteten Stand vor. Jede Antwort auf einen `SyncStep1` („Probe“, nach
  einer Eingabe höchstens eine offen) macht den damals gesendeten Stand zum gemeinsamen Stand. Beim nächsten Verbinden geht
  die unbeantwortete Eingabe mit (`base`, Stand, Protokoll) zum Server. Der Server bildet den Vergleichsstand aus `base` und
  dem Protokoll und erkennt so, ob die Eingabe ankam. Kam sie an und wurde offline zurückgenommen oder weitergetippt, gibt es
  keine Konfliktkopie. Kam sie nicht an und ein anderes Gerät änderte denselben Knoten, bleiben beide Texte (Konfliktkopie).
- **Sonst (keine Verlaufs-Angabe, Protokoll verworfen, Gerät ohne Warteschlange):** wie vor #861. `base` rückt beim Abbruch
  auf den ganzen Stand vor, es gibt keine Proben und kein erneutes Senden. Eine Eingabe, die der Server nicht bekam, geht
  nur mit dem normalen Yjs-Abgleich hin, ohne Konflikterkennung. Der Handshake-Schutz des Servers kann sie dabei
  zurücksetzen; dann meldet das Gerät das (siehe unten, #1592).
- **Der Raum hat inzwischen einen anderen Verlauf** (der Server lud ihn ohne Verlauf neu): Das Gerät wartet mit dem
  Abgleich auf die Antwort auf `MSG_LINEAGE` (eine Roundtrip-Zeit; bei einem Server ohne Antwort bis `capabilityWaitMs`).
  Nennt der Raum eine andere ID, rückt `base` auf den Stand des Verbindungsendes vor und das Gerät arbeitet wie im zweiten
  Punkt. Ein erneutes Senden gegen einen fremden Verlauf ließe gelöschte Knoten wieder auftauchen und fremde Umbenennungen
  verlieren. Das Gerät kennt den Stand des Verbindungsendes nur im Arbeitsspeicher (das Speicherformat ändert sich nicht);
  nach einem Neustart der App zwischen Abbruch und Verbinden gilt der Abgleich mit dem zurückliegenden `base` ohne diese Prüfung
  (der Raum mit anderem Verlauf bekommt dann die Eingabe noch einmal; festgehalten in `offline-queue.test.ts`, „where the last
  connection ended“). **Nach einem Neustart der App ist dieser Fall schlechter als `main`:** gelöschte Knoten können wieder
  auftauchen und fremde Umbenennungen verloren gehen.
  Der Stand im Speicherformat abzulegen hieße, das Format zu ändern; das ist hier nicht Teil der Änderung.
- **Passt der Abgleich (`base` und Stand) nicht in eine Nachricht** (1 MiB, ohne Differenz-Antwort des Servers), rückt `base`
  ebenfalls vor. Sonst endete jede Verbindung in der Schleife „Nachricht zu groß“.

**Meldung bei verlorener Eingabe (#1592).** Eine Verbindung kann offen aussehen und nichts mehr zustellen. Das Gerät merkt
sich die Knoten, in denen es seit der letzten Antwort etwas geändert und gesendet hat. Nennt es nach dem Wiederverbinden
keinen gemeinsamen Verlauf und zeigt ein solcher Knoten nach dem Handshake nicht mehr den Stand des Geräts (Titel, Inhalt,
Vorhandensein), meldet die App die Titel (`onEditsDropped`). Nichts wird erneut gesendet. Grenzen: Die Liste liegt nur im
Arbeitsspeicher (keine Meldung nach einem Neustart der App); Verschiebungen und Metadaten werden nicht geprüft; hat ein
anderes Gerät denselben Knoten geändert, erscheint die Meldung auch, wenn die Eingabe angekommen war; das Obsidian-Plugin
zeigt sie nicht.

Speicherformat und Protokoll sind unverändert.

Was das löst und was nicht (Stufen und Belege nach `trh-ebe`):

- Gelöst (Stufe T, Beleg E: `tests/integration/unconfirmed-edits-log.integration.test.ts`, Fälle 1 bis 5): Ankommen und
  Antwort verloren, offline zurückgenommen oder weitergetippt: keine Konfliktkopie. Sehr große Notiz: keine
  Wiederverbindungs-Schleife. Raum ohne Verlauf neu geladen: fremde Umbenennung bleibt, gelöschter Knoten bleibt gelöscht.
  Eingabe kam nie an und ein anderes Gerät änderte denselben Knoten: beide Texte bleiben (`main` verliert einen still).
- Nicht gelöst: Geräte ohne Verlaufs-Angabe (Datei-Modus, Obsidian-Plugin) bleiben bei `main`. Die dort in der Gegenprobe
  der ersten Fassung gemessenen Gewinne (`first-sync-edits`, `unconfirmed-edits`) entfallen, weil ohne Verlauf und Protokoll
  nicht zu erkennen ist, ob eine Eingabe ankam. Das ist mit dem jetzigen Speicherformat und Protokoll nicht zu beheben.
- Kam nur ein Teil an, kann ein späterer Wert eines anderen Geräts in einer Konfliktkopie landen.
- Tippen während des ersten Abgleichs kann noch Zeichen verlieren, und bei anderen Knoten-IDs gehen noch Eingaben
  verloren. Beides ist in #861 offen. Diese 56 Fälle (Dateien `first-sync-edits…` und `unconfirmed-edits…`) sind auf main
  genauso rot und stehen in `tests/integration/open-861-cases.ts`: Sie laufen nur mit `BLOOMMD_861_OPEN=1` und gehören nicht
  zur regulären Suite.

## Andere Knoten-IDs auf dem Gerät (#861)

Im Datei-Modus stehen keine Knoten-IDs in der Datei (#560). Ein Gerät, das die Notiz lädt, leitet sie aus den
Überschriften ab. Der offene Raum behält die IDs seiner Sitzung. Nach einer Umbenennung im Raum sind die IDs deshalb
verschieden, obwohl beide dieselbe Notiz zeigen.

Zeigt der Raum noch genau die Notiz, von der das Gerät ausging (Knoten, Vorspann, Frontmatter außer `updated`),
überträgt der Server nur die Änderungen des Geräts auf die IDs des Raums. Das Y.Doc des Geräts wird nicht eingemischt.

Sonst bleibt es bei der Ablehnung mit 4014 („Datei extern verändert“). Ein Gerät ohne Offline-Warteschlange verbindet
sich dann ohne Startbasis neu und übernimmt den Raum. Eingaben vor dem ersten Abgleich gehen in diesem Fall verloren;
die Konsole meldet `first-sync-edit-dropped`.

## Gemeinsame Historie: bekannte Grenzen (#861, #1096)

Nennt ein Gerät die Historie des Raums (`MSG_LINEAGE`), gelten andere Knoten-IDs als Löschen und Anlegen durch ein anderes
Gerät, und der Handshake-Wächter greift für seine Verbindung nicht. Die Tests dazu stehen in `packages/sync/src/shared-history.test.ts`.
Folgende Fälle sind dort mit ihrem heutigen Ergebnis festgehalten („known limit“). Sie brauchen weitere Änderungen
am Protokoll zwischen Gerät und Server (Ticket 1099). Ausgenommen ist die Zeile zu #1139: Für sie ist offen, was zu ändern ist.

| Fall | Heute | Gewünscht |
|---|---|---|
| Reine Textlöschung offline, der Raum hat den Eintrag voll neu geschrieben, und ein anderes Gerät hat denselben Text inzwischen geändert | Der Raum behält den fremden Text, keine Kopie | Konfliktkopie |
| Reine Textlöschung, die live ankam; ein anderes Gerät setzt den Text danach auf genau den Ausgangstext zurück (auch Wiederherstellen aus der Versionshistorie) | Die Löschung wird beim Wiederverbinden erneut geschrieben | Die Rücknahme des anderen Geräts gilt |
| Reine Textlöschung offline in einem Knoten, dessen Titel der Raum inzwischen per Wiederherstellung geändert hat, auch neben einer schon angekommenen Eingabe in einem anderen Knoten. Das gilt nur, wenn das Gerät sonst weder eine neue Eingabe mitbringt, die dem Raum fehlt, noch eine reine Textlöschung in einem Knoten, dessen Titel und Text der Raum nicht geändert hat (#1139) | Die Löschung kommt nicht an, der Raum behält den Text, keine Kopie | Offen (#1139): Die Löschung geht nicht still verloren |
| Notiz ab etwa 420 KB Markdown | Gelöst (#1099, Teil 3): Der Reconcile geht als Differenz (`MSG_RECONCILE_DIFF`) und passt bei 1.000 Knoten bis mindestens 700 KB Markdown (getestet) in eine Nachricht; die rechnerische Grenze steht unten. Ohne Fähigkeit des Servers (älterer Server) bleibt es bei 1009 (die App zeigt „Notiz zu groß“, #1077) | Der Reconcile passt in eine Nachricht |

Gelöst (#1099, Teil 1a Server, Teil 1b Client): Sendet das Gerät ein Änderungsprotokoll mit, gelten drei Fälle ohne Konfliktkopie:
Eine Eingabe kam an, die Antwort ging verloren, und das Gerät nimmt sie offline zurück (die Rücknahme gilt) oder tippt weiter
(neuer Wert); und das Gerät sah den Wert eines anderen Geräts und tippt darauf, dann bricht die Leitung. Der Client sendet das
Protokoll seit Teil 1b (nur mit Verlaufs-Angabe, siehe „Änderungsprotokoll des Geräts“). Das greift, wenn der Vergleichsstand
des Geräts bis dahin nicht vorgerückt ist, etwa bei einer Eingabe im Handshake oder einem Abbruch vor der Antwort auf den
Abgleich. Rückt er beim Abbruch vor (siehe unten, offene Grenze), hilft das Protokoll nicht.

Gelöst (#1099, Teil 2): Zwei Geräte setzen dasselbe Feld, der Wert des anderen Geräts kommt beim Gerät an und gewinnt in Yjs (die
eigene Client-ID ist kleiner), die eigene Eingabe kommt im Raum nicht an. Der eigene Wert ist dann im Y.Doc des Geräts nur noch
als gelöschter Eintrag vorhanden, steht aber im Protokoll. Der Server bildet daraus den Verlaufsstand (siehe „Verlaufsstand
aus dem Protokoll“). Beide Werte bleiben: der eigene im Knoten, der fremde als Konfliktkopie, so wie bei der größeren Client-ID.
Für den Fall „verlorener Eigenwert“ hängt das Ergebnis damit nicht mehr von der zufälligen Client-ID ab. Offene Grenzen dazu stehen im selben Abschnitt.

Gelöst (#1096): Eine reine Textlöschung, die offline gemacht wurde, kommt an, wenn der Raum den Eintrag seitdem voll neu
geschrieben hat (Wiederherstellen aus der Versionshistorie, Reparatur durch den Wächter) und niemand Titel oder Text des Knotens sonst geändert hat.
Die Löschung trifft dann nur den ersetzten Text und ändert den Yjs-Zustand des Raums nicht; der Merge schreibt den Text des Geräts
deshalb selbst. Das gilt nur für reine Löschungen (das Gerät hat seit der Basis keinen neuen Yjs-Eintrag geschrieben). Getippter Text
und neue Titel, die der Raum schon hat und die ein anderes Gerät zurückgenommen hat, werden nicht erneut geschrieben.
Erneute Zustellung ohne neue Eingabe dazwischen ändert nichts, außer bei der Tabellenzeile „Reine Textlöschung, die live ankam …“.

Ausnahme (#1139): Hat die Wiederherstellung den Titel geändert, kommt die Löschung nur an, wenn das Gerät eines davon mitbringt:
eine neue Eingabe, die dem Raum fehlt (in beliebigem Knoten, auch im selben, etwa Status oder Fälligkeit), oder eine reine Textlöschung
in einem anderen Knoten, dessen Titel und Text der Raum nicht geändert hat. Dann wird der wiederhergestellte Stand des Knotens zur Konfliktkopie. Sonst kommt die Löschung nicht an (Tabellenzeile
oben, #1139). Eine reine Löschung in einem weiteren Knoten, dessen Titel ebenfalls wiederhergestellt wurde, hilft nicht: Beide
Löschungen gehen verloren, ohne Konfliktkopie.

## Große Notizen: Reconcile als Differenz (#1099)

Der Abgleich trägt `base` und `local` je als vollen Zustand. Ab etwa 420 KB Markdown ist der Frame größer als 1 MiB
(`SYNC_MAX_MESSAGE_BYTES`), und der Server schließt mit 1009. Die Grenze bleibt bei 1 MiB. Stattdessen schickt das Gerät
`base` voll und `local` als Differenz.

| Nachricht | Inhalt |
|---|---|
| `MSG_RECONCILE_DIFF` (Typ 5) | Gerät, `base` (voll), Differenz (`Y.diffUpdate(local, Zustand von base)`), State-Vector von `local`, danach optional das Anhängsel mit dem Protokoll wie bei `MSG_RECONCILE` |
| `MSG_LINEAGE`, Antwort des Servers | Verlaufs-Id (`varString`), danach optional die Fähigkeiten (`varUint`). Bit 1 (`CAPABILITY_RECONCILE_DIFF`): Der Server liest `MSG_RECONCILE_DIFF` |

Ablauf auf dem Gerät:

| Fall | Verhalten |
|---|---|
| Ganzer Frame höchstens 1 MiB (`RECONCILE_FRAME_BUDGET_BYTES`) | Der ganze Frame geht sofort, ohne Roundtrip |
| Größer, Fähigkeit schon bekannt | Differenz geht sofort |
| Größer, Fähigkeit noch nicht bekannt | Das Gerät hält den Reconcile. Hat es noch keine Verlaufs-Angabe gesendet, fragt es mit einer leeren Angabe. Alle weiteren ausgehenden Frames warten dahinter, damit der Server den Reconcile vor der Antwort des Handshakes sieht |
| Antwort ohne Bit (älterer Server) oder keine Antwort nach `capabilityWaitMs` (5 s) | Der ganze Frame geht, danach die wartenden Frames in Reihenfolge. Ergebnis wie bisher (1009 bei zu großem Frame) |
| `local` enthält `base` nicht | Der ganze Frame geht |

Die Fähigkeit gilt je Verbindung und wird nach dem Wiederverbinden neu erfragt. Ein Roundtrip entsteht nur bei großen Notizen,
und nur, wenn die Antwort noch nicht da ist.

Der Server baut `local` aus `base` und der Differenz in einem temporären Y.Doc und prüft es wie jeden Client-Zustand:

| Prüfung | Bei Verstoß |
|---|---|
| `base` ist nicht leer | Ausweichpfad |
| Nach `base` und nach der Differenz bleiben keine offenen Strukturen und keine offenen Löschbereiche | Ausweichpfad |
| State-Vector des Ergebnisses gleich dem genannten | Ausweichpfad |

Eine Obergrenze für die Größe des Ergebnisses gibt es nicht: Yjs teilt beim Einarbeiten Strukturen (Größenordnung 10 bis 20
Byte je Änderung, netto gemessen etwa 13 Byte) und behält Löschbereiche, das Ergebnis kann also um mehr als jede feste
Zugabe über `base` + Differenz liegen (Test: 150 verstreute Änderungen und ein gelöschter Knoten bei etwa 430 KB Markdown).
Die Nachrichtengrenze (1 MiB) begrenzt die Eingabegröße; die Rechenzeit hängt von der Struktur der Differenz ab und
entspricht der eines normalen Sync-Updates gleicher Größe. Der Raum wird dafür nicht gelesen.

Im Ausweichpfad gilt das Gerät als abgeglichen; danach läuft der gewöhnliche Yjs-Merge. Der Ausweichpfad ist der
gewöhnliche Yjs-Merge, nicht Regel A. Eine Konfliktkopie entsteht nicht; ändern beide Seiten dasselbe Feld, gilt eine
Seite. Änderungen an verschiedenen Feldern und Text-Änderungen (Einfügen und Löschen) an verschiedenen Stellen
bleiben beide erhalten. Erneute Zustellung ändert nichts.
Ein Client mit nur lesendem Zugriff darf die Nachricht nicht senden; sie wird ignoriert.

Warum `base` voll bleibt: Die Räume laufen mit `gc` an, gelöschter Inhalt geht dort verloren. Der Server kann `base` deshalb
nicht aus dem Raum bilden, und ein Speicher je Gerät ist nicht vorgesehen. Daraus folgt die Grenze: `base` allein muss in
eine Nachricht passen (je Knoten rund 145 Byte Aufbau, dazu ein Byte je Zeichen; getestet sind mindestens 700 KB Markdown
bei 1.000 Knoten; rechnerisch bleiben von 1 MiB nach 1.000 Knoten × ca. 145 Byte rund 900 KB für `base`, das ist nicht
belegt).

Bekannte Grenze: Kommt die Antwort des Servers auf `MSG_LINEAGE` erst nach `capabilityWaitMs` (5 s), geht der ganze Frame.
Ist er größer als 1 MiB, schließt der Server mit 1009 (die App zeigt „Notiz zu groß“, #1077). Das betrifft große Notizen
bei sehr langsamer Verbindung.

Ältere Beteiligte: Ein älterer Server kennt die Fähigkeit nicht und bekommt den neuen Typ nie. Ein älteres Gerät liest die
Antwort auf `MSG_LINEAGE` gar nicht; das angehängte Feld stört nicht.

## Änderungsprotokoll des Geräts (#1099)

Das Gerät kann an den Abgleich (`MSG_RECONCILE`) ein Protokoll anhängen: die Updates seines Y.Doc seit `base`, eigene und
empfangene, in der Reihenfolge, in der das Dokument sie übernommen hat.

| Feld im Frame | Inhalt |
|---|---|
| Gerät, `base`, `local` | wie bisher |
| Anhängsel (optional, nur lesen wenn noch Bytes folgen) | Anzahl (`varUint`), danach je Eintrag ein `varUint8Array` |

Der Server bildet den Vergleichsstand aus `base` und dem längsten Anfang des Protokolls, den der Raum schon hat. Danach
läuft Regel A gegen diesen Stand statt gegen `base`. „Der Raum hat einen Eintrag“ heißt: Er enthält Strukturen, alle liegen
im State-Vector des Raums, und alle seine Löschbereiche sind dort gelöscht. Der Anfang endet vor dem ersten Eintrag, den der
Raum nicht hat. Ein Eintrag ohne Strukturen (reine Textlöschung) zählt nie: Der Raum löscht denselben Text auch selbst, wenn er
den Eintrag neu schreibt, also sagt „gelöscht“ nichts darüber, ob die Löschung ankam.

| Fall | Verhalten |
|---|---|
| Kein Anhängsel (alter Client) | wie bisher, nur `base` |
| Verlaufs-Angabe fehlt oder ist falsch | Anhängsel wird nicht gelesen |
| Anhängsel unlesbar, Eintrag kein Update, Summe der Einträge über 256 KiB, mehr als 10.000 Einträge, Rechenaufwand über der Grenze | gilt als kein Protokoll; der Abgleich läuft gegen `base`; Betriebsereignis `offline.log` (`dropped`) |
| Eintrag, den der Raum nicht hat | Der Anfang endet davor |

Es gibt zwei Obergrenzen für das Protokoll: die Summe der Bytes (256 KiB) und die Anzahl der Einträge
(`MAX_RECONCILE_LOG_ENTRIES`, 10.000). Ein Texteintrag braucht etwa 15 bis 30 Byte, die Bytegrenze erlaubt also 9.000 bis
17.000 Einträge. 10.000 reichen für eine lange Sitzung mit Einzeltasten-Einträgen. Das Gerät sendet bei Überschreitung
einer der beiden Grenzen gar kein Protokoll und verwirft nie einzelne Einträge. Ein alter Server liest nur bis `local`
und ignoriert das Anhängsel.

Der Rechenaufwand je Eintrag richtet sich nach dem Eintrag selbst. Der Server prüft jede Struktur gegen den State-Vector des
Raums und jeden Löschbereich des Eintrags per Suche in den gelöschten Bereichen des Raums. Beides wird je Aufruf einmal
aufgebaut. Das Löschset des Raums wird nie je Eintrag neu zusammengeführt. Zusätzlich gilt ein Rechenbudget je Protokoll
(`MAX_RECONCILE_LOG_WORK`, 100.000 Einheiten: eine je Eintrag, je Struktur und je Löschbereich). Reicht es nicht, bricht die
Prüfung ab, der Abgleich läuft gegen `base` und der Server meldet `offline.log` (`dropped`). Der Abgleich selbst geht nie
verloren.

Jede reine Löschung (ein Eintrag ohne Strukturen) beendet den genutzten Anfang des Protokolls. Sie zählt nie als „der Raum
hat den Eintrag“, auch alle Einträge danach bleiben ungenutzt. Der Vergleichsstand bleibt dann beim Stand vor der Löschung.

### Verlaufsstand aus dem Protokoll (Teil 2)

Neben dem Vergleichsstand bildet der Server einen Verlaufsstand: den Vergleichsstand plus alle Einträge des Protokolls, die der
Raum nicht hat, ohne die Einträge, die das Gerät empfangen hat. Er zeigt einen eigenen Wert, den das Y.Doc des Geräts an einen
empfangenen Wert verloren hat. Der Server liest ihn nur zusätzlich: Gerätestand (`local`) und Merge bleiben, was sie waren.

| Schritt | Regel |
|---|---|
| Einträge einteilen | Ein Eintrag mit Strukturen gilt als „vom Raum empfangen“, wenn alle Strukturen im State-Vector des Raums liegen. Löschbereiche zählen nur für Strukturen, die der Raum hat. Das Y.Doc des Geräts löscht beim Empfang eines gewinnenden Fremdwerts den eigenen Eintrag und schreibt diese Löschung in dasselbe Update. Der Raum hat diesen Eintrag nie. Alle anderen Einträge mit Strukturen gelten als „der Raum hat sie nicht“ und werden angewandt. Eine reine Löschung (Eintrag ohne Strukturen) zählt nie als „fehlt im Raum“, sie ist keine eigene Eingabe. Fehlen dem Raum ihre Löschungen, kommt sie nach den Einträgen mit Strukturen dazu; hat der Raum sie, kommt sie nur zusammen mit einem Eintrag dazu, der eine Lücke schließt, oder mit einem Eintrag, den der Raum nicht hat (jeweils zusammen mit den reinen Löschungen davor und den Einträgen, die der Raum hat und die ab der ersten solchen Löschung folgen). So zeigt der Verlaufsstand nie einen Text, den es auf dem Gerät nie gab (getippt nach einem Backspace, dessen Antwort ankam). Gibt es keinen Eintrag mit Strukturen, den der Raum nicht hat, gibt es keinen Verlaufsstand |
| Abhängigkeit | Baut ein angewandter Eintrag auf einem empfangenen auf, kommen genau die empfangenen Einträge dazu, die die Lücke schließen. Ein Client schreibt seine Einträge in lückenloser Folge: Wer einen späteren Eintrag braucht, braucht auch die früheren desselben Clients |
| Schließt sich die Lücke nicht | Es gibt keinen Verlaufsstand; das Ergebnis ist das von vorher. Nennt die Lücke eine Struktur, die kein Eintrag enthält, bricht der Server sofort ab |
| Stimmigkeit | Der Verlaufsstand darf nur Strukturen und Löschungen enthalten, die auch `local` enthält. Sonst passt das Protokoll nicht zum Gerät: kein Verlaufsstand, das Ergebnis ist das von vorher |
| Vergleich je Feld | Titel und Inhalt werden einzeln verglichen. Ein Feld gilt als verloren, wenn der Verlaufsstand einen Wert hat, der vom Vergleichsstand, vom Gerätestand und vom Raum abweicht. Der Knoten bekommt dann den eigenen Wert, der Raum-Wert wird Konfliktkopie (Regel A) |
| Einträge, die der Raum hat | Sie fehlen im Verlaufsstand. Eine Eingabe, die angekommen ist, erzeugt so keine Kopie, und eine Rücknahme durch ein anderes Gerät bleibt gültig |
| Erneute Zustellung | Der Merge hat die Strukturen des Geräts in den Raum geschrieben. Beim zweiten Mal hat der Raum alle Einträge: Der Vergleichsstand schließt sie ein, es gibt keinen Verlaufsstand und keine zweite Kopie |
| Alte Geräte, Geräte ohne Verlaufs-Angabe, Protokoll unlesbar, zu groß oder über dem Rechenbudget | Wie vorher. Läuft nur der Teil des Verlaufsstands in das Rechenbudget oder in einen Fehler, bleibt der Vergleichsstand aus dem Protokoll bestehen, und der Server meldet `offline.log` (`dropped`) |

Die Obergrenzen (10.000 Einträge, 256 KiB, `MAX_RECONCILE_LOG_WORK`) gelten für beide Teile zusammen. Auch das Schließen von Lücken ist im Rechenbudget (jeder angewandte Eintrag kostet mehr als der vorige, weil Yjs seinen offenen Zustand jedes Mal neu zusammenführt). Wire-Format, Speicher
und `SYNC_MAX_MESSAGE_BYTES` bleiben unverändert; es gibt keine Migration.

Offene Grenzen:

| Fall | Ergebnis |
|---|---|
| Das Gerät tippt auf einem späteren Wert desselben fremden Clients (anderer Knoten), nachdem es den verlorenen Wert verloren hat | Der spätere Eintrag braucht auch den früheren desselben Clients, der den eigenen Wert überdeckt. Der Verlaufsstand zeigt dann den fremden Wert. Das Ergebnis ist das von vorher: nur der fremde Wert, keine Kopie des eigenen. Der Test „known limit“ in `shared-history.test.ts` hält es fest |
| Das Gerät tippt auf dem fremden Wert desselben Knotens, nachdem es den eigenen verloren hat | Der neue Wert gilt; der überdeckte erste eigene Wert wird nicht gerettet (nur der letzte Wert je Feld) |
| Mehr als 440 angewandte Lückeneinträge in einem Protokoll | Grenze des Rechenbudgets (`MAX_RECONCILE_LOG_WORK`, 100.000 Einheiten): Die Anwendung der Lückeneinträge kostet 1 + 2 + … + n Einheiten, dazu kommen die Einheiten für das Lesen und Einordnen der Einträge. Gemessen (Zählung in Einheiten, nicht in Zeit; die 440 gelten für Einträge mit je einer Struktur, Einträge mit mehr Strukturen oder Löschbereichen kosten mehr Einheiten und stoßen früher an die Grenze): Eine Kette von 440 Einträgen schließt noch, bei 441 liefert `statesFromLog` kein `ownEdits` (Fehler „needs more work than allowed“). Dann gibt es keinen Verlaufsstand; das Ergebnis ist das von vorher. Der Test `the work budget closes a gap of 440 entries and not 441` hält beide Werte fest; `closing a long gap counts against the budget` prüft das Abbrechen bei einem kleinen Budget |
| Mehr als neun überlappende Einträge eines Clients um dieselbe Stelle | Die Suche nach dem Eintrag, der eine fehlende Struktur enthält, prüft den zuletzt beginnenden Eintrag des Clients und geht danach höchstens neun Einträge zurück. Liegen zwischen dem gesuchten und dem Suchpunkt mehr als neun andere Einträge desselben Clients, die die Stelle nicht enthalten, findet sie ihn nicht: Es gibt keinen Verlaufsstand; das Ergebnis ist das von vorher (eine Kopie zu viel oder ein verlorener Eigenwert, kein Verlust im Raum). Gemessen: Bei neun solchen Einträgen findet die Suche den Eintrag (`the search for the entry that closes a gap passes nine overlapping entries of one client`), bei zehn nicht, der gemeinsame Stand bleibt die Basis (`ten overlapping entries of one client end the search: no own edits, the agreed state stays`) |
| Reine Löschung, dann Tippen im selben Feld, das Tippen kam nicht an; zwischen beiden liegen Einträge anderer Felder, die der Raum hat | Die Löschung und die Einträge dazwischen, die der Raum hat, kommen in den Verlaufsstand. Getestet für den Anfang des Protokolls, für eine eigene Löschung nach einem früheren Eintrag und für eine fremde Löschung (zwei Client-IDs). Andere Verschachtelungen sind nicht einzeln getestet |
| Gleichzeitige Textänderung an verschiedenen Stellen desselben Knotens, das Gerät hat die fremde Änderung empfangen | Der Knoten zeigt beide Änderungen (Yjs behält beide); der eigene Wert gilt nur als verloren, wenn der Gerätestand seine Einträge nicht mehr hält. Es bleibt die Kopie des Raumtexts, die der einfache Vergleich schon immer erzeugt (eine Kopie zu viel, kein Verlust) |
| Der Abgleich beginnt erst, nachdem der Vergleichsstand des Geräts beim Abbruch vorgerückt ist (siehe unten) | Das Protokoll ist dann leer; der verlorene Wert ist nicht mehr zu finden |

### Client-Seite (Teil 1b)

| Thema | Regel |
|---|---|
| Was das Gerät führt | Jedes Update seines Y.Doc seit `base` (Event `update`), eigene und empfangene, in der Reihenfolge der Übernahme |
| Wann es leer beginnt | Sobald `base` vorrückt (Antwort des Servers auf den Handshake mit Speichern, Ende einer bestätigten Verbindung) und bei `base = null` (4014-Rückfall) |
| Wann es mitgesendet wird | Nur wenn das Gerät den Verlauf des Raums benennt (`lineageId`, der Claim geht in derselben Verbindung vorab raus), beim Abgleich nach dem Verbinden und bei Eingaben während des Handshakes |
| Handshake-Abgleich | Das Protokoll beginnt beim Stand, den dieser Frame als `base` trägt; ein späterer Frame sendet nur, was seit dem früheren dazukam |
| Deckel | Summe der Bytes höchstens 256 KiB (`MAX_RECONCILE_LOG_BYTES`) und höchstens 10.000 Einträge (`MAX_RECONCILE_LOG_ENTRIES`); beide gespiegelt in `packages/ui/src/sync/types.ts`. Darüber verwirft das Gerät das ganze Protokoll und merkt „verworfen“; es baut es erst wieder auf, wenn `base` vorrückt. Es sendet dann kein Anhängsel. Der Server verwirft ein Protokoll mit mehr Einträgen als Ganzes; das Gerät sendet es gar nicht erst |
| Rahmen | Das Anhängsel macht keinen Frame größer als 1 MiB (Standard von `SYNC_MAX_MESSAGE_BYTES`): Würde es das tun, entfällt es, und der Frame ist der alte. Gezählt wird der ganze Frame mit Kopf, Gerätename und Längenpräfixen, auch die der Einträge. Ein Frame, der schon ohne Anhängsel über 1 MiB liegt (#1077), bleibt, wie er war. Das Budget steht fest im Gerät (`RECONCILE_FRAME_BUDGET_BYTES`); ein kleineres Server-Limit braucht ein kleineres Budget |
| Speicher | Im selben Datensatz wie `state`, `base` und `lineageId`: Feld `log` (Liste von Updates) oder `logGone`. Beides ist optional. Die Obergrenze für Einträge begrenzt auch die Größe des Datensatzes; ein gespeichertes Protokoll darüber lädt als verworfen |
| Alter Datensatz ohne Feld | Lädt wie bisher. Hat er offene Eingaben, gilt das Protokoll als verworfen (was seit `base` geschah, ist unbekannt), bis `base` vorrückt |
| Beschädigtes Feld | Gilt als verworfen, kein Fehler |
| Ohne `lineageId` | Das Gerät führt und speichert kein Protokoll; Verhalten und Datensatz wie vor Teil 1b |

Das Gerät markiert eigene Einträge nicht als „gesendet“: Der Server prüft selbst, was der Raum hat. Teil 1b ändert weder Wire-Format
noch `SYNC_MAX_MESSAGE_BYTES`. Offene Grenze: Das Gerät nimmt beim Abbruch weiter den ganzen lokalen Stand als abgeglichen (`base`
rückt vor), auch eine live gesendete Eingabe ohne Antwort; erst ein späterer Teil ändert das (#861, Punkt 3).

## Aufwand je Meldung (#1125)

Eine Meldung mit Geräte-Angaben ist `MSG_RECONCILE` oder `MSG_RECONCILE_DIFF`. Der Test
`packages/sync/src/reconcile-message-cost.test.ts` misst, wie lange der Server an einer solchen Meldung arbeitet, und hält
für die Fälle zu Größe und Änderungsprotokoll eine grobe Obergrenze fest. Bei Meldungen mit Konflikten prüft er die Kopien. Die Obergrenzen liegen weit über den Messwerten, damit ein langsamerer CI-Rechner den
Test nicht rot macht. Sie fangen eine Änderung, die einen Fall um ein Mehrfaches verschlechtert. Gemessen wurde nur; am
Produktcode ändert dieser Stand nichts.

Messwerte vom 22.12.2026, ein Mac mit Apple-Chip, bun 1.4.5, Raum im Arbeitsspeicher, ohne Netz. Die Zahlen sind
Größenordnungen aus wenigen Läufen, keine Zusagen für Prod. Ausgabe der Werte: `COST_REPORT=1 bun test packages/sync/src/reconcile-message-cost.test.ts`.

| Fall (eine Meldung) | Frame | Gemessen | Obergrenze im Test |
|---|---|---|---|
| Ganzer Frame nahe am Limit (999 Knoten, kein Konflikt) | 904 KB | rund 40–60 ms | 2 s |
| Differenz-Frame, Notiz von etwa 700 KB (999 Knoten, kein Konflikt) | 882 KB | rund 40–60 ms | 2 s |
| Frame über 1 MiB | über 1 MiB | wird mit 1009 abgewiesen, bevor der Server ihn liest | 2 s |
| Änderungsprotokoll mit 10.000 Einträgen (Obergrenze) | 147 KB | rund 40–100 ms | 2 s |
| Änderungsprotokoll mit 10.001 Einträgen | 147 KB | wird verworfen (`offline.log`, `dropped`), rund 1 ms; der Abgleich läuft wie vorher | 2 s |

Lesart:

- **Größe und Protokoll:** In den gemessenen Fällen (neue Einträge ohne Konflikt) hängt die Arbeit an der Größe der Meldung. Das Nachrichtenlimit (1 MiB) und die
  Grenzen des Protokolls (10.000 Einträge, 256 KiB, Rechenbudget) begrenzen sie. Die Rechenzeit liegt im Bereich
  von Millisekunden bis wenigen Zehntel Sekunden. Das stützt die Aussage weiter oben: Die Zeit entspricht der eines
  normalen Sync-Updates gleicher Größe.
- **Konflikte:** Der Test prüft, dass bei vielen Konflikten in einer Meldung jeder Konflikt seine Kopie bekommt (der Test
  prüft die Zahl). Nichts geht verloren. Zeiten für Meldungen mit Konflikten sind hier nicht festgehalten.
- **Nicht gemessen:** Das Schließen von Lücken im Änderungsprotokoll (teurer Pfad, Rechenbudget 100.000 Einheiten),
  Verteilung der Änderungen an andere verbundene Clients, Zeit im Prod-Betrieb (Datenbank, mehrere Räume gleichzeitig), Last durch viele Meldungen kurz
  hintereinander, Speicherbedarf.

## Alte Clients ohne Verlaufs-Angabe (#861, #1097)

Ein Client, der die Verlaufs-Angabe nicht sendet (`MSG_LINEAGE`), bleibt auf dem alten Weg. Der Server schließt nichts
aus dem Zustand des Clients. Das gilt für jede Verbindung einzeln; eine Angabe eines anderen Clients im selben Raum
hilft ihm nicht.

| Verhalten | Alter Client (ohne Angabe) | Neuer Client (richtige Angabe) |
|---|---|---|
| Abgleich mit anderen Knoten-IDs | 4014, sonst nur nach der Regel „Raum zeigt noch die Ausgangsnotiz“ | wird als Löschung und Neuanlage zusammengeführt |
| Antwort auf den Handshake (SyncStep2) ohne Offline-Abgleich | Die Knoten, die sie ändert, werden zurückgesetzt (Handshake-Schutz, #261) | wird übernommen |
| Antwort des Servers mit der Raum-ID | keine, der Client fragt nicht | ja |
| Eine falsche oder unlesbare Angabe | zählt als keine Angabe | – |

Gemischte Räume (alt und neu) halten beide Regeln: Der Schutz setzt nur die Knoten zurück, die die Antwort des alten
Clients ändert; Eingaben des neuen Clients bleiben. Ein Betrachter ändert den Raum in keinem der beiden Fälle: Der Betrachter-Filter greift vor dem Handshake-Schutz, die Angabe spielt für ihn keine Rolle.

Warum kein Schluss aus dem Zustand: Ob ein Client dieselbe Historie hat, lässt sich aus seinem Yjs-Zustand nicht sicher
ablesen. Ein Gerät mit eigener Historie und gleichen IDs gewänne sonst jeden Eintrag. Der Handshake-Schutz wäre
wirkungslos.

Messen, wann der Handshake-Schutz entfallen kann (Zähler unter `/metrics`, nur mit Bearer-Schlüssel, ohne Inhalte und ohne Raumschlüssel):

| Zähler | Bedeutung |
|---|---|
| `sync_handshake_guarded_total` | Handshake-Antworten von Verbindungen ohne Offline-Abgleich und ohne Verlaufs-Angabe |
| `sync_handshake_repaired_total` | davon Antworten, die einen Knoten geändert hatten und zurückgesetzt wurden |

Sinkt `sync_handshake_repaired_total` auf null und bleibt dort, trägt der Handshake-Schutz keinen Fall mehr. Die
Ablehnung mit 4014 und die Regel „Raum zeigt noch die Ausgangsnotiz“ haben keinen Zähler; ein alter Client mit erfolgreichem
Offline-Abgleich erscheint in keinem der beiden Zähler. Die Entscheidung, den alten Weg zu entfernen oder alten Clients eine
Frist zu setzen, ist eine Produktentscheidung und steht noch aus.

## Neustart des Sync-Servers (#493)

Ein Gerät, das offline war, bringt einen Stand mit, der auf der Yjs-Historie des Raums aufbaut. Regel A greift nur,
wenn der Raum beim Wiederverbinden dieselbe Historie fortführt. Die Knoten-IDs stehen nicht im Markdown: Ein Raum, der
nach einem Neustart nur aus der Datei gebaut wird, leitet sie neu aus dem Text ab und beginnt eine neue Historie. Hatte
vor dem Neustart schon ein anderes Gerät seinen Merge gespeichert, passt der mitgebrachte Stand nicht mehr; der Server
lehnte ihn mit 4014 ab („Datei extern verändert“), es entstand keine Konfliktkopie und kein Historien-Eintrag.

Deshalb schreibt der Server **im Datei-Modus** (kein `SYNC_DATABASE_URL`/`DATABASE_URL`) nach jedem erfolgreichen
Speichern eines Raums dessen Yjs-Historie und die Autoren der Knoten (Gerät der Konfliktkopie) in eine Datei:
`<BLOOMMD_DIR>/.bloommd/sync-lineage/<sha256 des Raum-Schlüssels>.json` (`packages/sync/src/lineage.ts`). Verzeichnis
`0700`, Datei `0600`: Sie enthält das ganze Dokument. Geschrieben wird neben dem Speichern, je Raum nacheinander, über
eine temporäre Datei und `rename`; ein Fehler beim Schreiben bricht das Speichern nicht ab (Telemetrie-Event
`lineage.save`). Beim Öffnen eines Raums nach einem Neustart nimmt der Server diese Historie nur, wenn die gespeicherte
Datei noch genau dem Inhalt entspricht, zu dem sie gehört (Fingerabdruck ohne Knoten-IDs). Wurde die Datei in der
Zwischenzeit von außen geändert, beginnt eine neue Historie und ein veralteter Offline-Stand wird wie bisher mit 4014
abgelehnt. Ist die Historie beschädigt oder zeigt sie ein anderes Dokument, öffnet der Raum aus dem Markdown wie ohne
Historie (Telemetrie-Event `lineage.load`, ohne Inhalte). `shutdown` wartet auf laufende Schreibvorgänge höchstens bis zum Ende der
Shutdown-Zeit (`SYNC_SHUTDOWN_TIMEOUT_MS`), sonst Telemetrie-Event `shutdown.lineage`. Dieselbe Zeit gilt, wenn ein Raum geöffnet oder ein Dokument umbenannt oder gelöscht wird, während ein
Schreibvorgang der Historie hängt: Der Server wartet nicht länger, öffnet den Raum aus dem Markdown ohne Historie
(Umbenennen und Löschen laufen weiter; kehrt der hängende Schreibvorgang später zurück, entfernt er seine Datei
wieder, wenn es die Notiz unter diesem Namen nicht mehr gibt) und schreibt Telemetrie-Event
`lineage.wait` (ohne Pfade und Inhalte).

Die Historien-Datei enthält den ganzen Inhalt der Notiz. Der Ordner `.bloommd/` gehört deshalb nicht in geteilte Ordner,
Dateisync-Freigaben oder Git-Repos.

**Cloud-/DB-Modus: nicht umgesetzt.** Mit Datenbank schreibt und liest der Server keine Historien-Datei: Sie wäre eine
unverschlüsselte Kopie des Dokuments außerhalb der Datenbank, am Löschkonzept (`docs/LOESCHKONZEPT.md`) vorbei, und
ohne dauerhaftes Volume ohnehin wirkungslos. Dort gilt nach einem Neustart weiter das Verhalten vor #493. Die Lösung
braucht eine Tabelle und eine Migration; der Entwurf steht als Kommentar in #493 und braucht eine Entscheidung.

Grenzen (Datei-Modus): Bei einem Absturz zählt die Historie des letzten Speicherns, dessen Datei schon geschrieben war.
Wird eine Notiz in BloomMD gelöscht oder umbenannt (Web-App, Desktop-App), wird ihre Historien-Datei mit gelöscht oder
umbenannt (#986), samt liegengebliebener temporärer Dateien. Liegen bleibt sie, wenn die Notiz außerhalb von BloomMD
gelöscht oder umbenannt wird (z. B. Finder, Obsidian) oder das Aufräumen fehlschlägt (Warnung im Log, die Notiz wird
trotzdem gelöscht); schon früher liegengebliebene Dateien werden nicht nachträglich entfernt. Jede Speicherung schreibt den ganzen Yjs-Zustand des Raums neu (keine Obergrenze).

## Snapshots und Wiederherstellung

Vor dem Mischen legt der Server unter `<BLOOMMD_DIR>/.snapshots/<raum>/<id>/` ab: `server.md`
(Raum vor dem Mischen), `client.md` (mitgebrachter Stand) und `meta.json`. Verzeichnis
überschreibbar mit `SYNC_SNAPSHOT_DIR`.
`restoreSnapshot()` (`packages/sync/src/snapshots.ts`) schreibt beide Fassungen als
„<Name> (Snapshot <id> Server).md“ / „… Client).md“ neben die Datei und überschreibt nichts.

**Versionshistorie (Datei-Modus):** Bei einem Offline-Merge mit Konflikt schreibt der Server beide Ausgangsfassungen
zusätzlich in die vorhandene Versionshistorie der Datei (`.bloommd/backups/…`, Endung `.bak`, Grenze
`NOTE_HISTORY_LIMIT`, gleiche Logik wie beim Überschreiben einer Datei im FileStore). Es entstehen zwei Einträge:
zuerst der Stand des Servers, danach (neuer) der Stand des wiederverbindenden Geräts. Die Historie ist über
`GET`/`POST /api/mindmaps/<datei>/history` und die Versionshistorie der Oberfläche erreichbar und wird dort
wiederhergestellt. Ohne Basis oder ohne Änderung entsteht kein Eintrag; erneute Zustellung erzeugt keine weiteren.
Scheitert das Schreiben, geht der Merge nicht verloren (Telemetrie-Event `offline.history`).

**Versionshistorie (Cloud-/DB-Modus, #492):** Dieselben zwei Fassungen landen in den Revisionen des Dokuments
(`bloom_document_revisions`, Grenze `NOTE_HISTORY_LIMIT`), also in derselben Liste, die `GET /history` und die
Oberfläche zeigen. Jedes Speichern in der Cloud legt den ersetzten Stand ohnehin als Revision ab. Darum gilt:
- Der Sync-Server wartet, bis ein laufendes Speichern des Raums fertig ist. Ist das letzte Speichern nicht
  bestätigt (Raum im Fehlerzustand), schreibt er nichts und meldet `offline.history`.
- Eine Fassung, die genau dem gespeicherten Stand entspricht, schreibt er nicht selbst: Das Speichern des
  Merge-Ergebnisses legt sie als Revision ab. Im Normalfall ist das der Stand des Servers; der Server schreibt
  dann nur die Fassung des Geräts. Ergebnis in beiden Fällen: genau zwei neue Einträge je Konflikt.
  Reihenfolge im Normalfall: Die Fassung des Geräts ist der ältere Eintrag, der Stand des Servers der neuere
  (anders als im Datei-Modus; Unit-Test `rooms.test.ts`, „a merge with a conflict adds exactly …“).
- Der Historien-Eintrag und seine Nachprüfung haben je dieselbe Zeitgrenze wie ein Speichern
  (`SYNC_PERSIST_SAVE_TIMEOUT_MS`). Ein hängender Aufruf hält das Speichern des Merges also höchstens doppelt so
  lange auf (Standard 2 × 15 s). Beim Herunterfahren gilt dagegen die Shutdown-Zeit (`SYNC_SHUTDOWN_TIMEOUT_MS`,
  Standard 20 s): Nach der halben Shutdown-Zeit (10 s) wartet das Speichern des Merges nicht länger auf den
  Eintrag, sondern läuft mit der bisherigen Version (#1008). Bewegt der Eintrag die Version noch innerhalb der
  Shutdown-Zeit weiter, wird das Speichern wiederholt; bestätigt er sich erst nach dem Speichern, wird er
  abgelehnt und fehlt in der Historie. Scheitert der Eintrag oder läuft die Zeit ab,
  liest der Server die Version des Dokuments neu: Stehen die Einträge nachweislich in der Datenbank, übernimmt
  der Raum die neue Version, sonst behält er die alte. Der Merge wird in beiden Fällen gespeichert. Das gilt beim
  Herunterfahren auch, wenn der Eintrag in der Datenbank ankommt und nie antwortet: Er läuft nach 15 s ab, die
  Nachprüfung belegt ihn, und die Wiederholung speichert den Merge. Offene Ausnahme: Ist der Eintrag in der
  Datenbank angekommen und belegt ihn auch die Nachprüfung nicht innerhalb der Shutdown-Zeit, scheitert das
  Speichern am Versionskonflikt, und der Merge wird nicht gespeichert (`shutdown.flush`; der Raum steht in
  `timedOutRoomKeys`, wenn die Nachprüfung noch läuft, und in `failedRoomKeys`, wenn sie vorher ohne Beleg endet).
- Die Einträge haben fortlaufende Versionsnummern. Die Version des Dokuments steigt je Eintrag um eins (eine
  Anweisung, geprüft gegen die erwartete Version wie beim Speichern). Autor ist leer (`saved_by` null), Zeitpunkt
  ist der Zeitpunkt des Merges.
- Der Eintrag läuft mit dem aktuellen Schreiber des Raums (wie das Speichern), nicht mit dem Benutzer, der den Raum geöffnet hat. Die Mitgliedschaftsprüfung der Datenbank bleibt unverändert.
- Erneute Zustellung ändert den Raum nicht und schreibt nichts.
- Der Server gibt seine eigenen Schreibvorgänge am Raum (neue Version nach dem Speichern oder nach dem
  Historien-Eintrag) an alle Clients weiter. Sie zählen nicht als Änderung und lösen kein Speichern aus. Ohne
  diese Weitergabe hielte ein Gerät, das online bleibt, die Konfliktkopie als ausstehend zurück: Sie setzt
  die Yjs-Uhr des Servers fort (Unit-Test `rooms.test.ts`, „server makes after a save“).

Das Wiederherstellen schreibt die Datei; ein noch offener Sync-Raum würde den
alten Stand behalten, daher vorher alle Clients schließen und warten, bis der Raum leer ist.

## Testbefehle

```bash
# Unit-/Integrationstests (gezielt)
bun test packages/core/src/offline-conflict.test.ts
bun test packages/sync/src/offline-merge.test.ts
# Aufwand je Meldung (#1125); mit COST_REPORT=1 gibt der Test die Messwerte aus
bun test packages/sync/src/reconcile-message-cost.test.ts
bun test packages/ui/src/sync/offline-queue.test.ts packages/ui/src/hooks/useMindMapStore.offline.test.ts

# E2E @t261 und @t493, lokal (eigener Sync-Server und Arbeitsordner, zwei Browser-Kontexte, Offline über Playwright)
bun run --cwd apps/app test:e2e:offline
# nur @t493: Der Sync-Server läuft als Kindprozess von apps/app/e2e/sync-restart-server.ts; der Test startet ihn
# über `POST /restart` am Steuer-Port (nur 127.0.0.1, Standard 4622, `PLAYWRIGHT_OFFLINE_SYNC_CONTROL_PORT`) wirklich
# neu (SIGTERM, neuer Prozess). Nur im lokalen Modus.
bun run --cwd apps/app test:e2e:offline -- --grep @t493
# nur @t860: zwei Clients verschieben gegenläufig (A unter B, B unter A): beide online, einer oder beide offline
bun run --cwd apps/app test:e2e:offline -- --grep @t860
# nur @t861: gemeinsame Historie von Raum und Geräten (Eingabe vor der ersten Antwort, Abbruch vor der Antwort, zwei Geräte an einer Notiz, große Notiz)
bun run --cwd apps/app test:e2e:offline -- --grep @t861

# E2E @t261 im Cloud-Modus, lokal (#492): eigener Sync-Server und App auf einer migrierten Wegwerf-Postgres,
# echte Anmeldung über die Mail-Outbox (kein Sitzungs-Bypass)
PLAYWRIGHT_OFFLINE_CLOUD_DATABASE_URL=<Postgres-URL> bun run --cwd apps/app test:e2e:offline-cloud
# Nur dort läuft der Fall „@cloud-only“: beide Fassungen eines Konflikts per Klick im Versionsdialog wiederherstellen.

# E2E @t261 gegen ein laufendes System (Testsystem/Dev); startet nichts, nutzt nur UI und App-API
cd apps/app
PLAYWRIGHT_BASE_URL=<URL des Systems> bunx playwright test -c playwright.testsystem.config.ts --grep @t261
bunx playwright test -c playwright.testsystem.config.ts --grep @t261 --list   # muss > 0 Tests melden
```

Dieselbe Spec läuft in allen Modi und stellt über die Versionshistorie wieder her. In jedem Modus erwartet sie
genau zwei neue Historien-Einträge durch den Konflikt, keine weiteren nach erneuter Zustellung, und unter den
wiederhergestellten Fassungen den Stand des Servers und den Stand des Geräts. Unterschiede: Lokal (Datei und Cloud) werden zusätzlich die Snapshots des Sync-Servers aus dem
Arbeitsordner gelesen. Am Testsystem sind Platte und Snapshots des Sync-Servers nicht erreichbar; dort
zeigen Inhalt, Vergleichsdatei, Markdown-Export (UI) und Wiederherstellung über die App-API
(`GET`/`POST /api/mindmaps/<datei>/history`, Versionsverlauf): Der Test stellt nach dem Lauf alle gespeicherten
Versionen nacheinander wieder her und erwartet darunter den Stand des Servers vor Bs Änderungen (A-Fassung
ohne Kopie) und den Stand mit Bs Fassung im Knoten und A als „Konflikt: …“-Kopie.

## Reset-Verfahren (#346)

Der Test räumt seine Testdaten selbst ab, in beiden Modi.

**Am Testsystem/Dev:** Der Test legt ein Konto `offline-<kennung>@bloommd.local` und beide Dateien an. Am Ende
löscht er die Dateien (`DELETE /api/mindmaps/<datei>`) und das Konto (`POST /api/account/delete`). Läuft das System
im Testmodus mit Sitzungs-Bypass, kann das Konto dort nicht gelöscht werden; der Lauf vermerkt dann die Kennung als
Hinweis „cleanup“ im Bericht. Ein Rest wird wie folgt entfernt: Konto per UI (Konto → „Konto löschen“, E-Mail und
Passwort `Testpass12345`) löschen oder, falls die Dateien stehen blieben, über die Dateiliste löschen. Das Probe-Konto
des Testers wird dabei nicht angefasst. Ein Neustart des Sync-Servers ist nicht nötig; Snapshots bleiben dort liegen
(Platte des Sync-Servers, `SYNC_SNAPSHOT_DIR`).

**Lokal (`test:e2e:offline`):** Der Lauf setzt sich selbst zurück (`apps/app/playwright-offline-setup.ts` löscht den
Arbeitsordner samt `.snapshots`, `.bloommd/backups` und `.bloommd/sync-lineage`; die Ausgangsdateien legt der Test per API neu an). Manuell:

1. Testraum, Snapshots und Backups (`.bloommd/backups`, Versionshistorie) löschen: `rm -rf .qa/playwright-offline-workspace` (enthält beides).
2. Nichts kopieren: Ausgangs- und Vergleichsdatei erzeugt der Test.
3. Browser-Speicher der Clients leeren (IndexedDB-Warteschlange), sonst werden alte Offline-Änderungen
   erneut zugestellt. Die Testkontexte starten leer; nur bei manueller Prüfung im eigenen Browser nötig.
