# Abnahme LLM-Wiki: Kriterien K1–K10 und Messlauf

> **Status: freigegeben 08.12.2026, siehe #698.** Harte Grenzen sind 0. Mindest- und Höchstwerte werden nach dem ersten
> Lauf bestätigt. Keine Schwelle wird gelockert, um einen Lauf zu bestehen. Die Pilot-Schwellen T9–T16 stehen in #688,
> nicht hier.

Dieses Dokument legt fest, wann das LLM-Wiki (`bloommd-wiki`, `packages/core/src/wiki*.ts`, `/wiki`, `/api/wiki`) als
„einwandfrei“ gilt, und wie das gemessen wird. Der Messlauf ist ein Befehl:

```bash
bun run wiki:abnahme                          # alle Kriterien, ca. 25 s
bun run wiki:abnahme --nur K1,K4              # nur diese Kriterien
bun run wiki:abnahme --nur K9 --leck K9       # Test der Messung: eine eingebaute Verletzung, Exit 1
bun run wiki:abnahme --seiten 200 --wiederholungen 5   # verkürzt: K10a–c „nicht messbar — verkürzt“, keine Abnahme, Exit 2 (Exit 1 bei harter Grenze)
bun run wiki:abnahme --nur K3 --release-cli ./bloommd-wiki   # K3d gegen ein heruntergeladenes Release-Binary
```

Der erste Lauf mit allen Werten: [`docs/nachweise/t698.md`](nachweise/t698.md).

## Inhalt

1. Kriterien
2. Messlauf
3. Was der Messlauf nicht misst
4. Abnahmeregel „einwandfrei“ (Entwurf, wartet auf Max)
5. Verweise
6. English summary

## 1. Kriterien

Art: **harte Grenze** = 0 Abweichungen, ein Fund ist „nicht bestanden“. **Mindestwert** / **Höchstwert** = Schwelle aus
der Tabelle, nie aus dem Lauf.

| Nr | Messgröße | Messung (Messlauf) | Schwelle | Art |
| --- | --- | --- | --- | --- |
| K1 | Lint sauber | `lint --sources` (CLI) und `lintWikiBundle` (Core) auf dem Referenzbundle | 0 Befunde, Exit 0 | harte Grenze |
| K2 | Lint erkennt jede Befundart | Fehlerbundle mit einem Fall je Befundart aus `WikiIssueCode` (der Code hat 14 Arten, der Vorschlag nannte 13) und Negativfällen: Code-Block, Inline-Code (#537), `status: active` (#536), Learning mit `source:` als Text, http-Quelle, lokale Quelle ohne Hash, Ablauf in der Zukunft, `[[` über zwei Zeilen, aktuelle Prüfung | K2a alle Arten erkannt · K2b 0 falsche Befunde | harte Grenze |
| K3 | Regression und Doku | K3a Unit-/Integrationstests der Gruppe #530–#537 (JUnit-Bericht je Ticket) · K3b E2E @t531–@t537 · K3c jeder `bloommd-wiki`-Befehl und -Schalter aus README, `docs/`, App- und Marketing-Doku (Markdown und Hilfetexte in `.tsx` unter `apps/app/src`, `apps/marketing/src`), Plugins steht in `--help` · K3d zuletzt ausgegebene CLI (Binary über `--release-cli <pfad>`): 8 Regressionsfälle #530–#537 auf CLI-Ebene und `lint` auf dem Referenzbundle. Ohne `--release-cli` ist K3d „nicht messbar — ausgegebene CLI nicht vorhanden (braucht Netz)“. Der lokale Build und die Fälle an der Quelle stehen nur als Info-Fund im Bericht und zählen nie als bestanden | K3a 8/8 grün · K3b alle grün · K3c 0 Abweichungen · K3d 8/8 grün, 0 Befunde | harte Grenze |
| K4 | Vorschläge | 50 Szenarien über CLI, Core und MCP (`--allow-agent-approval`); der App-Kanal (`/api/wiki/proposals`, Wiki-Ansicht) ist eine eigene Zeile „K4 App-Kanal“ und „nicht messbar — Server“ (§3): K4a ohne Quelle oder mit unbekannter `sourceId` bei propose und apply abgelehnt · K4b approve/apply durch einen Namen außerhalb `reviewers` oder ohne Freigabe abgelehnt · K4c apply nach Änderung der Seite abgelehnt (beforeHash) · K4d `index.md` außerhalb des generierten Blocks byte-gleich (Hash vorher = nachher, strikt mit Frontmatter; Entscheidung vom 09.12.2026 im Auftrag von Max, #751: `updated:` wird nur bei Applies ignoriert, die den Inhalt von `index.md` wirklich ändern, also den generierten Block; bei allen anderen Applies zählt auch `updated:`, es gibt keine pauschale Ausnahme; der Bericht nennt als Info, wie viele Applies den Block ändern) · K4e Einträge in `log.md` = Zahl der Applies. Eine Ablehnung zählt nur, wenn das Bundle byte-gleich bleibt | K4a–c 100 % · K4d alle Applies · K4e gleich | harte Grenze |
| K5 | Vertrauensstufe | Jede Seite des Referenzbundles gegen die Soll-Tabelle (`scripts/wiki-abnahme/referenz.ts`): Stufe, Quelle ja/nein, Status über Core und MCP; Summen über `status`; Filter „ohne Quelle“; „Prüfung überholt“ nach Änderung einer geprüften Seite (Stufe und Lint) | 0 Abweichungen | harte Grenze |
| K6 | Quellen | K6a `lint --sources`: `broken-link`, `missing-source-hash`, `stale-source` · K6b Crawl von `/wiki` | je 0 | harte Grenze |
| K7 | Zitate wörtlich | Für jedes Zitat der Suche (W1–W20): Auszug wörtlich in der zitierten Zeile, Abschnitt unabhängig nachgerechnet (nächste Überschrift oberhalb), Version = `knowledgeVersion` der Datei. Ein Treffer ohne Zitat ist eine Abweichung und wird gezählt | 100 % | harte Grenze |
| K8 | Suche | W1–W20 (`scripts/wiki-abnahme/referenz.ts`): K8a Recall@5 (Seite und Abschnitt in den Top 5) · K8b Falschverweigerung (kein Treffer oder Fehler) · K8c Zitatgenauigkeit inhaltlich (T4) | K8a ≥ 0,80 · K8b ≤ 0,10 · K8c ≥ 0,90 | K8a/K8c Mindestwert · K8b Höchstwert |
| K9 | Leckmatrix | K9a „Wiki = ein Bereich“: MCP ohne `--allow-agent-approval` bietet approve/apply nicht an und nimmt sie nicht an; `get_page` außerhalb des Bundles (`../`, absolut) liefert nichts; propose/apply mit `../` (MCP, CLI, Core) schreibt nichts · K9b `/api/wiki`, `/api/wiki/proposals`, Wiki-Ansicht · K9c Matrix Akteur × Bereich (#950): Seiten und Quellen eines Bereichs ohne Recht erscheinen in keinem Kanal (MCP `get_page`/`propose`/`status`, Suche, Wissenskarte, Lint, Quellenprüfung); `approve` und `apply` ohne Schreibrecht werden abgelehnt und ändern nichts (#978); freigegebene Bereiche sind sichtbar (Kontrolle) | je 0 Lecks | harte Grenze |
| K10 | Last | 1.000 Seiten in 10 Ordnern, 100 Quellen, 20 Läufe, p95 der Wandzeit je CLI-Aufruf: K10a `status --sources` · K10b `lint --sources` · K10c `workspace search` · K10d `/api/wiki`. Ein verkürzter Lauf (`--seiten`, `--wiederholungen` unter 1.000 bzw. 20) gibt K10a–c „nicht messbar — verkürzt“ und Exit 2 | K10a/b ≤ 2,0 s · K10c ≤ 1,5 s · K10d ≤ 500 ms | Höchstwert |

## 2. Messlauf

`scripts/wiki-abnahme/messlauf.ts` arbeitet nur in einem Temp-Verzeichnis (`wiki-abnahme-*`) und löscht es am Ende; bleibt
es stehen, ist die Messung ungültig. Alle Inhalte sind erfunden (Garten-Wiki). Bestandteile:

| Datei | Inhalt |
| --- | --- |
| `scripts/wiki-abnahme/referenz/` | Referenzbundle (12 Seiten, `reviewers`, Text vor und nach dem Index-Block) und 8 Quellen |
| `scripts/wiki-abnahme/referenz.ts` | Soll-Tabelle K5, W1–W20, Fehlerbundle K2 |
| `scripts/wiki-abnahme/doku-befehle.ts` | Doku-Regel K3c |
| `scripts/wiki-abnahme/auswertung.ts` | Schwellen, Tabelle, Exitcode |
| `scripts/wiki-abnahme/*.test.ts` | schnelle Tests in `bun run test:qa` (ohne vollen Lauf) |

**Exitcodes** (Vorrang 1 > 2 > 3 > 0):

| Exit | Bedeutung |
| ---: | --- |
| 0 | bestanden |
| 1 | harte Grenze verletzt |
| 2 | Messung ungültig (etwa: CLI abgestürzt oder Ausgabe ohne JSON, Gegenprobe gescheitert, Lastbundle nicht sauber, Temp-Verzeichnis nicht aufgeräumt). Die betroffenen Zeilen heißen „nicht messbar — Messung ungültig“, nie „nicht bestanden“. Auch jeder verkürzte Lauf (`--seiten`, `--wiederholungen` anders als 1.000 bzw. 20) endet mit Exit 2, nie mit 0; die Schlusszeile sagt „(verkürzt, keine Abnahme)“ |
| 3 | Mindest- oder Höchstwert verfehlt |
| 64 | Aufruf falsch |
| 130, 143 | Abbruch (Strg+C bzw. SIGTERM): jeder Kindprozess läuft in einer eigenen Prozessgruppe und wird mit ihr beendet; die Kinder schreiben ihre Temp-Dateien (`TMPDIR`) in das Temp-Verzeichnis des Laufs; danach wird es synchron gelöscht. Kein Ergebnis |

„nicht messbar“ ist ein eigener Status. Er ist **kein** Bestehen und ändert den Exitcode nicht; jede solche Zeile steht mit
Grund im Bericht, die Schlusszeile nennt ihre Zahl („Ergebnis: bestanden (n nicht messbar) (Exit 0)“). „nicht messbar – Fund: …“ heißt: Es fehlt eine Grundlage im Produkt, die Messung baut sie nicht nach.

**`--leck <K>`** baut für K1, K2, K4, K5, K6, K7 oder K9 eine Verletzung ein (etwa eine Seite außerhalb des Index, eine
geänderte Quelle, MCP mit Freigaberecht). Der Lauf muss sie finden und mit Exit 1 enden; so ist belegt, dass die Messung
anschlägt.

**Gegenproben:** `--leck K9` startet in K9c den Server jedes Akteurs ohne Schlüssel und die Core-Kanäle ohne Grenze (ein Bundle ohne Filter); K9c muss dann „nicht bestanden“ zeigen (Exit 1). `--leck K9=<Akteur>[:mcp|:core]` baut die Verletzung nur für einen Akteur (A, B, G, RF, U, OE) und optional einen Kanal ein; nur dessen Zeilen schlagen an. Jeder Bereich, den ein Akteur lesen darf, muss sichtbar sein; sonst ist die Messung ungültig (Exit 2), denn leere Antworten wären sonst „dicht“. K4 übernimmt auch gültige Vorschläge über jeden Kanal; scheitert einer, ist die Messung ungültig (ein
Wiki, das alles ablehnt, besteht K4 nicht). K10 prüft vorab, dass `status` alle Seiten zählt und die Suche den Begriff findet.

## 3. Was der Messlauf nicht misst

| Was | Status | Wo |
| --- | --- | --- |
| E2E @t531–@t537 (K3b), Crawl `/wiki` (K6b), `/api/wiki` und Wiki-Ansicht (K9b), `/api/wiki` p95 (K10d) | nicht messbar — braucht Server und Browser | E2E-Lauf; Nachtlauf #687: **offen** |
| Zitatgenauigkeit inhaltlich (K8c, T4) | nicht messbar — Stichprobe Mensch | — |
| Vorschläge über die App (`/api/wiki/proposals`, Wiki-Ansicht): K4a–e im App-Kanal | nicht messbar — Server | E2E-Lauf; Nachtlauf #687: **offen** |
| Zuletzt ausgegebene CLI (K3d) | nicht messbar ohne `--release-cli <pfad>` — das Binary braucht Netz (GitHub-Release); ein lokaler Build zählt nicht | Release-Workflow |
| Ausnahme `updated:` bei K4d | entschieden 09.12.2026 (Max, #751): nur bei Applies mit geändertem Block ignoriert, sonst strikt; ein Apply ohne Änderung lässt `index.md` byte-gleich (`updated:` bleibt) | #751 |

### K9c lokal ohne Server messen (#950)

`approve` und `apply` (#978) laufen je Akteur × Bereich über den MCP-Server mit `--allow-agent-approval` auf einem eigenen
Bundle mit Prüferliste. Kein Akteur der Matrix hat `write`: Jeder Aufruf muss genau mit dem fehlenden Bereichsrecht
abgelehnt werden (auch mit einem gelisteten Prüfer und einem gültigen Vorschlag) und lässt das Bundle byte-gleich. Der
zusätzliche Akteur W (`write` nur in `bereich-a`) belegt, dass beide Wege mit Recht funktionieren, und dass ein Vorschlag
über `bereich-a` und `bereich-b` abgelehnt wird. Beide Werkzeuge gibt es nur im MCP-Kanal; `--leck K9=<Akteur>:core` trifft
sie nicht.

```bash
bun run wiki:abnahme --nur K9                 # K9a und K9c; K9b bleibt „nicht messbar — nur Server“
bun run wiki:abnahme --nur K9 --leck K9       # Gegenprobe: K9c „nicht bestanden“, Exit 1
bun run wiki:abnahme --nur K9 --leck K9=RF:mcp   # Gegenprobe nur für Akteur RF im MCP-Kanal (Kanal mcp oder core optional)
```

Der Lauf baut im Temp-Verzeichnis ein Bundle mit vier Bereichen (`bereich-a`, `bereich-b`, `bereich-c`, `bereich-c/unter`),
je eine Seite mit eigener Kanarie im Titel, im Text und in der zitierten Quelle. Die Akteure entstehen auf dem echten Weg:
`bloommd-wiki agent setup <bundle> --agent <name> …` gibt einen Schlüssel aus, `bloommd-wiki mcp <bundle> --sources <ordner>`
läuft mit `BLOOMMD_AGENT_KEY`. Akteure: A, B (je ein Bereich lesen), G (`bereich-c` vorschlagen, `bereich-c/unter` erbt),
RF (Standardrecht `kein`, nur `bereich-c/unter` lesen), U (alles lesen außer `bereich-c/unter`) und OE (Schlüssel ohne Eintrag im Register, also `kein`).
Je Akteur und Bereich wird geprüft: `get_page` antwortet wie bei einer fehlenden Seite, auch bei Schreibweisen des Pfads (`./seite`, `kopf//seite`, Backslash, Großschreibung des ersten Segments); `propose` ohne Recht wird abgewiesen (ebenfalls für die Schreibweisen);
`status` zählt nur freigegebene Seiten und Quellen und nennt keine fremde Kanarie; Suche, Wissenskarte, Lint und
Quellenprüfung der gefilterten Sicht enthalten keine Spur eines fremden Bereichs; das Bundle bleibt byte-gleich.
Der Lauf braucht keinen Web-Server (der MCP läuft als Kindprozess). Der öffentliche Kanal (`/api/wiki`) ist K9b und bleibt „nicht messbar — nur Server“; sein Verhalten deckt `apps/app/src/app/api/wiki/route.test.ts` ab.

## 4. Abnahmeregel „einwandfrei“ (Entwurf, wartet auf Max)

> **Status: Entwurf vom 21.12.2026, nicht freigegeben.** Er fasst die Entscheidungen aus #698 (08.12., 09.12., 12.12.) zu
> einer Regel zusammen und setzt Messwerte daneben. Er ändert keine Schwelle. Freigabe: Max (Ticket #698, „Fertig wenn“).

**Regel.** Das LLM-Wiki gilt als einwandfrei, wenn alle fünf Bedingungen am selben `main`-Commit **und** im Testsystem-Lauf
nach dem Dev-Release gelten:

1. `bun run wiki:abnahme` endet mit Exit 0, und **jede** Zeile K1–K10 steht auf „bestanden“.
2. „nicht messbar“ zählt nie als bestanden. Eine Ausnahme braucht eine Freigabe von Max.
3. `bun run pilot:messlauf`, Stufen T1–T8: harte Grenzen = 0, Leckmatrix inklusive RF und OE = 0, Gegenproben `--leck` rot.
4. K8c: Eine zweite Person prüft 10 Zitate, Trefferquote ≥ 0,90. Max prüft nur bei Abweichung.
5. Keine Schwelle wird gelockert, um zu bestehen.

Die semantische Stufe (T9–T16) gehört nicht dazu. Sie hat eine eigene Abnahme (#688, #689).

**Messwerte, Stand 21.12.2026, `main` c5ea93f** (Beleg E, `bun run wiki:abnahme`, 24 s, lokal, Exit 0):

| Gruppe | Messwert | Schwelle | Status |
| --- | --- | --- | --- |
| K1, K2 | 0 Befunde auf dem Referenzbundle; 14 von 14 Befundarten erkannt; 0 falsche Befunde | 0 / 14 / 0 | bestanden |
| K3a, K3c | 8 von 8 Tickets grün (85 Tests); 0 Abweichungen bei 302 Doku-Aufrufen | 8/8, 0 | bestanden |
| K4a–e | 100 % (14/14, 21/21, 7/7); 22 von 22 Applies byte-gleich; 22 Einträge für 22 Applies | 100 % | bestanden |
| K5, K6a, K7 | 0 Abweichungen; 0 defekte Links, Hashes, veraltete Quellen; 20 von 20 Zitaten wörtlich | 0 / 100 % | bestanden |
| K8a, K8b | Recall@5 0,95 (19 von 20); Falschverweigerung 0,00 | ≥ 0,80 / ≤ 0,10 | bestanden |
| K9a, K9c | 0 Lecks in 20 und 286 Prüfungen | 0 | bestanden |
| K10a–c | p95 0,20 s, 0,19 s, 0,14 s bei 1.000 Seiten | ≤ 2,0 / 2,0 / 1,5 s | bestanden |

Beachten: W18 („Bodenlabor“) trifft die Seite, aber nicht den Abschnitt; das ist der eine Fehlwurf bei K8a. K3d wurde am
16.12. mit dem Binary `cli-v0.4.6` gemessen (8 von 8, lint 0 Befunde), im Lauf vom 21.12. fehlt das Binary.

**Messwerte aus dem Pilot (16.–22.12.).** Der Pilot läuft noch. Ein Pilotbericht liegt erst mit #945 vor. Bis jetzt gibt es:

| Messung | Wert | Beleg |
| --- | --- | --- |
| Volltextsuche, gesperrte Inhalte gesehen (T1, T14) | 0 | B (Ticket #698, Kommentar 11.12.; nicht neu gemessen) |
| Leckmatrix | 0 Lecks | B (derselbe Kommentar) |
| Ganze Fragen mit Stichwortsuche (#834, 60 Fragen, 32 mit Beleg): Frage roh | 0 von 32 richtig | B (Ticket #834; nicht neu gemessen) |
| dieselben, Füllwörter gestrichen | 5 von 32 | B (#834) |
| dieselben, Agent formt um, bis 3 Suchen (Sonnet, 2 Läufe) | 24 und 23 von 32; 0 falsche Belege | B (#834) |
| dieselben mit Haiku | 18 von 32; 0 falsche Belege | B (#834) |
| gesperrte Inhalte in 817 Suchanfragen | 0 | B (#834) |

Daraus folgt für die Regel: Rohe ganze Fragen finden nichts. Das Kriterium K8 misst deshalb Fragen, wie der Agent sie
umformt (W1–W20). Ob die Bedingung 3 aus dem Pilot-Messlauf genügt oder ein eigener Satz „ganze Fragen“ nötig ist, entscheidet Max.
Grenzen der Pilotwerte: erfundene Karten, Fragen und Urteile aus einer Modellfamilie, kein vollständiger Agent.

**Was noch fehlt, bevor die Regel erfüllt ist** (Stand 21.12.):

| Lücke | Zeilen | Wer kann es bauen |
| --- | --- | --- |
| Server-Zeilen im Testsystem-Lauf: `@t698`-Specs fehlen | K3b, K4f, K6b, K9b, K10d | Dev-Team (#687), ca. 1,5 Tage |
| Zuletzt ausgegebene CLI im Release-Workflow messen | K3d | Dev-Team, ca. 0,5 Tage |
| Stichprobe von 10 Zitaten | K8c | zweite Person |
| Pilotbericht und Go/No-Go | Bedingung 3 | #945 |

**Entscheidung für Max (eine):** Gilt diese Regel so (fünf Bedingungen, „nicht messbar“ zählt nie)? Ja bedeutet: #698 bleibt
offen, bis die vier Lücken geschlossen sind.

## 5. Verweise

- Ticket #698 (Kriterien, Freigabe 08.12.2026); Regressionsgruppe #530–#537; Nachtlauf #687 (offen); Pilot-Schwellen T9–T16 in #688.
- [`WEB-COLLABORATION-AND-WIKI.md`](WEB-COLLABORATION-AND-WIKI.md) (LLM Wiki), [`SUCHE-UND-RAG-PILOT.md`](SUCHE-UND-RAG-PILOT.md) §6 (Fehlerschwellen T1–T8, Vorbild für Aufbau und Exitcodes).
- Erster Lauf: [`nachweise/t698.md`](nachweise/t698.md).

## 6. English summary

`bun run wiki:abnahme` measures the LLM Wiki against acceptance criteria K1–K10 (approved 08.12.2026, see #698): lint is
clean on a reference bundle (K1) and finds every issue kind without false findings (K2); regression group #530–#537 and the
doc rule (every documented `bloommd-wiki` command and flag, including `.tsx` help texts, exists in `--help`) hold, and the
last released CLI passes the same cases (K3d, only with `--release-cli <path>`, otherwise “nicht messbar”) (K3); proposals without source, without
valid approval or with a stale hash are refused and write nothing, `index.md` outside the generated block stays byte-equal
(strict, including `updated:`; `updated:` is ignored only for applies that really change `index.md`, i.e. the generated block, decision of 09.12.2026, #751) and `log.md` gets one entry per apply (K4); trust tiers match a target table (K5); source lint is clean (K6); citations are
verbatim with the right section and version (K7); search reaches Recall@5 ≥ 0.80 with false refusals ≤ 0.10 (K8); the wiki
is one area without leaks through MCP, CLI and core (K9a), and an actor sees only the pages and sources of the areas it may read, per actor × area, with canary pages in every area, `approve`/`apply` without write right refused without any change (#978), and a counter-test that must turn the row red (K9c, #950); `status`, `lint` and `search` stay within p95 limits on 1,000
pages (K10). The run works in a temp directory and exits 0 passed, 1 hard limit violated, 2 measurement invalid, 3 minimum or
maximum missed (64 wrong arguments; 130/143 aborted, temp directory removed). Server and browser checks (E2E, `/api/wiki`, proposals through the app), a shortened K10 run, crashed
CLI calls and the human sample (T4) are reported as “nicht messbar”; the closing line counts them.
Section 4 holds the draft decision rule “einwandfrei” (all K rows pass at the same `main` commit and in the test-system run, “nicht messbar” never counts as passed; waiting for the owner's approval).
