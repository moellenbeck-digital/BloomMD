# Learnings-Ablage im Brand-Cluster

Wo und wie die Agenten einer Brand (architect, coder, tester, bei Bedarf weitere Rollen) ihre Learnings
ablegen und wie Menschen und der Chief of Staff sie lesen. Das Muster gilt für jede Brand mit Chief of Staff
und hängt nicht von einer Cloud-Workspace-Instanz ab. Format, Bereiche und Lebenszyklus der Learnings selbst
stehen in [LEARNINGS.md](LEARNINGS.md).

## Überblick

```text
Agenten (architect, coder, tester)
   │  MCP über stdio: bloommd-wiki agent mcp --vault /data/learnings --name <rolle>  (Schlüssel: BLOOMMD_AGENT_KEY)
   ▼
/data/learnings            Vault auf eigenem Volume im Dev-Team-Pod (Maps als Markdown-Dateien)
   │  täglich: bloommd-wiki export /data/learnings /data/learnings-export --overwrite
   ▼
/data/learnings-export     statischer Export (index.html, wiki.json, Maps), offline lesbar
```

Es gibt keinen eigenen Server, keine Datenbank und kein neues Netzziel: Der MCP-Server läuft als Kindprozess
des Agenten und spricht nur über stdin/stdout. Netzwerkzugriff gibt es im Code nur mit `--cloud`
(`packages/wiki-cli/src/cloud-agent.ts`), das hier nicht verwendet wird.

## Bausteine

| Baustein | Wert (Dev-Team-Pod) | Hinweis |
| --- | --- | --- |
| Volume | `/data/learnings` (ext4, eigenes Volume) | Anlage, Backup und Restore-Test gehören dem Betrieb. |
| Vault | `/data/learnings` selbst | `lost+found` und Ordner mit Punkt (`.bloommd`) liest das Werkzeug nicht. |
| Binary | `/home/node/.openclaw/bin/bloommd-wiki` | Auf dem persistenten State-Volume, **nicht** im Repo und nicht in `~/.local` (Overlay, geht beim Neustart verloren). |
| Export | `/data/learnings-export` | Eigener Ordner **außerhalb** des Vaults; das Werkzeug lehnt einen Zielordner im Vault ab. |

### Binary bauen

Bun ist im Pod vorhanden. Aus einem Checkout des Repositories:

```bash
bun install --frozen-lockfile
bun build --compile packages/wiki-cli/src/cli.ts --outfile /home/node/.openclaw/bin/bloommd-wiki.new
mv /home/node/.openclaw/bin/bloommd-wiki.new /home/node/.openclaw/bin/bloommd-wiki
bloommd-wiki --version
```

Nach einem Update des Werkzeugs gleich neu bauen und ersetzen (Version in `packages/wiki-cli/package.json`).

## Rechte

Im Vault hat **jeder Agent seinen eigenen Schlüssel und seine eigenen Rechte** (Ticket #597, Grundlage #262). Die
Rechte gelten je Bereich, auch je Unterbereich (`Learnings/team-a`); der längste passende Bereich gewinnt. Es gibt
vier Zustände:

| Zustand | Bedeutung |
| --- | --- |
| `kein` | Kein Zugriff: kein Lesen, kein Auflisten, kein Suchtreffer, kein Titel, keine Metadaten aus dem Bereich. Gilt für alle Werkzeuge (`bloommd_overview`, `_search`, `_get_map`, `_get_node`, `_tasks`, `_decisions`, `_stale`, `_backlinks`, `_workspace_index`, `_requests`, `_changes` und alle schreibenden). Ein Lesezugriff antwortet wie auf eine Map, die es nicht gibt (`Map "…" not found.`). |
| `read` | Lesen, Suchen, Auflisten. |
| `propose` | Wie `read`; Änderungen landen als Vorschlag, den ein Mensch freigibt (`agent proposals`, `agent approve`, `agent reject`), nie der Agent selbst. |
| `write` | Wie `propose`; Änderungen werden direkt geschrieben (Undo über `agent undo`). |

`kein` gilt im Vault und, seit #598, auch in der Cloud (Server-Lesegrenze für Agent-Tokens; `agent setup --cloud … --access kein` oder die Oberfläche der Agentenrechte). Ohne Eintrag gilt seit E4 = V2 (#705) auch in der Cloud `kein`: ein neuer Agent-Token sieht und ändert nichts, bis der Besitzer Rechte setzt (Oberfläche „Agenten verwalten“ zeigt „Kein Zugriff“, `agent rights --cloud` „kein (kein Eintrag)“). Bestehende Zeilen mit `propose` bleiben unverändert; wer bisher ohne Zeile arbeitete, setzt `propose` ausdrücklich: `agent setup --cloud <url> --agent <name> --access propose` (Abschnitt 4.4 in [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md)).

### Einrichtung je Agent

```bash
V=/data/learnings
# Agent A: im Bereich team-a schreiben, überall sonst lesen
bloommd-wiki agent setup $V --agent coder --access read --area Learnings/team-a=write
# Agent B: team-a ist unsichtbar, im gemeinsamen Bereich nur Vorschläge
bloommd-wiki agent setup $V --agent tester --access read --area Learnings/team-a=kein --area Learnings/shared=propose
bloommd-wiki agent rights $V --agent coder      # nur die Rechte dieses Agenten
bloommd-wiki agent rights $V                    # alle Agenten und die Rechte ohne Schlüssel
```

- Das **erste** `setup` für einen Namen legt einen eigenen Schlüssel an (`bmk_…`) und gibt ihn **einmal** aus
  (`"schluessel"`). Gespeichert wird nur sein Hash in `.bloommd/agents.json`; der Schlüssel lässt sich nicht
  nachlesen. Verloren oder offengelegt: `setup … --agent <name> --access … --neuer-schluessel` stellt einen neuen aus,
  der alte ist sofort ungültig.
- Ein **erneutes** `setup` für denselben Agenten ändert nur dessen Rechte (der Schlüssel bleibt). Ein `setup` für
  einen anderen Agenten überschreibt nichts. Namen gelten ohne Beachtung der Groß- und Kleinschreibung.
- `--access` ist das **Grundrecht** des Agenten, `--area <Bereich>=<recht>` eine Regel je Bereich oder Unterbereich.
- Der Agent bekommt den Schlüssel in der Umgebung, nie als Argument. Der MCP-Eintrag je Agent setzt ihn, zum Beispiel
  in OpenClaw `"env":{"BLOOMMD_AGENT_KEY":"bmk_…"}` neben `command` und `args`. **`--name` ist nur noch das Etikett
  eines Aufrufs ohne Schlüssel**; den Agenten erkennt `agent mcp --vault` am Schlüssel. Dasselbe gilt für die
  Einzelbefehle (`agent search --vault …` usw.): der Schlüssel kommt aus `BLOOMMD_AGENT_KEY`.
- Der Schlüssel schützt nicht vor einem Prozess, der selbst die Dateien im Vault lesen oder `agent setup` aufrufen
  kann; dafür sind Betriebssystem- und Container-Rechte zuständig (nicht Teil von #597).

### Rückfall (E4 = V2: ohne eigenes Recht gilt `kein`)

> **Entschieden (E4 = V2, #705).** Ohne eigenes Recht gilt `kein`: kein Lesen, Auflisten, Suchen, Vorschlagen oder
> Schreiben. Ein ausdrücklich gesetztes Grundrecht (`--access`) zählt als eigener Eintrag und bleibt gültig.
> Die Stelle im Code: `resolveVaultIdentity` in `packages/wiki-cli/src/vault-agents.ts`, `checkAccessConfig` in
> `packages/core/src/agent-ledger.ts`.

1. **Bereich ohne eigene Regel:** gilt das Grundrecht `--access` des Agenten; ohne `--access` bei `agent setup` ist es
   `kein` (ein Bereich ohne eigene Regel bekommt `--access`, ohne `--access` `kein`).
2. **Unbekannter oder ungültiger Schlüssel:** `kein`, überall. Dasselbe gilt, wenn `.bloommd/agents.json` unlesbar
   ist (kein Raten, kein Rückfall auf andere Rechte); `agent rights` und `agent setup` melden den Fehler und ändern
   nichts, bis die Datei repariert ist.
3. **Aufruf ohne Schlüssel:** bekommt die **Altrechte** der `agent.json` (siehe Migration), damit bestehende Setups
   weiterlaufen. **Ohne `agent.json` bekommt er `kein`.** (Früher galt ohne Datei `propose`; das ändert sich bewusst:
   ohne Zuordnung gilt `kein`, Abschnitt 2.1 Regel 5 in [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md).)
   Dasselbe gilt seit #705 für eine kaputte oder alte `agent.json` ohne gültigen Wert (früher `propose`): `kein`, mit der
   Meldung „agent.json ungültig – kein Zugriff, neu einrichten mit `agent setup`“ auf stderr. Ein ungültiger Wert für
   einen Bereich schließt nur diesen Bereich.
4. `agent setup <vault> --access kein` (ohne `--agent`) sperrt Aufrufe ohne Schlüssel ganz, auch wenn eine
   `agent.json` da ist; sie bleibt unverändert. Ein späteres `setup` ohne `--agent` mit `read`/`propose`/`write`
   hebt die Sperre wieder auf.

### Migration der bisherigen `agent.json`

Es gibt nichts zu tun, und es geht kein Recht verloren: `.bloommd/agent.json` bleibt **unverändert** liegen und gilt
weiter als die Rechte der Aufrufe ohne Schlüssel (`access` und `areas` wie bisher; `agent rights <vault>` zeigt sie
unter `ohneSchluessel`). Die Datei bleibt die einzige Quelle, weil auch das Obsidian-Plugin sie liest und schreibt;
eine Kopie könnte davon abweichen. `agent setup <vault> --access … [--area …]` ohne `--agent` ändert sie wie bisher
(`kein` je Bereich kennt sie nicht, dafür gibt es Agenten). Ein `setup … --agent <name>` legt nur
`.bloommd/agents.json` an oder ergänzt sie. Empfohlener Weg: je Agent einen Schlüssel ausstellen, in den MCP-Eintrag
eintragen, prüfen, dann die Altrechte mit `setup <vault> --access kein` schließen.

### Zugriffsprotokoll

Jede Entscheidung, erlaubt und abgelehnt, steht in `.bloommd/access-log.jsonl`: Zeit (`at`), `agent`, `area`
(`(oberste Ebene)` oberhalb der Ordner), `action` (`list`, `read`, `write`, `propose`), `decision` (`allowed`,
`denied`), das Werkzeug (`tool`) und bei Wiederholung in einem Aufruf `count`. **Ohne** Karteninhalt, Titel und
Dateinamen. Lesen:

```bash
bloommd-wiki agent log $V --limit 50                 # {"changes":[…],"access":[…]}, neueste zuerst
bloommd-wiki agent log $V --agent tester             # nur dieser Agent
```

Ein Aufruf schreibt jede gleiche Entscheidung nur einmal (mit `count`), eine Suche über viele Maps sind also wenige
Zeilen. `changes` ist das bisherige Änderungsprotokoll (Schreibvorgänge mit Änderungs-ID für `agent undo`). Ein
Agent sieht über `bloommd_changes` nur seine eigenen Einträge, ohne Bereiche, die er nicht mehr sehen darf.

### Im Auftrag einer Person

Beantwortet ein Agent Fragen verschiedener Menschen, kann ein Prozess an die fragende Person gebunden werden. Er sieht
dann nur, was **sein Schlüssel und die Person** sehen dürfen (gilt für den lokalen Vault).

- **Bindung beim Start:** Wer den Prozess startet, setzt `BLOOMMD_IM_AUFTRAG=<Name aus .bloommd/agents.json>`. Die Person
  hat dort ihre eigenen Bereichsrechte (angelegt wie ein Agent mit `agent setup --agent <Name> --bereich …`). Es gibt kein
  Werkzeug-Argument dafür; das Argument `forAgent` kann das Ergebnis nur weiter einengen.
- **Recht:** je Bereich das strengere von Schlüssel und Person. Ein unbekannter oder leerer Name heißt: kein Zugriff.
- **Nur lesend:** Ein gebundener Prozess schreibt keine Maps, schlägt nichts vor und beantwortet keine Anfragen. Owner-Befehle
  sind in ihm nicht verfügbar. Das Startprotokoll eines Gates und die Ausgabeordner von `lesestand` und `stand` entstehen
  weiterhin.
- **Protokoll:** Einträge im Zugriffsprotokoll nennen die Person (`imAuftrag`).

Der Owner kann zusätzlich festlegen, dass ein Schlüssel nur gebunden benutzt werden darf. Ohne Bindung liest und schreibt
er dann nichts:

```bash
bloommd-wiki agent nur-im-auftrag $V --agent abteilung an     # aus: Markierung entfernen
```

Der Befehl läuft ohne `BLOOMMD_AGENT_KEY`; mit einem Agentenschlüssel ist er nicht möglich. Ohne Bindung und ohne
Markierung ändert sich nichts.

**Grenzen**

- Wer die Vault-Dateien lesen oder die Umgebung des Prozesses setzen darf, ist nicht gebunden. Die Bindung setzt voraus,
  dass der startende Dienst vertrauenswürdig ist und der Agent weder Dateizugriff auf den Vault noch eine eigene Shell hat.
- Ein Prozess gilt für eine Person. Ein gemeinsamer Server für viele Personen ist damit nicht abgedeckt: je Person ein Prozess.
- Die Markierung hängt am Schlüssel. Aufrufe ohne Schlüssel richten sich weiter nach `agent.json`.
- Der Cloud-Modus ist nicht enthalten; `--cloud` ist in einem gebundenen Prozess nicht verfügbar.

## MCP-Einträge in OpenClaw

`openclaw mcp set` schreibt in die globale `mcp.servers`-Konfiguration; es gibt keine Zuordnung je Agent. Deshalb
ein Server je Rolle, jeweils mit dem **Schlüssel dieser Rolle** (`env.BLOOMMD_AGENT_KEY`, siehe [Rechte](#rechte)); er
bestimmt, wer der Aufruf ist und was er darf. Alle Server sind für alle Agenten sichtbar: wer den Eintrag einer
anderen Rolle aufruft, handelt mit deren Rechten. Zugeordnet wird das nur über die Konfiguration von OpenClaw.

```bash
for rolle in architect coder tester; do
  openclaw mcp set "bloommd-$rolle" \
    "{\"command\":\"/home/node/.openclaw/bin/bloommd-wiki\",\"args\":[\"agent\",\"mcp\",\"--vault\",\"/data/learnings\",\"--name\",\"$rolle\"],\"env\":{\"BLOOMMD_AGENT_KEY\":\"$(schluessel_von $rolle)\"}}"
done
# schluessel_von: Platzhalter für den Schlüssel, den `agent setup --agent <rolle>` einmal ausgegeben hat
openclaw mcp probe          # je Server: Anzahl der Werkzeuge (bloommd_*)
openclaw mcp reload         # neue Konfiguration ab dem nächsten Lauf
```

Vor dem Eintragen `openclaw.json` sichern; `openclaw mcp set` ergänzt nur den Abschnitt `mcp.servers`. Ein Agent
nutzt den Server, der seiner Rolle entspricht (Werkzeuge `bloommd_search`, `bloommd_create_map`,
`bloommd_update_map`, `bloommd_changes`, `bloommd_undo` u. a.). Für Skripte und den Adapter gibt es zusätzlich die
Einzelbefehle mit JSON (siehe unten).

Die lesenden und suchenden Werkzeuge (`bloommd_overview`, `bloommd_search`, `bloommd_stale`, `bloommd_gate_start`,
`bloommd_get_map`, `bloommd_get_node`, `bloommd_backlinks`, `bloommd_workspace_index`, `bloommd_tasks`, `bloommd_decisions`,
`bloommd_requests`, `bloommd_changes`) haben den optionalen Parameter **`loop`** (Schleifen-ID): Aufrufe mit derselben ID sind die
Schritte einer Agent-Schleife (Standard höchstens 5, `agent mcp --schleife-max <n>`). Vor jedem Schritt prüft der Server die Rechte
neu; Widerruf, Schlüsselwechsel, Ablauf, Identitätswechsel und die Höchstzahl weisen den Schritt ohne jeden Inhalt ab
(„Schleife abgebrochen: Rechte widerrufen“ / „… Identität gewechselt“ / „… Höchstzahl erreicht“), und ein Abbruch bleibt. Ohne
`loop` verhalten sich die Werkzeuge wie bisher. Einzelheiten: [SUCHE-UND-RAG-PILOT.md, 2.5](SUCHE-UND-RAG-PILOT.md#25-agent-schleife-mit-rechteprüfung-je-schritt-683).

## Einzelbefehle für Skripte und den Adapter

Neben dem MCP gibt es unter `bloommd-wiki agent …` Einzelbefehle mit **JSON auf stdout** (Meldungen auf
stderr). **Sie sind die Grundlage des künftigen Adapters `wissen/bloommd` in `md-agents`**: Der Adapter ruft sie
auf, statt den MCP zu sprechen. Sie arbeiten nur im Bereich `Learnings` (einzige Ausnahme:
`agent search --alle-bereiche`, #837), mit denselben Rechten, demselben
Protokoll und demselben Undo wie der MCP (den Agenten bestimmt `BLOOMMD_AGENT_KEY`, `--name` nennt nur die Rolle im Protokoll). Freigeben kann ein Agent nichts: Liegt das
Recht auf `propose`, kommt `"modus":"vorgeschlagen"` mit einer Vorschlags-ID zurück, und ein Mensch gibt mit
`agent approve` frei. Ziel ist `--vault /data/learnings` (oder `--cloud <url> [--workspace <id>]` mit
`BLOOMMD_TOKEN`).

```bash
V=/data/learnings
# Suchen: nur gültige Learnings (nicht veraltet/ersetzt/verworfen, nicht abgelaufen); --include-stale nimmt die übrigen mit
bloommd-wiki agent search "lockfile" --vault $V --name coder --rolle coder --tag bun --komponente Dockerfile --limit 5
# {"treffer":[{"pfad":"Learnings/coder/Bun-Version je Repo festhalten.md","titel":"Bun-Version je Repo festhalten","status":"neu","rolle":"coder","tags":["bereich/learnings/coder","coder"],"auszug":"Symptom Lockfile scheitert.","stale_after":"2027-01-25","abgelaufen":false,"citation":{"source":"Learnings/coder/Bun-Version je Repo festhalten.md","section":{"heading":"Symptom","nodeId":"…"},"version":"d7e468b17e7313d7","excerpt":"Symptom Lockfile scheitert."}}],"anzahl":1,"gesamt":1,"limit":5}
# "citation" wie bei bloommd_search (Quelle, Abschnitt, Version, wörtlicher Auszug); ohne Suchtext fehlt es

# Alle Bereiche, die der Agent lesen darf, nicht nur Learnings (#837). Ein gesperrter Bereich liefert weder Treffer noch
# Zitat noch Zähler. "rolle" ist außerhalb von Learnings nur gesetzt, wenn die Map sie im Frontmatter oder in Tags trägt.
bloommd-wiki agent search "Fahrkarten Dienstreisen" --alle-bereiche --vault $V --name coder

# Lesen: Frontmatter, Inhalt (Markdown ohne Frontmatter) und Version
bloommd-wiki agent read "Learnings/coder/Bun-Version je Repo festhalten.md" --vault $V
# {"pfad":"…","version":"d7e468b17e7313d7","bereich":"Learnings/coder","frontmatter":{"titel":"…","status":"neu","rolle":"coder","tags":[…],"scope":"Dockerfile, coder","source":"Ticket 113, …","created":"2026-10-27","stale_after":"2027-01-25","abgelaufen":false,"verified":[]},"inhalt":"# …\n\n## Symptom\n\n…"}

# Anlegen nach der Vorlage (Pflicht: --titel --rolle --beleg --inhalt --ticket --name); --inhalt - liest stdin,
# mit "## Symptom", "## Ursache", "## Regel" im Text je Abschnitt, sonst kommt der Text unter „Regel“
bloommd-wiki agent create --vault $V --name coder --ticket 113 --titel "Bun-Version je Repo festhalten" \
  --rolle coder --beleg https://github.com/org/repo/issues/113 --inhalt "Version je Repo festhalten" --komponente Dockerfile
# {"ok":true,"pfad":"Learnings/coder/Bun-Version je Repo festhalten.md","modus":"geschrieben","aenderung":"cmvr43otp11l8p","version":"d7e468b17e7313d7","status":"neu","ticket":"113","schreibvorgang":1,"limit":3}

# Ergänzen: neuer Knoten (--abschnitt, --titel) und/oder Beleg-Link; hängt verified an (by = --name) und
# verlängert stale_after auf heute + 90 Tage, außer bei veraltet/ersetzt/verworfen; der Status bleibt
bloommd-wiki agent append "Learnings/coder/Bun-Version je Repo festhalten.md" --vault $V --name tester --ticket 113 \
  --inhalt "Zweiter Vorfall" --beleg https://github.com/org/repo/actions/runs/1
# {"ok":true,"pfad":"…","modus":"geschrieben","aenderung":"…","version":"…","verified":{"by":"tester","at":"2026-10-27"},"stale_after":"2027-01-25","ticket":"113","schreibvorgang":2,"limit":3}

# Abgelaufene und bald ablaufende Learnings (gleiche Logik wie bloommd_stale); maßgeblich ist das wirksame
# review_by (review_by, sonst stale_after); stale_after steht daneben, wie es in der Map steht
bloommd-wiki agent stale --vault $V --days 14
# {"stale":[{"pfad":"…","titel":"…","status":"neu","review_by":"2026-10-20","stale_after":"2026-10-20","owner":null,"tage_ueberfaellig":7,"abgelaufen":true,"scope":"Dockerfile, coder"}],"anzahl":1,"tage":14}

# Wissens-Maps ohne owner listen (Pfad, Titel, Bereich) statt der überfälligen
bloommd-wiki agent stale --vault $V --ohne-owner
# {"ohne_owner":[{"pfad":"Learnings/coder/….md","titel":"…","bereich":"Learnings/coder"}],"anzahl":1}

# owner und review_by setzen oder ändern (mindestens eines). review_by später als das bisher wirksame Datum
# (verlängern) braucht --beleg (Link oder Text, im Protokoll); erstes Setzen und Vorziehen nicht. Sonst Exitcode 2.
bloommd-wiki agent set "Learnings/coder/Bun-Version je Repo festhalten.md" --vault $V --name architect \
  --owner dev-team-coder --review-by 2027-06-30 --beleg "Review 04.12., PR 640"
# {"ok":true,"pfad":"…","modus":"geschrieben","aenderung":"…","version":"…","owner":"dev-team-coder","review_by":"2027-06-30","beleg":"Review 04.12., PR 640"}

# Preflight vor der Arbeit (#599, MCP: bloommd_gate_start): prüft das Recht des Agenten im Bereich (längster passender
# Bereich; der Agent kommt über BLOOMMD_AGENT_KEY, in der Cloud über das Agent-Token), liefert das bestätigte, nicht
# abgelaufene Wissen des Bereichs samt Unterbereichen (neueste Bestätigung zuerst) und schreibt einen Startvermerk
# (Agent, Aufgabe, Bereich, Zeit, gelesene Maps mit Pfad und Version) ins Protokoll; zu sehen mit `agent log`.
# --task und --area sind Pflicht (einzeilig, höchstens 200 Zeichen), --limit 1–50 (Standard 5).
bloommd-wiki agent gate start $V --task 599 --area Learnings/dev-team
# {"gate":"start","startId":"g…","agent":"coder","task":"599","area":"Learnings/dev-team","access":"read","at":"…","total":3,"maps":[{"path":"…","title":"…","version":"…","review_by":"2027-01-31","verified_at":"2026-12-01"}]}
# Ohne Treffer: "maps": [], Exitcode 0, der Startvermerk entsteht trotzdem. Bei `kein`: „kein Zugriff“ auf stderr,
# Exitcode 1, kein Wissen, kein Startvermerk; die Ablehnung steht im Zugriffsprotokoll (agent log) – ob es den Bereich
# gibt, verrät die Antwort nicht. Cloud: --cloud <url> [--workspace <id>] statt des Ordners, Token aus BLOOMMD_TOKEN;
# der Server prüft das Recht und legt den Vermerk im Protokoll des Agent-Tokens ab (auch unter „Agenten verwalten“).
# Der Vermerk wird über Agent und Aufgabe gefunden: findGateStart (Vault, agent-gate.ts), findAgentGateStart (Server, db.ts).

# Gate nach der Arbeit (#600, MCP: bloommd_gate_finish): Gegenstück zu gate start. Findet den Startvermerk desselben Agenten
# zur selben --task und prüft die Maps, die der Agent seitdem geschrieben oder vorgeschlagen hat (laut Protokoll):
# mindestens eine Wissens-Map (type learning oder ein Vertrauensfeld) – oder --nichts-neues mit Grund (eine Zeile, höchstens 500
# Zeichen); je geänderter Wissens-Map owner, review_by (stale_after gilt als Alias) und source, bei Vorschlägen im vorgeschlagenen
# Stand; das Recht des Agenten im Bereich jeder geänderten Map jetzt mindestens propose. Exitcode 0 grün, 1 rot.
bloommd-wiki agent gate finish $V --task 600
# {"gate":"finish","ok":true,"finishId":"f…","agent":"coder","task":"600","startId":"g…","at":"…","nothingNew":null,"maps":[{"path":"Learnings/coder/Lockfile.md","via":"written","wissen":true}],"findings":[]}
# Rot (Exitcode 1), Befunde je mit code: kein_startvermerk (kein Startvermerk dieses Agenten für diese Aufgabe, auch bei anderer
# Task-ID), kein_wissen (weder Wissens-Map noch Grund), pflichtfeld (path, field = owner|review_by|source, problem = fehlt|ungueltig),
# kein_recht (path bei read; bei kein nur count, der Bereich wird nie genannt).
bloommd-wiki agent gate finish $V --task 600 --nichts-neues "Nur eine Konfiguration geändert"
# Der Grund steht im Abschlussvermerk. Der Vermerk (gate_finish: Agent, Aufgabe, Zeit, ok, geprüfte Maps, Befunde bzw. nothingNew)
# entsteht bei jedem Aufruf, grün wie rot; agent log zeigt Start und Abschluss je Aufgabe. Cloud: --cloud <url> [--workspace <id>],
# Token aus BLOOMMD_TOKEN; der Server urteilt mit Log und Rechten des Tokens (Route gate-finish, Migration 020) und zeigt den Vermerk
# unter „Agenten verwalten“. Prüfregeln: evaluateGateFinish (packages/core/src/agent-gate-finish.ts), dieselben für Vault und Server.

# Freigabestatus (#636, MCP: bloommd_release_list|request|grant|decline): nur freigegebenes Wissen gilt als verlässlich, gate start liefert nichts
# anderes (freigabe: freigegeben, oder eine Map ohne freigabe mit status bestätigt und gültigem verified). gate finish stellt die neuen oder
# geänderten Wissens-Maps des Agenten auf zur-freigabe (Antwortfeld zur_freigabe). Was in einem Bereich wartet (je Map autor, darfFreigeben, sonst grund):
bloommd-wiki agent freigabe liste $V --area Learnings/dev-team
# Freigabe beantragen (zur-freigabe), freigeben, ablehnen. Freigeben und Ablehnen nur durch einen Prüfer: der Agent steht unter reviewers im Kopf der
# index.md des Bereichs (die nächste Liste nach oben gilt auch für Unterbereiche) und hat dort write; nie der Autor der Map (autor); ohne Liste kein Agent.
bloommd-wiki agent freigabe beantragen $V "Learnings/dev-team/Idee.md"
bloommd-wiki agent freigabe freigeben $V "Learnings/dev-team/Idee.md"
# {"ok":true,"path":"Learnings/dev-team/Idee.md","freigabe":"freigegeben","mode":"written","freigegeben_von":"reviewer","freigegeben_am":"2026-12-08",…}
# Abgelehnt (Exitcode 1, Map unverändert): {"ok":false,"code":"selbstfreigabe"|"kein_pruefer"|"nur_menschen"|"kein_recht","message":"…"}
bloommd-wiki agent freigabe ablehnen $V "Learnings/dev-team/Idee.md"
# Eine Textänderung (Hash wie #532) setzt freigegeben auf zur-freigabe zurück und entfernt freigegeben_von/-am; eine Änderung nur im Frontmatter nicht.
# App: /freigabe (Konto, „Wissen freigeben“), API GET/POST /api/knowledge-release; Regeln: packages/core/src/knowledge-release.ts.

# Freigeben oder ablehnen für eine Person (#1475), für ein Programm, das den Vault einbettet. Nur Owner, nur Vault, kein
# MCP-Werkzeug. --als, --anzeige und --version nur zusammen; --version ist die Version, die die Person gesehen hat.
bloommd-wiki agent freigabe freigeben $V "Learnings/dev-team/Idee.md" --als p-17 --anzeige "Erika Muster" --version d7e468b17e7313d7
# {"ok":true,"path":"…","freigabe":"freigegeben","kennung":"p-17","anzeige":"Erika Muster","selbstfreigabe":false,"version":"…","changeId":"c…","freigegeben_von":"Erika Muster","freigegeben_am":"2026-12-29"}
# Abgelehnt (Exitcode 1, Map unverändert): {"ok":false,"code":"…","message":"…"}
#   nur_owner            BLOOMMD_AGENT_KEY ist gesetzt (auch leer oder falsch); wird zuerst geprüft, nichts wird geschrieben
#   pruefliste_fehlt     keine `reviewers` im index.md des Bereichs oder darüber
#   pruefliste_ungueltig die Liste oder ein index.md auf dem Weg ist nicht sicher lesbar
#   kein_pruefer         <kennung> steht nicht in der Liste (der Anzeigename zählt nie)
#   kennung_ungueltig, anzeige_ungueltig   leer, Rand-Leerzeichen, mehrzeilig, Steuer- oder Richtungszeichen, über 120 Zeichen
#   agentenname          Kennung oder Anzeigename heißt wie ein Agent des Vaults (Groß/Klein und Unicode-Form egal)
#   agenten_unlesbar     .bloommd/agents.json ist nicht lesbar
#   version_veraltet     die Map wurde seit <v> geändert
#   keine_wissens_map, karte_nicht_gefunden, karte_nicht_beschreibbar
#   grund_ungueltig      --grund: gleiche Zeichenregel, höchstens 500 Zeichen
#   protokoll_fehlgeschlagen  das Protokoll ist nicht schreibbar; die Map bleibt unverändert
# pruefliste_ungueltig gilt auch, wenn ein index.md vom Bereich bis zur Wurzel keine normale, lesbare Datei ist oder seine
# Zeile `reviewers:` nicht im Kopf steht. Eine leere Liste sperrt nicht, sie erbt die nächsthöhere.
# Den Anzeigenamen verantwortet das einbettende Programm. Nach einem Fehler die Map neu lesen.
# Ein Feld "warnung" bei ok: true heißt: entschieden, aber Verlauf oder Protokoll sind unvollständig.
# selbstfreigabe: true, wenn die Kennung oder der Anzeigename der `autor` ist (für eine Person auf der Liste erlaubt);
# "unbekannt" ohne `autor` oder wenn er nur den Owner nennt. Für Agenten bleibt Selbstfreigabe verboten.
# Protokoll (agent log): event release_person bzw. release_person_refused mit Kennung, Anzeigename, Aktion, Version vorher
# und nachher, selbstfreigabe, weg "durch einbettendes Programm"; zustand begonnen (vor dem Schreiben), dann abgeschlossen
# oder fehlgeschlagen. Ein Agent kann die Entscheidung nicht mit undo
# zurücknehmen, der Owner schon (agent undo <ziel> <changeId>).
#
# Wer die Person ist, glaubt BloomMD dem Aufrufer. Das einbettende Programm meldet sie selbst an und trägt sie bei Karten,
# die sie selbst schreibt, als `autor` ein. Wie bei den Schlüsseln (siehe „Rechte“) schützt das nicht vor Agenten mit Zugriff
# auf den Vault-Ordner: den müssen Betriebssystem- oder Container-Rechte verwehren.

# Nur Bestätigtes suchen (freie Suche): exakter Statusfilter, Groß-/Kleinschreibung egal, bestaetigt = bestätigt.
# Der Filter hat Vorrang vor dem Ausblenden von Abgelaufenem und Ausgemustertem; der Suchtext darf dann fehlen.
bloommd-wiki agent search "lockfile" --status bestätigt --vault $V --name coder
bloommd-wiki agent search --status neu --vault $V --name chief-of-staff --limit 50

# Entscheiden (CoS): neu → bestätigt|verworfen, unbestätigt → verworfen, bestätigt → verworfen (Korrektur). Pflicht:
# --entscheid bestaetigt|verworfen, --grund, --quelle (Link oder Text), --name (wer). Kein --ticket, kein Schreibzähler.
bloommd-wiki agent decide "Learnings/coder/Bun-Version je Repo festhalten.md" --vault $V --name chief-of-staff \
  --entscheid bestaetigt --grund "Zweiter Vorfall im Cluster belegt die Regel" --quelle https://github.com/org/repo/issues/120
# {"ok":true,"pfad":"…","modus":"geschrieben","aenderung":"…","version":"…","entscheid":"bestätigt","vorher":"neu","status":"bestätigt","verified":{"by":"chief-of-staff","at":"2026-10-31"},"stale_after":"2027-01-29"}

# Wochenlauf (Montag): Text für den CoS, kein JSON; ohne Befund genau NO_REPLY
bloommd-wiki agent review --vault $V --days 14
```

`agent stale <ordner>` ohne `--vault`/`--json` bleibt die Textform für Routinen (leer: `NO_REPLY`).

**Duplikatprüfung vor `create`:** Gibt es ein Learning mit gleichem Titel (ohne Beachtung von Groß-/Kleinschreibung
und Satzzeichen) oder ein sehr ähnliches (70 % Wortüberlappung des Titels, 30 % der Tags, mindestens ein gemeinsamer
Tag, Schwelle 0,7; `veraltet`, `ersetzt` und `verworfen` zählen nicht), wird nichts angelegt. Der Befehl endet mit Exitcode 3 und
`{"fehler":"…","duplicate":true,"pfad":"Learnings/coder/…md","titel":"…","aehnlichkeit":1}`; der Aufrufer nimmt dann
`append`. Ein `--force` gibt es nicht.

**Entscheidung (`agent decide`):** Erlaubt sind `neu` → `bestätigt`, `neu` → `verworfen`, `unbestätigt` → `verworfen` und
`bestätigt` → `verworfen` (Korrektur). Alles andere endet mit Exitcode 2 und einer Meldung, ohne etwas zu schreiben:
`unbestätigt` → `bestätigt` (eine Ableitung ohne Vorfall bleibt unbestätigt), `bestätigt` → `bestätigt` und
`veraltet`, `ersetzt` oder `verworfen` als Ausgangsstatus. Wirkung: `status` wird gesetzt, `verified` um (`by` = `--name`,
`at` = heute) ergänzt, bei `bestätigt` `stale_after` auf heute + 90 Tage gesetzt, und ein Knoten „Entscheidung“ (Datum,
Entscheid, Grund, Quelle, wer) angehängt. Der Schreibweg ist der von `append` (Rechte, `modus` geschrieben oder
vorgeschlagen, Protokoll mit `agent log`, `agent undo`), aber ohne `--ticket` und ohne Schreibzähler: Das ist keine
Ticket-Schreibung.

**owner und review_by (`agent set`, `agent create --owner --review-by`):** Jedes Learning nennt, wer es verantwortet
(`owner`: nicht leerer, einzeiliger Text, z. B. eine Rolle) und bis wann es geprüft wird (`review_by`, `YYYY-MM-DD`).
`review_by` ersetzt `stale_after`, das als Alias weiter gilt: fehlt `review_by`, ist `stale_after` das Prüfdatum; stehen beide
da, gewinnt `review_by`. Wer `review_by` setzt, entfernt `stale_after` aus der Map. `agent create` übernimmt `--owner` und
`--review-by` statt des `stale_after` der Vorlage; `agent append` und `agent decide` erneuern bei einer Map mit `review_by`
dieses Feld. Verlängern (später als das bisher wirksame Datum) geht nur mit `--beleg`; ohne wird mit Exitcode 2 abgelehnt
und nichts geschrieben. Gleicher Schreibweg und gleiche Rechte wie `decide` (Vorschlag oder direkt, `agent log`,
`agent undo`), ohne `--ticket`. Prüfen: `bloommd-wiki workspace lint <ordner> --team-bereich <unterordner>` meldet im
Team-Bereich fehlenden oder ungültigen `owner`/`review_by` als Fehler (Exit 1), sonst als Hinweis; MCP: `bloommd_stale`
mit `withoutOwner`.

**Wochenlauf (`agent review`):** Text für den Chief of Staff, nur Bereich `Learnings`, ändert nichts, eine Zeile je Learning und
keine Inhalte. (a) alle Learnings mit Status `neu`: Pfad, Titel, Alter in Tagen (ab `created`), Beleg-Link, älteste zuerst;
(b) abgelaufene und bald ablaufende Learnings (Logik von `agent stale`, `--days`, Standard 14), ohne ausgemusterte
(`veraltet`, `ersetzt`, `verworfen`); (c) Duplikat-Kandidaten unter den nicht ausgemusterten Learnings (gleiche
Ähnlichkeit und Schwelle 0,7 wie bei `create`); (e) die Zeile `Qualitätsmeldung: n neue Learnings ohne Bestätigung`,
wenn mehr als 10 Learnings mit Status `neu` in den letzten 7 Tagen angelegt wurden (`created` ab heute − 7 Tage; genau
10 melden nichts). Leere Teile entfallen; gibt es in keinem Teil etwas, ist die Ausgabe genau `NO_REPLY`. Mit `--json`
kommen dieselben Daten als JSON (`neu`, `stale`, `duplikate`, `qualitaet`, `befund`); wie bei `agent stale --json` nie
`NO_REPLY`, sondern leere Listen und `"befund":false`.

Der Lint des Wiki-Bundles (`lintWikiBundle`) ist bewusst nicht Teil des Wochenlaufs: Auf einem Vault meldet er den
Aufbau eines Bundles (`index.md`, `log.md` fehlen, jede Learning-Seite ist `unindexed-page`), nicht die Learnings. Die
inhaltlich brauchbaren Befunde decken andere Wege ab: `agent create`/`decide` und der MCP lehnen ungültigen Status
beim Schreiben ab, Abgelaufenes steht unter (b).

**Schreibzähler je Ticket:** `create` und `append` (nicht `decide`) brauchen `--ticket <id>` und erlauben höchstens 3 Schreibvorgänge
je Ticket-ID (`113` und `#113` sind dasselbe Ticket). Der vierte Versuch endet mit Exitcode 4 und
`{"fehler":"…","limit":3,"ticket":"113","geschrieben":3}`. Lesen und Suchen zählen nicht, ein Duplikat oder ein
abgelehnter Schreibversuch auch nicht; ein Vorschlag zählt. Der Zähler liegt im Vault unter
`.bloommd/ticket-writes/<ticket>/` (je Schreibvorgang eine Datei, exklusiv angelegt) und gehört zum Vault-Backup. Er
ist auch bei parallelen Aufrufen genau.

**Fehler und Exitcodes:** Fehler stehen als `{"fehler":"…"}` auf stdout (ein falscher Aufruf zusätzlich mit
`"aufruf"`), die Meldung auf stderr. `0` ok, `1` Fehler (z. B. fehlendes Recht, Learning nicht gefunden), `2` Aufruf
(fehlende Pflichtfelder, ungültiger Pfad oder Pfad außerhalb von `Learnings/`), `3` Duplikat, `4` Limit.
`agent <befehl> --help` zeigt die Hilfe als Text.

**Rechte je Rolle:** Im Vault hat jede Rolle ihren eigenen Schlüssel und eigene Rechte (siehe „Rechte“); den Schlüssel
liefert `BLOOMMD_AGENT_KEY`, `--name` ist nur das Etikett eines Aufrufs ohne Schlüssel und in `verified`. Eine Rolle,
die nur lesen und eigene Learnings anlegen darf (tester), bekommt `--access read --area Learnings/tester=write`; was
eine Rolle nicht sehen soll, bekommt `kein`. Mit `--cloud` gelten Agent-Tokens mit eigenen Rechten.

## Änderungen nachvollziehen und zurücknehmen

```bash
bloommd-wiki agent log /data/learnings --limit 20          # changes: Agent, Zeit, Werkzeug, Pfad, Änderungs-ID; access: erlaubte und abgelehnte Zugriffe
bloommd-wiki agent undo /data/learnings <change-id>        # stellt den Stand davor wieder her
```

`undo` nimmt auch eine Änderung zurück, die ein Mensch freigegeben hat. Ein angelegtes Learning verschwindet
dabei wieder, eine geänderte Map erhält ihren vorherigen Stand. Das Protokoll liegt in
`/data/learnings/.bloommd/agent-log.jsonl`, die Vorgängerstände in `.bloommd/history/`. Beides gehört zum
Vault-Backup.

## Statischer Export für Menschen und den Chief of Staff

```bash
bloommd-wiki export /data/learnings /data/learnings-export --overwrite
```

- Erzeugt `index.html` (Wiki-Browser, ein Dokument, öffnet sich ohne Netz auch von `file://`), `wiki.json`
  (dieselben Daten maschinenlesbar) und eine Kopie der Maps (`Learnings/…`). `.bloommd/` (Rechte, Protokoll,
  Vorschläge) wird nie exportiert.
- Ohne `--overwrite` bricht der Befehl ab, wenn der Zielordner nicht leer ist. Mit `--overwrite` ersetzt er nur
  einen früheren Export (erkennbar an `wiki.json`); liegt dort etwas anderes, passiert nichts.
- Das Ergebnis ist deterministisch: gleicher Vault, gleiche Dateien.

Täglich erzeugt das Skript [`scripts/learnings-export.sh`](../scripts/learnings-export.sh) den Export
(`LEARNINGS_VAULT`, `LEARNINGS_EXPORT_DIR` und `BLOOMMD_WIKI_BIN` überschreiben die Vorgaben). Im Pod läuft es als
OpenClaw-Automation (der Pod hat keinen cron-Daemon); die Datei liegt dafür unter `/home/node/.openclaw/bin/`:

```bash
cp scripts/learnings-export.sh /home/node/.openclaw/bin/learnings-export.sh
openclaw cron add --name learnings-export --cron "30 3 * * *" --tz UTC \
  --command /home/node/.openclaw/bin/learnings-export.sh --timeout-seconds 300 --no-deliver
openclaw cron list          # Status; openclaw cron runs --id <id> zeigt den letzten Lauf
```

Das Ausliefern des Ordners (Webserver, Ingress) gehört nicht zu diesem Muster; ausgeliefert werden nur die
Dateien in `/data/learnings-export`. Der Export enthält Learnings als Klartext, also vor dem Veröffentlichen die
Zugriffsfrage klären.

## Freigegebene Stände (Ticket #1299)

Ein **Stand** schreibt eine Auswahl von Karten unter einem Namen fest (z. B. `skills-agent-x-v3`), statt dass Agenten den
jeweils neuesten Text lesen. Er ersetzt Lock-Dateien in Git. Je Karte gehören Pfad, Hash (`contentRevision`, wie bei
Dateiversionen) und der Inhalt dazu. Ziel ist wie bei den Einzelbefehlen `--vault <ordner>` oder `--cloud <url> [--workspace <id>]`;
die Ausgabe ist JSON, ein Fehler hat `ok: false`, einen `code` und Exitcode 1.

```bash
bloommd-wiki agent stand anlegen skills-agent-x-v3 Arbeit/Release.md Arbeit/Plan.md --vault /data/learnings   # nur Owner
bloommd-wiki agent stand liste --vault /data/learnings
bloommd-wiki agent stand zeigen skills-agent-x-v3 [--inhalt] --vault /data/learnings
bloommd-wiki agent stand vergleich skills-agent-x-v2 skills-agent-x-v3 --vault /data/learnings   # neu, entfernt, geaendert (alt, neu), gleich
bloommd-wiki agent stand zuruecksetzen skills-agent-x-v2 --vault /data/learnings                 # nur Owner
bloommd-wiki agent stand export skills-agent-x-v3 ./bundle --vault /data/learnings
bloommd-wiki agent stand import ./bundle --vault /data/learnings                                 # nur Owner
BLOOMMD_AGENT_KEY=… bloommd-wiki agent context --stand skills-agent-x-v3 --vault /data/learnings  # genau diese Texte
```

- **Owner-Regel.** `anlegen`, `zuruecksetzen` und `import` darf nur der Owner: im Vault, wer **ohne** `BLOOMMD_AGENT_KEY`
  aufruft (jeder gesetzte Schlüssel, auch ein falscher oder leerer, ist ein Agent); in der Cloud ein Token ohne Beschränkung. Ein Agent bekommt
  `nur_owner`, und es wird nichts geschrieben.
- **Lesen** (`liste`, `zeigen`, `vergleich`, `export`, `context`) folgt den Leserechten des Agenten: Karten in einem Bereich mit `kein`
  fehlen auch im Stand, geliefert wird nur die Zahl `ausgeblendet`, nie Pfad oder Inhalt. `agent context --stand` liefert genau den
  Stand; ohne `--stand` ist `agent context` seit #1300 der Start-Kontext des Agenten (nächster Abschnitt).
- **Ablageformat.** Ein Stand liegt über `KnowledgeStore` im Bereich `Staende/<name>/`: `Stand-Manifest.md` (Name, angelegt am/von, je Karte
  Pfad, Hash und Kopie, im OKF-v0.2-Kopf) und je Karte eine Markdown-Kopie, Zeichen für Zeichen wie die Karte beim Festschreiben.
  Ein Stand wird nie überschrieben (`stand_existiert`). Passt eine Kopie nicht mehr zu ihrem Hash, liefert `context` einen Fehler
  (`stand_beschaedigt`) statt Text. Die Kopien erscheinen in der Suche des Owners wie normale Karten. In der Cloud braucht der Agent-Token
  zusätzlich ein Leserecht auf den Bereich `Staende`; im Vault nicht.
- **Zurücksetzen** schreibt die Karten des Stands als aktuellen Inhalt zurück (fehlende werden neu angelegt, gleiche bleiben unberührt)
  und ist eine normale Änderung: sie steht im `agent log` (Werkzeug `bloommd_stand_reset`) und lässt sich mit `agent undo <change-id>` zurücknehmen.
- **Export und Import.** `export` schreibt ein OKF-v0.2-Bundle in einen leeren oder neuen Ordner: `index.md` (Seitenliste), `log.md`,
  `stand.json` (Manifest) und `karten/`. `bloommd-wiki lint <ordner>` findet nichts. Eine Karte ohne `type` bekommt dafür `type: karte` im Kopf; `import`
  nimmt es wieder heraus, prüft jede Kopie gegen ihren Hash (`hash_stimmt_nicht`) und legt denselben Stand mit denselben Hashes an.

**REST.** Eine einzelne Karte lässt sich als rohes Markdown lesen: `GET /api/mindmaps/<datei>?format=markdown` liefert `text/markdown`
mit Frontmatter und Überschriften (ohne Knoten-IDs). Rechte, 401 und 404 sind wie beim JSON-Lesen. Ohne Parameter (oder mit `format=json`) liefert
der Aufruf wie bisher Knoten und Frontmatter; ein unbekanntes Format gibt 400 `UNKNOWN_FORMAT`.

## Start-Wissen laden: `agent context` (Ticket #1300)

Ein Agent lädt beim Start sein Wissen mit **einem** Aufruf und immer gleich, ohne Suche: seine Startseite
(`Team/<bereich>/Übersicht.md`, in der Cloud `Team › <bereich> – Übersicht.md`) und die Karten, auf die sie **direkt** verlinkt
(eine Ebene, in der Reihenfolge der Links; nicht rekursiv). Als Anweisung zählt nur, was freigegeben ist, alles andere erscheint nur als Hinweis.

```bash
BLOOMMD_AGENT_KEY=… bloommd-wiki agent context --vault /data/learnings                          # Team-Bereich des Agenten
BLOOMMD_AGENT_KEY=… bloommd-wiki agent context --bereich Team/ops --max-zeichen 8000 --vault /data/learnings
```

MCP: `bloommd_agent_context` (`bereich`, `maxZeichen`); CLI und MCP rufen dieselbe Funktion `KnowledgeService.agentContext` und liefern
für denselben Stand dieselben Karten. `--stand <name>` bleibt wie im Abschnitt davor; mit `--stand` sind `--bereich` und `--max-zeichen` nicht erlaubt.

- **Bereich.** Vorgabe ist `Team/<name des Agenten>`, wenn dort eine Übersicht liegt, sonst der eine `Team/<x>`-Bereich, den die Rechte des Agenten
  nennen; sonst Fehler `bereich_fehlt`.
- **Freigegeben** heißt alles zugleich: `status: stable`; Vertrauensstufe `verified` (der neueste `verified`-Eintrag passt zum heutigen Text, sonst `outdated`);
  das `verified` hat nicht der anfragende Agent selbst gesetzt; Freigabestatus `freigegeben` nach #636 (`effectiveKnowledgeRelease`, ein
  `freigegeben`, dessen Text sich geändert hat, zählt als `zur-freigabe`); nicht vom Autor selbst freigegeben (`selbstfreigabe`) und keine
  Karte, die der Agent selbst ohne Freigabe geschrieben hat; nicht abgelaufen. Es ist die vorhandene Logik (`parseWikiPage`, `effectiveKnowledgeRelease`,
  `knowledgeLifecycle`), nicht neu geschrieben.
- **Ausgabe** (JSON): `karten` (die Startseite immer zuerst; je Karte `pfad`, `titel`, `typ` — `type` aus dem Kopf, bei `type: skill` also `skill`,
  ohne `type` `karte` —, `version`, `hash` (`contentRevision`, wie bei Ständen) und `gliederung`, der Inhalt als Gliederung), `hinweise`
  (nicht freigegebene Karten: nur `pfad` und `grund`, nie Inhalt), `abgeschnitten`, `ausgeblendet` (nur wenn größer als 0), `zeichen` und `max_zeichen`.
  Gründe: `entwurf`, `veraltet`, `abgelaufen`, `generated`, `outdated`, `nicht_verifiziert`, `selbst_verifiziert`, `vorgeschlagen`, `abgelehnt`,
  `nicht_freigegeben`, `selbstfreigabe`, `unlesbar`.
- **Größe.** `--max-zeichen` (Vorgabe 20000, 500 bis 200000) begrenzt die Summe der Karten (Länge ihres JSON-Eintrags). Passt eine Karte nicht mehr ganz hinein,
  stehen sie und alle folgenden unter `abgeschnitten` (`pfad`, `zeichen`); keine Karte erscheint je halb. Passt schon die Startseite nicht, kommt `limit_zu_klein`.
- **Rechte.** Links in Bereiche, die der Agent nicht lesen darf, werden nicht verfolgt; es steht nur die Zahl `ausgeblendet` in der Ausgabe, nie Pfad
  oder Inhalt. Auch der Linktext in der Gliederung ist dann durch `[ausgeblendet]` ersetzt.
- **Fehler** mit `ok: false`, `code` und Exitcode 1 (MCP: dieselbe Antwort): `startseite_fehlt` (auch für einen Bereich ohne Leserecht, dieselbe Antwort wie bei einem
  Bereich, den es nicht gibt), `startseite_nicht_freigegeben` (eine nicht freigegebene Startseite ist keine Anweisung, ihre Links werden nicht verfolgt),
  `bereich_fehlt`, `limit_zu_klein`, `ungueltige_eingabe`.
- **Selbstbedienung geht nicht.** Legt ein Agent eine Skill-Karte per Schreiben oder Vorschlag an und setzt `verified` selbst, steht sie nicht in seinem
  Kontext: sie hat weder die Freigabe eines Prüfers noch ein fremdes `verified`, und das auch nicht nach dem Aktualisieren.

## Lesestand: `agent lesestand` (Ticket #1474)

Schreibt alle für **eine Identität** lesbaren, freigegebenen und gültigen Karten als Ordner, dazu eine Liste. Gedacht für ein Programm,
das den Vault einbettet und seinen Agenten nur geprüfte Texte zu lesen geben will. Der Befehl liest den Vault nur.

```bash
BLOOMMD_AGENT_KEY=… bloommd-wiki agent lesestand /data/learnings /data/lesestand     # Agent des Schlüssels
bloommd-wiki agent lesestand /data/learnings /data/lesestand --fuer agent-x          # Owner, mit den Rechten von agent-x
```

- **Identität.** Mit `BLOOMMD_AGENT_KEY` gilt immer der Agent des Schlüssels; `--fuer` ist dann ein Fehler. Ohne Schlüssel ist `--fuer`
  Pflicht. Ein unbekannter Name liest nichts (0 Karten, Exitcode 0).
- **Zugriffsprotokoll.** Mit `--fuer` stehen in `.bloommd/access-log.jsonl` dieselben Zeilen wie mit dem Schlüssel des Agenten, auch die
  Ablehnungen bei unbekanntem Namen. Das Werkzeug heißt dort `agent lesestand --fuer (Owner)`.
- **Aufgenommen** wird eine Karte nur, wenn alles gilt: lesbar; `freigabe: freigegeben` mit `freigegeben_hash`, der zum heutigen Text passt
  (die Altregel `status: bestätigt` + `verified` ohne `freigabe` reicht nicht); kein `superseded_by`; `status` fehlt oder ist `neu`,
  `bestätigt`, `unbestätigt`, `stable` oder `active`; `review_by` und `stale_after` fehlen oder sind lesbar und die Frist läuft noch.
  `verified` ist keine Bedingung, und dass Autor und Freigeber gleich sind, schließt nicht aus.
- **Fristen.** `review_by` gilt vor `stale_after`. Ein Datum gilt bis zum Ende des Tages (UTC), ein Zeitpunkt läuft genau dann ab (ohne
  Zeitzone: UTC).
- **Nie dabei:** der Bereich `Staende/`, versteckte Ordner wie `.bloommd/` und Verknüpfungen.
- **Ablage.** Jede Karte unter ihrem Pfad. Verweise in Bereiche, die die Identität nicht lesen darf, werden in den üblichen Schreibweisen
  ersetzt: im Text durch `[ausgeblendet]`, im Kopf und in `bloommd:meta` durch `ausgeblendet`. Gesucht wird nach den Pfaden aller Karten
  des Vaults; `relations`, `note` und `replaced_by` gelten auch, wenn das Ziel nicht existiert. In `source` und `blockedBy` zählen nur ein
  Wiki-Link, eine Endung `.md` und der Pfad einer vorhandenen Karte als Verweis; anderer Text bleibt. Ein Wiki-Link
  nur mit Namen wird ersetzt, wenn der Name allein zu einer nicht lesbaren Karte gehört. Ein bloßer Name im Satz, ohne Pfad und ohne
  `.md`, ist freier Text und bleibt stehen, ebenso ungewöhnliche Kodierungen (etwa doppelt %-kodiert). Zuletzt entsteht `lesestand.json`: `erzeugt_am`, `identitaet`, `karten` (je Karte `pfad`, `titel`, `version`,
  `hash` = `contentRevision` des Originals, `dateiHash` der geschriebenen Datei, `freigegeben_von`, `freigegeben_am`, `review_by`,
  `verified`; nach Pfad sortiert) und `ausgelassen`.
- **Ausgelassene Karten** erscheinen nur als Anzahl je Grund, nie mit Pfad: `nicht_freigegeben`, `freigabe_ohne_hash`, `text_geaendert`,
  `abgeloest`, `status_ausgeschlossen`, `status_unbekannt`, `datum_unlesbar`, `abgelaufen`, `nicht_verfuegbar` (Datei liegt nur in der Cloud
  eines Sync-Dienstes). Nicht lesbare Karten werden nicht mitgezählt.
- **Ziel** ist ein neuer oder leerer Ordner außerhalb des Vaults (kein `..`, keine Verknüpfung). Er entsteht ganz oder gar nicht. Ein neuer
  Ordner gehört nur dem Benutzer (0700); ein vorhandener leerer behält seine Rechte und wird abgelehnt (`ordner_ungueltig`), wenn dem Besitzer Lesen, Schreiben oder Betreten fehlt. Nach einem harten Abbruch des Prozesses kann neben dem
  Ziel ein Ordner `.lesestand-…` bleiben; er darf gelöscht werden.
- **Momentaufnahme.** Der Lesestand zeigt den Vault zur Zeit des Laufs. Spätere Änderungen an Karten, Freigaben oder Rechten erreichen ihn
  nicht; dafür den Befehl neu ausführen.
- **Grenze.** Fehlen Karten in der Auflistung des Vaults (mehr als 5000, oder ein Ordner lässt sich nicht laden), entsteht kein Ordner.
- **Ausgabe** (JSON): `ok`, `ordner`, `identitaet`, `karten` (Anzahl), `ausgelassen`. Fehler: `ok: false`, `code`, `fehler`, Exitcode 1 mit
  `schluessel_ungueltig`, `fuer_mit_schluessel`, `fuer_fehlt`, `rechte_unlesbar`, `rechte_geaendert` (während des Laufs entzogen),
  `vault_fehlt`, `ordner_ungueltig`, `ordner_nicht_leer`, `pfad_kollision`, `karte_nicht_lesbar`, `karte_nicht_ersetzbar`,
  `name_reserviert` (Bereich namens `lesestand.json`), `vault_zu_gross`, `vault_nicht_lesbar`, `ordner_nicht_verfuegbar`,
  `protokoll_fehlgeschlagen`, `schreiben_fehlgeschlagen`.

`agent context`, `agent stand`, `gate start` und die Suche sind davon nicht berührt und behalten ihre eigenen Regeln.

## Wochenroutine: Review für den Chief of Staff

Montags 07:00 UTC liefert [`scripts/learnings-review.sh`](../scripts/learnings-review.sh) die Meldung von
`agent review` (`LEARNINGS_VAULT` und `BLOOMMD_WIKI_BIN` überschreiben die Vorgaben, weitere Argumente wie `--days 7`
gehen an den Befehl). Das Skript liest nur. Es zustellen ist ein Betriebsschritt der OpenClaw-Automation (`--announce`,
`--channel`, `--to`), nicht des Skripts. Die Flags sind mit `openclaw cron add --help` (OpenClaw 2026.10.2) geprüft;
das Ziel von `--channel`/`--to` setzt der Betrieb:

```bash
cp scripts/learnings-review.sh /home/node/.openclaw/bin/learnings-review.sh
openclaw cron add --name learnings-review --cron "0 7 * * 1" --tz UTC \
  --command /home/node/.openclaw/bin/learnings-review.sh --timeout-seconds 300 \
  --announce --channel <kanal> --to <ziel-des-chief-of-staff>
openclaw cron list          # Status; openclaw cron runs --id <id> zeigt den letzten Lauf
```

Vor dem Einrichten einmal von Hand prüfen, dass der Text ankommt und dass der Lauf bei `NO_REPLY` keine Meldung
erzeugt; ob die Zustellung `NO_REPLY` unterdrückt, ist Sache der Automation und hier nicht belegt.

Danach entscheidet der Chief of Staff höchstens zehn Minuten je Woche mit `agent decide` über die Learnings aus (a);
Abgelaufenes aus (b) prüft der architect (siehe `docs/LEARNINGS.md`, „Bestätigen und Verwerfen“).

## Wiederherstellung

1. **Einzelne Änderung falsch:** `agent log`, dann `agent undo <change-id>` (siehe oben), danach Export neu erzeugen.
2. **Vault beschädigt oder Volume verloren:** Volume aus dem Backup des Betriebs zurückspielen. Der Vault ist ein
   Ordner mit Markdown-Dateien plus `.bloommd/`; er braucht keine Datenbank und kein Neuaufsetzen. Danach
   `bloommd-wiki agent rights /data/learnings` prüfen und den Export neu erzeugen.
3. **Export verloren:** ist abgeleitet; mit dem Export-Befehl aus dem Vault neu erzeugen.
4. **Binary verloren:** wie oben neu bauen.

## Muster für eine weitere Brand

1. Eigenes Volume für den Vault im Pod mounten (Betrieb) und den Ordner für den Export bereitstellen.
2. Binary bauen und unter `/home/node/.openclaw/bin/` ablegen.
3. Je Rolle `agent setup … --agent <rolle> --access read --area Learnings/<rolle>=write`, Schlüssel notieren, Rechte
   prüfen.
4. Je Rolle einen MCP-Eintrag `bloommd-<rolle>` mit dem Schlüssel der Rolle setzen, `openclaw mcp probe`.
5. Export-Skript und Automation einrichten.
6. Prüfen: Learning per MCP anlegen, mit einer anderen Rolle per `bloommd_search` finden, `agent log` ansehen,
   Export öffnen.

### Betrieb und Cluster-Teil: Kurzanleitung im Ops-Repo

Betrieb und Cluster-Teil stehen in der Kurzanleitung „Learnings-Ablage einrichten“ in `md-brand-cluster-base`
(Ops-Chief): PVC-Vorlage, Chart-Werte, der `system.md`-Abschnitt `adapter.wissen`, Rechte, Backup und Export. Dieses
Dokument deckt den Anwendungs- und Werkzeugteil ab (Binary, Vault, Rechte, MCP, Export-Skript, Prüfung). Die
Anleitung wird hier nicht wiederholt; beide ergänzen sich.

### Checkliste je Brand

Die Checkliste ergänzt die sechs Schritte, sie ersetzt sie nicht. Jede Brand arbeitet sie einmal ab; die
Verweise führen zum passenden Abschnitt.

- [ ] **Backend-Wahl:** Vor Schritt 1 festlegen, ob die Brand einen lokalen Vault (`--vault <ordner>`) oder die Cloud
  (`--cloud <url> [--workspace <id>]` mit `BLOOMMD_TOKEN`) nutzt. Der Vault braucht keinen Server und kein Netzziel,
  Rechte je Agent gibt es dort über einen eigenen Schlüssel je Agent, mit `--cloud` über Agent-Tokens; die Cloud ist
  der einzige Weg im Code, der Netzwerkzugriff nutzt (siehe [Überblick](#überblick), [Rechte](#rechte) und
  „Rechte je Rolle“ unter [Einzelbefehle für Skripte und den Adapter](#einzelbefehle-für-skripte-und-den-adapter)).
  Die weiteren Punkte beschreiben den Vault.
- [ ] **Rechte:** je Rolle `agent setup <vault> --agent <rolle> --access read --area Learnings/<rolle>=write`
  ausführen, den ausgegebenen Schlüssel in den MCP-Eintrag der Rolle (`BLOOMMD_AGENT_KEY`) eintragen und mit
  `agent rights <vault> --agent <rolle>` prüfen; danach `agent setup <vault> --access kein`, damit Aufrufe ohne
  Schlüssel nichts mehr dürfen (siehe [Rechte](#rechte)).
- [ ] **Vault-Name und Pfad:** Pfad des Vault-Ordners, Pfad des Export-Ordners **außerhalb** des Vaults und die
  MCP-Einträge `bloommd-<rolle>` (je Rolle einer) einmal festlegen und in allen Schritten und Skripten gleich
  verwenden (`LEARNINGS_VAULT`, `LEARNINGS_EXPORT_DIR`). Der Name der Brand gehört nicht in die Doku, sondern in die
  Konfiguration der Brand (siehe [Bausteine](#bausteine) und
  [MCP-Einträge in OpenClaw](#mcp-einträge-in-openclaw)).
- [ ] **Velero (Backup/Restore-Test des Volumes):** Anlage von Volume, Backup und Restore-Test gehören dem Betrieb;
  die Brand fordert sie dort an und prüft nach einem Restore `agent rights` und den Export (siehe
  [Wiederherstellung](#wiederherstellung)). Eine Velero-Konfiguration steht in diesem Repository nicht.
- [ ] **Täglicher statischer Export** (im Ticket „Wave-Export“ genannt): `scripts/learnings-export.sh` als Automation einrichten und die
  Zugriffsfrage klären, bevor der Export veröffentlicht wird; er enthält Learnings als Klartext (siehe
  [Statischer Export für Menschen und den Chief of Staff](#statischer-export-für-menschen-und-den-chief-of-staff)).
- [ ] **Verantwortlicher:** Je Aufgabe eine Rolle eintragen, keine Person: Backup (laut [Bausteine](#bausteine) der
  Betrieb), Rechte, Export und Wochenreview (laut [Wochenroutine](#wochenroutine-review-für-den-chief-of-staff)
  entscheidet der Chief of Staff, Abgelaufenes prüft der architect). Rechte und Export legt die Brand fest.

Ein Beispiel für eine zweite Brand ist content-world; die Checkliste gilt unabhängig davon für jede Brand.

Zugangsdaten gibt es in diesem Muster nicht; legt niemand welche an, gehören sie auch nicht in die Learnings
(siehe „Verbote“ in [LEARNINGS.md](LEARNINGS.md)).

## Für einen anderen Agenten lesen (`forAgent`)

Fragt Agent B den Agenten A, liest A mit `forAgent: "B"`: Die Lesewerkzeuge `bloommd_overview`, `bloommd_search`,
`bloommd_get_map`, `bloommd_get_node`, `bloommd_backlinks`, `bloommd_tasks` und `bloommd_decisions` geben dann nur
aus, was A **und** B lesen dürfen (Rechte aus `agents.json`, bei jedem Aufruf neu). Ein gesperrter Pfad sieht aus wie
ein fehlender, ein unbekannter Name oder eine unlesbare `agents.json` ergibt nichts. Alle anderen Werkzeuge lehnen den
Aufruf mit `forAgent` ab, ebenso das Ziel `cloud`.

Grenzen: `forAgent` kann Rechte nur verengen, A setzt den Wert selbst. Ohne ihn gelten A’s eigene Rechte; er ist
deshalb keine Zugriffssperre. Was A schon gelesen hat und Dateizugriffe neben BloomMD erfasst er nicht.

