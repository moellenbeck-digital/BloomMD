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
- Auflösung: der Benutzer übernimmt eine Fassung oder löscht die Kopie. Nichts wird still verworfen.

## Bausteine

| Teil | Ort |
| --- | --- |
| Regel A (Erkennung, Konfliktkopie) | `packages/core/src/offline-conflict.ts` |
| Server: Offline-Merge, Snapshot vor dem Mischen | `packages/sync/src/offline-merge.ts`, `snapshots.ts` |
| Client: lokale Warteschlange (IndexedDB), Reconnect | `packages/ui/src/sync/offline-queue.ts`, `SyncProvider.ts` |
| Konflikt-UI | `packages/ui/src/components/SyncStatus.tsx`, `useMindMapStore.ts` |

Der Reconnect läuft über den normalen Yjs-Sync (State-Vector-Abgleich) und ist idempotent:
erneute Zustellung erzeugt keine doppelten Knoten.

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
(Umbenennen und Löschen laufen weiter, die Historien-Datei bleibt dann liegen) und schreibt Telemetrie-Event
`lineage.wait` (ohne Pfade und Inhalte).

Die Historien-Datei enthält den ganzen Inhalt der Notiz. Der Ordner `.bloommd/` gehört deshalb nicht in geteilte Ordner,
Dateisync-Freigaben oder Git-Repos.

**Cloud-/DB-Modus: nicht umgesetzt.** Mit Datenbank schreibt und liest der Server keine Historien-Datei: Sie wäre eine
unverschlüsselte Kopie des Dokuments außerhalb der Datenbank, am Löschkonzept (`docs/LOESCHKONZEPT.md`) vorbei, und
ohne dauerhaftes Volume ohnehin wirkungslos. Dort gilt nach einem Neustart weiter das Verhalten vor #493. Die Lösung
braucht eine Tabelle und eine Migration; der Entwurf steht als Kommentar in #493 und braucht eine Entscheidung.

Grenzen (Datei-Modus): Bei einem Absturz zählt die Historie des letzten Speicherns, dessen Datei schon geschrieben war.
Wird eine Notiz gelöscht oder umbenannt, bleibt ihre Historien-Datei liegen, mit dem ganzen Inhalt und den Gerätenamen
(lokal im Datenverzeichnis). Das gilt für Löschen und Umbenennen in BloomMD (die App ändert die Datei im Datei-Modus
direkt, nicht über den Sync-Server) und außerhalb (Finder, Obsidian). Das Aufräumen ist ein Folgethema. Der Code in
`rooms.ts` (`settleLineageFile`) räumt nur auf, wenn das Löschen oder Umbenennen über den Sync-Server läuft; das kommt
im Datei-Modus heute nicht vor. Eine liegengebliebene Historie stört den Merge nicht (der Datenschutz-Aspekt steht im Löschkonzept, `docs/LOESCHKONZEPT.md`, Abschnitt 1, als Ausnahme für den Datei-Modus): Entsteht später eine Datei mit demselben
Namen (also demselben Schlüssel), nimmt der Server die alte Historie nur, wenn der Fingerabdruck zum neuen Inhalt passt;
sonst beginnt eine neue Historie. Jede Speicherung schreibt den ganzen Yjs-Zustand des Raums neu (keine Obergrenze).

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
Scheitert das Schreiben, geht der Merge nicht verloren (Telemetrie-Event `offline.history`). Im Cloud-/DB-Modus
gilt das nicht (dort eigene Revisionen). Das Wiederherstellen schreibt die Datei; ein noch offener Sync-Raum würde den
alten Stand behalten, daher vorher alle Clients schließen und warten, bis der Raum leer ist.

## Testbefehle

```bash
# Unit-/Integrationstests (gezielt)
bun test packages/core/src/offline-conflict.test.ts
bun test packages/sync/src/offline-merge.test.ts
bun test packages/ui/src/sync/offline-queue.test.ts packages/ui/src/hooks/useMindMapStore.offline.test.ts

# E2E @t261 und @t493, lokal (eigener Sync-Server und Arbeitsordner, zwei Browser-Kontexte, Offline über Playwright)
bun run --cwd apps/app test:e2e:offline
# nur @t493: Der Sync-Server läuft als Kindprozess von apps/app/e2e/sync-restart-server.ts; der Test startet ihn
# über `POST /restart` am Steuer-Port (nur 127.0.0.1, Standard 4622, `PLAYWRIGHT_OFFLINE_SYNC_CONTROL_PORT`) wirklich
# neu (SIGTERM, neuer Prozess). Nur im lokalen Modus.
bun run --cwd apps/app test:e2e:offline -- --grep @t493

# E2E @t261 gegen ein laufendes System (Testsystem/Dev); startet nichts, nutzt nur UI und App-API
cd apps/app
PLAYWRIGHT_BASE_URL=<URL des Systems> bunx playwright test -c playwright.testsystem.config.ts --grep @t261
bunx playwright test -c playwright.testsystem.config.ts --grep @t261 --list   # muss > 0 Tests melden
```

Dieselbe Spec läuft in beiden Modi und stellt über die Versionshistorie wieder her. Unterschiede: Lokal werden zusätzlich die Snapshots des Sync-Servers aus dem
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
