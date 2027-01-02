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
4. Verweise
5. English summary
6. Server-Zeilen: E2E-Lauf und Testsystem
7. K8c: zehn Zitate durch einen Menschen prüfen
8. Abnahmeregel „einwandfrei“ (Entwurf)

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
| E2E @t531–@t537 (K3b), Crawl `/wiki` (K6b), `/api/wiki` und Wiki-Ansicht (K9b), `/api/wiki` p95 (K10d), App-Kanal der Vorschläge (K4f) | ohne `--e2e-bericht`: nicht messbar — braucht Server und Browser. Mit Bericht: bestanden / nicht bestanden / nicht messbar je Zeile, siehe §6 | E2E-Lauf in `full-e2e` (CI, grün gemessen); Nachtlauf #687 gegen das Testsystem: misst K3b, K6b, K9b nur mit Wiki-Konfiguration, sonst „nicht messbar“ mit Grund |
| Zitatgenauigkeit inhaltlich (K8c, T4) | nicht messbar — Stichprobe Mensch | — |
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
Der Lauf braucht keinen Web-Server (der MCP läuft als Kindprozess). Der öffentliche Kanal (`/api/wiki`) ist K9b und bleibt ohne `--e2e-bericht` „nicht messbar — nur Server“; sein Verhalten deckt `apps/app/src/app/api/wiki/route.test.ts` ab.

## 4. Verweise

- Ticket #698 (Kriterien, Freigabe 08.12.2026); Regressionsgruppe #530–#537; Nachtlauf #687 (offen); Pilot-Schwellen T9–T16 in #688.
- [`WEB-COLLABORATION-AND-WIKI.md`](WEB-COLLABORATION-AND-WIKI.md) (LLM Wiki), [`SUCHE-UND-RAG-PILOT.md`](SUCHE-UND-RAG-PILOT.md) §6 (Fehlerschwellen T1–T8, Vorbild für Aufbau und Exitcodes).
- Erster Lauf: [`nachweise/t698.md`](nachweise/t698.md).

## 5. English summary

`bun run wiki:abnahme` measures the LLM Wiki against acceptance criteria K1–K10 (approved 08.12.2026, see #698): lint is
clean on a reference bundle (K1) and finds every issue kind without false findings (K2); regression group #530–#537 and the
doc rule (every documented `bloommd-wiki` command and flag, including `.tsx` help texts, exists in `--help`) hold, and the
last released CLI passes the same cases (K3d, only with `--release-cli <path>`, otherwise “nicht messbar”) (K3); proposals without source, without
valid approval or with a stale hash are refused and write nothing, `index.md` outside the generated block stays byte-equal
(strict, including `updated:`; `updated:` is ignored only for applies that really change `index.md`, i.e. the generated block, decision of 09.12.2026, #751) and `log.md` gets one entry per apply (K4); trust tiers match a target table (K5); source lint is clean (K6); citations are
verbatim with the right section and version (K7); search reaches Recall@5 ≥ 0.80 with false refusals ≤ 0.10 (K8); the wiki
is one area without leaks through MCP, CLI and core (K9a), and an actor sees only the pages and sources of the areas it may read, per actor × area, with canary pages in every area, `approve`/`apply` without write right refused without any change (#978), and a counter-test that must turn the row red (K9c, #950); `status`, `lint` and `search` stay within p95 limits on 1,000
pages (K10). The run works in a temp directory and exits 0 passed, 1 hard limit violated, 2 measurement invalid, 3 minimum or
maximum missed (64 wrong arguments; 130/143 aborted, temp directory removed). Server and browser checks (E2E, `/api/wiki`, proposals through the app: rows K3b, K4f, K6b, K9b, K10d) are “nicht messbar” unless `--e2e-bericht <playwright-json>` supplies the report of `wiki-abnahme-t698.spec.ts`; a skipped or missing case is never a pass (§6). A shortened K10 run, crashed
CLI calls and the human sample (T4) are reported as “nicht messbar”; the closing line counts them.

## 6. Server-Zeilen: E2E-Lauf und Testsystem

Fünf Zeilen brauchen einen Server und einen Browser: K3b, K4f, K6b, K9b, K10d. Ihre Fälle stehen in
`apps/app/e2e/wiki-abnahme-t698.spec.ts` (Tag `@t698`, ein Fall je Zeile, Titel `@t698 <Zeile> …`). Der Messlauf liest den
Playwright-JSON-Bericht und zeigt je Zeile **bestanden**, **nicht bestanden** oder **nicht messbar — <Grund>**:

```bash
cd apps/app && PLAYWRIGHT_SERVER_MODE=production PLAYWRIGHT_JSON_OUTPUT_NAME=/tmp/t698.json \
  bun run test:e2e:wiki-abnahme-t698 --reporter=list,json          # eigener Server (Port 3315), eigene Bestände
cd ../.. && bun run wiki:abnahme --nur K3,K4,K6,K9,K10 --e2e-bericht /tmp/t698.json --e2e-bericht <t533-bericht.json>
```

`--e2e-bericht` darf mehrfach stehen (die Berichte werden zusammengeführt). Ohne die Option bleiben die fünf Zeilen „nicht
messbar“ (Exit-Code und Schwellen ändern sich nicht). Ein fehlender, doppelter oder übersprungener Fall ist nie „bestanden“.

| Zeile | Fall | Schwelle (harte Grenze, nie im Bericht) |
| --- | --- | --- |
| K3b | alle Fälle @t531–@t537 im Bericht grün, 36 Fälle in sieben Specs; die zwei Review-Ansicht-Fälle (@t533 K1–K3) liefert der eigene Bericht von `playwright.wiki-proposals-t533.config.ts` | 36 von 36 grün |
| K4f | App-Kanal `/api/wiki/proposals/[id]/approve`: ohne Quelle 422 · fremder Prüfer 403 · geänderte Seite 409 · gültiger Vorschlag 200, Seite geschrieben, `index.md` außerhalb des Blocks gleich, `log.md` genau +1; bei Ablehnung Wiki byte-gleich; Wiki-Ansicht (Wiki → Vorschläge) zeigt für den Vorschlag ohne Quelle „No source cited for …“ und sperrt „Freigeben“ | 0 Abweichungen |
| K6b | alle freigegebenen Seiten aus `/api/wiki` (`sourceMode` muss `live` sein): mindestens 1 Verweis und 1 Zitat geprüft, die Markierungsseite hat ≥ 3 auflösbare Verweise; 0 Vorschauen `missing`/`unsafe`, 0 Zitate unbekannt/geändert/fehlend; `/wiki` zeigt die Suche und 0 `wiki-reference-missing`/`-unsafe` | = 0 defekt, > 0 geprüft |
| K9b | nur wenn gesperrte Bereiche nachweislich vorhanden sind: `/api/wiki` nennt nur freigegebene Bereiche; keine Spur der gesperrten Bereiche `ablaeufe`, `glossar`, `learnings`; `/api/wiki/proposals` ohne Sitzung 401 oder 404; `/wiki` ohne Spur. Alle Bereiche freigegeben (`*`) oder Bestand fehlt: „nicht messbar“ | = 0 |
| K10d | mindestens 1.000 sichtbare Seiten (der Bestand zeigt genau 1.000), 20 Aufrufe nacheinander, p95 nach Rang (der 19. Wert) | ≤ 500 ms |

Verweise im Wiki gelten **relativ zum Bundle**, nicht zur Seite (`describeResource`): `./konzepte/fruchtfolge.md` löst auf, `./ernte-planen.md` auf einer Seite in `ablaeufe/` zeigt auf
`<Bundle>/ernte-planen.md` und gilt als `missing`. Die Referenzseite `ablaeufe/kompost-wenden.md` enthält so einen Verweis. Er stört K6b nicht, weil `ablaeufe` gesperrt ist; würde
ein Betreiber `ablaeufe` freigeben, wäre K6b zu Recht rot.

### Prüfung der Berichte

Jeder Bericht trägt in `config.metadata.t698` Commit, Ziel, Zeitpunkt und Ort (`lokal` oder `testsystem`; `e2e/wiki-abnahme-t698-metadata.ts`, gesetzt in den drei Configs). `wiki:abnahme --e2e-bericht`
setzt alle fünf Zeilen auf **„nicht messbar — Messung ungültig“** (Exit 2, Grund unter „Messung ungültig“), wenn: eine Angabe fehlt · der Commit nicht der des Messlaufs ist (`git rev-parse HEAD`) ·
Berichte verschiedene Commits oder Orte mischen (lokal und Testsystem) · Testsystem-Berichte verschiedene Ziele nennen · der Zeitpunkt älter als 24 Stunden ist oder in der Zukunft liegt ·
`errors[]` im Bericht nicht leer ist. Mit `--e2e-streng` (CI) ist außerdem jede Zeile, die nicht „bestanden“ ist, ein Fehler: „nicht messbar“ wird dort zu Exit 2.

### Ein Bestand, eine Konfiguration (eigener Lauf und Testsystem)

Ein einziger Bestand genügt für K6b, K9b und K10d; K3b und K4f laufen im eigenen Lauf mit demselben Bestand. Aufbau (Generator `apps/app/e2e/wiki-abnahme-t698-paths.ts`, `prepareT698`):

| Teil | Inhalt |
| --- | --- |
| Referenzbundle | `scripts/wiki-abnahme/referenz/bundle`: 12 Seiten, davon 5 in `konzepte` (freigegeben) und 7 in `ablaeufe` (4), `glossar` (1), `learnings` (2) (gesperrt) |
| Markierungsseite | `konzepte/t698-bestand.md` mit 5 Verweisen (Wiki-Link, 2 Seiten im Bundle, Datei `konzepte/t698-anhang.txt`, externe Adresse) und dem Satz „Vorhanden und gesperrt: ablaeufe, glossar, learnings.“ — daran erkennt die Spec am Testsystem den Bestand |
| Lastseiten | 994 Seiten in `konzepte/last/ordner-0` … `ordner-9`, je Seite 5 Abschnitte und 1 von 100 Quellen (`last-q-<n>.md`, mit `contentHash`) |
| Summe | `/api/wiki` zeigt im freigegebenen Bereich genau 5 + 1 + 994 = **1.000 Seiten**; 7 weitere Seiten sind gesperrt |
| Quellen | Quellen des Referenzbundles (`scripts/wiki-abnahme/referenz/quellen`) und `last-q-0.md` … `last-q-99.md` in einem Ordner |

Env-Konfiguration, für den eigenen Lauf in `playwright.wiki-abnahme-t698.config.ts` gesetzt, für das Testsystem so zu setzen:

| Art | Name | Wert | Zeilen |
| --- | --- | --- | --- |
| Env (Test) | `PLAYWRIGHT_BASE_URL` | URL des Testsystems | alle |
| Env (Test) | `PLAYWRIGHT_T698_FREIGEGEBENE_BEREICHE` | `konzepte` (muss gleich `BLOOMMD_WIKI_PUBLIC_AREAS` sein) | K9b |
| Env (System) | `BLOOMMD_WIKI_PUBLIC` | `1` (sonst antwortet `/api/wiki` mit 404: K6b, K9b, K10d „nicht messbar“) | K6b, K9b, K10d |
| Env (System) | `BLOOMMD_WIKI_PUBLIC_AREAS` | `konzepte` (`*` macht K9b „nicht messbar“: nichts gesperrt) | K9b |
| Env (System) | `BLOOMMD_WIKI_DIR` | Ordner des Bestands (persistent, lesbar) | K6b, K9b, K10d |
| Env (System) | `BLOOMMD_WIKI_SOURCES_DIR` | Ordner der Quellen (persistent, lesbar; ohne ihn ist `sourceMode` nicht `live`, K6b „nicht messbar“) | K6b |
| Env (System) | `BLOOMMD_REQUIRE_AUTH=1`, `BLOOMMD_E2E_AUTH_BYPASS=1`, `BLOOMMD_E2E_TEST_MODE=1`, `BLOOMMD_LOCAL_DEPLOYMENT=1` | Testmodus (wie `playwright.testsystem.config.ts`) | alle |
| Env (System, nur eigener Lauf) | `BLOOMMD_WIKI_PROPOSALS_DIR` | schreibbarer Ordner für Vorschläge | K4f |

Befehl am Testsystem (ein Lauf, ein Bericht): `cd apps/app && PLAYWRIGHT_BASE_URL=<Testsystem> PLAYWRIGHT_T698_FREIGEGEBENE_BEREICHE=konzepte PLAYWRIGHT_JSON_OUTPUT_NAME=/tmp/t698-ts.json bunx playwright test -c playwright.testsystem.config.ts --grep @t698 --reporter=list,json`,
danach `bun run wiki:abnahme --nur K3,K4,K6,K9,K10 --e2e-bericht /tmp/t698-ts.json`.

**Was am Testsystem messbar ist:** K6b, K9b, K10d in einem Lauf mit demselben Bestand. **Nur lokal messbar:** K3b und K4f.
- K4f legt Vorschläge in `BLOOMMD_WIKI_PROPOSALS_DIR` an und liest und stellt den Wiki-Ordner wieder her; ein fremdes Testsystem gibt dem Test dieses Dateizugriff nicht.
- K3b braucht die zwei Fälle @t533 K1–K3 (Review-Ansicht): sie schreiben Vorschläge und Seiten in Ordner des Servers, und `playwright.testsystem.config.ts` schließt `wiki-proposals-t533.spec.ts` aus. Am Testsystem laufen 34 von 36 Fällen; der Marker-Fall `@t698 K3b` ist dort „nicht messbar“, nie grün.

Am Testsystem ist „gesperrt und vorhanden“ nur über die Markierungsseite belegt (sie nennt die gesperrten Bereiche), nicht an den Dateien; lokal prüft die Spec zusätzlich die 7 Dateien (Stufe N, nicht E).

Der Lauf löscht nur den eigenen Unterordner `bloommd-e2e-t698` von `BLOOMMD_T698_DIR` (Standard: Temp-Verzeichnis), nie `BLOOMMD_T698_DIR` selbst. Er erwartet **39 bestanden, 0 übersprungen** (34 Fälle der sechs Specs + 5 Fälle @t698); `ci.yml` prüft die Zahl streng.

Kein Deploy und keine Änderung am Testsystem gehören zu diesem Ticket: die Tabelle sagt, was es braucht, nicht, dass es das hat.

## 7. K8c: zehn Zitate durch einen Menschen prüfen

Stichprobe erzeugen (feste Auswahl mit Saat 698, nie vorausgefüllt):
```sh
bun run wiki:abnahme --nur K8 --stichprobe /tmp/wiki-k8c-stichprobe.md
```
Die Zieldatei darf noch nicht existieren. Pro Eintrag stehen Frage, zu prüfende
Aussage, wörtlicher Ausschnitt, Quelle und Abschnitt. Pflicht: den eigenen Namen
hinter `Geprüft von:` eintragen (ohne Namen ist K8c „nicht messbar“). Danach nur hinter
`Bewertung:` `Ja` oder `Nein` eintragen. Prüfen, ob das Zitat die Frage inhaltlich beantwortet
und die Quelle die Aussage trägt. Nicht nur das Suchwort prüfen.

Ausgefüllte Datei auswerten:
```sh
bun run wiki:abnahme --nur K8 --bewertung /tmp/wiki-k8c-stichprobe.md
```
Mindestens 9 von 10 Ja bestehen K8c. Leere oder ungültige Felder sind
„nicht messbar“; das ist kein Bestehen. Geänderte Aussagen oder ein anderer
Suchstand machen die alte Datei ebenfalls nicht messbar. Für den vollständigen
Messlauf `--nur K8` weglassen.

## 8. Abnahmeregel „einwandfrei“ (Entwurf)

> **Status: Entwurf, Stand 29.12.2026, nicht freigegeben.** Er ändert keine Schwelle. Freigabe: Eigentümer, in Ticket #698.

**Regel.** Das LLM-Wiki gilt als einwandfrei, wenn alle Bedingungen am selben `main`-Commit gelten:

1. `bun run wiki:abnahme` endet mit Exit 0, und jede Zeile K1–K10 steht auf „bestanden“.
2. Die fünf Server-Zeilen (K3b, K4f, K6b, K9b, K10d) misst die CI im Job `e2e-core` mit `--e2e-streng`.
3. K8c: Eine zweite Person prüft zehn Zitate (§7). Der Eigentümer prüft nur bei Abweichung.
4. „Nicht messbar“ zählt nie als bestanden. Eine Ausnahme braucht eine Freigabe des Eigentümers.
5. Keine Schwelle wird gelockert, um zu bestehen.

Bedingung 2 hat der Eigentümer am 29.12.2026 entschieden. Sie ersetzt den Beschluss vom 12.12. (Messung im Testsystem). Grund: K3b und K4f sind am Testsystem nicht
messbar (§6), die Regel wäre dort nie erfüllbar. Die CI misst dagegen alle fünf Zeilen.
Die semantische Stufe und der Pilot haben eigene Abnahmen (#688, #689, #945) und gehören nicht zu dieser Regel.

**Messwerte**

| Zeilen | Messwert | Beleg |
| --- | --- | --- |
| K1, K2 | 0 Befunde; 14 von 14 Befundarten erkannt; 0 falsche Befunde | lokal, `7a8005f`, 29.12. |
| K3a, K3c | 8 von 8 Tickets grün (85 Tests); 0 Abweichungen bei 313 Doku-Aufrufen | lokal, `7a8005f` |
| K4a–e | 14/14, 21/21, 7/7; 22 von 22 Applies byte-gleich; 22 Log-Einträge | lokal, `7a8005f` |
| K5, K6a, K7 | 0 Abweichungen; 20 von 20 Zitaten wörtlich | lokal, `7a8005f` |
| K8a, K8b | Recall@5 1,00 (20 von 20); Falschverweigerung 0,00 | lokal, `7a8005f` |
| K9a, K9c | 0 Lecks in 20 und 510 Prüfungen | lokal, `7a8005f` |
| K10a–c | p95 0,91 s, 0,50 s, 0,50 s bei 1.000 Seiten (Rechner war dabei anderweitig belastet) | lokal, `7a8005f` |
| K3d | 8 von 8 Fällen grün, lint 0 Befunde; selbst gebaute CLI 0.8.0-develop.83, noch nicht ausgegeben | lokal, `7a8005f` |
| K3b | 36 von 36 Fällen grün | CI, `7a8005f`, Lauf 52556826347 |
| K4f, K6b, K9b | 0 Abweichungen, 0 defekte Verweise, 0 Lecks | CI, derselbe Lauf |
| K10d | p95 207 ms (Grenze 500 ms) | CI, derselbe Lauf |

**Was noch fehlt**

| Lücke | Stand | Wer |
| --- | --- | --- |
| K3d: zuletzt ausgegebene CLI | der Release-Workflow misst sie vor dem Veröffentlichen; letzte Ausgabe ist `cli-v0.4.6` vom 11.12., eine neue steht aus | Eigentümer |
| K8c: zehn Zitate | Stichprobe lässt sich erzeugen (§7), Bewertung fehlt | zweite Person |
| Freigabe der ganzen Regel | offen; entschieden ist bisher Bedingung 2 | Eigentümer |
