# Abschnitt Agenten `#agenten` (bindet an `DESIGN.md`)

| Punkt | Regel |
|---|---|
| Nutzer will | den Agenten-Ablauf verstehen (Inhalt unverändert) |
| Umfang | **nur die Hülle außen** (`v2/agent-hull.tsx`). `agent-workflow-section.tsx` und `bloom-agent-scene*` sind Sperrzone (PR #475) |
| Fläche | Grundfarbe wie `--bmd-ground`, als eigene Variable der Hülle (ohne `.ground`: keine Wirkung auf Fokusrahmen, Radius, Schrift, Szene). Keine Trennlinie |
| Außenfugen | oben = unten am äußeren Container: 4rem, ab 73.75rem 6rem (System). Innen unverändert |
| Offen | Innen (Titel, Schritte, Buttons, Beispielrollen) bleibt alte Sprache, bis die Avatar-Session fertig ist |
| Motion | keine |
