---
project: BloomMD Marketing (apps/marketing)
register: brand
aesthetic_direction: organic editorial
color_strategy: drenched
design_system: bespoke
design_variance: 8
motion_intensity: 5
visual_density: 4
status: v4 „konsistent und ansprechend“ · festes System verbindlich, Abschnitte werden in Etappen angeglichen
---

# BloomMD design language v2 · „Der Trieb“

**Identity lock:** Every screen must read as the same product if placed side by side.

**Festes System (v4):** Abstände, Schrift, Karte, Knöpfe, Akzent, Radien, Schatten und Äste kommen nur aus diesem Dokument. Ein Wert, der hier fehlt, wird nicht gebaut. Tokens: `components/v2/tokens.module.css`. Nur Abschnitte, die noch nicht umgebaut sind, dürfen abweichen.

## Design Read

Ein warmer, ruhiger Botanik-Satz statt SaaS-Seite: Die Wette ist, dass die Map selbst das Layout ist.

## Signature · Der Trieb

Ein spitz zulaufender, warmer Ast wächst aus dem `#` einer Markdown-Zeile, trägt die Wörter ohne Kasten, und seine Dicke zeigt die Ebene.

| Regel | Wert |
|---|---|
| Form | gefüllte Fläche, nie ein Strich mit konstanter Breite. Dick am Ursprung, dünn an der Spitze |
| Weg | eine Biegung (kubische Kurve), danach die Grundlinie unter dem Wort |
| Wort | sitzt auf dem Ast. Kein Rahmen, keine Fläche, kein Radius |
| Dicke und Farbe | drei Varianten, zwei Farben, siehe [Äste](#äste-v4) |
| Fokus | Farbe `bloom` **und** 1,3-fache Dicke **und** Wortfarbe. Nie Farbe allein |
| Blüte | höchstens eine pro Ansicht. Sie markiert den Fokus oder „heute nutzbar“. Fünf Blätter aus derselben Trieb-Form |
| Knospe | geschlossen. Nur für „Pilot“ |
| Offene Spitze | feinste Ranke ohne Abschluss. Nur für „in Prüfung“ |
| Hängendes `#` | links vor der H1, Farbe `bloom`; ab 73.75rem groß, darunter klein (1,5rem) |
| Kleine Ableger | Listenzeichen und Unterstreichung des Aktions-Links sind kurze Triebe (Variante Zweig) |
| Zierstämme | Ein Trieb steht nur, wo er zwei Dinge verbindet. Kein Zulauf von der Abschnittskante. Anwendungsfälle: die Gabel beginnt bei den Reitern. Vision: der Stamm beginnt bei „Heute nutzbar“. Registrieren: kurzer Rinden-Ansatz am Knopf. Hero → Demo (breit): der unterste Zweig der Hero-Map läuft in die Aufnahme |

Geteilte Klassen in `tokens.module.css`: `primary`, `secondary`, `action` (Aktions-Link), `wedge` (der eine Keil, Position per `--bmd-wedge-*`), `leaf` (Blatt), `textlink` (Text-Link im Satz). Abschnitte setzen sie per `composes` ein und bauen keine Kopien.

Code: `apps/marketing/src/components/v2/trieb.ts` (Geometrie), `branch.tsx` (Trieb, Blüte, Knospe).

Formen in CSS (`clip-path: path()`) stammen aus `trieb.ts`. Nutzen zwei Abschnitte denselben Weg, steht er als `--bmd-path-drop` bzw. `--bmd-path-title` in `tokens.module.css`. Gerade Keile sind nur noch für den Unterstrich des Aktions-Links und für lange senkrechte Stämme erlaubt.

## Äste (v4)

| Variante | Dicke Ursprung → Spitze | Einsatz | CSS-Token |
|---|---|---|---|
| Stamm | 15 → 6 | Ebene 1, Abschnitts-Stamm, Wurzelkragen | `--bmd-branch-1` / `--bmd-branch-1-tip` |
| Ast | 8 → 3 | Ebene 2, Ansatz zu einem Titel | `--bmd-branch-2` / `--bmd-branch-2-tip` |
| Zweig | 4,5 → 1 | Ebene 3, Ranke, Wurzelspitze, Listenzeichen, Link-Keil | `--bmd-branch-3` / `--bmd-branch-3-tip` |

| Regel | Wert |
|---|---|
| Maße | Design-Einheiten in SVG-Maps (skalieren mit der Map), CSS-px bei Ornamenten |
| Farben | zwei: `bark` (Ruhe) und `bloom` (der eine Akzentpfad). `bark-hi` entfällt an Ästen |
| Fokus | wie Signatur: Akzent, 1,3-fache Dicke, Wortfarbe |
| Verjüngung | läuft ein Ast über mehrere Stationen, teilen sich die Stationen die Strecke Ursprung → Spitze. Keine Zwischenwerte als neue Variante |
| Map-Ausnahme Vision | die drei Hauptäste zeigen die Reife durch Dicke und nutzen eigene Werte (Ursprung / Wortanfang / Spitze, Einheiten): heute nutzbar 18 / 15 / 12 · Pilot 11 / 7 / 5 · in Prüfung 9 / 5,5 / 4. Am Handy läuft derselbe Stamm senkrecht: 14 → 11 → 7 → 5 px. Gilt nur in der Vision-Map |
| Formen | zwei: Biegung (ein Weg aus `trieb.ts`, je Variante genau ein CSS-`path()`) und gerader Keil. Dazu Blüte, Knospe, offene Spitze |
| Linien | `soil` 1 px nur an Header und im Karten-Rand. Boden-Linie 2 px `bark` nur in Vision und Footer |

## Akzent (v4)

| Regel | Wert |
|---|---|
| Orange (`bloom`, `bloom-hi`) | nur an drei Stellen: **Primäraktion**, **Fokus** (Fokusring, Hover, gewählter oder offener Zustand) und **ein Akzent je Abschnitt** |
| Ein Akzent | genau ein Pfad: Ast + Wort + ggf. Quellzeile. Er zeigt einen Zustand oder einen Hauptweg. Ohne solchen Grund hat der Abschnitt keinen Akzent |
| Blüte | nur Hero (Fokus) und Vision („heute nutzbar“) |
| Randnotiz | `ink-3`, nie Akzent |
| H1 | beide Zeilen in `ink`; die zweite unterscheidet sich nur durch Kursive 400. Das hängende `#` bleibt `bloom` (Signatur, zählt zum Hero-Akzent) |
| Header-Aktion | solange der Hero unter dem Header sichtbar ist: Sekundärknopf. Danach Primärknopf. Ohne JavaScript bleibt sie Sekundärknopf |
| Header-Auslöser | `IntersectionObserver` auf `[data-hero]` (keine Scroll-Handler, keine Layout-Reads). Übergang nur Farbe, 150 ms; reduced motion ohne Übergang |
| Verboten | Orange als Zierde, als Flächenton, als Randnotiz, als Icon-Farbe |

## Knöpfe und Links (v4)

Zwei Knöpfe. Links zählen getrennt. Eine dritte Knopfform gibt es nicht.

| Stil | Ruhe | Hover | Maße | Einsatz |
|---|---|---|---|---|
| Primär | Fläche `bloom`, Text `on-bloom` | Fläche `bloom-hi` | Höhe `--bmd-control` 3rem, innen 1.5rem, Radius 4 px, 17 px / 700 | höchstens eine je Ansicht |
| Sekundär | Rand 1 px `bark`, Fläche transparent, Text `ink` | Rand und Text `bloom-hi` | wie Primär | zweite Aktion neben Primär, Abschnittsaktion, ruhiger Header |
| Aktions-Link | Text `ink` 700, Keil-Unterstrich (Zweig) `bark`, Abstand 8 px unter der Grundlinie | Wort `bloom-hi`, Keil `bloom` | Trefferhöhe ≥ 2.75rem | Weiterlesen in Listen und Spalten |
| Text-Link | im Satz: Unterstrich 1 px `bark`, 4 px Abstand. In Navigation und Footer: ohne Unterstrich, `ink-2` | `bloom-hi` | Navigation ≥ 2.75rem, Footer ab 768 px ≥ 2.25rem | Fließtext, Navigation, Footer, Issue-Nummern |

| Zustand | Regel für alle |
|---|---|
| Fokus | 2 px `bloom-hi`, 3 px Abstand, Radius 4 px |
| Druck | Knöpfe und Aktions-Link `scale(.96)`, 100 ms. Ganze Flächen-Links `scale(.98)` |
| Übergang | nur Farbe, 150 ms. Hover nur bei `(hover: hover) and (pointer: fine)` |

Reiter, FAQ-Frage und Map-Wort sind Inhaltsschalter, keine Knopfstile. Sie nutzen Serif, Ast und Akzent für den gewählten Zustand.

## Karte (v4): das Blatt

Genau eine Kartenform. Sie umschließt nur ein **Artefakt** oder **aufgeklappten Zusatzinhalt**.

| Regel | Wert |
|---|---|
| Fläche | `--bmd-leaf` (= `raised`) |
| Rand | 1 px `soil` |
| Radius | `--bmd-radius-leaf` 0.75rem (12 px) |
| Innenabstand | 1rem, ab 640 px 1.5rem |
| Schatten | keiner |
| Einsatz | Markdown-Quelldatei, Aufnahme (ohne Innenabstand, Inhalt am Radius beschnitten), Aufklapp-Details |
| Nacht-Blatt | die Quelldatei darf in beiden Themen dunkel sein (`.night`). Form bleibt gleich |
| Verboten | Karten-Raster, Karte in Karte, Karte als Gliederung, Hover-Anheben |
| Abschnittsfläche | zwei: `ground` und `deep`, im Wechsel. Getrennt durch Raum und Fläche, nicht durch 1-px-Linien. Hero, Demo und Agenten-Hülle teilen `ground` (ein Erzählschritt), danach Wechsel: Vision (Nacht) · Pfade `ground` · Fälle `deep` · Vorlagen `ground` · Verfügbarkeit `deep` · FAQ `ground` · Registrieren `deep`; der Footer trennt sich mit der Boden-Linie. `/en` tauscht Registrieren und FAQ samt Fläche |

## Radien und Schatten (v4)

| Element | Radius |
|---|---|
| Knöpfe, Fokusring, `kbd` | `--bmd-radius` 4 px |
| Blatt | `--bmd-radius-leaf` 12 px |
| alles andere | 0 |
| Schatten | keine, auch nicht beim Hover. Tiefe entsteht durch Fläche und 1-px-Rand. Der Header nutzt Schleier und Unschärfe |

## Color (locked)

Neutrale Töne sind zur Markenfarbe getönt (Rinde, Hue 48–75). Ein Akzent. Hell und dunkel folgen dem Systemthema (`html.dark`), gleiche Rollen in beiden.

### Dunkel (`html.dark`)

| Rolle | Token | OKLCH | Hex | Einsatz |
|---|---|---|---|---|
| Fläche | `--bmd-ground` | 0.205 0.019 50 | #1e150f | Abschnitte, Header |
| Fläche tief | `--bmd-deep` | 0.172 0.016 48 | #160e0a | Vision |
| Fläche erhöht | `--bmd-raised` | 0.255 0.024 52 | #2c2018 | Blatt, Overlays |
| Text | `--bmd-ink` | 0.945 0.014 75 | #f2ece3 | Titel, Wörter |
| Text zweit | `--bmd-ink-2` | 0.86 0.022 70 | #dbcfc2 | Fließtext |
| Text dritt | `--bmd-ink-3` | 0.775 0.028 66 | #c3b3a4 | Meta, Quelle (nie Fließtext) |
| Trieb | `--bmd-bark` | 0.56 0.05 56 | #8c6d58 | Äste ohne Fokus (nur Grafik) |
| Trieb hell | `--bmd-bark-hi` | 0.70 0.058 62 | #b9977a | Ableger, Kelchblätter |
| Trennlinie | `--bmd-soil` | 0.345 0.028 52 | #45352c | Boden-Linie, Header-Kante (dekorativ) |
| Akzent | `--bmd-bloom` | 0.74 0.155 45 | #f98751 | Fokus, Primäraktion, Blüte |
| Akzent hell | `--bmd-bloom-hi` | 0.805 0.12 52 | #fda975 | Hover, Fokusring, Akzenttext |
| Auf Akzent | `--bmd-on-bloom` | 0.19 0.03 45 | #1f0f08 | Text auf `bloom` |

Statusfarben: keine. Status wird durch Wort, Dicke und Knospenform getragen.

### Gemessene Paare (WCAG 2 · APCA |Lc|)

| Paar | WCAG | Lc | Schwelle |
|---|---|---|---|
| ink / ground | 15,29 | 95 | ok |
| ink-2 / ground | 11,73 | 78 | ≥ 75 Fließtext |
| ink-3 / ground | 8,81 | 62 | ≥ 60 Nicht-Fließtext |
| ink / deep | 16,24 | 95 | ok |
| ink-2 / deep | 12,45 | 78 | ok |
| ink-3 / deep | 9,36 | 62 | ok |
| bloom / ground | 7,36 | 53 | nur große Wörter und Grafik |
| bloom-hi / ground | 9,50 | 66 | ok (Nicht-Fließtext) |
| on-bloom / bloom | 7,62 | 56 | ok (Button, 17 px fett) |
| bark / ground | 3,80 | 28 | ≥ 3:1 Grafik |

| Paar auf dem Blatt (`raised`) | dunkel WCAG | hell WCAG |
|---|---|---|
| ink | 13,48 | 16,79 |
| ink-2 | 10,34 | 10,99 |
| ink-3 | 7,77 | 6,94 |
| bloom-hi | 8,37 | 7,32 |
| bark (Grafik) | 3,35 | 4,73 |

### Hell (Standard)

Warmes Fast-Weiß (Chroma ≤ 0,009, kein Creme-Grund). Rinde und Akzent werden dunkler statt heller: „hi“ heißt in beiden Themen „mehr Kontrast zur Fläche“.

| Rolle | Token | OKLCH | Hex |
|---|---|---|---|
| Fläche | `--bmd-ground` | 0.985 0.004 62 | #fcf9f7 |
| Fläche tief | `--bmd-deep` | 0.955 0.009 62 | #f5efea |
| Fläche erhöht | `--bmd-raised` | 1 0 0 | #ffffff |
| Text | `--bmd-ink` | 0.235 0.028 50 | #291a12 |
| Text zweit | `--bmd-ink-2` | 0.36 0.034 52 | #4c382d |
| Text dritt | `--bmd-ink-3` | 0.47 0.038 55 | #6c5547 |
| Trieb | `--bmd-bark` | 0.56 0.058 56 | #8f6c53 |
| Trieb hell | `--bmd-bark-hi` | 0.49 0.062 56 | #7c573d |
| Trennlinie | `--bmd-soil` | 0.875 0.02 60 | #e0d3c9 |
| Akzent | `--bmd-bloom` | 0.54 0.162 39 | #b94314 |
| Akzent hell | `--bmd-bloom-hi` | 0.47 0.142 39 | #99350d |
| Auf Akzent | `--bmd-on-bloom` | 0.985 0.008 60 | #fef9f5 |

Dazu in beiden Themen: `--bmd-veil` (Header, Fläche mit 0,9 Deckkraft), `--bmd-glow` (Lichtfleck im Hero, hell 0,1 · dunkel 0,16).

| Paar (hell) | WCAG | Lc |
|---|---|---|
| ink / ground · deep | 16,02 · 14,72 | 100 · 95 |
| ink-2 / ground · deep | 10,48 · 9,64 | 92 · 86 |
| ink-3 / ground · deep | 6,62 · 6,08 | 81 · 75 |
| bloom / ground · deep | 5,17 · 4,75 | 73 · 67 |
| bloom-hi / ground · deep | 6,98 · 6,42 | 81 · 76 |
| on-bloom / bloom | 5,18 | 78 |
| on-bloom / bloom-hi | 7,00 | 86 |
| bark / ground · deep | 4,51 · 4,15 | 70 · 64 |
| bark-hi / ground · deep | 6,09 · 5,60 | 78 · 73 |

## Type (v4)

Serif (Alegreya) für Display, Titel, Zwischentitel und Map. Sans (Alegreya Sans) für Text und Bedienung. Mono nur für Markdown und Dateinamen.

| Rolle | Familie | Größe (Token `--bmd-size-*`) | Zeile | Tracking | Gewicht |
|---|---|---|---|---|---|
| display (H1) | Serif | `clamp(2.25rem, 10.8vw, 3.5rem)`, ab 73.75rem `clamp(4.25rem, min(5.9vw, 9.4svh), 5.75rem)` | 1.0 | −0.022em | 500, Zeile 2 kursiv 400 |
| title (H2) | Serif | `clamp(2.25rem, 1.25rem + 3.4vw, 4.25rem)` | 1.1 | −0.012em | 500 |
| heading (H3) | Serif | 1.75rem | 1.1 | −0.012em | 500 |
| subheading | Serif | 1.375rem | 1.25 | 0 | 500 |
| lede | Sans | 1.1875rem | 1.5 | 0 | 400 |
| note (Randnotiz) | Serif kursiv | 1.1875rem | 1.5 | 0 | 400 |
| body | Sans | 1.0625rem | 1.6 | 0 | 400, Aktion 700 |
| meta | Sans | 0.9375rem | 1.5 | 0 | 400 |
| source | Mono | 0.8125rem | 1.6 | 0 | 400, Dateiname 700 |

| Regel | Wert |
|---|---|
| Anzahl | 8 Größen (note teilt die Größe mit lede), 5 Zeilenhöhen (1.0 · 1.1 · 1.25 · 1.5 · 1.6), 3 Gewichte (400 · 500 · 700), 3 Laufweiten (−0.022 · −0.012 · 0) |
| Ein H2 | jeder Abschnitt nutzt `title`. Ausnahme Demo ab 73.75rem: `heading`, solange die Überschrift im ersten Bildschirm 1440×900 bleiben muss ([demo.md](demo.md)). Footer- und Spaltentitel nutzen subheading bzw. heading |
| Map-Wörter | Ausnahme, weil sie mit der Map skalieren: Ebene 1 · 2 · 3 = 35 · 30 · 24 Einheiten, Zeile 1.1, Gewicht 500. Gleiche Werte in Hero, Anwendungsfällen (Reiter 24) und Vision |
| Familien | drei. Lokal: `components/v2/fonts/*.woff2` (OFL, Subset Deutsch/Englisch, unter 40 KB, `fonts/subset.py`), `next/font/local`, `display: swap`. Die Konstanten in `fonts.ts` heißen wie die Familien (`bmdDisplay`, `bmdText`), sonst lädt `next dev --turbopack` Alegreya nicht |
| Umbruch | Titel `text-wrap: balance`, Absätze `pretty`. Zeilenlänge ≤ `--bmd-measure` 36rem |
| Untergrenze | 13 px. Keine Versalien-Eyebrows. Der Abschnittsname ist eine kursive Randnotiz |

## Scales (v4)

| Token | rem | px | typischer Einsatz |
|---|---|---|---|
| `--bmd-space-1` | 0.25 | 4 | Titel ↔ Randnotiz, Haarabstand |
| `--bmd-space-2` | 0.5 | 8 | innerhalb einer Gruppe |
| `--bmd-space-3` | 0.75 | 12 | Zeilenpaare, Icon ↔ Text |
| `--bmd-space-4` | 1 | 16 | Absatz ↔ Absatz, Titel ↔ Text |
| `--bmd-space-5` | 1.5 | 24 | Gruppe ↔ Aktion, Spaltenabstand mobil |
| `--bmd-space-6` | 2 | 32 | zwischen Gruppen |
| `--bmd-space-7` | 3 | 48 | Kopf ↔ Inhalt mobil, zwischen Listeneinträgen |
| `--bmd-space-8` | 4 | 64 | Kopf ↔ Inhalt breit, Spaltenabstand breit, Abschnitt mobil |
| `--bmd-space-9` | 6 | 96 | Abschnitt breit |
| `--bmd-space-10` | 8 | 128 | betonte Zäsur: vor und nach der Nacht-Fläche, ab 73.75rem |

| Regel | Wert |
|---|---|
| Werte | margin, padding und gap nur aus den zehn Stufen. 0 und `auto` sind frei |
| Gruppierung | Abstand zwischen Gruppen ≥ 2× Abstand innerhalb der Gruppe |
| Abschnitt | oben = unten: 4rem, ab 73.75rem 6rem. Eine Zäsur (8rem) nur an der Vision-Fläche. Ausnahme: Hero und Demo-Oberkante, damit die Demo-Überschrift im ersten Bildschirm 1440×900 bleibt |
| Kopf → Inhalt | `--bmd-head-gap`: 3rem, ab 73.75rem 4rem |
| Kante | eine Inhaltskante je Breite: `.wrap` (83rem; ab 73.75rem links 5rem Rinne für `#` und Stamm). Kein Abschnitt rückt seinen Titel ein |
| Seitenrand mobil | `--bmd-gutter` 1.25rem: einzige Ausnahme von der Skala, damit die schmale Map (350 Einheiten) bei 390 px 1:1 steht |
| Ornament-Maße | Positionen von Ästen und Map-Knoten folgen der Geometrie, nicht der Skala |
| Bedienhöhe | `--bmd-control` 3rem, `--bmd-hit` 2.75rem |
| Breakpoints | Layout 73.75rem · Spalten 768 px · Datei neben Map 640 px. Keine weiteren |

## Raster (organisch statt Karten)

| Layout-Familie | Abschnitt | Aufbau |
|---|---|---|
| Krone | Hero | H1 und Aktionen oben, darunter Datei links, Map wächst nach rechts |
| Gabel | Anwendungsfälle | Die vier Reiter sind vier Äste. Der gewählte wächst ohne Blüte weiter zur Map seiner Datei; die Datei liegt als Blatt darunter |
| Trieb | Vision | Ein Stamm von links nach rechts: heute → Pilot und in Prüfung → senkrechter Feld-Stamm mit vier offenen Ästen. Wurzeln = Voraussetzungen (Trieb, Kragen 20 Einheiten, Boden-Linie Trieb 2 px, auch am Handy) |
| Beleg | Demo | Aufnahme über die volle Inhaltsbreite, darunter die drei Belege auf einem dünnen Rinden-Trieb, darunter die Datei ([demo.md](demo.md)) |
| Weggabel | Pfade | Ein Trieb mit drei Ansätzen, je Weg ein Link ([pfade.md](pfade.md)) |
| Äste je Stand | Verfügbarkeit | Ein Trieb in der Rinne, drei Ansätze in den drei Ast-Stufen ([verfuegbarkeit.md](verfuegbarkeit.md)) |
| Knoten am Stamm | FAQ | Kopf links, Fragen am Stamm ([faq.md](faq.md)) |
| Auslauf | Registrieren | Ein kurzer Rinden-Trieb endet am Knopf ([registrieren.md](registrieren.md)) |
| Wurzelschicht | Footer | Boden-Linie, Wurzelkragen, vier Spalten ([footer.md](footer.md)) |

Verboten: Karten-Raster, Karten außerhalb von [Blatt](#karte-v4-das-blatt), gestrichelte Rahmen, Pill-Badges, nachgebaute App-Fenster, Schatten, zentrierte Textwände.

## Motion (locked)

| Regel | Wert |
|---|---|
| Kurve | `--bmd-grow: cubic-bezier(0.23, 1, 0.32, 1)` (starkes ease-out). Kein ease-in, kein Überschwingen |
| Wachstum | Maske läuft entlang der Mittellinie (`stroke-dashoffset`), vom Ursprung zur Spitze |
| Dauer | Stamm 560 ms · Äste 470 / 420 / 370 ms · Wort 320 ms · Blüte 460 ms · gesamt ≤ 1,8 s |
| Überlappung | Kind startet bei 55 % der Elterndauer, Geschwister +70 ms |
| Wort | Deckkraft 0 → 1 und 8 px in Wuchsrichtung |
| Blüte | `scale(.9)` + `rotate(-14deg)` + Deckkraft. Nie `scale(0)` |
| Wo | Wachstum nur in Hero, Vision und Anwendungsfälle. Ornamente in allen anderen Abschnitten stehen still |
| Auslöser | Hero beim Laden. Vision und Anwendungsfälle beim ersten Sichtkontakt, einmal |
| Reiterwechsel | Klick/Tap: neuer Teilbaum wächst in ≤ 700 ms. **Tastatur: sofort, ohne Wachstum** |
| Hover/Fokus | nur Farbe, 150 ms. Hover nur bei `(hover: hover) and (pointer: fine)` |
| Druck | `scale(.96)`, 100 ms |
| Bewegt sich nie | H1, Absätze, Aktionen, Quelle, Header. Keine Schleife, kein Schwanken, keine Parallaxe |
| Reduced motion | Endbild sofort. Nur Farbwechsel bleiben |

## Voice

Bestehende Texte unverändert. Du-Form, sachlich. Aktionsverben bleiben („Demo ohne Konto testen“, „Desktop herunterladen“, „Jetzt registrieren“, „Roadmap ansehen“).

## Außerhalb des Systems (bewusst offen)

| Punkt | Stand |
|---|---|
| Agenten-Abschnitt innen (Titel, Schritte, Aktionen) | noch alte Sprache; nur die Hülle ist neu ([agenten.md](agenten.md)) |
| Nicht gerenderte Komponenten (Workflow, Feature-Raster, LLM-Wiki, Obsidian, Local-first, Desktop) | unverändert |
| Agenten-Szene | Sperrzone, unverändert |
| Gedankenstrich im Hero-Absatz | Text unverändert (Inhaltsregel) |

Ausnahme Hell/Dunkel: Der Vision-Abschnitt und der Demo-Quelltext sind in beiden Systemthemen dunkel (Klasse `.night` in `tokens.module.css`).
