# Landing `/` · Feature-Spec (bindet an `DESIGN.md`)

**Identity lock:** Every screen must read as the same product if placed side by side.

## Nutzer und Ziel

| Punkt | Inhalt |
|---|---|
| Nutzer | Menschen mit Markdown-Dateien (lokal, Git, Obsidian) |
| Ziel | In einem Blick verstehen: die Datei wird zur Map |
| Primäraktion | „Demo ohne Konto testen“ (Hero) |
| Geräte | Desktop ≥ 1180 px, Tablet und Handy darunter, ab 320 px |

## Flows und Zustände

| Flow | Schritte | Randfälle |
|---|---|---|
| Verstehen | Hero lesen → Map wächst → Zweig zeigen/antippen → Zeile leuchtet | Ohne JavaScript: Endbild. Zurück-Taste: kein eigener Zustand |
| Anwendungsfall wählen | Ast antippen oder Pfeiltaste → Teilbaum, Datei, Text wechseln | Schnelle Wechsel: neuer Baum ersetzt alten, nichts sperrt |
| Richtung prüfen | Trieb lesen → Issue-Link oder Roadmap | Externe Links: GitHub nicht erreichbar → Browser-Fehler, kein eigener Zustand |

| Zustand | Hero | Anwendungsfälle | Vision |
|---|---|---|---|
| Laden | Server-Render, Schrift-Fallback metrisch angepasst | gleich | gleich |
| Leer / Fehler | nicht möglich (statische Daten) | nicht möglich | nicht möglich |
| Ruhe | Fokuspfad „Produktstrategie → Leitbild“ leuchtet | erster Reiter gewählt | statisch |
| Aktiv | Pfad des Knotens leuchtet, angeheftet bei Klick | gewählter Ast im Akzent, 1,3-fach | Link-Hover |

## Komponenten

### `HeroTrieb` + `HeroIntro`

| Punkt | Regel |
|---|---|
| Daten | `markdown` (9 Zeilen der Beispieldatei) |
| Varianten | breite Map (≥ 1180 px), Gliederungs-Map |
| Interaktion | Wort ist `button` mit `aria-pressed`. Name: `Zweig „X“ in der Map hervorheben` |
| Tastatur | Tab durch H1-Aktionen, dann Wörter in Dateireihenfolge. Enter/Leertaste heftet an |
| Fokus und Wachstum | Kommt der Tastaturfokus in einen Abschnitt, steht dort sofort das Endbild. Kein fokussiertes Element ist unsichtbar |
| ARIA | Map `role="group"`, SVG `aria-hidden`. Inspector `aside` |
| Responsive | Datei vollständig sichtbar, nie abgeschnitten. Unter 640 px steht die Map vor der Datei (erster Ast im ersten Bildschirm 390×844). Inspector auf jeder Breite |
| LCP | wie Basis: Demo-H2 (de, 1440×900), H1 (en, 1440×900), Logo (Handy). Keines animiert |
| Aktionen | Primär „Demo ohne Konto testen“, daneben Sekundärknopf „Desktop herunterladen“, Abstand 16 px. Breit nimmt die H1 ihre eigene Breite, die Aktionsspalte den Rest (max. 31rem). Reicht der Rest nicht (ca. 1180–1250 px), steht der zweite Knopf darunter |
| Kopf → Map | `--bmd-head-gap` (48 px, breit 64 px). Unter 640 px 24 px, damit der erste Ast im ersten Bildschirm bleibt |
| Quell-Blatt | Dateiname, Quelltext, darunter Dateipfad und Tastenhinweise. Rolle `source` 13/1.6 |
| Inspector | breit 13/1.5, Titel 17, 33 % der Map-Breite, endet über „Lokaler Editor“ (geprüft 1180–1440); schmal `meta` |
| Äste | Stamm 15→6, Ast 8→3, Zweig 4,5→1 auf beiden Map-Layouts |
| Übergabe-Ast | nur ab 73.75rem: der unterste Zweig der Map läuft weiter (Rinde: 3 px am Ansatz, 2 px an der Aufnahme, Spitze 1 px darunter) in die Oberkante der Aufnahme (`hero-handover.tsx`). Er ist länger als der Weg; die Aufnahme liegt darüber und verdeckt den Rest. Wächst mit dem Hero, `aria-hidden` |

### `UseCaseTrieb`

| Punkt | Regel |
|---|---|
| Daten | 4 Fälle: `label, file, heading, text, markdown` |
| Muster | `tablist` vertikal, Roving `tabindex`, Pfeile hoch/runter/links/rechts, Home, End |
| Panel | `tabpanel` mit Überschrift, Text, Datei, Teilbaum (`role="img"`) |
| Äste | Ruhende Reiter-Äste sind ganze Stämme (15→6). Breit teilen sich gewählter Ast und Weg zum `#` den Stamm (15→12→10 · 10→8→6). `##` Ast 8→3, `###` Zweig 4,5→1. Keine Blüte: den Fokus tragen Akzent, 1,3-fache Dicke und Wortfarbe |
| Map-Wörter | Reiter 24, `#` 35, `##` 30, `###` 24 Einheiten, Gewicht 500, Zeile 1.1 |
| Quelldatei | Blatt unter der Map (Rolle `source`). Breit links neben dem Text (20rem), Blatt-Text unter den Reiter-Wörtern. Kopf → Inhalt `--bmd-head-gap` |
| Höhe | feste Mindesthöhe, Wechsel verschiebt nichts darunter |
| Touch | Reiter ≥ 44 px hoch |

### `VisionTrieb`

| Punkt | Regel |
|---|---|
| Daten | Texte aus `knowledge-vision-section.tsx` (de, en), unverändert |
| Status | Wort + Dicke + Blüte/Knospe/offene Spitze |
| Reihenfolge | DOM = Lesefolge: Titel, Intro, Roadmap, heute, Pilot, in Prüfung, 4 Felder, Voraussetzungen |
| Feld | natives `<details>`. Geschlossen: Titel + Frage (`summary`), Zeichen Plus. Offen: Blatt mit `detail`, Nummer und Issue-Links. Kein Feld startet offen. Ohne JavaScript und mit Tastatur bedienbar |
| Offen | Titel und Zeichen `bloom-hi`, Zeichen um 45° gedreht |
| Blatt-Lage | auf jeder Breite im Fluss direkt unter der Frage, in der Breite des Felds. Aufgeklappter Inhalt liegt nie über anderem Inhalt. Spätere Felder und alle folgenden Abschnitte rücken nur nach unten |
| Feld-Stamm | ab 73.75rem endet der Ast „in Prüfung“ in einem senkrechten Stamm (x = 760 Einheiten). Je Feld zweigt ein Ast (4,5 → 0,3, offene Spitze) unter den Titel ab. Der Stamm läuft von Ast zu Ast und dehnt sich mit offenen Blättern. Geschlossen stehen die Äste 172 Einheiten auseinander, der erste bei 66. Nur CSS und Server-SVG, ohne Messung im Browser |
| Maße | Map-Wörter 35 · 30 · 24 Einheiten (schmal 1 Einheit = 1 px), Gewicht 500, Zeile 1.1. Frage Rolle `note` 19 px, übriger Fließtext fest 17 px / 1.6 |
| Zäsur | oben = unten 4rem, ab 73.75rem 8rem |
| Äste | `bark` und `bloom`; Wurzeln in `bark` |
| Links | Issue-Links ≥ 44 px, Name `Titel: Issue N` |

### `SiteHeader` (v4)

| Punkt | Regel |
|---|---|
| Maße | Höhe 72 px, Abstände aus der Skala, mobil `--bmd-gutter` |
| Registrieren | Ruhe (Hero sichtbar, auch ohne JavaScript): geteilter Sekundärknopf. Danach geteilter Primärknopf. Breit feste Spur 23rem, damit der Schriftwechsel nichts schiebt |
| Claim „Markdown Maps“ | meta, kursive Serif. Unter 768 px aus (kein Platz), ab 768 px neben dem Logo, ab 73.75rem unter der Wortmarke |
| Menü | Haupteinträge `subheading` 500, Gruppen 24 px getrennt |

## Accessibility

| Punkt | Regel |
|---|---|
| Kontrast | Tabelle in `DESIGN.md` |
| Fokus | 2 px `bloom-hi`, 3 px Abstand |
| Bewegung | `prefers-reduced-motion` → Endbild. Keine Schleifen, darum kein Pause-Knopf nötig |
| Transparenz | `prefers-reduced-transparency` → Header deckend |

## Pre-Flight

| Prüfpunkt | Stand |
|---|---|
| Werte nur aus `DESIGN.md` (3 Abschnitte + Header) | ja |
| Ein Akzent, eine Radius-Regel, eine Icon-Familie (Lucide), eine Schriftpaarung | ja |
| Verbotene Muster (Karten, Pill, gestrichelt, Fensterattrappe, Text links + Bild rechts) | 0 in den 3 Abschnitten |
| Verbotene Schriften, lila Glow, Creme-Grund, Verlaufstext | 0 |
| Gedankenstrich im sichtbaren Text | 1 (Bestand, Hero-Absatz; darf nicht geändert werden) |
| Counterfactual: dieser Look passt nur zu einem Markdown-Map-Produkt | ja |
| Layout-Familien ≥ 3 | Krone, Gabel, Trieb |
| Eine Primäraktion pro Ansicht | ja. Header-Aktion bleibt ruhig, solange der Hero sichtbar ist |
| Hauptnavigation ≤ 5 | **nein** (7, Bestand; Kürzen wäre Inhaltsänderung) |

| Selbstkritik (0–4) | Punkte |
|---|---|
| Eigenständigkeit | 4 |
| Hierarchie und Fokus | 3 |
| Treue zu `DESIGN.md` | 3 |
| Accessibility | 3 |
| Zustände und Randfälle | 3 |
| Textqualität (Bestand) | 3 |
| Zurückhaltung | 3 |
| Motivierte Bewegung | 4 |
| **Summe** | **26 / 32** |

## Build-Handoff

| Punkt | Inhalt |
|---|---|
| Ziel-Agent | Engineer (Next.js 16, CSS-Module) |
| System | bespoke |
| Abnahme | CLS 0 bei 1440 und 390 · LCP-Element wie vorher · reduced-motion = Endbild · axe ohne serious/critical · keine neuen Requests · Sperrzone unberührt · alle Texte vorhanden |
| Anweisung | Genau diese Spec umsetzen, nicht neu gestalten |
