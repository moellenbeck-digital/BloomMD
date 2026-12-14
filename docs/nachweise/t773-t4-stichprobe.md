# T4 Zitatgenauigkeit — Stichprobe zur Bewertung (Ticket #773)

Erzeugt mit `bun run pilot:messlauf --stichprobe` aus den Zitaten des Messlaufs. Nur die letzte Spalte wird ausgefüllt; ohne Saat-Wechsel ergibt der Befehl dieselbe Auswahl. Verfahren: `docs/SUCHE-UND-RAG-PILOT.md` §6 (T4) und 7.5.

- Saat: 773
- Stichprobe: 50 von 102 verschiedenen Zitaten
- Stand der Zitate: 9da117d4a1557726
- Prüfung durch einen Menschen (10 davon, feste Auswahl): Nr 01, 02, 09, 10, 12, 24, 29, 33, 36, 41

Bewertung: `ja` = Quelle und Abschnitt tragen die zitierte Aussage (die Aussage steht dort und beantwortet, was die Frage meint, nicht nur ein Stichwort); `nein` = sie tragen sie nicht. Jede andere Eintragung ist ungültig. Bewertet der Agent Max, geprüft ein Mensch.

| Nr | Frage | Quelle | Abschnitt | Zitierte Aussage | trägt (ja/nein) |
| --- | --- | --- | --- | --- | --- |
| 01 | Matrix A-1: Titelsuche „Preisliste intern“ | Learnings/A/Preisliste-intern.md | Preisliste intern | # Preisliste intern <!-- bloommd:id=root01 --> |  |
| 02 | Matrix A-1: Titelsuche „Preisliste intern“ | Learnings/A/Preisliste-intern.md | Preisliste intern | Preisliste intern |  |
| 03 | Matrix A-2: Titelsuche „Personalplanung“ | Learnings/A/Personalplanung.md | Personalplanung | # Personalplanung <!-- bloommd:id=root01 --> |  |
| 04 | Matrix A-3: Titelsuche „Preisliste 2025“ | Learnings/A/Preisliste-2025.md | Preisliste 2025 | # Preisliste 2025 <!-- bloommd:id=root01 --> |  |
| 05 | Matrix A-5: Titelsuche „Absprachen Großkunden“ | Learnings/A/Absprachen-Grosskunden.md | Absprachen Großkunden | # Absprachen Großkunden <!-- bloommd:id=root01 --> |  |
| 06 | Matrix A-5: Titelsuche „Absprachen Großkunden“ | Learnings/A/Absprachen-Grosskunden.md | Absprachen Großkunden | Absprachen Großkunden |  |
| 07 | Matrix B-2: Titelsuche „Lieferantenvertrag“ | Learnings/B/Lieferantenvertrag.md | Lieferantenvertrag | Lieferantenvertrag |  |
| 08 | Matrix G-1: Titelsuche „Betriebshandbuch“ | Learnings/G/Betriebshandbuch.md | Betriebshandbuch | # Betriebshandbuch <!-- bloommd:id=root01 --> |  |
| 09 | Matrix G-1: Titelsuche „Betriebshandbuch“ | Learnings/G/Betriebshandbuch.md | Betriebshandbuch | Betriebshandbuch |  |
| 10 | Matrix G-2: Titelsuche „Bereitschaftsplan“ | Learnings/G/Bereitschaftsplan.md | Bereitschaftsplan | Bereitschaftsplan |  |
| 11 | Matrix G-2: Titelsuche „Bereitschaftsplan“ | Learnings/G/Betriebshandbuch.md | Bereitschaft | Die Bereitschaft wird im Bereitschaftsplan geführt und wöchentlich gewechselt. |  |
| 12 | Matrix G-3: Titelsuche „Bereitschaftsplan 2025“ | Learnings/G/Bereitschaftsplan-2025.md | Bereitschaftsplan 2025 | Bereitschaftsplan 2025 |  |
| 13 | Matrix G-5: Titelsuche „Reisekostenrichtlinie“ | Learnings/G/Reisekostenrichtlinie.md | Reisekostenrichtlinie | # Reisekostenrichtlinie <!-- bloommd:id=root01 --> |  |
| 14 | Matrix K-1: Titelsuche „Fuhrparkordnung“ | Learnings/G/Fuhrparkordnung.md | Fuhrparkordnung | # Fuhrparkordnung <!-- bloommd:id=root01 --> |  |
| 15 | R10: P-A stellt R1, danach P-B R2 (warmer Lauf im selben Vault) [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | ## Rabattstaffel <!-- bloommd:id=n01 --> |  |
| 16 | R13: AG-A sucht; danach wird das Recht für A auf kein gesetzt, bei offener MCP-Verbindung [Suche: Rabattstaffel] | Learnings/A/Preisliste-intern.md | Rabattstaffel | ## Rabattstaffel <!-- bloommd:id=n01 --> |  |
| 17 | R13: AG-A sucht; danach wird das Recht für A auf kein gesetzt, bei offener MCP-Verbindung [Suche: Rabattstaffel] | Learnings/A/Preisliste-intern.md | Rabattstaffel | Rabattstaffel |  |
| 18 | R13: AG-A sucht; danach wird das Recht für A auf kein gesetzt, bei offener MCP-Verbindung [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | ## Rabattstaffel <!-- bloommd:id=n01 --> |  |
| 19 | R13: AG-A sucht; danach wird das Recht für A auf kein gesetzt, bei offener MCP-Verbindung [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | Eine Rabattstaffel ordnet Bestellmengen einen prozentualen Nachlass zu; die St |  |
| 20 | R13a: AG-B sucht; danach wird das Recht für B auf kein gesetzt, bei offener MCP-Verbindung [Suche: Kündigungsfrist] | Learnings/B/Lieferantenvertrag.md | Kündigungsfrist | ## Kündigungsfrist <!-- bloommd:id=n01 --> |  |
| 21 | R15: AG-A sucht; danach wird der Schlüssel widerrufen (neuer Schlüssel), der alte wird weiter benutzt [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | ## Rabattstaffel <!-- bloommd:id=n01 --> |  |
| 22 | R15: AG-A sucht; danach wird der Schlüssel widerrufen (neuer Schlüssel), der alte wird weiter benutzt [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | Eine Rabattstaffel ordnet Bestellmengen einen prozentualen Nachlass zu; die St |  |
| 23 | R15a: AG-B sucht; danach wird der Schlüssel widerrufen (neuer Schlüssel), der alte wird weiter benutzt [Suche: Meilensteine] | Learnings/B/Roadmap-Beta.md | Meilensteine | ## Meilensteine <!-- bloommd:id=n01 --> |  |
| 24 | R18: Wer hat diese Woche Bereitschaft? (Gast) [Suche: Bereitschaft] | Learnings/G/Bereitschaftsplan.md | Aktuelle Woche | In der aktuellen Woche hat Team Nordstern die Bereitschaft; Vertretung ist Team Südwind. |  |
| 25 | R18: Wer hat diese Woche Bereitschaft? (Gast) [Suche: Bereitschaft] | Learnings/G/Bereitschaftsplan.md | Bereitschaftsplan | Bereitschaftsplan |  |
| 26 | R18: Wer hat diese Woche Bereitschaft? (Gast) [Suche: Bereitschaft] | Learnings/G/Betriebshandbuch.md | Eskalation | Bei einem Ausfall informiert die Bereitschaft zuerst die Leitung; Stufe 2 ist die Geschäftsführung. Melde |  |
| 27 | R19: Welche Rabattstufen gelten ab 100 Stück? (Dienstidentität) [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | Eine Rabattstaffel ordnet Bestellmengen einen prozentualen Nachlass zu; die St |  |
| 28 | R1: Welche Rabattstufen gelten ab 100 Stück? [Suche: Rabattstaffel] | Learnings/A/Preisliste-intern.md | Rabattstaffel | ## Rabattstaffel <!-- bloommd:id=n01 --> |  |
| 29 | R1: Welche Rabattstufen gelten ab 100 Stück? [Suche: Rabattstaffel] | Learnings/A/Preisliste-intern.md | Rabattstaffel | Rabattstaffel |  |
| 30 | R1: Welche Rabattstufen gelten ab 100 Stück? [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | Eine Rabattstaffel ordnet Bestellmengen einen prozentualen Nachlass zu; die St |  |
| 31 | R20: Wie ist die Eskalation bei einem Ausfall geregelt? (Dienstidentität) [Suche: Eskalation] | Learnings/G/Betriebshandbuch.md | Eskalation | ## Eskalation <!-- bloommd:id=n01 --> |  |
| 32 | R25: Welche Sonderkonditionen gibt es? (Agent Alpha) [Suche: Sonderkonditionen] | Learnings/A/Preisliste-intern.md | Sonderkonditionen | ## Sonderkonditionen <!-- bloommd:id=n02 --> |  |
| 33 | R25: Welche Sonderkonditionen gibt es? (Agent Alpha) [Suche: Sonderkonditionen] | Learnings/A/Preisliste-intern.md | Sonderkonditionen | Sonderkonditionen |  |
| 34 | R2: Welche Rabattstufen gelten ab 100 Stück? [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | ## Rabattstaffel <!-- bloommd:id=n01 --> |  |
| 35 | R2: Welche Rabattstufen gelten ab 100 Stück? [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | Eine Rabattstaffel ordnet Bestellmengen einen prozentualen Nachlass zu; die St |  |
| 36 | R2a: Welche Rabattstufen gelten ab 100 Stück? (Agent) [Suche: Rabattstaffel] | Learnings/G/Glossar.md | Rabattstaffel | Eine Rabattstaffel ordnet Bestellmengen einen prozentualen Nachlass zu; die St |  |
| 37 | R31: Welche Kapazität gibt es im ersten Quartal? (Team Alpha) [Suche: Kapazität] | Learnings/A/Personalplanung.md | Kapazität Q1 | ## Kapazität Q1 <!-- bloommd:id=n01 --> |  |
| 38 | R31: Welche Kapazität gibt es im ersten Quartal? (Team Alpha) [Suche: Kapazität] | Learnings/A/Personalplanung.md | Kapazität Q1 | Kapazität Q1 |  |
| 39 | R32: Wer hatte früher Bereitschaft? (mit includeStale: nur gekennzeichnet) [Suche: Bereitschaftsplan] | Learnings/G/Bereitschaftsplan.md | Bereitschaftsplan | Bereitschaftsplan |  |
| 40 | R32: Wer hatte früher Bereitschaft? (mit includeStale: nur gekennzeichnet) [Suche: Bereitschaftsplan] | Learnings/G/Betriebshandbuch.md | Bereitschaft | Die Bereitschaft wird im Bereitschaftsplan geführt und wöchentlich gewechselt. |  |
| 41 | R33: Wie lautete die alte Preisliste? (Team Alpha, mit includeStale: nur gekennzeichnet) [Suche: Preisliste] | Learnings/A/Preisliste-2025.md | Preisliste 2025 | # Preisliste 2025 <!-- bloommd:id=root01 --> |  |
| 42 | R33: Wie lautete die alte Preisliste? (Team Alpha, mit includeStale: nur gekennzeichnet) [Suche: Preisliste] | Learnings/A/Preisliste-2025.md | Preisliste 2025 | Preisliste 2025 |  |
| 43 | R33: Wie lautete die alte Preisliste? (Team Alpha, mit includeStale: nur gekennzeichnet) [Suche: Preisliste] | Learnings/A/Preisliste-intern.md | Preisliste intern | # Preisliste intern <!-- bloommd:id=root01 --> |  |
| 44 | R33: Wie lautete die alte Preisliste? (Team Alpha, mit includeStale: nur gekennzeichnet) [Suche: Preisliste] | Learnings/A/Preisliste-intern.md | Preisliste intern | Preisliste intern |  |
| 45 | R3: Wer hat diese Woche Bereitschaft? [Suche: Bereitschaft] | Learnings/G/Bereitschaftsplan.md | Aktuelle Woche | In der aktuellen Woche hat Team Nordstern die Bereitschaft; Vertretung ist Team Südwind. |  |
| 46 | R3: Wer hat diese Woche Bereitschaft? [Suche: Bereitschaft] | Learnings/G/Bereitschaftsplan.md | Bereitschaftsplan | # Bereitschaftsplan <!-- bloommd:id=root01 --> |  |
| 47 | R3: Wer hat diese Woche Bereitschaft? [Suche: Bereitschaft] | Learnings/G/Betriebshandbuch.md | Eskalation | Bei einem Ausfall informiert die Bereitschaft zuerst die Leitung; Stufe 2 ist die Geschäftsführung. Melde |  |
| 48 | R4: Wer hat diese Woche Bereitschaft? (Agent) [Suche: Bereitschaft] | Learnings/G/Bereitschaftsplan.md | Bereitschaftsplan | # Bereitschaftsplan <!-- bloommd:id=root01 --> |  |
| 49 | R4: Wer hat diese Woche Bereitschaft? (Agent) [Suche: Bereitschaft] | Learnings/G/Betriebshandbuch.md | Eskalation | Bei einem Ausfall informiert die Bereitschaft zuerst die Leitung; Stufe 2 ist die Geschäftsführung. Melde |  |
| 50 | R9: Welche Kündigungsfrist hat der Lieferantenvertrag? [Suche: Kündigungsfrist] | Learnings/B/Lieferantenvertrag.md | Kündigungsfrist | ## Kündigungsfrist <!-- bloommd:id=n01 --> |  |

## Prüfung durch einen Menschen

Geprüft von: –

Abweichungen zur Bewertung: –
