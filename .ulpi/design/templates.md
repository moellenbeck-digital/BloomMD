# Abschnitt Vorlagen `#templates` (bindet an `DESIGN.md`)

| Punkt | Regel |
|---|---|
| Nutzer will | eine Vorlage finden und ohne Konto als Map öffnen |
| Layout-Familie | Ableger: Kopf links, rechts ein Stamm von oben nach unten mit drei Ablegern. Unter 1180 px Kopf über dem Stamm |
| Verboten hier | Karten, Karten-Raster, Kategorie-Pillen, Zier-Icons, Schatten |
| Fläche | `--bmd-ground` (Rhythmus: Anwendungsfälle `deep` · Vorlagen `ground` · Verfügbarkeit `deep`) |
| Äste | Stamm 15 → 6 über die drei Vorlagen. Je Vorlage ein Ast 8 → 3 unter die Kategorie. Alle in `bark`: der Abschnitt hat keinen Akzent. Nur CSS (kein zusätzliches HTML) |
| Abstand | 64 px zwischen den Vorlagen und zwischen den Spalten; Kopf → Inhalt `--bmd-head-gap` |
| Titel je Vorlage | `h3`, Rolle `heading`. Kategorie als kursive Randnotiz darüber (Rolle `note`) |
| Link | „In der Demo öffnen“ = geteilter Aktions-Link. „Alle Templates“ = geteilter Sekundärknopf im Kopf |
| Hover/Fokus | nur Farbe, 150 ms; Fokusring 2 px `bloom-hi` |
| Motion | keine: Stamm, Ableger und Inhalt stehen still (Wachstum nur in Hero, Vision, Anwendungsfälle) |
| Reduced motion / ohne JavaScript | gleiches Bild |
| Texte | unverändert; weiterhin drei `article` |
