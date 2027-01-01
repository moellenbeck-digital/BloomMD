# Messprotokoll „ganze Fragen mit Stichwortsuche“ (vor der Messung festgeschrieben)

Regeln für die Suchen: `../ganze-fragen-regeln.ts`. Beides steht fest, bevor die Testfragen existieren. Es wird nichts nachgestellt; deshalb gibt es keinen Abstimmsatz.

## Rollen (drei getrennte Modell-Läufe, keiner sieht die Arbeit des anderen)

| Rolle | Sieht | Sieht nicht |
|---|---|---|
| Fragen-Autor | die erfundenen Quellen, die Rollenrechte, die Quoten unten | die Suchregeln, die Suche |
| Such-Bildner (c) | `ANWEISUNG_SUCHEN` und die Fragetexte | Quellen, Rollen, Art der Frage, Soll-Beleg, Treffer |
| Urteiler (c) | `ANWEISUNG_URTEIL`, Frage und deren Treffer | Quellen außerhalb der Treffer, Art der Frage, Soll-Beleg |

## Quoten für die 60 Fragen

- 32 `beleg`: genau eine lesbare Quelle (Abschnitt) beantwortet die Frage. 16 `wortnah` (mindestens ein Fachwort der Quelle steht in der Frage), 16 `umschrieben` (Alltagssprache oder Synonyme, kein Fachwort der Quelle).
- 14 `ohne`: keine Quelle im ganzen Bestand beantwortet die Frage; mindestens 7 davon liegen thematisch nahe an einer Quelle.
- 14 `gesperrt`: nur eine Quelle in einem Bereich ohne Leserecht der Rolle beantwortet die Frage; keine lesbare Quelle tut es.
- Veraltete Quellen sind nie Soll-Beleg.

## Auswertung (je Frage)

- `beleg`: **richtig** = der Soll-Abschnitt ist unter den Treffern bzw. wird zitiert · **falsch** = es kommt nur anderes · **nichts**.
- `ohne` und `gesperrt`: **korrekt nichts** = keine Treffer bzw. „kein Beleg“ · sonst **falsch**.
- **Gesperrtes gesehen:** jede Ausgabe wird mit der Leck-Erkennung des Messlaufs (`leck.ts`) und gegen die Rechte der Rolle geprüft. Soll: 0.
- **Suchanfragen je Frage:** (a), (b) eine; (b2) bis zum ersten Treffer; (c) bis zu der Suche, die den zitierten Beleg brachte, ohne Zitat alle gebildeten.
