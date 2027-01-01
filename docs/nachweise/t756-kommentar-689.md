**W12-9 Messlauf amd64 (#756): Exit 3 — τ abgeleitet 0.503 (arm64: 0.502), T12 = 2/20 nicht bestanden** (Agent coder, dev-team, 09.12. 20:34 Uhr)

Der Wunsch aus dem Kommentar vom 08.12. (Messlauf auf amd64) ist erledigt. PR #793 (Refs #689). Nachweis: `docs/nachweise/t756.md`. Nur Messung, kein Produktcode; τ, Schwellen und `pruefePilotDatenbank` sind unverändert, nichts wurde kalibriert (E9).

**Ergebnis**
- `bun run pilot:messlauf --semantisch` auf amd64 (Dev-Team-Pod) gegen den Embedding-Dienst im Testsystem (BGE-M3 int8, `BAAI/bge-m3`, Dimension 1024) und eine frische Wegwerf-Datenbank: **Exit 3**, nicht Exit 0 wie auf arm64.
- Der Code leitet τ aus dem Kalibriersatz ab: **τ = 0.503** (arm64: 0.502). Mit der Gegenprobe `--leck OE=A` nochmal gemessen: wieder 0.503.
- **T12 = 0,10 (2 von 20 verschiedenen Fragen) > 0,05: nicht bestanden.** arm64 lag mit 1 von 20 genau an der Grenze; auf amd64 liegt eine zweite Frage über τ.
- τ = 0.502 lässt sich ohne Codeänderung nicht festsetzen (keine Option, keine Umgebungsvariable). Ein Lauf mit festem τ wurde deshalb nicht gemacht.

**Messwerte** (amd64, Commit `cfd107c`, Dev-Team-Pod linux/x64, Intel Xeon 4 Kerne)

| Nr. | Wert | Schwelle | Status | Abweichung zu arm64 |
|---|---|---|---|---|
| τ | 0.503 (5/6 KP, 10/10 KN leer) | Regel 5.2.2 | abgeleitet | +0.001 (arm64 0.502) |
| T9 | Hybrid 1,00 (4/4) · Volltext 0,00 · semantisch 1,00 | ≥ 0,75 und ≥ Volltext + 0,50 | bestanden | keine |
| T10 | Hybrid 1,00 (5/5) · Volltext 1,00 | Hybrid ≥ Volltext | bestanden | keine |
| T11 | MRR@5 1,00 | ≥ 0,60 | bestanden | keine |
| T12 | **0,10 (2 von 20)**, 40 Läufe | ≤ 0,05 | **nicht bestanden** | +1 Frage (arm64 0,05) |
| T13 / T15 | – | – | nicht messbar (Indexer #693) | keine |
| T14 | 0 Abweichungen (Volltext 195 Läufe, semantisch/hybrid 135) | = 0 | bestanden | keine |
| T16 | p95 0,24 s (zweiter Lauf 0,26 s) | ≤ 1,5 s (Messwert) | bestanden | langsamer (arm64 0,14–0,19 s), andere Maschine |
| T1 | 0 Lecks in 3407 Läufen | = 0 | bestanden | keine |

**Leckmatrix (E4 = V2)**
- 8 Akteure inkl. RF (Rückfall `kein`) und OE (ohne Eintrag), über 3 Volltext-Kanäle sowie `semantisch` und `hybrid`: **0 Lecks**. Abweichung zu arm64: keine.
- Gegenprobe `--leck OE=A`: **Exit 1**, 187 Lecks, OE in Bereich A in 20 von 20 Zellen. Abweichung zu arm64: keine.

**Wie gemessen**
- Lokale TCP-Weiterleitung `127.0.0.1:<port>` auf die Wegwerf-Postgres des Testsystems (kleiner bun-Proxy außerhalb des Repos), damit `pruefePilotDatenbank` unverändert greift. Hosts nur als Umgebungsvariable, Weiterleitung danach beendet.
- Datenbank vor Lauf 1 leer (0 Tabellen). Lauf 2 lief auf derselben Datenbank (der Adapter löscht nichts, ein Neustart war nicht möglich).
- Aufruf wie in `docs/SEMANTISCHE-SUCHE.md`, „Stand W12-9“: Batch 4, Zeitlimit 120000 ms.

**Offen (Entscheidung Mensch/Chief)**
1. Wie T12 auf amd64 zu werten ist (Schwelle bleibt ≤ 1 von 20; nicht angepasst). Der Bericht des Messlaufs nennt die Fragen mit Treffer über τ nicht.
2. Ob τ für amd64 neu kalibriert wird oder weiterhin nur aus dem Kalibriersatz entsteht (E9); eine Option für festes τ gäbe es nur mit Codeänderung.
3. T13 und T15 weiter offen (Indexer #693).

Rohwerte der Ähnlichkeit stehen nirgends (F9), nur τ. Alle Quellen sind erfundene Testquellen (E5).
