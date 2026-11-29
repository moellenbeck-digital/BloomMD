# Abschnitt Demo `#produkt-demo` (bindet an `DESIGN.md`)

| Punkt | Regel |
|---|---|
| Nutzer will | sehen, dass ein gezogener Ast die Markdown-Datei ändert |
| Layout-Familie | Beleg: echte Aufnahme über die volle Inhaltsbreite, darunter der Trieb mit den drei Belegen, darunter die Datei |
| Reihenfolge | DOM = Lesefolge auf jeder Breite: Titel, Satz, Aufnahme, Pause, Belege, Datei |
| Erster Bildschirm | Bei 1440×900 steht die Überschrift darin, die Aufnahme beginnt darunter (LCP-Element bleibt) |
| Verboten hier | Fensterrahmen, Karten außer dem Blatt, Häkchen-Pillen, Schatten |
| Titel | Rolle `title` wie jedes H2. Ausnahme ab 73.75rem: Rolle `heading` (28 px, 1.1, −0.012em). Grund: bei 1440×900 endet die Überschrift mit `title` (68 px) bei 918 px (en, eine Zeile) bzw. 993 px (de, zwei Zeilen), mit `heading` bei 874 px. Sie bleibt LCP-Element und bewegt sich nie. Offen für Max: Regel „im ersten Bildschirm“ lockern, dann `title` auf jeder Breite |
| Datei | Blatt (12 px, 1 px `soil`, Fläche `raised`, Innenabstand 1rem / 1.5rem), in beiden Themen dunkel, höchstens `--bmd-measure`. Gleiche linke Kante wie die Aufnahme. Rolle `source` 13/1.6, `#`-Zeilen in `ink` |
| Aufnahme | Blatt ohne Innenabstand: 12 px, 1 px `soil` in beiden Themen, volle Inhaltsbreite, 16:9 fest (kein Layout-Sprung). Neue Aufnahme ohne Dev-Abzeichen: Issue #497 |
| Pause | Textknopf ≥ 44 px unter der Aufnahme: „Aufnahme anhalten“ / „Aufnahme abspielen“ |
| Trieb | spitz zulaufend (7 → 1), Rinde, kein Akzent. Ab 640 px waagerecht mit zwei Ablegern zu den Belegen, darunter gebogener Stamm links mit Ansätzen |
| Akzent | keiner in Ruhe; nur Fokusring und Hover des Pause-Knopfs |
| Motion | beim ersten Sichtkontakt: Trieb wächst (nur `transform`, 560 ms), Wörter folgen (Deckkraft + 8 px) |
| Reduced motion | Aufnahme startet nicht und steht auf dem letzten Bild; Trieb sofort fertig |
| Ohne JavaScript | Aufnahme mit Browser-Bedienelementen (kein `autoPlay`), kein eigener Knopf; Trieb fertig |
| Texte | unverändert |
| Abstände | Titel ↔ Satz 16 px, Satz → Aufnahme `--bmd-head-gap`, Belege → Datei 48 px |
