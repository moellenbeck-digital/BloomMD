# Abschnitt Demo `#produkt-demo` (bindet an `DESIGN.md`)

| Punkt | Regel |
|---|---|
| Nutzer will | sehen, dass ein gezogener Ast die Markdown-Datei ändert |
| Layout-Familie | Beleg: echte Aufnahme über die volle Inhaltsbreite, darunter der Trieb mit den drei Belegen, darunter die Datei |
| Reihenfolge | DOM = Lesefolge auf jeder Breite: Titel, Satz, Aufnahme, Pause, Belege, Datei |
| Erster Bildschirm | Bei 1440×900 steht die Überschrift darin, die Aufnahme beginnt darunter (LCP-Element bleibt) |
| Verboten hier | Fensterrahmen, Karten, Häkchen-Pillen, Schatten |
| Titel | Alegreya, eine Zeile ab 73.75rem, `clamp(2.25rem, 1.6rem + 1.6vw, 3rem)`. Er bleibt im ersten Bildschirm 1440×900 (LCP-Element der Seite) und bewegt sich nie |
| Datei | Mono wie im Hero, Dateiname + Formatwort, `#`-Zeilen in `ink`. Dunkle Fläche, höchstens 40rem, Innenabstand 1.25rem, ab 640 px 2rem |
| Aufnahme | ohne Rahmen, Radius 4 px, 16:9 fest (kein Layout-Sprung) |
| Pause | Textknopf ≥ 44 px unter der Aufnahme: „Aufnahme anhalten“ / „Aufnahme abspielen“ |
| Trieb | spitz zulaufend (7 → 1), Rinde, kein Akzent. Ab 640 px waagerecht mit zwei Ablegern zu den Belegen, darunter gebogener Stamm links mit Ansätzen |
| Akzent | keiner in Ruhe; nur Fokusring und Hover des Pause-Knopfs |
| Motion | beim ersten Sichtkontakt: Trieb wächst (nur `transform`, 560 ms), Wörter folgen (Deckkraft + 8 px) |
| Reduced motion | Aufnahme startet nicht und steht auf dem letzten Bild; Trieb sofort fertig |
| Ohne JavaScript | Aufnahme mit `autoPlay` und Browser-Bedienelementen, kein eigener Knopf; Trieb fertig |
| Texte | unverändert |
