---
title: Desktop-App
description: Der empfohlene Weg für die Beta — lokal, ohne Konto auf macOS und Omarchy/Linux.
order: 2
---

# Desktop-App

Der Hauptweg der Beta. Läuft lokal, ohne Konto, ohne Netzwerk.

## Download

Die feste Download-Stelle für Tester ist [bloommd.io/download](/download). Dort stehen die aktuell
freigegebenen Desktop-Builds für macOS arm64 sowie Omarchy/Linux für x86_64 und aarch64 — jeweils
mit Version, Plattformstatus und Installationshinweis.

Die Desktop-Builds sind öffentlich verlinkt und lassen sich ohne Einladung oder BloomMD-Konto
herunterladen. Der kostenlose Testaccount gilt nur für Web-App, Cloud, Sync und Zusammenarbeit.
Falls ein Download-Link nicht funktioniert, schreibe an `feedback@bloommd.io`.

## Erste Schritte: Download bis zur ersten Map

1. **Download:** Auf [bloommd.io/download](/download) den Build für macOS arm64 laden.
2. **DMG öffnen:** BloomMD in den Programme-Ordner ziehen und dort per Doppelklick starten (Details
   weiter unten im Abschnitt „Installation in der Beta“).
3. **Ordner öffnen:** Einen Ordner mit Markdown-Dateien öffnen — über das Menü, per Doppelklick im
   Dateimanager oder per Kommandozeile (siehe den Abschnitt „Dateien und Ordner öffnen“).
4. **Erste Map:** Eine Datei wählen. Ihre Überschriften werden zur Karte; die Markdown-Datei bleibt
   unverändert.

![Schema, kein Screenshot: Links die Dateiliste des geöffneten Ordners, rechts die Karte der ausgewählten Datei mit Überschriften als Knoten](/docs/desktop-ordner.svg)

Läuft etwas nicht wie beschrieben, hilft die [Fehlerbehebung](/docs/fehlerbehebung). Alles bleibt dabei auf deinem Rechner. Was lokal bleibt und was erst durch eine bewusste Freigabe
in die Cloud geht, steht unter [Lokal oder Cloud](/docs/lokal-oder-cloud).

## Ordner, Dateien und Inhalte ab 0.6.0

- **Ordner** haben einen gestrichelten Rahmen. Wähle einen Ordner und **Neue Datei**, um dort eine Markdown-Datei anzulegen; der Dialog übernimmt den Zielordner.
- **Markdown-Dateien** haben einen dezenten blauen Rand und zeigen ihren relativen Pfad. **Öffnen** führt zur bearbeitbaren Datei.
- **Inhaltsvorschauen** sind Überschriften innerhalb einer Datei. Wähle eine Vorschau und **Abschnitt bearbeiten**, um genau diesen Abschnitt im Editor zu öffnen.

![Native macOS-App: ausgewählter Abschnitt Ziele und sein Text im Editor der Datei Team/Projektplan.md](/releases/desktop-0.6.0-editor.png)

Die Ordnerübersicht dient zur Navigation. Knoten und Inhalte bearbeitest du in der Quelldatei. **Zur Ordnerübersicht** speichert Änderungen und stellt Auswahl, aufgeklappte Zweige und Ansicht wieder her. Kann nicht gespeichert werden, bleibt die Datei geöffnet und zeigt den Fehler. Wurde eine Vorschau durch externe Änderungen veraltet, öffnet BloomMD die Datei und meldet den geänderten Abschnitt, statt einen anderen Inhalt zu bearbeiten.

## Knoten bedienen ab 0.5.14

Ein Klick wählt einen Knoten aus, ohne die sichtbare Map neu zu zentrieren. Mit den Pfeiltasten
navigierst du zwischen Eltern, Kindern und Geschwistern; liegt das Ziel außerhalb der Ansicht,
wird es sichtbar gemacht. **Doppelklick** auf den Titel oder **R** startet in einer geöffneten
Markdown-Datei das Umbenennen, auch bei Ressourcenknoten. **Enter** übernimmt, **Escape** verwirft
die Eingabe. **Tab** legt einen Kindknoten an und zeigt dessen Titelfeld an.

Ressourcen öffnest du über **Ressource öffnen**. In der schreibgeschützten Workspace-Übersicht
führen **Öffnen** an einer Datei und **Abschnitt bearbeiten** an einer Inhaltsvorschau zur bearbeitbaren Datei.
Im Knoten-Editor sind **Cmd+I** und **Cmd+K** für Kursivschrift und Links verfügbar; auf der Map
öffnet **Cmd+K** die Befehlspalette. Unter Linux gelten die entsprechenden **Ctrl**-Kürzel.

## Dateien bearbeiten und speichern ab 0.5.13

Die Ordnerübersicht ist schreibgeschützt. Wähle einen Dateiknoten und **Öffnen**
oder öffne die Datei im Datei-Browser. Neue Mindmaps wechseln direkt in die bearbeitbare
Dateiansicht. Ergänze deine Knoten und speichere mit **Cmd+S** (macOS) bzw. **Ctrl+S** (Linux).

Verspätete Ordner- und Dateiaktualisierungen verwerfen keine ungespeicherten Knoten mehr.
Bei externen Änderungen während deiner Bearbeitung bleibt dein Stand erhalten und ein
Konflikthinweis erscheint. Prüfe beide Stände, bevor du speicherst oder neu lädst.

Stimmen Dateititel und eine einzelne oberste Überschrift überein, zeigt die Ordnerübersicht
sie als einen Dateiknoten mit den zugehörigen Unterknoten. Die Markdown-Datei bleibt unverändert.

### Schließen und Beenden sichern deine Änderungen

**Cmd+W**, das Menü **Fenster schließen**, **Cmd+Q** und das Menü **Beenden** speichern ausstehende Änderungen sofort
und schließen erst danach; ohne offene Änderungen erscheint kein Dialog. Das gilt auch, wenn du das automatische Speichern
ausgeschaltet hast. Schlägt das Speichern fehl, bleibt das Fenster offen und ein Dialog nennt den Fehler:
**Abbrechen** lässt das Fenster offen und deine Änderung erhalten, **Ohne Speichern schließen** bzw. **Ohne Speichern beenden**
verwirft sie.

**Bekannte Einschränkung — Schließknopf der Titelleiste:** Der rote Schließknopf in der Titelleiste lässt sich mit der
eingesetzten Electrobun-Version (1.18.1) nicht abfangen. BloomMD speichert deshalb früh: sobald der Mauszeiger die Ansicht
verlässt oder das Fenster den Fokus verliert. Das Fenster schließt hier ohne Rückfrage; schlägt das frühe Speichern fehl,
erscheint kein Dialog. Wer ganz sichergehen will, schließt mit **Cmd+W** oder **Cmd+Q**. Die Lösung folgt mit
[Ticket #824](https://github.com/moellenbeck-digital/BloomMD/issues/824).

## Große lokale Workspaces ab 0.5.12

Ordner mit mindestens 100 Markdown-Dateien starten kompakt auf Datei-/Ordnerebene.
Klappe Dateiknoten auf, um ihre Überschriften zu sehen. Einzelne Dateien bleiben vollständig
nutzbar. Querverweise werden in der Übersicht auf sichtbare Knoten abgebildet.

Die Meldung „Mindmap wird angeordnet …“ kennzeichnet die Berechnung im Hintergrund.
Ein Ordnerwechsel verwirft veraltete Ergebnisse. Bei einem Layout-Fehler lässt sich die
Berechnung mit „Erneut versuchen“ wiederholen. Externe Änderungen einschließlich neuer
und gelöschter `.markdown`-Dateien aktualisieren die Ansicht automatisch.


## Installation in der Beta

Der native Desktop-Client ist in der Beta für **macOS und Omarchy/Linux** verfügbar. Der
macOS-Build zielt auf arm64; für Omarchy 4 und andere Arch-basierte Systeme gibt es Pacman-Pakete
für x86_64 und aarch64. Windows folgt als eigener Beta-Release.

**Ab Version 0.5.7 ist der macOS-arm64-Release mit Developer ID signiert und von Apple notarisiert.**

- **macOS:** DMG öffnen, BloomMD in den Programme-Ordner ziehen und dort per Doppelklick starten.
  Eine manuelle Gatekeeper-Ausnahme ist für diesen Release nicht vorgesehen. Falls macOS den Start
  blockiert, Version und Meldung an `feedback@bloommd.io` melden; die Schritte stehen unter
  [Fehlerbehebung](/docs/fehlerbehebung).
- **Omarchy/Linux:** passendes Pacman-Paket für die eigene Architektur herunterladen und mit
  `sudo pacman -U` installieren. Der Linux-Build ist nicht Developer-ID-signiert; das ist für
  Pacman nicht erforderlich.
- **Windows:** nicht Teil dieser Beta; eigener Windows Beta Release folgt.

![DMG-Fenster von BloomMD 0.5.7 mit App und Verknüpfung zum Programme-Ordner](/releases/desktop-0.5.7-installer.png)

### Omarchy/Linux installieren

1. Auf [bloommd.io/download](/download) das Paket für `x86_64` oder `aarch64` herunterladen.
2. Im Download-Ordner installieren:

```bash
sudo pacman -U ./bloommd-desktop-<version>-<arch>.pacman
```

3. BloomMD starten:

```bash
bloommd-desktop
```

Das Paket registriert außerdem das URI-Schema `bloommd://`, sodass Dateien und Ordner direkt an
BloomMD übergeben werden können.

## Dateien und Ordner öffnen

Die App kann eine einzelne Markdown-Datei oder einen ganzen Ordner öffnen — über das Menü, per
Doppelklick im Dateimanager oder von der Kommandozeile:

```bash
bloommd ./notizen        # Ordner als Workspace
bloommd notiz.md         # einzelne Datei
```

## Ordner als gemeinsamen Workspace veröffentlichen

Im lokalen Modus kannst du einen ganzen Ordner bewusst in einen Cloud-Workspace veröffentlichen.
Der Einstieg **Ordner als gemeinsamen Workspace veröffentlichen** in der Seitenleiste ist getrennt
von **Diese lokale Datei teilen**; keiner der beiden Wege ändert den anderen. Du wählst Ordner,
Server-Profil und einen beschreibbaren Workspace (Viewer-Workspaces sind gesperrt), prüfst die
Vorschau mit Dateianzahl, Größe, Konfliktstrategie und einem Ausschluss-Häkchen je Datei und
Unterordner und bestätigst erst dann mit **Veröffentlichen**. Übertragen werden nur die angehakten
Markdown-Dateien; die lokalen Dateien bleiben die Quelle, und der Ordnerpfad verlässt dein Gerät
nicht. Entzieht der Server den Zugriff, stoppt der Abgleich, ohne dass lokale Dateien verändert
oder gelöscht werden. Den vollständigen Ablauf beschreibt [Zusammenarbeit](/docs/collaboration).

## Mit der Web-App verbinden

Lokales Arbeiten braucht keinen Account. Wenn du aber zusammen mit jemandem in der Web-App an einer
Cloud-Datei arbeiten willst:

1. In `https://bloommd.app/account` unter **Desktop-Zugriff** ein persönliches Token erzeugen.
2. In der Desktop-App **Mit Server verbinden** öffnen.
3. Server-URL `https://bloommd.app` eintragen.
4. Token einfügen und dieselbe Cloud-Datei öffnen.

### Cloud-Workspace in der Desktop-App wechseln

Nach der Verbindung zeigt die Seitenleiste den aktiven Workspace mit deiner Rolle. Öffne den
Workspace-Selektor und wähle **Personal** oder einen eingeladenen Team-Workspace. Die Dateiliste
wird für den gewählten Workspace neu geladen; beim Wechsel trennt BloomMD den bisherigen Sync-Room
und verbindet die geöffnete Datei im neuen Workspace erneut.

- **Owner** und **Editor** können Dateien bearbeiten.
- **Viewer** kann Dateien und Präsenz ansehen, bleibt aber schreibgeschützt.
- Ein lokaler Ordner wird durch den Remote-Wechsel nicht verändert und bleibt getrennt vom
  Cloud-Workspace.
- Wird dein Zugriff entfernt, beendet der laufende Sync die Verbindung. Neue Datei- und Sync-
  Zugriffe werden vom Server abgewiesen.

Der genaue gemeinsame Ablauf steht unter [Zusammenarbeit](/docs/collaboration).

## Windows

Windows ist bewusst außerhalb dieser Beta. Ein eigener Release folgt nach Installer-,
Handoff-, Tastatur- und Plattformtests.

Vor dem Windows-Beta-Release wird zusätzlich geprüft, wie Zugriffstoken im Cloud-Modus gespeichert
werden. Der lokale Modus bleibt davon unabhängig: Dort wird kein Geheimnis gespeichert.


## Knoten finden und Ladehinweise — Desktop 0.6.1

Mit **Knoten suchen** (Lupe über der Karte) suchst du nach Titel oder Dateipfad. Ein Treffer öffnet eingeklappte Vorfahren und wird zentriert. Das Fadenkreuz bringt den ausgewählten Knoten wieder ins Bild. Gesucht wird in der aktuellen Karte oder geladenen Ordnerübersicht.

**Details** im Ladehinweis erklärt die Ursache. Bei YAML-Fehlern beziehen sich Zeile und Spalte auf den YAML-Block, nicht die ganze Datei. Mit × ausblenden, über **Ladehinweise anzeigen** wieder öffnen und nach einer Korrektur im Texteditor **Erneut prüfen** wählen. Nicht geladene Dateien haben noch keinen Knoten.
