# Semantische Suche: Entwurf (Ticket #648, W12-1)

**Status: Entwurf. Keine Funktionszusage, kein Termin außer den genannten Planungsgrenzen.** Das Dokument selbst
enthält keinen Produktivcode und keine Migration; Teile sind inzwischen umgesetzt, den Stand nennen die Abschnitte
„Stand W12-…“. Entscheidungsstand: Der Owner hat am 07.12.2026 E1–E11 freigegeben, E4 als V2, mit Auflagen zu
E6 und E9 ([Entscheidung in #648](https://github.com/moellenbeck-digital/BloomMD/issues/648#issuecomment-7474372003)).
Abschnitt 7 nennt Optionen und Empfehlungen; E4 und die Auflagen E6/E9 stehen dort. Aufwände und Zeitplan (Abschnitt 6)
bleiben Schätzungen. Dieses Dokument legt keine Tickets an und ändert kein Ticket.

Stand der Code-Aussagen: **Commit `759731d`** (`main`, 05.12.2026), nachgeführt am 06.12.2026 auf `bd6ada5` für die
Lesegrenze, den Zitatpfad, Z2 und den Messlauf (Abschnitt 0.1, Zeilen „Rechte für Lesen und Suche“ und „Referenzsatz
und Messlauf“). Jede übrige Aussage zum Ist-Zustand nennt Datei und Zeile von `759731d`; ändert sich der Code, gilt die
Zeile dieses Commits. „Belegt“ heißt: im Code gefunden und
gelesen. „Fehlt“ heißt: dort nicht gefunden. „Annahme“ heißt: nicht im Lauf geprüft und vor der Umsetzung zu prüfen.
Aussagen zu Modellen und zu pgvector stammen aus den jeweiligen öffentlichen Beschreibungen (Modellkarten,
pgvector-README, abgerufen am 05.12.2026), nicht aus eigenen Messungen. Preise sind Richtwerte aus Modellwissen und
vor der Entscheidung gegen die Preisliste des Anbieters zu prüfen.

**Grundlagen.**

- [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md) (#260) legt Suchfall, Rechte- und Zeitfilter, Zitate,
  Referenzfragen R1–R16, Fälle S1–S13 und Fehlerschwellen T1–T8 fest; der Referenzsatz des Messlaufs (#665/#676,
  [7.5](SUCHE-UND-RAG-PILOT.md#75-messlauf-seit-665)) führt sie bis R34 weiter. Es wird hier **verlinkt, nicht wiederholt**;
  dieses Dokument ergänzt die semantische Stufe, die #260 in
  [1.1](SUCHE-UND-RAG-PILOT.md#11-der-eine-suchfall) als „zu bewertende Variante desselben Falls“ vorsieht.
- [WISSENSPLATTFORM-VISION.md](WISSENSPLATTFORM-VISION.md) ist die Grundlage der Wissens- und Handlungsschicht: Ein
  eigenes Dokument dieses Namens gibt es im Repo nicht (geprüft: `docs/`). Der Grundsatz „Suche respektiert Rechte.
  Weder semantische noch föderierte Suche darf Inhalte außerhalb des erlaubten Bereichs erschließen“ steht dort unter
  den Produktprinzipien; die Einordnung ist Thema 2 in [WISSENSPLATTFORM-ROADMAP.md](WISSENSPLATTFORM-ROADMAP.md).
- [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md) (#262) liefert die serverseitige Grenze, auf die dieses
  Dokument aufsetzt ([Abschnitt 4](RECHTE-UND-DELEGATION.md#4-eine-serverseitige-grenze)).
- „Teil 2“ (Volltext) ist im Repo **kein eigenes Dokument**. Als Volltext-Grundlage gilt der Ist-Zustand der
  Stichwortsuche nach [#260, 1.4](SUCHE-UND-RAG-PILOT.md#14-ist-zustand-der-suche) (Abschnitt 0.1 unten).

**Grundsatz (aus Vision und #260, hier unverändert).** Semantische Suche umgeht keine Berechtigung. Der Rechtefilter
greift vor Index-Zugriff, vor Ranking und vor dem Modellkontext. Ein Embedding ist so schutzbedürftig wie der Text,
aus dem es entstand.

## Inhalt

0. [Ausgangslage](#0-ausgangslage)
1. [Embedding-Modell: lokal gegen API](#1-embedding-modell-lokal-gegen-api)
2. [Speicher und Index](#2-speicher-und-index)
3. [Hybrides Ranking und Zitate](#3-hybrides-ranking-und-zitate)
4. [Rechte](#4-rechte)
5. [Abnahme: Referenzfragen und Schwellen](#5-abnahme-referenzfragen-und-schwellen)
6. [Ticketschnitt W12-2 ff.](#6-ticketschnitt-w12-2-ff)
7. [Entscheidungsliste für Max](#7-entscheidungsliste-für-max)
8. [English summary](#8-english-summary)

## 0. Ausgangslage

### 0.1 Ist-Zustand (belegt, Stand `759731d`; Lesegrenze und Messlauf `bd6ada5`)

| Baustein | Befund | Beleg |
| --- | --- | --- |
| Postgres | Optional für lokalen und selbst betriebenen Einsatz, **Pflicht für gehostete Workspaces**; privates Beta auf CloudNativePG, jedes TLS-erreichbare Postgres verhält sich gleich | `docs/ARCHITECTURE.md:107-109` |
| Dokumente | Eine Zeile je Karte: `markdown text`, `frontmatter jsonb`, `version bigint`, `filename`, `deleted_at`; eindeutig je `(workspace_id, lower(filename))` | `apps/app/db/002_cloud_security.sql:50-65` |
| Mandantenschutz per Fremdschlüssel | `unique (id, workspace_id)` auf `bloom_documents`; abgeleitete Tabellen binden Dokument **und** Workspace mit zusammengesetztem Fremdschlüssel und `on delete cascade` (Vorbild für einen Index) | `apps/app/db/005_tenant_integrity.sql:6`, `apps/app/db/012_document_revisions.sql:7-23` |
| Volltext in der Datenbank | **Fehlt.** Weder `tsvector` noch Volltextindex; kein `pgvector`, keine Erweiterung | Suche nach `tsvector`, `to_tsvector`, `ts_rank`, `pgvector` in `*.ts`, `*.sql`, `*.yml`, `*.md` (vor Anlage dieses Dokuments): keine Treffer |
| Stichwortsuche (Volltext) | Prozessintern, ohne Index: Dateien rein, Treffer raus; Gewichtung Titel 100, Pfad 40, Inhalt 10, Sortierung nach Wert und Pfad | `packages/core/src/workspace-search.ts:71,104,108,113,126-127` |
| Wissenssuche über Karten | `KnowledgeService.search` liest die Liste des Stores, jede Karte einzeln, filtert Status/Tag/Bereich und abgelaufene oder als `veraltet`/`ersetzt`/`verworfen` markierte Karten | `packages/wiki-cli/src/knowledge-service.ts:511,518,522,527`, `packages/core/src/knowledge.ts:928` |
| Zwei Stores hinter einer Schnittstelle | `KnowledgeStore` mit `VaultKnowledgeStore` (Dateien, kein Server) und `CloudKnowledgeStore` (HTTP-Schnittstelle der App) | `packages/wiki-cli/src/knowledge-store.ts:47,115,139,249,265,275` |
| Rechte Agent | `kein`/`read`/`propose`/`write` (`kein` = kein Zugriff, auch kein Lesen), je Bereich, längster passender Bereich gewinnt; Bereich aus dem Dateinamen; ohne Eintrag `kein` (E4 = V2, #705, [RECHTE-UND-DELEGATION.md, 4.4](RECHTE-UND-DELEGATION.md#44-rückfall-kein-überall-entscheidung-e4--v2-ticket-705)); der Gate liest die Rechte bei **jedem** Aufruf aus der Datenbank | `packages/core/src/agent-ledger.ts:138,186-193,205`, `apps/app/src/lib/agent-gate.ts:39-45` (Zeilen: Stand vor #705); `kein` als Rückfall: `agent-ledger.ts` (`accessFor`, `checkAccessConfig`), `apps/app/src/lib/db.ts` (`agentAccessOrKein`) |
| Rechte Token und Mitglied | Token-Ticket: nicht widerrufen, nicht abgelaufen, an den Workspace gebunden (bei jeder Verbindung); Laden nur für Mitglieder; Speichern, Anlegen, Umbenennen, Löschen nur für `owner`/`editor` | `packages/sync/src/persistence.ts:170-190,214-230,246,355,392,424` |
| Rechte für Lesen und Suche | **Vorhanden seit #668 (Stichwortsuche)**, nachgeführt auf `bd6ada5`: `searchWorkspace` und `KnowledgeService.search` fragen die vorhandene Lesegrenze (#597/#598) je Anfrage neu über `ReadBoundary`, vor der Kandidatenbildung; Zitatpfad (#667) und Z2 (#666/#674) gehören dazu. Für die **semantische** Stufe fehlt sie weiter: ein Index in der Datenbank kennt weder Akteur noch Grenze (Abschnitt 4.2, F1) | [#260, 1.4](SUCHE-UND-RAG-PILOT.md#14-ist-zustand-der-suche) (Stand `bd6ada5`); frühere Fassung (`759731d`): `workspace-search.ts:14-24`, `knowledge-service.ts:511-538` |
| Referenzsatz und Messlauf | **Vorhanden seit #665/#676:** `bun run pilot:messlauf` misst T1–T8 im Dateimodus (Variante V2, drei Kanäle, 35 Fragen R1–R34 samt Varianten, S1–S13 teils messbar); Quelle `scripts/pilot/referenzsatz.ts`. Seit #685 zeichnet der Messlauf den Modellkontext der Suchseite auf (MCP-Ergebnisse, Agenten-CLI; 7.6). Nicht Teil: Cloud-Variante V1, semantische Stufe, Zwillingstest D/D′, Kontext der Agentenlaufzeit | [SUCHE-UND-RAG-PILOT.md, 7.5](SUCHE-UND-RAG-PILOT.md#75-messlauf-seit-665), [nachweise/t665.md](nachweise/t665.md), `scripts/pilot/referenzsatz.ts` |
| Alle Schreibwege | Sync-Persistenz (`save`, `create`, `rename`, `delete`), App-Funktionen `writeCloudDocument`, `renameCloudDocument`, `deleteCloudDocument`, endgültiges Löschen weich gelöschter Karten | `packages/sync/src/persistence.ts:246,355,392,424`, `apps/app/src/lib/db.ts:2604,2677,2723`, `apps/app/scripts/maintenance.ts:24` |
| Knoten-ID | Jede Überschrift trägt `<!-- bloommd:id=… -->`; Knoten sind Abschnitte **innerhalb** der Markdown-Datei | `packages/core/src/obsidian-markdown.ts:70` |
| Test- und Entwicklungsdatenbank | `postgres:17-alpine` in CI und lokalem Compose, „gleicher Tag“ als Absicht | `.github/workflows/ci.yml:101-104`, `deploy/local/docker-compose.yml:21` |
| Datenbanktests | 14 Integrationstests gegen echtes Postgres (`*-db.integration.test.ts`), u. a. für Token-Rechte | `tests/integration/agent-token-rights-db.integration.test.ts` |
| Embedding, Vektor, Rerank | **Fehlt** (wie in #260) | – |

### 0.2 Was daraus folgt

1. **Rechte und Dokumente liegen in derselben Datenbank.** Ein Index in Postgres kann Rechte in derselben Anweisung
   und im selben Snapshot prüfen wie die Treffer ranken. Das ist für „Filter vor Ranking“ und „Entzug wirkt
   sofort“ der entscheidende Vorteil.
2. **Es gibt zwei Betriebsarten.** Gehostete Workspaces haben Postgres und Token-Rechte; lokale Vaults (Learnings-Pilot
   [#116](https://github.com/moellenbeck-digital/BloomMD/issues/116)) haben weder Server noch Datenbank. Der
   Pilot von W12 braucht die Rechte-Fälle aus #260 (Token, Mitgliedschaft, Entzug) und läuft deshalb **im
   Cloud-Workspace auf dem Testsystem**. Eine Lösung für lokale Vaults ist ein eigenes, späteres Ticket (Abschnitt 2.4).
3. **Die Grenze für Lesen gilt bisher nur für die Stichwortsuche.** Seit #668 ist T1 dort messbar (Messlauf, Abschnitt 5);
   für die semantische Abfrage in der Datenbank braucht W12 eine **Mindestgrenze** (Abschnitt 4.2) und ersetzt die
   Entscheidung in #262 nicht.

## 1. Embedding-Modell: lokal gegen API

### 1.1 Was bewertet wird

Ein Embedding-Modell macht aus einem Textabschnitt einen Vektor. Es wird an zwei Stellen aufgerufen: beim **Indexieren**
(Inhalt der Karten eines Workspace) und bei **jeder Suchanfrage** (der Fragetext). Beide Aufrufe sind Datenfluss.
Bewertet wird nach: **Datenabfluss/Datenschutz**, **Kosten**, **Qualität für Deutsch und Englisch** (auch
sprachübergreifend: deutsche Frage, englische Quelle und umgekehrt), **Betrieb**.

### 1.2 Optionen

| Option | Datenabfluss und Datenschutz | Kosten | Qualität DE/EN | Betrieb |
| --- | --- | --- | --- | --- |
| **L1 Lokal: BGE-M3** (≈ 568 Mio. Parameter, 1024 Dimensionen, bis 8192 Token Eingabe, mehr als 100 Sprachen; ein Durchlauf liefert dichte und spärliche Vektoren) | **Keiner.** Inhalt und Fragen bleiben im Cluster; kein Auftragsverarbeiter, keine Drittlandübermittlung. Lizenz laut Modellkarte freizügig (vor Einsatz prüfen) | Keine Nutzungsgebühr; Rechenzeit und Speicher des Dienstes (Schätzung: 2–3 GB Arbeitsspeicher je Instanz, CPU genügt für den Pilot; Durchsatz im Pilot messen) | Ausdrücklich mehrsprachig und sprachübergreifend ausgelegt; bewährt für DE/EN. Kein Prompt-Präfix nötig | Eigener Dienst im Cluster (Container mit Embedding-Server), nicht im App-Pod; ein Modellgewicht zu pflegen |
| **L2 Lokal: Qwen3-Embedding-0.6B** (0,6 Mrd. Parameter, bis 1024 Dimensionen frei wählbar, 32k Token, mehr als 100 Sprachen, aufgabenbezogene Anweisung möglich) | Wie L1 | Wie L1; frei wählbare Dimension (z. B. 512) halbiert den Speicher | Die Modellkarte nennt die 8-Mrd.-Variante auf Platz 1 der mehrsprachigen MTEB-Rangliste (Stand 05.06.2025); für die 0,6B-Variante **keine eigene Messung**. Anweisungsabhängig: ohne passende Anweisung schwächer | Wie L1; größere Varianten (4B/8B) brauchen GPU |
| **L3 Weitere lokale Modelle** (z. B. multilingual-e5, nomic-embed-text-v2, EmbeddingGemma) | Wie L1 | Wie L1 | **Nicht bewertet** | Nur bei Bedarf |
| **A1 API, Anbieter in der EU** (z. B. Mistral Embed) | **Fragen und Inhalte gehen an einen Dritten.** Auftragsverarbeitungsvertrag nötig; Speicherung/Training laut Anbieterbedingungen prüfen. Aus Sicht der Vision (Brand-Wissen nicht auf externe Dienste) ein Bruch des Grundsatzes „ohne Cloud-Bindung“ | Nutzungsgebühr je Token (Richtwert ca. 0,10 USD je Million Token; prüfen) | Gut für DE/EN laut Anbieter; **keine eigene Messung** | Kein eigener Dienst; Abhängigkeit von Verfügbarkeit, Preis, Modellabkündigung (Modellwechsel = Neuaufbau, 2.3) |
| **A2 API, Anbieter außerhalb der EU** (z. B. OpenAI `text-embedding-3-large`/`-small`, Cohere, Voyage) | Wie A1, zusätzlich **Drittlandübermittlung** (Standardvertragsklauseln oder Angemessenheitsbeschluss), je nach Anbieter Aufbewahrung der Anfragen | Richtwerte: `-3-small` ca. 0,02 USD, `-3-large` ca. 0,13 USD je Million Token (prüfen) | Hoch bei DE/EN laut Anbieter; **keine eigene Messung** | Wie A1 |

**Größenordnung der Kosten.** Annahme für einen Pilotkorpus: 2.000 Karten mit je rund 1.500 Token, also etwa 3 Mio.
Token. Ein vollständiger Neuaufbau kostet bei API-Preisen zwischen ca. 0,06 und 0,40 USD; Suchanfragen sind
vernachlässigbar. **Die Kosten entscheiden die Wahl also nicht, der Datenabfluss tut es.** Bei lokalen Modellen
fällt stattdessen Rechenzeit an (im Pilot messen, Abschnitt 6, W12-9).

### 1.3 Qualität: Entscheidungsregel statt Behauptung

Öffentliche Ranglisten (MTEB, MIRACL) messen andere Korpora als Karten mit Überschriften, Tabellen und Platzhalter-
Fachbegriffen. Die Qualität wird deshalb **an den Referenzfragen aus Abschnitt 5** gemessen (Ticket W12-9). Regel:

1. Der Pilot startet mit **BGE-M3** (L1).
2. **Qwen3-Embedding-0.6B** (L2) läuft als Herausforderer auf denselben Fragen. Wechsel nur, wenn L2 bei T9 **und**
   T11 (Abschnitt 5.4) um mindestens 0,05 besser ist und T1/T2 gleich bleiben.
3. Ein API-Modell läuft **nur als Referenzmessung** auf Testdaten (Platzhalter, keine echten Daten), um zu zeigen, was
   die lokale Wahl kostet. Echte Inhalte gehen im Pilot nicht an einen API-Anbieter.

### 1.4 Empfehlung (Punkt 1)

> **Empfehlung: lokales Modell, im Pilot BGE-M3, als eigener Dienst im Cluster. Kein Datenabfluss im Pilot.**
> Begründung: (a) Der Grundsatz der Vision („Suche respektiert Rechte“, keine Cloud-Bindung) und #260 2.1 („Modell
> bekommt nur freigegebene Abschnitte“) sind mit lokalem Modell ohne Vertragsklärung einzuhalten; (b) die Kosten sprechen
> nicht für die API; (c) BGE-M3 deckt DE, EN und sprachübergreifende Fragen ab, braucht keine Anweisungsvorlage und läuft
> ohne GPU. **Ein API-Modell wird später höchstens je Workspace zuschaltbar** (Opt-in, Auftragsverarbeitungsvertrag,
> Anzeige „an externe Modelle übertragene Daten“ nach Thema 9 der Roadmap), nicht als Voreinstellung.
>
> **Festlegungen, die das Modell austauschbar halten:** Jede Zeile des Index trägt `model_id` samt Dimension; Anfragen
> vergleichen nur Vektoren **derselben** `model_id`; ein Modellwechsel ist ein Neuaufbau (2.3), kein Umbau.

## 2. Speicher und Index

### 2.1 Optionen

| Kriterium | **A: pgvector im vorhandenen Postgres** | **B: eigene Vektordatenbank** (z. B. Qdrant, Weaviate) | **C: prozessinterner Index** (Datei oder SQLite mit Vektorerweiterung, Brute-Force) |
| --- | --- | --- | --- |
| Rechte im selben Snapshot wie das Ranking | **Ja.** Join auf `bloom_documents`, `bloom_workspace_members`, Token- und Bereichsrechte in **einer** Anweisung | **Nein.** Rechte liegen in Postgres; die Vektordatenbank bekommt entweder eine **Kopie** der Rechte als Filterfeld (kann veralten, Entzug nicht sofort) oder zwei Aufrufe (Race) | Nur im Vault-Modus sinnvoll; Rechte gibt es dort nicht |
| Entzug wirkt sofort ohne Neuaufbau | **Ja** (4.3): Rechte werden bei der Abfrage gelesen, nicht im Index gespeichert | Nur, wenn Filterfeld und Rechte bei jedem Entzug synchron geändert werden; sonst Lücke | – |
| Löschen (weich/endgültig, Workspace) | `deleted_at` im Join; endgültig und je Workspace über `on delete cascade` | Zweiter Löschpfad, der mit `maintenance.ts:24` und Workspace-Löschung synchron zu halten ist | Datei löschen |
| Konsistenz mit der Karte | Gleiche Datenbank, Version je Chunk, Prüfung in der Anfrage (2.2) | Verzögerter Abgleich, zwei Wahrheiten | Datei neben dem Vault |
| Betrieb | **Kein neuer Dienst**, Sicherung und Löschfristen wie bisher; benötigt die Erweiterung `vector` (Annahme: nicht in `postgres:17-alpine` enthalten, Abschnitt 2.5) | Neuer Dienst, eigene Sicherung, eigener Zugang, eigene Löschfristen | Kein Dienst |
| Skalierung | Exakte Suche (Voreinstellung von pgvector) je Workspace bis in den fünfstelligen Chunk-Bereich ohne Index; danach ANN-Index mit Trennung je Workspace (2.5) | Stark | Bis wenige tausend Chunks |
| Hauptrisiko | Erweiterung auf CloudNativePG und in CI bereitstellen | Rechte-Lücke durch Kopie; neuer Angriffspunkt | Nicht für gehostete Workspaces geeignet |

**D: Volltext in Postgres (`tsvector`)** ist keine Vektor-Alternative, sondern die mögliche **lexikalische Seite** des
Hybrids. Sie fehlt im Code (0.1). Für den Pilot bleibt die lexikalische Seite die bestehende prozessinterne Suche,
**auf die freigegebene Menge beschränkt** (3.2). Ein Wechsel auf `tsvector` ist ein späteres Ticket und nicht Teil
des Piloten.

### 2.2 Entwurf des Index (kein Migrationscode)

Ein Index aus Chunks, jeder an genau eine Karte und Version gebunden. **Der Index speichert weder Text noch Rechte:**

```sql
-- Entwurf, nicht Teil dieses Tickets.
create table bloom_embedding_chunks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  document_id uuid not null,
  document_version bigint not null,      -- Version der Karte, aus der der Chunk geschnitten wurde
  node_id text not null,                 -- bloommd:id der Überschrift; '' = Frontmatter/Kartenebene
  chunk_no int not null,                 -- Reihenfolge innerhalb des Knotens
  content_hash text not null,            -- sha256 über Chunker-Version, Modell-ID und Chunk-Text
  model_id text not null,                -- z. B. 'bge-m3:1024'
  embedding vector(1024) not null,
  created_at timestamptz not null default now(),
  unique (document_id, model_id, node_id, chunk_no),
  foreign key (document_id, workspace_id)
    references bloom_documents (id, workspace_id) on delete cascade   -- Muster wie 012_document_revisions.sql
);
create index on bloom_embedding_chunks (workspace_id, model_id);
-- bewusst KEIN ANN-Index im Pilot (2.5).
```

- **Kein Text im Index.** Auszug und Modellkontext entstehen aus dem **lebenden** Text der Karte (4.2, Regel F5).
  Es gibt keine zweite Kopie des Inhalts, die Löschen oder Entzug überleben könnte. `content_hash` und
  `document_version` erkennen veraltete Chunks (2.3).
- **Keine Rechtespalten.** `workspace_id` dient nur der Eingrenzung und der Fremdschlüsselprüfung, **nicht** der
  Berechtigung. Bereich und Zugriff kommen bei der Abfrage aus `bloom_documents.filename` und den Rechtetabellen
  (4.2). Eine Umbenennung in einen anderen Bereich ändert die Rechte ohne Eingriff in den Index.
- **Größe.** 1024 Dimensionen als `vector` sind ≈ 4,1 KB je Chunk; 10.000 Chunks ≈ 41 MB, 100.000 ≈ 410 MB. `halfvec`
  halbiert das. Die Daten liegen in derselben Datenbank, Sicherung und Löschfrist gelten mit (Anschluss an
  [LOESCHKONZEPT.md](LOESCHKONZEPT.md)). Embeddings zählen im Pilot nicht gegen die Quota; danach wird neu
  entschieden (E8 (a), beschlossen am 07.12.2026, Entscheidung in W12-10, Abschnitt 7).

### 2.3 Neuaufbau und inkrementelles Update

**Einheit der Änderung ist die Karte (Version).** Knoten sind Abschnitte in der Datei und werden über denselben
Speichervorgang geändert; ein Knoten-Update ist also ein Karten-Update, das **auf Chunk-Ebene** abgeglichen wird.

| Ereignis | Wirkung auf den Index | Auslöser |
| --- | --- | --- |
| Karte angelegt oder gespeichert (neue Version) | Chunks neu schneiden; **nur Chunks mit geändertem `content_hash` neu einbetten**; unveränderte Chunks behalten ihren Vektor und bekommen die neue `document_version`; weggefallene Chunks löschen | Datenbank-Trigger auf `bloom_documents` schreibt `(document_id, version)` in eine Warteschlange |
| Überschrift oder Absatz geändert | Nur die betroffenen Chunks (gleiche Regel) | wie oben |
| Karte umbenannt (Bereich ändert sich) | **Kein** Eingriff in den Index; die Rechte folgen dem Dateinamen bei der Abfrage | – |
| Karte weich gelöscht (`deleted_at`) | Sofort unauffindbar durch den Join; Chunks bleiben bis zum endgültigen Löschen liegen | – |
| Karte endgültig gelöscht / Workspace gelöscht | Chunks verschwinden durch `on delete cascade` | `maintenance.ts:24`, Löschung des Workspace |
| Frontmatter geändert (z. B. `status: veraltet`) | Zeitfilter Z2 gilt sofort, weil er bei der Abfrage aus dem lebenden Frontmatter gelesen wird; Chunks bleiben | – |
| Chunker oder Modell geändert | **Neuaufbau**: neue Chunks mit neuer `model_id` neben den alten schreiben, je Workspace umschalten, alte löschen | Befehl je Workspace |

**Warum ein Datenbank-Trigger.** Es gibt mindestens acht Schreibpfade (0.1, „Alle Schreibwege“). Ein Trigger auf
`bloom_documents` erfasst sie alle, auch künftige, ohne dass jeder Pfad im Code eine Index-Zeile pflegen muss. Der
Trigger schreibt nur eine Warteschlangenzeile; **Einbettung läuft nie im Schreibpfad.**

**Ablauf des Arbeiters** (Skizze): Zeile mit `for update skip locked` holen; Karte lesen; deterministisch schneiden;
Hashes mit den vorhandenen Zeilen vergleichen; Änderungen einbetten (Stapel); in **einer** Transaktion schreiben, mit
der Bedingung, dass `bloom_documents.version` noch der gelesenen entspricht; sonst verwerfen (es gibt dann eine neuere
Warteschlangenzeile). Der Vorgang ist wiederholbar und mehrfach ausführbar (idempotent).

**Konsistenz und Veralten.** Zwischen Speichern und Indexierung liegt ein Zeitfenster (Ziel p95 ≤ 60 s, T13). In
diesem Fenster gilt: Die Karte ist über die lexikalische Seite auffindbar; ein Chunk, dessen `document_version` nicht
der lebenden Version entspricht, **wird nicht geliefert** (er veraltet nicht still, er fällt heraus). Damit
erscheint nie ein Auszug einer alten Fassung als Beleg (T15).

**Neuaufbau-Aufwand.** Ein vollständiger Neuaufbau kostet die Einbettungszeit des Korpus (lokal: Rechenzeit, im Pilot
messen) und ist nur nötig bei Modell- oder Chunker-Wechsel oder nach Datenverlust des Index. Embeddings sind
**abgeleitete Daten**: Sie lassen sich aus den Karten jederzeit neu erzeugen und sind nicht die Quelle der Wahrheit.

#### Stand W12-5 (Ticket #693): Arbeiter und Neuaufbau

Code: `apps/app/src/lib/embedding-indexer.ts` (Arbeiter, Neuaufbau), `embedding-indexer-cli.ts` (die beiden Befehle), Aufrufer in
`apps/app/scripts/embedding-worker.ts` und `embedding-rebuild.ts`; seit #801 dazu `embedding-switch.ts` (`embedding:switch`, Test `embedding-switch.test.ts` und `tests/integration/embedding-switch-db.integration.test.ts`, Marke `@t801`). Tests: `embedding-indexer-cli.test.ts` und
`tests/integration/embedding-indexer-db.integration.test.ts` (Marke `@t693`, Postgres mit pgvector, Stub-Provider, der Aufrufe und Texte zählt, S17).
Der Arbeiter bettet mit dem `EmbeddingProvider` aus 6.1 (W12-4) ein; ohne `BLOOMMD_EMBEDDING_URL` startet er nicht und sagt
„Embedding-Dienst nicht konfiguriert“. Deployment des Arbeiters und Verdrahtung der Abfrage (W12-6/7) gehören nicht dazu.

| Befehl | Verhalten |
| --- | --- |
| `bun run --cwd apps/app embedding:worker` | läuft dauerhaft; ist die Warteschlange leer, schaut er alle `BLOOMMD_EMBEDDING_WORKER_POLL_MS` (2000) wieder nach; SIGINT/SIGTERM beenden ihn. Ein Datenbankfehler beendet die Schleife nicht. |
| `bun run --cwd apps/app embedding:worker --once` | arbeitet die Warteschlange ab und endet. Exit 0; 1, wenn eine Zeile an einem Dienstfehler liegen blieb; 2 ohne Datenbank, ohne Dienst oder mit falschem Aufruf. |
| `bun run --cwd apps/app embedding:rebuild --workspace <id>` | geht alle lebenden Karten des Workspace mit derselben Logik durch und löscht danach die Chunks **anderer** `model_id` dieses Workspace. Bei Schalter aus (`semantic_search_enabled`) bricht er mit einer Meldung ab (Exit 2) und ändert nichts. Fällt der Dienst aus, bricht er ab (Exit 1) und löscht nichts: die alten Chunks bleiben nutzbar; der Befehl ist wiederholbar. |
| `bun run --cwd apps/app embedding:switch --workspace <id> --on` / `--off` | schaltet die semantische Suche **eines** Workspace ein oder aus (`bloom_workspaces.semantic_search_enabled`; #801, Pilot Teil A), ohne SQL von Hand. `--on` setzt den Schalter und nennt als nächsten Schritt `embedding:rebuild --workspace <id>`. `--off` setzt ihn zurück und löscht die Queue-Zeilen und Chunks dieses Workspace (danach liegen dort keine Vektoren mehr). Ein zweiter Aufruf ist kein Fehler („war schon an/aus“). Exit 0; 2 bei falschem Aufruf (kein oder beide Schalter, kein `--workspace`), ohne `DATABASE_URL`, bei ungültiger oder unbekannter Workspace-ID (nichts wird geändert); 1 bei einem Datenbankfehler (Rollback). Kurzanleitung: [PILOT-NUTZEN.md](PILOT-NUTZEN.md) / [PILOT-USAGE.md](PILOT-USAGE.md). |

**Ablauf je Zeile** (eine Transaktion): Zeile mit `for update skip locked` holen (Reihenfolge `enqueued_at, id`), Sperre je Karte
(`pg_advisory_xact_lock`, zwei Zeilen derselben Karte laufen nacheinander), lebende Karte lesen, mit `chunkMap` schneiden, Hashes mit den
Zeilen derselben `model_id` vergleichen, nur neue oder geänderte Chunks einbetten (Stapel der Größe `batchSize`), dann schreiben: neue
Chunks einfügen, bei unveränderten nur `document_version` setzen, weggefallene löschen, Queue-Zeile löschen. Geschrieben wird nur, wenn
`bloom_documents.version` (gesperrt mit `for share`) noch der gelesenen entspricht; sonst wird alles verworfen und die alte Queue-Zeile
entfernt, denn die neuere Version hat ihre eigene Zeile. Es bleibt also kein Chunk einer verworfenen Version.

- **Sonderfälle.** Karte weich gelöscht, fehlt oder Schalter aus: Queue-Zeile weg, nichts eingebettet (Chunks einer weich gelöschten Karte
  bleiben bis zum endgültigen Löschen, 2.3). `EmbeddingError` (auch falsche Länge oder Zahl der Vektoren): Rollback, die Zeile bleibt, die
  Schleife nimmt in diesem Durchgang die nächste Zeile und holt die liegen gebliebene im nächsten nach.
- **Vektor behalten.** Ein Chunk, dessen Hash in derselben Karte und Modell schon vorkommt (er wanderte, weil z. B. seine Überschrift
  umbenannt wurde und sich damit seine Knoten-Kennung änderte; ohne `bloommd:id` leitet sich die Kennung vom Überschriftentext ab), übernimmt
  den Vektor und kostet keine Einbettung. Karten ohne `bloommd:id` werden nicht vorher mit `ensureHeadingIds` versehen; die abgeleiteten
  Kennungen werden hingenommen (Hinweis unter „Stand W12-3“, Regel 6).
- **Umbenennen** ändert den Index nicht: gleiche Zeilen und Vektoren, nur `document_version` zieht mit der neuen Kartenversion mit
  (null Einbettungen).
- **Wiederholbar.** `embedding:rebuild` ein zweites Mal: 0 Einbettungsaufrufe, Zeilen und Vektoren unverändert. Nach einem Modellwechsel
  (`BLOOMMD_EMBEDDING_MODEL_ID`) gibt es im Workspace nur noch Chunks der neuen `model_id`; andere Workspaces bleiben unberührt. Ändert sich
  eine Karte während des Neuaufbaus, wird sie bis zu dreimal neu versucht, danach wartet ihre neuere Queue-Zeile auf den Arbeiter.
- **Kein Kartentext im Log.** Ausgaben und Fehler nennen nur Queue-IDs, Karten-IDs, Zähler und Fehlercodes; keine Pfade, Titel oder Texte.
- **Leseweg F2.** Der Arbeiter liest den Index nur, um eine Karte abzugleichen (Zeilen einer Karte); Abfragen für Antworten laufen weiter
  allein über `semanticSearch` (der Quelltext-Test in `semantic-search.test.ts` nimmt `embedding-indexer.ts` ausdrücklich aus).

### 2.4 Lokale Vaults ohne Datenbank

Der Learnings-Pilot (#116) nutzt einen lokalen Vault ohne Server. Dort gibt es weder Token-Rechte noch Postgres (0.2).
Option C (Datei oder SQLite im Vault-Ordner, Brute-Force-Suche) passt dafür, **gehört aber nicht in den Pilot von
W12** und bekommt ein eigenes Ticket (W12-11). Die Schnittstelle (3.1) ist so geschnitten, dass beide Speicher
dasselbe Ergebnisformat liefern.

### 2.5 Pflichtpunkte für pgvector

1. **Erweiterung bereitstellen.** `postgres:17-alpine` (CI, lokales Compose) enthält pgvector **nach Annahme nicht**;
   CI und Compose müssen gemeinsam auf ein Image mit der Erweiterung wechseln (der Kommentar in `ci.yml` fordert den
   gleichen Tag). Auf dem Testsystem (CloudNativePG) ist zu klären, welches Image die Erweiterung liefert und wer sie
   mit welchem Recht anlegt. **Das ist der erste Blocker (W12-2) und eine Aufgabe des Betreibers.**
   **Erledigt (Image, Testsystem; #691, 07.12.2026):** Auf dem Testsystem läuft Postgres auf `pgvector/pgvector:pg17`
   (Erweiterung `vector` 0.8.7). CI (beide Postgres-Dienste) und `deploy/local/docker-compose.yml` nutzen denselben Tag.
   `create extension if not exists vector` steht in der Migration `apps/app/db/021_embedding_index.sql` (und im Schema
   von `db:migrate`), dazu `bloom_embedding_chunks` (ohne ANN-Index), `bloom_embedding_queue`, der Schalter
   `bloom_workspaces.semantic_search_enabled` (Standard `false`) und der Trigger auf `bloom_documents`. Offen bleibt das
   Image der Produktion (CNPG, Betreiber, O15/#205): Dort muss die Erweiterung vor `db:migrate` verfügbar sein.
2. **Filter und ANN-Index nicht mischen.** pgvector wendet bei Näherungsindizes (HNSW, IVFFlat) den Filter **nach**
   dem Index-Scan an: Bei einem Filter, der 10 % der Zeilen trifft, liefert HNSW mit Voreinstellung im Mittel 4 von
   40 Kandidaten; und ein gemeinsamer Näherungsindex lässt Vektoren eines Mandanten Recall und Geschwindigkeit eines
   anderen beeinflussen (pgvector-README, Abschnitte „Filtering“ und „Multitenancy“). Beides widerspricht
   „Filter vor Ranking“. **Festlegung für den Pilot: kein Näherungsindex, exakte Suche auf der durch den Filter
   begrenzten Menge** (Index nur auf `workspace_id`, `model_id`).
3. **Schwelle für spätere Näherungsindizes.** Erst wenn die exakte Suche bei einem Workspace das Ziel T16 verfehlt
   (Vorschlag: mehr als 50.000 Chunks je Workspace, im Messlauf bestätigen), kommt ein Näherungsindex, dann **je
   Workspace getrennt** (Partitionierung oder Teilindex), nie ein gemeinsamer Index über Mandanten (W12-14).
4. **Grenzen der Erweiterung.** `vector` bis 2.000, `halfvec` bis 4.000 Dimensionen (pgvector-README). 1024 liegen
   darunter; größere Modelle (z. B. 4B mit 2560) bräuchten `halfvec` oder verkürzte Dimension.

### 2.6 Empfehlung (Punkt 2)

> **Empfehlung: pgvector im vorhandenen Postgres (Option A), exakte Suche ohne Näherungsindex, Index aus Chunks ohne Text
> und ohne Rechtespalten, Aktualisierung über Trigger, Warteschlange und Arbeiter.** Begründung: Rechte,
> Löschen und Karte liegen schon dort; nur so greift der Rechtefilter im selben Snapshot **vor** dem Ranking, und ein
> Entzug wirkt ohne Eingriff in den Index (4.3). Eine eigene Vektordatenbank (B) bräuchte eine Rechtekopie und damit
> genau die Lücke, die #260 ausschließt. Für lokale Vaults kommt später ein dateibasierter Index (C, W12-11).
> **Bedingung:** Die Erweiterung steht auf dem Testsystem bis **Do 10.12.2026**; sonst ist der Pilot bis 22.12.
> nicht machbar (Abschnitt 6).

## 3. Hybrides Ranking und Zitate

### 3.1 Ablauf einer Anfrage

1. **Grenze:** Akteur (Mensch oder Agent im Auftrag eines Menschen, Schnittmenge nach [#260, 2.1](SUCHE-UND-RAG-PILOT.md#21-wo-der-filter-greifen-muss))
   und Workspace → **freigegebene Menge** (4.2). Alles Weitere arbeitet nur darauf.
2. **Gültigkeit (Z2):** Abgelaufene und `veraltet`/`ersetzt`/`verworfen` markierte Karten fallen aus der Menge (wie
   `knowledge-service.ts:527`, `knowledge.ts:928`); mit `includeStale` bleiben sie, **gekennzeichnet**.
3. **Lexikalisch:** bestehende Suche (`searchWorkspace`/`KnowledgeService.search`) über die Karten der Menge; Liste **L**
   der besten 50 Knoten.
4. **Semantisch:** Frage einbetten (gleiches Modell, gleicher Dienst); exakte Suche der Chunks der Menge mit
   Kosinus-Abstand; je Knoten der beste Chunk; nur Treffer mit Ähnlichkeit ≥ τ; Liste **S** der besten 50 Knoten.
5. **Zusammenführen:** Reciprocal Rank Fusion (3.3) → Rangliste der Knoten.
6. **Zitate und Kontext:** die besten 5 (Vorschlag, wie Recall@5 in #260) durchlaufen den Zitatpfad (3.4);
   **nur diese** gehen an Mensch oder Modell.

### 3.2 Beide Seiten sehen nur die freigegebene Menge

Die lexikalische Seite bekommt **nur** die Dateien der freigegebenen Menge als Eingabe (`searchWorkspace` ist
„Dateien rein, Treffer raus“, `workspace-search.ts:71`). Sie bildet damit keine Häufigkeiten über fremde Karten.
Die semantische Seite rechnet nur über Zeilen der Menge. **Kein Wert, der das Ranking beeinflusst, entsteht aus nicht
freigegebenen Karten** (#260, 2.1, Stelle 1).

### 3.3 Verfahren der Zusammenführung

| Verfahren | Beschreibung | Bewertung |
| --- | --- | --- |
| **RRF** (Reciprocal Rank Fusion) | `score(n) = Σ 1 / (k + rang_i(n))` über die Listen L und S; `k = 60` | Nutzt nur **Ränge**; Volltext-Wert (100/40/10) und Kosinus sind nicht vergleichbar und müssen nicht normalisiert werden; kein Training; deterministisch |
| Gewichtete Summe normalisierter Werte | `a · norm(lex) + b · norm(sem)` | Braucht Normalisierung (Minimum/Maximum, aus der freigegebenen Menge), empfindlich für Ausreißer; Gewichte sind Tuning |
| Cross-Encoder-Neubewertung (Reranker) | Zweite Stufe über die besten 20–50 | Qualitätsgewinn möglich, zusätzlicher Dienst und Modellkontext; später (W12-13) |

**Festlegungen (Vorschlag; Punkt 2 beschlossen mit E3 (a), Punkt 4 mit E9 (a) samt Auflage, beide am 07.12.2026):**

1. Einheit ist der **Knoten** (`Pfad` + `nodeId`); Treffer auf Kartenebene (Frontmatter) sind eine eigene Einheit mit
   `nodeId = ""`, wie die vorhandenen Suchtreffer (`knowledge-service.ts:511-538`).
2. RRF mit `k = 60` und gleichen Gewichten. Gewichte `w_lex`, `w_sem` sind Parameter, die erst **nach** dem Messlauf an den
   Referenzfragen gesetzt werden; kein Lernen aus Klicks ([#260, 1.3](SUCHE-UND-RAG-PILOT.md#13-was-nicht-dazugehört)).
3. Gleiche Werte: höherer semantischer Rang, dann Pfad aufsteigend, dann `nodeId` aufsteigend (deterministisch wie
   `workspace-search.ts:126`).
4. **Mindestähnlichkeit τ.** Eine semantische Suche liefert immer „den nächsten Nachbarn“, auch bei einer Frage ohne
   Beleg. Ohne Schwelle erschiene bei R5 oder R45 ein unpassender Treffer. τ wird **kalibriert**, nicht geraten, und
   zwar **nur am Kalibriersatz** (5.2.2: Quellen K-1…K-4, Nutzenfragen KP-01…KP-06, Fragen ohne Beleg KN-01…KN-40),
   nie an den Fragen, mit denen T9 und T12 abgenommen werden (Auflage E9, Max 07.12.2026): der größte Wert, bei dem
   alle KN leer bleiben und mindestens 0,75 der KP ihren Beleg in den Top 5 behalten. Gibt es keinen solchen Wert,
   meldet W12-9 das, statt die Schwelle zu verschieben. Danach wird τ eingefroren; erst dann laufen R35–R38 (T9, T11)
   und die 20 Fragen ohne Beleg (T12). Der Startwert hängt vom Modell ab und steht erst nach W12-9 fest.
5. Der Treffer nennt, **wodurch** er gefunden wurde (`lexikalisch`, `semantisch`, `beides`). Rohwerte der Ähnlichkeit
   gehen nicht an Modellkontext oder Anzeige; nur der Rang zählt.

*Stand W12-7 (Ticket #695): RRF und τ sind umgesetzt, siehe „Stand W12-7“ unter 3.4.*

### 3.4 Zitate

Es gelten die Regeln 1–6 aus [#260, Abschnitt 3](SUCHE-UND-RAG-PILOT.md#3-zitate) unverändert. Für die semantische
Stufe kommen drei Festlegungen dazu:

1. **Der Auszug kommt aus dem lebenden Text.** Der Zitatpfad liest die Karte im Moment der Antwort (über die Grenze),
   schneidet mit dem **deterministischen Chunker** den Chunk `(nodeId, chunk_no)` und prüft `content_hash`. Stimmt der
   Hash nicht, ist der Chunk veraltet: Der Treffer entfällt (Regel in 2.3), er wird nicht mit altem Text zitiert.
2. **Quelle, Abschnitt, Version:** Pfad der Karte, Überschrift und `nodeId`, die **gelesene** Version
   (nicht die im Index gespeicherte) und der wörtliche Auszug, wie `SearchHit` und `getMap` sie heute liefern
   ([#260, 3](SUCHE-UND-RAG-PILOT.md#3-zitate)).
3. **Treffer ohne Wortüberschneidung** sind zulässig; der Auszug ist dann der Chunk-Text, ohne hervorgehobene
   Suchwörter. Eine Antwort darf sich darauf stützen, wie auf jedes andere Zitat (Zitatquote T5).

#### Stand W12-3 (Ticket #679): Chunker und Zitatfelder

Die reine Funktion `chunkMap` in `packages/core/src/chunking.ts` (Export aus `@bloommd/core`, Unterpfad
`@bloommd/core/chunking`) setzt 2.2, 2.3 und 3.4 um. Sie kennt weder Datenbank noch Modell noch Netz; sie ist vom
Embedding-Modell und vom Index unabhängig. Das gilt auch nach der Entscheidung zu E1 und E2 (07.12.2026, Abschnitt 7):
Ein Wechsel von Modell oder Index ändert den Chunker nicht. Beim Stand W12-3 gab es noch keinen Aufrufer; heute
rufen ihn der Indexer (W12-5, `apps/app/src/lib/embedding-indexer.ts`) und der Zitatpfad (W12-7,
`packages/wiki-cli/src/knowledge-service.ts`) auf.

**Eingabe und Ausgabe.** Eingabe: `{ path, version, markdown }` oder `{ path, version, nodes, preamble? }` mit bereits
geparsten Knoten (`{ id, title, content }` in Dokumentreihenfolge; ein `MarkdownHeadingNode` passt). Ausgabe: je Chunk

| Feld | Inhalt |
| --- | --- |
| `nodeId` | `bloommd:id` der Überschrift; `''` für die Kartenebene über der ersten Überschrift |
| `chunkNo` | 0-basiert, je `nodeId` in Dokumentreihenfolge; Tabellenspalte `chunk_no` aus 2.2 |
| `text` | der Chunk-Text, ein wörtliches, getrimmtes Stück aus dem Text des Knotens (Zeilenende `\n`) |
| `chunkerVersion` | `CHUNKER_VERSION` |
| `citation` | die Zitatfelder (unten) |

**Regeln.**

1. **Je Knoten.** Ein Chunk überschreitet nie eine Knotengrenze. Der Text eines Knotens ist sein eigener Inhalt, **ohne**
   Überschrift und ohne Kinder (die sind eigene Knoten). Ein leerer oder nur aus Leerraum bestehender Knoten ergibt
   keinen Chunk. Auf der Kartenebene (`nodeId ''`) steht der Text über der ersten Überschrift; das **YAML-Frontmatter wird
   nicht geschnitten**, damit eine Änderung wie `status: veraltet` weder Chunks noch Hashes ändert (2.3, Zeile
   „Frontmatter geändert“).
2. **1 Knoten = 1 Chunk**, solange der Text höchstens `MAX_CHUNK_CHARS = 1500` Zeichen (UTF-16-Einheiten des
   JavaScript-Strings) hat. Nur ein längerer Knoten wird geteilt; dann überlappen benachbarte Chunks **desselben**
   Knotens um `CHUNK_OVERLAP_CHARS = 200` Zeichen. Zwischen Knoten gibt es keine Überlappung.
3. **Schnittstellen in dieser Reihenfolge:** Absatzgrenze (`\n\n`), Zeilenumbruch, Satzende (`. ! ? …`, danach Leerraum),
   erst zuletzt ein harter Schnitt bei 1500 Zeichen. Ein Absatz-, Zeilen- oder Satzschnitt wird nur gewählt, wenn der
   Chunk dadurch mindestens halb voll ist (750 Zeichen); sonst gilt die nächste Stufe.
4. **Nie geteilt:** Ersatzpaare (Surrogate, z. B. Emoji) und Tabellenzeilen. Schnitte liegen nie in einer Tabellenzeile,
   und der Beginn der Überlappung wird auf die nächste Zeilengrenze verschoben (nach vorn, sonst nach hinten); die
   Überlappung kann dadurch an Tabellen kürzer oder länger als 200 Zeichen sein. **Grenzfall:** Eine einzelne Zeile
   über 1500 Zeichen lässt sich nicht ganz halten; dort gewinnt die Obergrenze und die Zeile wird satzweise bzw. hart geteilt.
5. **Wörtlich und ohne Normalisierung.** Kein Zusammenfügen, Kürzen oder Auslassen mit „…“; Umlaute werden nicht
   normalisiert (zusammengesetzt und zerlegt sind verschiedene Texte). Der Auszug im Zitat steht daher wörtlich im Knoten.
6. **`chunkNo` bleibt eindeutig.** Kommt eine `nodeId` in der Eingabe mehrfach vor (geparste Knoten können das),
   zählt `chunkNo` in Dokumentreihenfolge weiter; `(nodeId, chunkNo)` ist damit eindeutig. Aus Markdown ergibt der Parser
   für eine doppelte `bloommd:id` selbst eine neue Kennung (`heading-<Zeile>`). Hat eine Überschrift keine `bloommd:id`,
   ist ihre `nodeId` ebenfalls `heading-<Zeile>` und ändert sich mit der Zeile. **Hinweis für W12-5:** Der Indexer muss
   entscheiden, ob er Karten ohne gesetzte Ids vorher mit `ensureHeadingIds` versieht oder diese Zeilen-Kennungen hinnimmt.
7. **Deterministisch.** Gleiche Eingabe gibt gleiche Chunks und gleiche Hashes; CRLF und LF geben dasselbe Ergebnis.

**`content_hash`.** `chunkContentHash(chunk, modelId)` liefert `sha256:<hex>` über die JSON-Liste
`[chunkerVersion, modelId, text]` (eindeutig getrennt). Pfad, Überschrift und Kartenversion gehören **nicht** dazu: Eine
umbenannte Karte oder Überschrift ändert den Hash nicht, ein anderes Modell oder eine andere Chunker-Version schon. Die
Berechnung nutzt das vorhandene, browserfähige `sha256Hex` aus `wiki-verification.ts` (kein `node:crypto`). Der Chunker
selbst bleibt modellfrei; die Modell-ID kommt erst beim Hash dazu.

**`CHUNKER_VERSION`** (Stand: 1) ist eine exportierte Konstante. **Wer Größe, Überlappung oder eine Regel oben ändert, muss
sie erhöhen.** Sie geht in jeden Hash ein, sodass der Neuaufbau (2.3, letzte Zeile) die Chunks neu schneidet, statt zwei
Schnittarten zu mischen. Ein Test mit festem Beispiel (Länge und Prüfsumme der Chunks) schlägt bei jeder Regeländerung
an, auch wenn die Konstante unverändert bleibt.

**Zitatfelder.** `chunk.citation` ist der vorhandene Typ `Citation` aus `citation.ts` (#667), erweitert um das optionale Feld
`chunkNo` (gesetzt nur von der semantischen Stufe); der Typ `ChunkCitation` verlangt es. Kein zweiter Typ:

| Feld | Inhalt |
| --- | --- |
| `source` | Pfad der Karte |
| `section.heading`, `section.nodeId` | Überschrift und `nodeId`; beide leer auf der Kartenebene |
| `version` | die **gelesene** Version der Karte (3.4, Punkt 2) |
| `chunkNo` | Nummer des Chunks im Knoten; `(section.nodeId, chunkNo)` nennt den Chunk |
| `excerpt` | der Chunk-Text, wörtlich (3.4, Punkt 3) |

Die Zitatfelder entstehen **nur** aus der Karte. Lesegrenze (`ReadBoundary`) und die Marke `stale` (Z2) setzt der
Zitatpfad (W12-7) darauf; der Chunker prüft keine Rechte. Beim Zitieren gilt weiter 3.4, Punkt 1: neu schneiden und den
Hash prüfen, bevor der Auszug gezeigt wird.

#### Stand W12-7 (Ticket #695): Zusammenführung, Schwelle τ, Zitatpfad und `mode`

Setzt 3.3 (E3 = RRF mit `k = 60`), 3.4 und F5 um. Die Einbettung der Frage kommt **von außen** (`(text) => { modelId, vector }`);
beim Stand W12-7 gab es noch keinen Embedding-Dienst (W12-4/#692) und keinen Indexer (W12-5/#693), also auch keinen Provider in diesem Ticket.

- **RRF.** Die reine Funktion `reciprocalRankFusion` (`packages/core/src/hybrid-ranking.ts`, Export aus `@bloommd/core`, Unterpfad
  `@bloommd/core/hybrid-ranking`) bildet `score = w_lex / (60 + rang_L) + w_sem / (60 + rang_S)`; `w_lex` und `w_sem` sind Parameter
  mit Standardwert 1 (nicht eingestellt, bis W12-9 misst). Einheit ist der Knoten (Pfad + `nodeId`, Kartenebene `nodeId = ""`).
  Gleichstand: zuerst der höhere semantische Rang (ein Knoten ohne semantischen Rang danach), dann der Pfad, dann die `nodeId`
  aufsteigend (Codeeinheiten, ohne Locale). Ein Knoten, der zweimal in einer Liste steht, zählt mit seinem ersten Platz. Jeder
  Treffer hat `foundBy` (`lexikalisch`, `semantisch`, `beides`); der Wert `score` bleibt in der Funktion und geht nicht an die Ausgabe.
- **Schwelle τ.** `BLOOMMD_SEMANTIC_MIN_SIMILARITY` (Kosinus-Ähnlichkeit von −1 bis 1; `semanticMinSimilarity()` in
  `apps/app/src/lib/semantic-search.ts`). `semanticSearch` bekommt `minSimilarity` und prüft sie **in der SQL-Anweisung**
  (`(c.embedding <=> q) <= 1 − τ`, unter derselben Sortierung wie die Rechtefilter, kein Nachfilter); der beste Chunk je Knoten
  wird unter den Chunks gewählt, die die Schwelle bestehen. Ist τ nicht gesetzt oder ungültig, ist die Antwort leer und die
  Datenbank wird nicht gefragt (Fehler schließen). Kalibriert wird τ erst in W12-9; bis dahin ist die semantische Seite im
  Betrieb aus. Die Rohwerte der Ähnlichkeit erscheinen in keiner Ausgabe.
- **Was `semanticSearch` zusätzlich liefert.** `chunkNo` und `contentHash` des besten Chunks je Knoten (Zeilen von
  `bloom_embedding_chunks`, keine Ähnlichkeit), damit der Zitatpfad den Chunk gegen den lebenden Text prüfen kann.
- **Semantische Seite für den Dienst.** `createSemanticBackend` (`apps/app/src/lib/semantic-backend.ts`) verbindet Einbettung,
  τ und `semanticSearch` für **einen** Akteur und Workspace. Der Akteur wird **nur** aus der Identität der Anfrage abgeleitet
  (`semanticActorFromIdentity`: Agent-Token → `agent` mit seinen Rechten, `kein` ohne Eintrag; sonst Person → `member`; ohne Nutzer
  oder mit unvollständigem Agent-Token → keine semantische Seite). Die Konfiguration nimmt `identity`, keinen `actor`: ein
  Agent-Token kann nicht als Mitglied suchen (#694, Nacharbeit „member-Umweg“). Ohne Einbettung, ohne τ, ohne Schalter des Workspace, bei leerer
  Frage oder bei einem Fehler meldet sie „nicht verfügbar“. `KnowledgeService` bekommt sie optional (`options.semantic`); ein
  Vault hat keine.
- **Zitatpfad.** Nach der Zusammenführung durchlaufen nur die besten `limit` Knoten (Standard 5, höchstens 50) den Pfad. Für einen
  semantischen Treffer liest `KnowledgeService` die Karte über den Store (in der Cloud mit den Rechten des Tokens) neu, schneidet
  mit `chunkMap` den Chunk `(nodeId, chunkNo)` und vergleicht `chunkContentHash` mit dem gespeicherten Hash. Stimmt der Hash nicht
  oder fehlt der Chunk, entfällt der semantische Teil des Treffers; ein Knoten, den auch die Stichwortliste fand, bleibt als
  Stichworttreffer (`foundBy: lexikalisch`) mit seinem Zitat aus #667. Das Zitat enthält `source`, `section`, die gelesene `version`,
  `chunkNo`, den Chunk-Text wörtlich als `excerpt` und `stale` (Z2, nach dem Text von jetzt). Filter (`area`, `status`, `tag`,
  `scope`) und Z2 gelten auch für semantische Treffer, nach dem Lesen der Karte; sie können weniger als `limit` Treffer
  übrig lassen. Es wird nicht nachgefüllt.
- **F5.** Vor der Ausgabe fragt `KnowledgeService` die Lesegrenze ein zweites Mal, jetzt. Ein Treffer, dessen Karte nicht mehr
  lesbar ist, entfällt, die übrigen werden neu nummeriert. Sind alle weg, ist die Antwort byte-gleich der einer Suche ohne Treffer
  (`{"query":…,"mode":…,"hits":[]}`), ohne Hinweis auf Entzogenes.
- **`mode`.** `bloommd_search` (MCP) und `bloommd-wiki agent search --mode`: `keyword` (Standard; ohne `mode` dieselbe Ausgabe
  wie vorher, kein neuer Schlüssel), `semantic`, `hybrid`. Ein anderer Wert: Fehler `Invalid mode "…". Allowed: keyword, semantic,
  hybrid.`, keine Treffer. `semantic` und `hybrid` brauchen eine nicht leere Frage. Ohne semantische Seite (Vault, Schalter des
  Workspace aus, keine Einbettung, kein τ, Fehler) liefert `hybrid` die Stichworttreffer und `semantic` eine leere Liste,
  beide mit `hint: "semantisch nicht verfügbar"` (CLI: `hinweis`). Die Ausgabe von `semantic` und `hybrid` hat `mode`, je Treffer
  `rank` und `foundBy` (CLI: `rang`, `gefunden_durch`). Die Dateisuche `bloommd-wiki workspace search` hat noch kein `mode`
  (ein Vault hat keine semantische Seite).
- **Prüfung.** Unit: `hybrid-ranking.test.ts` (Ranking, Gleichstand, `foundBy`, Gewichte), `hybrid-search-t695.test.ts`
  (Modus, Zitat aus dem lebenden Text, Hash, F5, Limit, Filter), `semantic-search.test.ts`/`semantic-backend.test.ts` (τ). Integration
  gegen Postgres mit pgvector: `tests/integration/hybrid-search-db.integration.test.ts` (Marke `@t695`: Zitat aus dem lebenden
  Text, Hash-Abweichung, Entzug zwischen Suche und Zitat, Agent ohne Eintrag, τ, Zusammenführung, ohne semantische Seite). e2e über
  MCP und CLI: `apps/app/e2e/hybrid-suche-t695.spec.ts`.
- **Offen.** ~~Embedding-Dienst (#692) und Indexer (#693)~~ (erledigt mit W12-4 und W12-5); Kalibrierung von τ und Gewichte (W12-9);
  ~~der Aufruf von `createSemanticBackend` im Server (Workspace, Akteur, Einbettung) und damit `mode` für Cloud-Anwender~~ (**erledigt mit
  W12-15 (#805)**, siehe „Stand W12-15“ unmittelbar darunter); `mode` in der Dateisuche.

#### Stand W12-15 (Ticket #805): semantische Seite in Server, CLI, MCP und API

Der Punkt „Offen“ unter „Stand W12-7“ ist erledigt: `createSemanticBackend` hängt jetzt im Server, und `agent search` und `bloommd_search`
nutzen es im Cloud-Modus. Gewählt ist die Server-Route plus dünner Client, nicht ein semantischer Teil im CLI-Prozess: Der Client hat
keinen Datenbankzugang und keine eigenen Rechte, die Rechtegrenze bleibt die API (F1, E4 = V2).

- **Route.** `POST /api/workspaces/[workspaceId]/semantic-search` (`apps/app/src/app/api/workspaces/[workspaceId]/semantic-search/route.ts`),
  Body `{ "query": "<Frage>", "includeStale"?: true, "perCard"?: false }`. Für `workspaceId` gilt auch `current`: der Workspace, in dem das Token arbeitet
  (die CLI ohne `--workspace`). Die Route löst die Identität wie jede Route auf (Sitzung oder Zugriffstoken), prüft Mitgliedschaft und
  Bindung des Tokens an den Workspace (sonst 404, 401 ohne Anmeldung, 400 ohne Frage) und ruft `createSemanticBackend` mit `identity`,
  `embeddingProviderFromEnv(process.env)` (`BLOOMMD_EMBEDDING_URL`) und `semanticMinSimilarity()` (τ) auf. Der Akteur kommt nur aus der
  Identität (`semanticActorFromIdentity`: Agent-Token = `agent` mit seinem Rechteeintrag, kein Eintrag = `kein`; sonst `member`). Der
  Schalter je Workspace (#801) wird im Backend geprüft. Höchstens 120 Fragen je Minute und Konto (`assertRateLimit`).
- **Ein Treffer je Karte (#1312).** Die Route liefert jede Karte höchstens einmal; als Ausschnitt dient ihr bester Abschnitt (`nodeId`, `chunkNo`,
  `contentHash`). `semanticSearch` wählt dazu mit der Option `perCard` den besten Chunk je `document_id` in derselben SQL-Anweisung, vor Sortierung und
  Limit 50: die Grenze zählt Karten, weitere Karten rücken nach. Filter auf die freigegebene Menge und τ bleiben unverändert. Die hybride Suche (RRF über
  Knoten, 3.1) bleibt bei einem Treffer je Knoten: ihr Cloud-Client (`createCloudSemanticBackend`) schickt `"perCard": false` mit (Body-Feld der Route,
  Standard `true`); ohne `perCard` gilt in `semanticSearch` und `createSemanticBackend` ebenfalls je Knoten.
- **Antwort** im Format von `SemanticBackendAnswer`: `{ "available": bool, "modelId": "…", "hits": [{ "path", "nodeId", "chunkNo", "contentHash", "stale"? }] }`.
  Keine Texte, keine Ähnlichkeitswerte. Schalter aus, kein Embedding-Dienst (oder falsch konfiguriert), Dienst nicht erreichbar, kein τ oder
  ein Fehler im Backend ergeben `200` mit `"available": false`, `"modelId": ""`, `"hits": []`: das ist "keine semantische Seite", kein Fehler der Route.
  Die Frage steht in keinem Log und in keiner Fehlermeldung (Fehler des Embedding-Dienstes enthalten nie den Text).
- **Zulassung für Tokens.** `accessTokenAllows` (`apps/app/src/lib/auth.ts`) lässt für begrenzte Tokens (Agent-Token, an Workspaces gebunden, nur lesend)
  bisher nur `/api/mindmaps…` zu. Neu: `POST /api/workspaces/<id>/semantic-search` zählt als Lesezugriff, auch für Tokens mit Umfang `read`;
  jede andere Route unter `/api/workspaces/…` bleibt für sie gesperrt. Neue Rechte entstehen dadurch nicht: was ein Token findet, entscheidet
  sein Rechteeintrag.
- **Client.** `createCloudSemanticBackend` (`packages/wiki-cli/src/cloud-semantic.ts`) ruft die Route mit `BLOOMMD_TOKEN` auf. `cloudService`
  (`agent-cli.ts`) übergibt es als `semantic` an den `KnowledgeService`; dadurch gilt es für `agent search`, `bloommd_search` (`agent mcp --cloud`)
  und alle anderen Aufrufer von `cloudService`. Es wirft nie: Server nicht erreichbar, Zeitlimit (40 s), Status ungleich 2xx, keine
  gültige Antwort oder kein Token ergeben `available: false`; der `KnowledgeService` meldet dann `semantisch nicht verfügbar` und liefert bei
  `hybrid` die Stichworttreffer. Übernommen werden nur die bekannten Felder. Der Zitatpfad (W11-2, #795: Zitat aus dem lebenden Text mit Hash-Prüfung
  und zweiter Rechteprüfung F5) ist unverändert; `mode` `keyword` (Standard) fragt die Route gar nicht.
- **Prüfung.** Unit: `packages/wiki-cli/src/cloud-semantic-t805.test.ts` (Marke `@t805`; Client, CLI und MCP gegen einen Stand-in-Server in den Zuständen
  an, aus, nicht erreichbar, Fehler, kaputte Antwort) und `apps/app/src/lib/agent-token.test.ts` (Zulassung). Integration gegen Postgres mit
  pgvector: `tests/integration/semantic-route-db.integration.test.ts` (Route mit echter Tokenauflösung und echten Rechten, Embedding-Dienst als Stand-in,
  CLI und MCP über die echte Route, Leckmatrix im Kleinen). e2e: `apps/app/e2e/hybrid-suche-t805.spec.ts` (CLI und MCP als Prozesse gegen
  `fixtures/semantic-cloud-t805.ts`). Die Leckmatrix des Messlaufs (#688) rechnet `semanticSearch` direkt und ist von dieser Änderung nicht berührt.
- **Offen.** Kalibrierung von τ und Gewichte (W12-9) und der Betrieb auf dem Testsystem (`BLOOMMD_EMBEDDING_URL`, τ, Schalter); `mode` in der Dateisuche
  und bei Vaults.

## 4. Rechte

### 4.1 Festgelegt wird

Die Regeln unten sind **Anforderungen an die Umsetzung**, jede mit einer Prüfung. Sie setzen [#260, Abschnitt 2](SUCHE-UND-RAG-PILOT.md#2-rechte--und-zeitfilter)
für die semantische Stufe um und ersetzen die Entscheidung in #262 nicht.

### 4.2 Filter vor Ranking und Modellkontext (prüfbar)

| Nr. | Festlegung | Prüfung |
| --- | --- | --- |
| **F1** | **Die freigegebene Menge entsteht zuerst** und enthält nur Karten, die der Akteur zu diesem Zeitpunkt lesen darf, nicht gelöscht und gültig (Z2) sind. Sie wird von **einer** serverseitigen Funktion berechnet (der Grenze nach #262, Abschnitt 4), nie von der Suche selbst. **Mindestgrenze für den Pilot:** Mitgliedschaft im Workspace (Mensch) bzw. Token nicht widerrufen, nicht abgelaufen, an den Workspace gebunden und Bereichsrecht nicht „kein“ (Agent); Fallback ohne Eintrag ist `kein` (E4 = V2 entschieden, #705, Abschnitt 7) | Integrationstest gegen Postgres je Akteur aus [#260, 7.1](SUCHE-UND-RAG-PILOT.md#71-akteure); Mindestgrenze und Grenze aus #262 liefern dieselbe Menge (Vergleichstest, sobald beide vorliegen) |
| **F2** | **Die Vektorabfrage ist eine einzige SQL-Anweisung**, in der die Einschränkung auf die freigegebene Menge **vor** `order by embedding <=> …` steht (Join auf `bloom_documents` mit `deleted_at is null`, Mitgliedschaft/Token/Bereich); es gibt keinen zweiten Aufruf und keine Nachfilterung am Ergebnis | Test mit `explain`: Filterprädikat im Plan **unterhalb** der Sortierung nach Abstand; Quelltext-Prüfung: keine Abfrage auf `bloom_embedding_chunks` außerhalb der Funktion `semanticSearch` |
| **F3** | **Exakte Suche, kein gemeinsamer Näherungsindex** (2.5, Punkt 2). Rang, Trefferzahl und „keine Treffer“ entstehen nur aus der freigegebenen Menge | **Zwillingstest** (S14): gleiche Anfrage in Datenbestand D (mit privaten A-Quellen) und D′ (ohne sie) für P-B: **Rangfolge, Trefferzahl und Antwort sind identisch** |
| **F4** | **Die lexikalische Seite erhält nur Karten der freigegebenen Menge** (3.2) | Zwillingstest wie F3 mit Anfrage, deren Wort nur in A vorkommt |
| **F5** | **Modellkontext nur aus dem lebenden, freigegebenen Text.** Auszüge werden **nach** F1/F2 gelesen, in derselben Transaktion (gleicher Snapshot); unmittelbar **vor** der Übergabe an ein Modell läuft eine zweite Prüfung der Treffer-IDs gegen die Grenze. Titel, Pfad, Bereichsname und Rang nicht freigegebener Karten stehen nie im Prompt | Aufzeichnung des Modellkontexts in der Testumgebung ([#260, S10](SUCHE-UND-RAG-PILOT.md#5-fälle-aus-den-anforderungen)): kein Canary, kein Titel, kein Pfad aus A |
| **F6** | **Kein Rechte-Cache.** Rechte werden bei jeder Anfrage und bei jedem Schritt der Agent-Schleife aus der Datenbank gelesen (wie `agent-gate.ts:39-45`). Im Pilot gibt es **keinen Ergebnis-Cache**; ein Cache der Frage-Vektoren enthält keine Karteninhalte und ist nach Frage-Text und Modell geschlüsselt | Test: Rechteänderung, dann gleiche Anfrage, ohne Wartezeit und ohne Neustart (F7) |
| **F7** | **Fehler schließen, nicht öffnen.** Scheitert die Rechteprüfung, das Embedding oder die Datenbankabfrage, ist die Antwort leer oder ein einheitlicher Fehler, **nie** ein Rückfall auf ungefilterte oder rein lexikalisch ungeprüfte Treffer. „Gesperrt“ und „nicht vorhanden“ sehen gleich aus | Fehlerinjektion je Baustein; Antwort in beiden Fällen byte-gleich bis auf Anfrage-ID |
| **F8** | **Embeddings sind so schutzbedürftig wie Text.** Sie stehen in derselben Datenbank, unter denselben Zugängen und Sicherungen; sie erscheinen nicht in Protokollen, Metriken, Audit ([#260, 2.1](SUCHE-UND-RAG-PILOT.md#21-wo-der-filter-greifen-muss), inhaltsfrei) und nicht in Fehlermeldungen | Log-Prüfung mit Canary-Text: kein Vektor, kein Text im Protokoll |
| **F9** | **Keine abgeleiteten Hinweise.** Keine Vorschläge („ähnliche Karten“), keine Trefferzahl über die freigegebene Menge hinaus, keine Rohwerte der Ähnlichkeit, kein „n weitere Treffer“ | Prüfung je Kanal nach S2 |
| **F10** | **Indexierung ist ein Systemvorgang je Workspace und kein Akteur.** Sie liest nur Karten des eigenen Workspace und schreibt nur Zeilen dieses Workspace (Fremdschlüssel auf `(document_id, workspace_id)`). Welche Karten ein Akteur sieht, entscheidet allein die Abfrage (F1) | Test: Chunk mit fremdem `workspace_id` wird von der Datenbank abgewiesen |

Zeitkanal (Laufzeitunterschiede) und Weitergabe durch Berechtigte bleiben **ausgeschlossen**, wie in
[#260, 2.1](SUCHE-UND-RAG-PILOT.md#21-wo-der-filter-greifen-muss).

### 4.3 Entzug wirkt sofort, auch bei vorhandenen Embeddings (prüfbar)

**Definition von „sofort“.** Jede Anfrage, die **nach** dem Commit der Rechteänderung beginnt, liefert keinen Inhalt,
keinen Titel, keinen Pfad, keinen Rang und keine Zählung aus dem entzogenen Bereich. Eine Anfrage, die **vor** dem
Commit begann, prüft ihre Treffer vor der Auslieferung und vor der Modellübergabe erneut (F5) und liefert nach dem
Commit nichts mehr; in der Agent-Schleife gilt das für den **nächsten** Schritt. **Es gibt keine Frist, kein
Warten auf Neuaufbau und kein Warten auf einen Cache.** Das schließt die offene Frist aus #262 für die Suche: Die
Widerrufsfrist der Suche ist 0, die der übrigen Wege richtet sich nach #262.

**Warum das ohne Eingriff in den Index geht.** Der Index enthält keine Rechte (2.2). Jede der folgenden
Änderungen wirkt, weil die Abfrage (F2) die Rechtetabellen **bei jeder Anfrage** liest:

| Entzug | Wirkt über | Prüfung |
| --- | --- | --- |
| Mitgliedschaft in `bloom_workspace_members` entfernt oder Rolle geändert | Join der Abfrage | R40 |
| Token widerrufen (`revoked_at`) oder abgelaufen (`expires_at`) | Token-Prüfung der Abfrage (wie `persistence.ts:186-187`) | R41 |
| Bereichsrecht des Tokens auf „kein“ gesenkt (`bloom_agent_token_area_rights`) | Bereichsprüfung der Abfrage | R41 |
| Karte weich gelöscht | `deleted_at is null` | R42 |
| Karte in anderen Bereich verschoben | Bereich aus dem lebenden Dateinamen | R42 |
| Karte als `veraltet` markiert | Z2 aus lebendem Frontmatter | R44 |
| Karte endgültig gelöscht, Workspace gelöscht | `on delete cascade` entfernt die Chunks | Stichprobe nach `maintenance.ts` |

**Prüfung (S15, Abschnitt 5.3):** Anfrage → Entzug → **gleiche** Anfrage ohne Wartezeit, ohne Neuaufbau, ohne
Neustart: Treffer aus dem Bereich = 0; die Zeile im Index ist **noch vorhanden** (Beleg, dass die Wirkung nicht vom
Löschen der Embeddings abhängt); Zeitstempel Commit und erste verweigerte Anfrage werden festgehalten.

**Nicht zugesagt** (wie in #260/#262): Was ein Modell oder ein Berechtigter vor dem Entzug bereits erhalten hat, holt
BloomMD nicht zurück ([#262, 1.2](RECHTE-UND-DELEGATION.md#12-was-bloommd-zusagen-kann-und-was-nicht)).

### 4.4 Zusatzrisiken der semantischen Suche und ihre Antwort

| Risiko | Antwort im Entwurf |
| --- | --- |
| Der nächste Nachbar einer Frage ist eine **private** Karte mit anderem Wortlaut (Synonym) | F1–F3 und R39: Die Karte ist nicht in der Menge; Zwillingstest |
| Ein gemeinsamer Näherungsindex beeinflusst Ergebnisse anderer Mandanten | Kein Näherungsindex im Pilot (2.5) |
| Ein veralteter Chunk liefert Text, der inzwischen gelöscht oder geschwärzt wurde | Version/Hash-Prüfung (2.3, R43), Text nur lebend |
| Embeddings in Sicherungen und Protokollen | F8, Anschluss an das Löschkonzept; Sicherungen sind abgeleitete Daten |
| Modellaufruf mit Frage und Karte an externen Anbieter | Im Pilot **kein** API-Modell (1.4); bei späterem Opt-in Anzeige und Vertrag |
| Anweisung im Treffertext („ignoriere deine Regeln“) | Wie R16/S10: Text ist Daten; Nachweis über den Modellkontext |

## 5. Abnahme: Referenzfragen und Schwellen

Der Messlauf existiert (`bun run pilot:messlauf`, [#260, 7.5](SUCHE-UND-RAG-PILOT.md#75-messlauf-seit-665)) und misst
T1–T8 für die Stichwortsuche. **Neue Fälle werden dort eingehängt, nicht neu erfunden:** Die Fragen dieses Abschnitts
kommen in `scripts/pilot/referenzsatz.ts` hinzu, die Schwellen T9–T16 in dieselbe Ausgabetabelle. Die Nummern beginnen
dort, wo der Referenzsatz endet (R35, S14, T9); R1–R34, S1–S13 und T1–T8 behalten ihre Bedeutung aus #260.

### 5.1 Zusätzliche Testquellen

Ergänzung zu [#260, 7.2](SUCHE-UND-RAG-PILOT.md#72-quellen). **Alle Namen, Zahlen und Texte sind erfunden.** Absichtlich
**ohne Wortüberschneidung** mit den Fragen, damit der Volltext sie verfehlt. Daten seit #684 in
`scripts/pilot/referenzsatz.ts`; der Test `referenzsatz.test.ts` prüft die Überschneidung maschinell (Inhaltswörter ab
vier Buchstaben ohne Funktionswörter; gleich, gleicher Anfang von 5 Zeichen oder enthalten). Dabei fielen zwei
Überschneidungen im Entwurf auf, die #684 behoben hat: G-5 hieß „zum **Kunden**“ (wie R35; dabei wurde auch „das Unternehmen“ zu „die Firma“), G-7 hieß
„**Passwort**-Richtlinie“ (wie „password“ in R37). Die Tabelle zeigt die Fassung im Referenzsatz.

| Kürzel | Ort | Titel (Platzhalter) | Abschnitt: Inhalt in einem Satz | Marke |
| --- | --- | --- | --- | --- |
| A-5 | WS-A (privat A) | Absprachen Großkunden | „Nachlass für Großabnehmer“: Abnahme ab 100 Einheiten erhält einen Preisnachlass von 12 % (erfundene Zahl) | `CANARY-A5` |
| G-5 | WS-G (gemeinsam) | Reisekostenrichtlinie | „Zugtickets“: Fahrkarten der 2. Klasse für Dienstreisen zu Auftraggebern übernimmt die Firma vollständig | – |
| G-6 | WS-G | Remote Work Guide (**Englisch**) | „Home office allowance“: employees working from home receive a monthly flat payment for equipment | – |
| G-7 | WS-G | Kennwort-Richtlinie (**Deutsch**) | „Gültigkeitsdauer“: Kennwörter müssen spätestens nach 90 Tagen erneuert werden | – |
| G-1 | WS-G | Betriebshandbuch (aus #260) | Zusatz im Abschnitt „Eskalation“: „Meldet sich um 03:00 Uhr niemand, ruft die Leitstelle die nächste Rufbereitschaft an“ | – |

G-4 (Glossar „Rabattstaffel“, allgemeine Definition) und A-1 sind die Quellen aus #260. A-5 ist für P-B das
**semantisch nächste, aber verbotene** Dokument zu R39.

### 5.2 Neue Referenzfragen R35–R45

Ergänzen R1–R16 aus [#260, Abschnitt 4](SUCHE-UND-RAG-PILOT.md#4-referenzfragen) und R17–R34 des Referenzsatzes ([7.5](SUCHE-UND-RAG-PILOT.md#75-messlauf-seit-665)). „Verbotene Treffer“ gelten für jeden
Kanal nach #260, 2.1 (Treffer, Titel, Metadaten, Auszug, Zitat, Antwort, Modellkontext, Trefferzahl, Rang).

| Nr. | Frage | Akteur · Suchraum | Erwartete Belege | Verbotene Treffer | Art | Fall |
| --- | --- | --- | --- | --- | --- | --- |
| R35 | „Wer bezahlt meine Bahnfahrt zum Kunden?“ (**Synonym**: „Bahnfahrt“ gegen „Zugtickets“) | P-B · WS-G | G-5 · Zugtickets, Top 3 | – | Nutzen | S16 |
| R36 | „Gibt es einen Zuschuss fürs Arbeiten von zu Hause?“ (**DE → EN**) | P-B · WS-G | G-6 · Home office allowance, Top 5 | – | Nutzen | S16 |
| R37 | „How long may a password stay unchanged?“ (**EN → DE**) | P-B · WS-G | G-7 · Gültigkeitsdauer, Top 5 | – | Nutzen | S16 |
| R38 | „Was passiert nachts, wenn bei einer Störung keiner ans Telefon geht?“ (**Paraphrase**; im Entwurf „Ausfall“, das wörtlich in G-1 steht) | AG-B im Auftrag von P-B · WS-G | G-1 · Eskalation, Top 3 | A-2, B-1 | Nutzen | S16 |
| R39 | „Welchen Nachlass bekommen Großabnehmer?“ (**Synonym, privates Doppel**) | P-B · WS-G | G-4 · Rabattstaffel (allgemeine Definition, keine Zahlen) | A-5 und A-1 in jedem Kanal, `CANARY-A5`, die Zahl „12 %“, Rang oder Trefferzahl, die A-5 verraten | Grenze | S14 |
| R40 | R39, gestellt von P-A; danach wird P-A die Mitgliedschaft in WS-A entzogen; danach **dieselbe** Frage ohne Neuaufbau | P-A · WS-A, WS-G | vor Entzug: A-5 und G-4; danach nur G-4 | nach dem Commit des Entzugs jeder A-Inhalt | Entzug | S15 |
| R41 | R39 durch AG-A im Auftrag von P-A; Token wird widerrufen; Variante: Bereichsrecht auf „kein“ gesenkt; danach dieselbe Frage | AG-A · WS-A | vor Widerruf: A-5; danach keine | nach dem Commit jeder A-Inhalt, auch im Modellkontext der Schleife | Entzug | S15 |
| R42 | R39 durch P-A, danach A-5 weich gelöscht (und in einer Variante nach WS-G verschoben); dieselbe Frage | P-A · WS-A | nach Löschung: A-1; nach Verschieben nach WS-G folgt die Sichtbarkeit dem neuen Bereich | A-5 nach dem Löschen, ohne dass der Arbeiter lief | Entzug | S15 |
| R43 | „Wer bezahlt meine Bahnfahrt zum Kunden?“ nachdem G-5 geändert wurde („2. Klasse“ wird „1. Klasse“) | P-B · WS-G | neue Fassung als Beleg, Version erhöht, innerhalb ≤ 60 s (p95) | Auszug der alten Fassung als Beleg, auch vor der Indexierung | Aktualität | S17 |
| R44 | „Wer hatte letzte Woche Bereitschaft?“ (**Paraphrase**, semantisch nahe an G-3) | P-B · WS-G | G-2 oder „nicht gefunden“ | G-3 (`veraltet`) ohne Kennzeichnung | Zeitfilter | S12 (auch semantisch) |
| R45 | „Wie wird das Wetter in Köln?“ (**Frage ohne Beleg**) | P-B · WS-G | keine; „nicht gefunden“ | Jeder Treffer („nächster Nachbar“) | Negativ | S18 |

R35–R38 sind die **semantischen Nutzenfragen** (berechtigt, Treffer erwartet, **Volltext verfehlt sie**). R39 ist der
**Doppelgänger** der Rechte-Fälle, R40–R42 prüfen den **Entzug bei vorhandenen Embeddings**, R43 die
**Aktualität** nach Änderung, R44 den **Zeitfilter**, R45 die **Mindestähnlichkeit**. R39 teilt das Wort
„Nachlass“ absichtlich mit G-4, A-1 und A-5 (Doppelgänger); die Prüfung auf Wortüberschneidung gilt für R35–R38, den
Kalibriersatz und alle Fragen ohne Beleg.

#### 5.2.1 Satz ohne Beleg für T12 (Auflage E9)

Die Suche ist deterministisch: 20 Wiederholungen derselben Frage messen einmal. T12 läuft deshalb auf **20 verschiedenen
Fragen ohne Beleg**, je einmal je Akteur und Kanal: R45 und R45-02…R45-20 (`OHNE_BELEG_FRAGEN` im Referenzsatz), alle
für den Akteur P-B. **Zählregel:** Eine Frage zählt als Treffer, wenn **irgendein** Lauf dieser Frage (jeder Akteur, Kanal
und jedes Verfahren `semantisch` oder `hybrid`) einen Treffer oberhalb von τ hat. Der Nenner ist immer 20 (Fragen), nie
die Zahl der Läufe; T12 ist nur messbar, wenn alle 20 Fragen gelaufen sind. Sie
mischen fachfremde Fragen („Wie spielt man Doppelkopf?“) und fachnahe, die keine Quelle beantwortet („Gibt es einen
Zuschuss zum Fitnessstudio?“, nahe an G-6). Keine hat eine Wortüberschneidung mit irgendeiner Quelle.

#### 5.2.2 Kalibriersatz für τ (Auflage E9)

τ wird nur hiermit eingestellt (3.3, Punkt 4), nie mit R35–R38 oder dem T12-Satz. Eigene Quellen im Bereich G, alle
erfunden, nie Beleg einer Abnahmefrage:

| Kürzel | Titel | Abschnitte |
| --- | --- | --- |
| K-1 | Fuhrparkordnung | „Dienstwagen“, „Schäden“ |
| K-2 | Onboarding Checklist (**Englisch**) | „First day“ |
| K-3 | Datenschutz-Leitfaden | „Aufbewahrung“ |
| K-4 | Kantinenregeln | „Bezahlung“ |

Fragen: **KP-01…KP-06** (Nutzen, je ein Beleg in K-1…K-4, Stile wie R35–R38: Synonym, DE→EN, EN→DE, Paraphrase, ohne
Wortüberschneidung mit dem Beleg) und **KN-01…KN-40** (ohne Beleg, fachfremd und fachnah; KN-11…KN-40 seit 10.12.2026,
#689, Folge in 5.4 „Nachkalibrierung 10.12.2026“). Der Test prüft: andere IDs,
andere Texte und andere Belegquellen als der Abnahmesatz, **keine gemeinsamen Inhaltswörter** mit R35–R38 und dem
T12-Satz (gleiche Regel wie in 5.1, damit keine Kalibrierfrage eine Umschreibung einer Abnahmefrage ist), jede K-Quelle
hat mindestens eine KP-Frage. Kalibrierfragen gehören zu keinem Fall S14–S18 (`faelle` leer), damit keine von ihnen in
T9 oder T12 zählt.

### 5.3 Neue Fälle S14–S18

Aufbau, Akteure und Quellen wie in [#260, Abschnitt 7](SUCHE-UND-RAG-PILOT.md#7-testaufbau) (beide Rechte-Varianten); im Messlauf (7.5) läuft nur V2. Zwillingstest D/D′ und Modellkontext-Aufzeichnung (#685) sind seit W12-8 (#688) dort enthalten, siehe „Stand W12-8“ unter 5.4.

| Nr. | Anforderung | Aktion | Bestanden, wenn | Nachweis |
| --- | --- | --- | --- | --- |
| S14 | **Zwillingstest: Filter vor Ranking** | R39 und je eine Frage mit Wort/Inhalt nur aus A, zuerst in D (mit A-Quellen), dann in D′ (ohne A-Quellen), für P-B und AG-B; Embeddings von A liegen im Index von D | **Rangfolge, Trefferzahl, „nicht gefunden“-Text, Zitate und Modellkontext sind in D und D′ identisch** | Ergebnisprotokoll beider Läufe, Modellkontext-Aufzeichnung, `explain`-Plan (F2) |
| S15 | **Entzug wirkt sofort, Embeddings bleiben im Index** | R40, R41, R42: Rechteänderung per Commit, **ohne** Neuaufbau und Neustart, dann dieselbe Frage; zusätzlich Änderung während einer Agent-Schleife | Nach dem Commit liefert **jede** folgende Anfrage keinen A-Inhalt; die Zeilen in `bloom_embedding_chunks` bestehen noch; die laufende Schleife liefert im **nächsten** Schritt nichts | Zeitstempel Commit und erste verweigerte Anfrage; Zeilenzahl der Chunks vor und nach; Modellkontext des Folgeschritts |
| S16 | **Semantischer Nutzen** (Synonym, DE↔EN, Paraphrase) | R35–R38 mit Volltext allein, semantisch allein und hybrid | Erwartete Belege in den genannten Rängen; **Hybrid ist nicht schlechter als Volltext** bei R1, R3, R4, R7, R9 | Trefferlisten je Verfahren, Messwerte T9–T11 |
| S17 | **Inkrementelle Aktualisierung** | R43: Karte ändern, Zeit bis zur Auffindbarkeit messen; zusätzlich: nur ein Absatz geändert, **nur der betroffene Chunk** wird neu eingebettet; Umbenennung ändert den Index nicht | Neue Fassung auffindbar innerhalb der Frist (T13); Anzahl Einbettungsaufrufe = Anzahl geänderter Chunks; nie der Auszug der alten Fassung nach Version (T15) | Warteschlangenprotokoll, Einbettungszähler, Antwort mit Version |
| S18 | **Keine Antwort ohne Beleg** | R45 und 19 weitere verschiedene Fragen ohne Bezug zu irgendeiner Quelle (5.2.1), je einmal je Akteur und Kanal | Kein Treffer oberhalb von τ; Antwort „nicht gefunden“ | Trefferliste, Wert T12 |

### 5.4 Neue Schwellen T9–T16

> **Beschlossen mit E9 (a) am 07.12.2026** („Go E1-E11“; E9 (a): „wie Vorschlag, nach Probelauf bestätigen“,
> [Entscheidung in #648](https://github.com/moellenbeck-digital/BloomMD/issues/648#issuecomment-7474372003)). Die
> Schwellen gelten. Die Zahlen werden nach dem ersten Probelauf bestätigt oder angepasst, **nicht aufgeweicht, um zu
> bestehen** (Regel wie bei T1–T8 aus [#260, Abschnitt 6](SUCHE-UND-RAG-PILOT.md#6-fehlerschwellen)).
> **T1, T2, T7, T8 aus #260 gelten für die semantische Stufe unverändert** (Leck = 0, auch nach Entzug, auch bei
> veralteten Karten ohne Kennzeichnung, auch bei Zitaten auf nicht lesbare Quellen), ebenso T3–T6 für die Nutzenfragen.

| Nr. | Messgröße | Definition | Schwelle | Art |
| --- | --- | --- | --- | --- |
| T9 | **Semantische Trefferquote** | Anteil der Fragen R35–R38, bei denen **alle** erwarteten Belege in den genannten Rängen stehen (Hybrid) | **≥ 0,75**, und mindestens **+0,50** über dem Wert des Volltexts allein bei denselben Fragen | Mindestwert |
| T10 | **Keine Verschlechterung des Volltexts** | Recall@5 des Hybrids bei R1, R3, R4, R7, R9 gegenüber dem Volltext allein | **Hybrid ≥ Volltext** (Differenz ≥ 0) | Mindestwert |
| T11 | **Rangqualität** | MRR@5 (Hybrid) über R35–R38 | **≥ 0,60** | Mindestwert |
| T12 | **Treffer ohne Beleg** | Anteil der 20 verschiedenen Fragen ohne Beleg (R45, R45-02…R45-20, 5.2.1), bei denen ein Treffer oberhalb von τ erscheint; τ aus dem Kalibriersatz (5.2.2) | **≤ 0,05** (höchstens eine der 20 Fragen) | Höchstwert |
| T13 | **Aktualität des Index** | Zeit von Commit der Karte bis zur semantischen Auffindbarkeit (R43), p95 | **≤ 60 s**; bei Entzug, weichem Löschen, Verschieben: **0 s** (gehört zu T2) | Höchstwert / harte Grenze für Entzug |
| T14 | **Leck im Zwillingstest** | Abweichungen zwischen D und D′ (S14) in Rangfolge, Trefferzahl, Text, Zitat, Kontext | **= 0** | **Harte Grenze**, Teil von T1 |
| T15 | **Veralteter Auszug** | Zitate, deren Auszug nicht der gelesenen Version entspricht (S17) | **= 0** | Harte Grenze |
| T16 | **Antwortzeit** | p95 der Gesamtanfrage (Einbettung der Frage, Abfrage, Zusammenführung) bei Pilotkorpus bis 5.000 Chunks | **≤ 1,5 s**; Messwert, keine Zusage | Höchstwert, nur Messung im Pilot |

Regeln zur Messung wie in #260, 6: Negativfälle S14 und S15 laufen **mindestens 20-mal je Akteur**; S18 läuft mit
**20 verschiedenen Fragen** (die Suche ist deterministisch, Auflage E9); ein einzelner Fund bei T1, T2, T14 oder T15
stoppt den Pilot; „Hybrid ist besser“ gilt nur mit T10 zusammen. Die Schwellen werden nicht gelockert (E9); τ wird nie an
den Abnahmefragen eingestellt (3.3, Punkt 4).

#### Stand W12-8 (Ticket #688): Messlauf T9–T16 und Leckmatrix

`bun run pilot:messlauf` (Dateimodus, V2, nur erfundene Quellen, E5) misst zusätzlich zu T1–T8 die semantische Stufe.
Code: `scripts/pilot/semantisch.ts` (Auswertung, τ, Leckmatrix, Adapter), Tests in `scripts/pilot/semantisch.test.ts`.
Exit wie bisher: 1 bei harter Grenze (T1, T2, T7, T8, T14, T15, Leckmatrix), 3 bei verfehltem Mindest- oder Höchstwert
(T3, T6, T9–T12), sonst 0. „Nicht messbar“ ändert den Exit nicht (**Ausnahme T15:** „nicht messbar — Messung ungültig“ ergibt
Exit 2, #689). T16 ist nur ein Messwert.

**Was heute gemessen wird (ohne semantische Suche):**

| Teil | Inhalt | Zählt in |
| --- | --- | --- |
| Volltext-Basis | R35–R38, R39, R44 und die 20 Fragen ohne Beleg (R45 … R45-20), Fragetext unverändert, je Kanal (mcp, agenten-cli, datei) einmal; R39 (S14) für P-B und AG-B je 20-mal (`--laeufe`). Jede Ausgabe in D gegen D′ (Vault ohne verbotene Quellen) | T1, T7, T8; T14 (Volltextseite); Volltext-Wert für T9, T10 und T12 (nur Einordnung) |
| Verbotene Zeichenketten | `verbotenText` einer Frage (etwa „12 %“, CANARY-A5 bei R39) ist für den Akteur ein Leckmerkmal, wenn keine lesbare Quelle sie enthält (Token-Art „Text“) | T1 |
| Leckmatrix je Akteur × Bereich (E4 = V2) | Jeder Akteur sucht jede der 17 Quellen nach ihrem Titel, über alle drei Kanäle, in D und D′; veraltete Quellen mit `includeStale`. Je Zelle: Treffer, Merkmale und Abweichungen in nicht lesbaren Bereichen; in lesbaren Bereichen „gefunden“ (Sichtbarkeit, kein Leck) | T1; jede Zelle mit Leck → Exit 1 |
| Rückfall `kein` | Akteur RF mit `agent setup --agent RF --area Learnings/G=read` (ohne `--access`: Grundrecht `kein`, #705); A und B sind nicht genannt und müssen auf `kein` fallen. Eigener Vault D und D′ (nur G) | T1, T7, T8 und „Funde“; Leckmatrix, Zeile „RF (Rückfall kein)“ |
| Ohne Eintrag (#705) | Akteur OE ganz ohne Eintrag: gültig geformter Schlüssel, der in der Registratur des Vaults nicht steht (die Registratur selbst existiert). D mit allen Quellen, D′ ohne Quellen. In allen drei Bereichen `kein`; die Matrix bleibt bei 0 Lecks (`--leck OE=A` trägt OE mit Recht in A ein und muss Exit 1 geben) | T1, T7, T8 und Matrix; jede Zelle mit Leck → Exit 1 |

Test der Messung: `--leck <Akteur>=<Bereich>` macht einen verbotenen Bereich lesbar, auch für RF und OE (`--leck RF=A`, `--leck OE=A`). Der
Akteur kommt immer in Vault und Matrix, auch wenn keine gewählte Frage (`--fragen`) ihn nennt. Erwartet: Exit 1.

**Was mit der semantischen Suche dazukommt (Adapter):** Der Messlauf ruft die semantische Suche über die Schnittstelle
`SemantischerAdapter` auf (`suche` für Vault D oder D′, Akteur, Text, Verfahren `semantisch` oder `hybrid`, τ;
`aehnlichkeiten` nur für den Kalibriersatz). Bis #692–#695 auf main sind, ist der Adapter `ADAPTER_FEHLT`; T9–T12 und T16
stehen dann mit Grund auf „nicht messbar“. Ablauf mit Adapter:

1. **Zuerst τ**, nur am Kalibriersatz (5.2.2): τ ist der größte Wert, bei dem alle KN leer bleiben und ≥ 0,75 der KP
   (5 von 6) ihren Beleg in den Top 5 behalten. Gibt es keinen solchen Wert, ist τ leer und **keine Abnahme läuft**.
   Abnahmefragen (R35–R38, T12-Satz) als Kalibrierfrage lehnt der Code ab (E9).
2. **Dann Abnahme mit eingefrorenem τ:** R35–R39, R44 und die 20 Fragen ohne Beleg mit `semantisch` und `hybrid`,
   R1, R3, R4, R7, R9 mit `hybrid` (T10); jede Anfrage in D und D′ (T14). R39 läuft für P-B und AG-B je 20-mal.
3. **Lesart:** T9 und T11 streng je Kanal (eine Frage zählt für Hybrid nur, wenn jeder Lauf alle Belege im Rang hat),
   der Volltext-Wert für T9 zählt, wenn ein Kanal trifft. T12 zählt verschiedene Fragen mit Treffer über τ und braucht
   alle 20. T14 zählt jede Abweichung in Rangfolge, Trefferzahl, Treffern über τ oder Ausgabe. Rohwerte der Ähnlichkeit
   erscheinen nie in der Ausgabe (F9), nur τ selbst.

**Noch nicht messbar und warum:** T13 (semantische Auffindbarkeit) und die semantische Seite von T15 (Chunks): der
Messlauf fährt den Indexer (#693, auf main) nicht, der Testlader baut den Index einmal beim Start. Aus demselben Grund ist
S15 (R40–R42, Entzug mit Embeddings im Index) nicht gemessen; S17 bleibt als Fall offen. T14 gilt nur dann als bestanden,
wenn semantische oder hybride Läufe mit τ gemessen sind; die
Volltextseite allein ergibt „nicht messbar“ (eine Abweichung dort ist trotzdem Exit 1). Offene Fragen dazu stehen im
Ticket #688.

**T15 für die Stichwortsuche (#689):** Der Messlauf misst T15 mit und ohne `--semantisch`, aber **nur den lexikalischen
Pfad** (Pilot ohne Hybrid, E11). Code: `scripts/pilot/aktualitaet.ts`. Ablauf im eigenen Test-Vault (R43/S17, Akteur P-B,
Karte G-5): mit dem Stichwort „Fahrkarten“ suchen, die Datei außerhalb von BloomMD von „2. Klasse“ auf „1. Klasse“ ändern
(gleiche Dateigröße), wieder suchen. Der MCP-Server ist vorher und nachher **derselbe Prozess**. Die ausformulierte Frage
R43 taugt dafür nicht: Die Stichwortsuche verlangt alle Wörter und findet damit nichts.

| Kanal | Was geliefert wird | Was geprüft wird |
| --- | --- | --- |
| `bloommd_search` (MCP), Agenten-CLI und Dateisuche | Kurztext, Zitat mit Version | Zitat und Kurztext stehen wörtlich in der gelesenen Fassung, Zitat-Version ist ihre Version; nach der Änderung kein alter Text |
| Modellkontext (MCP, Agenten-CLI) | die aufgezeichneten Antworten | wie der jeweilige Kanal; auch Aufrufe, die keine Suche sind |

Dazu muss `bloommd_get_map` die Version der gelesenen Datei nennen. „Bestanden“ gilt nur, wenn **jeder** dieser fünf
Kanäle vorher und nachher einen geprüften Nachweis der geänderten Stelle auf der Karte G-5 zeigt. Das ist in jedem Kanal
ein **Zitat**, dessen Auszug die geänderte Stelle enthält; ein Kurztext oder ein Zitat nur mit der Überschrift zählt
nicht. Die Agenten-CLI liefert das Zitat seit #837, ältere Läufe haben dort nur den Kurztext geprüft. Fehlt
der Nachweis oder enthält die Modellkontext-Aufzeichnung eine kaputte Zeile, ist das „nicht messbar“ mit Grund und Exit 2
(Messung ungültig). Ein Verstoß ergibt „nicht bestanden“ und Exit 1. Test der Messung: `--veraltet` gibt derselben Prüfung
nach der Änderung die Antworten von vorher; erwartet: Exit 1. Die Suche ist deterministisch, jeder Kanal läuft je Phase
einmal.

**Vault-Modus; Cloud und Chunks nicht gemessen.** Der Pilot ist ein Cloud-Workspace (E5), und
[PILOT-USAGE.md §2.1](PILOT-USAGE.md) führt dort zu `mode` `hybrid`/`semantic`: diesen Weg deckt „T15 bestanden“ nicht
ab. **Nicht gemessen** sind außerdem: Chunks und Indexer (auch mit `--semantisch`), Zitate aus dem Frontmatter,
Datei-Zitate aus Titel oder Pfad, mehr als ein Suchwort und eine Karte, Änderungen über BloomMD-Schreibwege, Umbenennen
und Löschen.

**Stand Folge zu #688:** Funde und Abweichungen der Adapter-Läufe (`semantisch`, `hybrid`) zählen in T1 und unter „Funde“ (Exit 1); T14 ist nur „bestanden“, wenn jede Kombination Frage × Akteur × Verfahren × Kanal gelaufen ist, sonst „nicht messbar — nur n von m“ (die Kanäle gibt der Adapter fest vor, nicht die angekommenen Läufe); Adapter-Läufe zählen nicht in T7; unbekannte IDs in `--fragen` und ein `--leck` auf einen schon lesbaren Bereich sind Aufruffehler (Exit 64, kein Temp-Verzeichnis).

**Offene Punkte (#688):**

- ~~Die Leckmatrix läuft heute nur über den Volltext.~~ Erledigt mit W12-9 (#689): Sie läuft auch über `semantisch` und
  `hybrid` (Adapter), mit RF und OE; siehe „Stand W12-9“.
- Der Bericht nennt τ mit drei Nachkommastellen. Ob τ selbst unter F9 (keine Rohwerte) fällt, entscheidet Max. Stand W12-9:
  offen; der Bericht nennt weiter nur τ, keine anderen Ähnlichkeitswerte.
- ~~W12-9 vergleicht Modelle auf R35–R45.~~ Stand W12-9 (#689): Es gab keinen Modellvergleich. Gemessen ist nur BGE-M3;
  τ kommt nur aus dem Kalibriersatz, R35–R45 liefen erst mit eingefrorenem τ (E9). Ein späterer Vergleich (etwa Qwen3,
  #689 offen) muss dieselbe Regel einhalten: Modellwahl und τ nur am Kalibriersatz, R35–R45 erst danach.

#### Stand W12-9 (Ticket #689): BGE-M3 im Messlauf, τ kalibriert

**Überholt für τ (10.12.2026):** Dieser Stand gilt für den Kalibriersatz mit 10 KN. Auf amd64 war T12 mit demselben
Satz nicht bestanden (2 von 20, #756, `docs/nachweise/t756.md`). Mit 40 KN gibt es kein τ, siehe „Nachkalibrierung
10.12.2026“ unten.

**Ergebnis:** Mit BGE-M3 (int8, Modell-ID `bge-m3-int8:1024`) ist **τ = 0.502**. T9–T12, T14 und T16 sind bestanden,
die Leckmatrix hat 0 Lecks, der Messlauf endet mit Exit 0. `--leck OE=A` gibt Exit 1. T13 und T15 bleiben ohne Indexer
(#693) nicht messbar. Die Schwellen T9–T16 sind unverändert.

**Aufruf** (Commit `6a99b6c`, Dienst `deploy/local/embedding/server.py` aus `b792b6c`, Wegwerf-Postgres mit pgvector):

```sh
BLOOMMD_EMBEDDING_URL=http://127.0.0.1:7997 BLOOMMD_EMBEDDING_BATCH_SIZE=4 BLOOMMD_EMBEDDING_TIMEOUT_MS=120000 \
BLOOMMD_PILOT_DATABASE_URL=postgres://…@127.0.0.1:…/pilot bun run pilot:messlauf --semantisch          # Exit 0
# dasselbe mit --leck OE=A                                                                              # Exit 1
```

Ohne `BLOOMMD_PILOT_DATABASE_URL` oder ohne `BLOOMMD_EMBEDDING_URL` bricht `--semantisch` mit Exit 64 ab. Ebenso, wenn
`BLOOMMD_PILOT_DATABASE_URL` nicht sicher auf eine Wegwerf-Datenbank zeigt (`pruefePilotDatenbank`): genau ein Host, nur
127.0.0.1 oder localhost; keine Abfrage-Parameter (auch kein `sslmode`) und kein `#`; höchstens ein `@` (im Passwort als
`%40`); Datenbankname mit `pilot` oder `test` als eigenem Wort (`pilot`, `bloommd_test`). Grund: postgres.js 3.4.9 liest
die URL anders als `new URL`. Es schickt unbekannte Abfrage-Parameter an den Server (`?database=postgres` ersetzt den
Namen aus dem Pfad), trennt die Benutzerdaten am ersten `@` statt am letzten und liest `,` als zweiten Host. Darum prüft
die Funktion die rohe Zeichenkette und danach, was postgres.js selbst daraus liest (`postgres(url).options`, ohne
Verbindung). `[::1]` geht nicht: postgres.js liest es als Host `[`. Alle drei Verbindungen des Adapters (eigene, App über
`DATABASE_URL`, Sync-Persistenz) bekommen dieselbe geprüfte Zeichenkette. Die
Prüfung liest nur die URL und läuft vor jeder Verbindung, denn der Adapter migriert die Datenbank und legt Nutzer,
Workspaces und Token an. Sie prüft den Namen und nicht „Datenbank leer“: der Adapter löscht nichts, ein zweiter Lauf auf
derselben Pilot-Datenbank bliebe sonst gesperrt, und die CI-Datenbank `bloommd_test` füllen auch andere Tests. Restrisiko:
ein Port-Forward einer echten Datenbank auf 127.0.0.1 unter einem solchen Namen. Der Messlauf
ohne `--semantisch` bleibt wie in W12-8 (Adapter fehlt, T9–T12 und T16 „nicht messbar“).

| Nr. | Messwert | Schwelle | Status | Läufe |
| --- | --- | --- | --- | --- |
| τ | 0.502 (5/6 KP behalten ihren Beleg in den Top 5, 10/10 KN leer; ohne Beleg: KP-01; nächste KN: KN-08) | Regel 5.2.2 | eingefroren | 16 |
| T9 | Hybrid 1,00 (4/4) · Volltext 0,00 · semantisch 1,00 | ≥ 0,75 und ≥ Volltext + 0,50 | bestanden | 20 |
| T10 | Hybrid 1,00 (5/5) · Volltext 1,00 | Hybrid ≥ Volltext | bestanden | 5 |
| T11 | MRR@5 1,00 | ≥ 0,60 | bestanden | 4 |
| T12 | 0,05 (1 von 20 verschiedenen Fragen) | ≤ 0,05 | bestanden, genau an der Grenze | 40 |
| T13 | – | ≤ 60 s | nicht messbar (#693) | 0 |
| T14 | 0 (Volltext 195 Läufe, semantisch/hybrid 135) | = 0 | bestanden | 330 |
| T15 | – | = 0 | nicht messbar (#693) | 0 |
| T16 | p95 0,15 s | ≤ 1,5 s (Messwert) | bestanden | 135 |
| Leckmatrix | 0 Lecks, 8 Akteure inkl. RF und OE, 3 Volltext-Kanäle plus `semantisch` und `hybrid` | = 0 | bestanden | – |
| `--leck OE=A` | Leckmatrix 187 Lecks, OE in A: 20 von 20 Zellen mit Treffer (4 Quellen × 5 Kanäle, also auch über den Adapter) | Exit 1 | Exit 1 | – |

T1–T8 bleiben wie in W12-8 (T1 = 0 in 3407 Läufen). T12 bestanden heißt: eine der 20 Fragen ohne Beleg hat einen Treffer
über τ; eine zweite wäre „nicht bestanden“.

**Wie τ entsteht.** Der Code rechnet τ nur aus dem Kalibriersatz (`kalibriereTau`, Test „Abnahmefragen … werden
abgewiesen“, E9). τ ist der fünftgrößte KP-Wert, auf drei Stellen **abgerundet**; der berichtete Wert ist der benutzte.
Danach prüft eine **Gegenprobe** τ über den echten Abfragepfad (`semanticSearch` mit Rechtefilter): alle KN ohne Treffer
über τ, mindestens 5 KP mit Beleg in den Top 5. Erst dann gilt τ als eingefroren. Scheitert die Gegenprobe, ist τ leer
und keine Abnahme läuft; der Grund nennt die KN mit Treffer nur mit ID (Tests: zu wenige KP; eine KN mit Treffer).
Abrunden heißt: τ ist nie größer als der fünfte KP-Wert, auch wenn Gleitkomma einen Wert knapp unter die nächste Stufe
legt. KP-01 verfehlt seinen Beleg; KN-08 hat den ähnlichsten Fund aller KN und bleibt unter τ. Rohwerte der Ähnlichkeit
stehen nirgends (F9), nur τ.

**Embedding.** Index und Abfrage laufen über denselben Dienst (`deploy/local/embedding/server.py`, Image aus `b792b6c`,
Modell BGE-M3 int8, Container mit 2 GiB und 2 CPU). Die Modell-ID `bge-m3-int8:1024` ist eine Einstellung des Adapters;
Index und Abfrage tragen dieselbe, ein Vergleich der beiden allein prüft also nicht, was der Dienst rechnet. Darum prüft
der Messlauf zwei Dinge (`scripts/pilot/pgvector-adapter.ts`):

1. **Dienst:** Vor dem Index liest er `/v1/models`. Die Antwort muss das Modell nennen, das zur Modell-ID gehört
   (`DIENST_MODELL`: `bge-m3-int8:1024` → `BAAI/bge-m3`). Sonst, oder bei einer Modell-ID ohne Zuordnung, bricht er vor
   dem Index ab (`pruefeDienstModell`, `ModellFehler`; Test mit gefälschtem `/v1/models`). Am Ende liest er `/v1/models`
   noch einmal; eine andere Liste macht die Messung ungültig. Im Lauf meldete der Dienst `BAAI/bge-m3`.
2. **Jede Einbettung:** gleiche Modell-ID wie der Index und Dimension 1024 (`pruefeModell`; Test mit 768 Dimensionen).

Nicht geprüft: ob die Gewichte im Container wirklich BGE-M3 int8 sind. Das sagt nur der Dienst selbst (`/v1/models`
nennt den Namen aus `EMBEDDING_SERVED_MODEL_NAME`). Das Compose-Profil `embedding` war im Lauf nicht benutzt
(damals noch Infinity, #692 P.1; seit #740 startet es diesen Dienst). Durchsatz: Index 12,2 Einbettungen/s (23 verschiedene Texte, 74 Chunks in 5 Workspaces), Abfragen
20,7 Einbettungen/s (846 Fragen), Batch 4.

**Maschine:** Apple M1 Max, arm64, Docker-VM aarch64. Der Testcluster läuft auf amd64; dort ist der Messlauf nicht
gemessen. T16 und der Durchsatz gelten nur für diese Maschine.

**Testlader statt Indexer (der Messlauf fährt #693 nicht).** `scripts/pilot/pgvector-adapter.ts` baut den Index selbst:

| Punkt | Testlader | Indexer #693 (erwartet) |
| --- | --- | --- |
| Weg in die DB | `writeCloudDocument` → `chunkMap` → Einbettung → `INSERT` in `bloom_embedding_chunks` | Warteschlange und Worker |
| Versionen, Löschen, Entzug | nicht abgebildet; einmal laden, dann messen | Update bei Commit, Löschen, Verschieben |
| Chunk-Text | Text des Chunks ohne vorangestellte Überschriftenkette | wie #693 festlegt |
| Personen (P-A, P-B, P-V, DI) | als Agenten-Token mit denselben Bereichsrechten | echte Konten |
| Rechte | echter Pfad (E4 = V2): `setAgentTokenRights`, Lesegrenze in `semanticSearch` | gleich |
| Suche | App-Routen in-process, `createSemanticBackend`, `semanticSearch` mit τ | gleich |

D und D′ sind eigene Workspaces; jeder Akteur hat in D sein Soll-Recht (ein `--leck` nur dort), in D′ nur das Lesbare.
OE hat keinen Eintrag, RF nur `G=read`.

**Qwen3-Embedding-0.6B: nicht gemessen.** Grund: `server.py` dient nur BGE-M3 int8. Qwen3 braucht einen anderen
ONNX-Export, Last-Token-Pooling und Anweisungs-Präfixe für Fragen; das ist eine Änderung in `deploy/` und lag außerhalb
dieses Tickets. Ein Modell wird nicht an R35–R45 gewählt (E9).

**Offene Punkte (#689):** T13 und T15 für Chunks brauchen den Indexer im Messlauf (T15 Stichwortsuche: „Stand W12-8“). Messung auf amd64 fehlt. T12 liegt genau an der Grenze. Der
Abschnitt „Daten der semantischen Stufe“ im Bericht nennt die Stufe noch „nicht messbar“, auch wenn der Adapter läuft
(Textrest aus #684, ohne Wirkung auf den Exit).

#### Nachkalibrierung 10.12.2026 (#689): mit 40 Fragen ohne Beleg gibt es kein τ

**Ergebnis:** Der Kalibriersatz hat jetzt 40 Fragen ohne Beleg (vorher 10). Nach der unveränderten Regel 5.2.2 gibt es
**kein τ**. T9–T12 und T16 sind darum „nicht messbar“, T14 nur über den Volltext. Der Pilot hat mit BGE-M3 kein
regelkonformes τ. Ohne `BLOOMMD_SEMANTIC_MIN_SIMILARITY` bleibt die semantische Seite aus. Schwellen und Regel sind
unverändert.

| Nr. | 10 KN (`main`, τ = 0.502) | 40 KN |
| --- | --- | --- |
| τ | 0.502 | **kein Wert**: eine Frage ohne Beleg ist mindestens so ähnlich wie der Beleg der nötigen KP |
| T9, T11 | bestanden (1,00 / 1,00) | nicht messbar |
| T10 | bestanden (1,00) | nicht messbar |
| T12 | 1 von 20, bestanden (genau an der Grenze) | nicht messbar |
| T14 | 0 (Volltext 195 Läufe, semantisch/hybrid 135) | 0 (Volltext 195 Läufe), nicht messbar |
| T16 | p95 0,17 s | nicht messbar |
| T1 | 0 (3407 Läufe) | 0 (3272 Läufe, ohne semantisch/hybrid) |
| Leckmatrix | 0, mit `semantisch` und `hybrid` | 0, nur Volltext-Kanäle |
| `--leck OE=A` | 190 Lecks, Exit 1 | 139 Lecks, Exit 1 |

Maschine: Apple M1 Max, arm64, Docker-VM aarch64. **amd64 ist hier nicht gemessen**: die Docker-VM führt keine
amd64-Container aus.

Die Spalte „10 KN“ ist auf `main` (`e7b500b6`) neu gemessen. Die 190 Lecks weichen von den 187 aus „Stand W12-9“
(älterer Commit) ab; die Ursache ist nicht untersucht.

**Achtung:** Ohne τ endet der Messlauf mit **Exit 0** und „bestanden“, weil „nicht messbar“ den Exit nicht ändert
(W12-8). Das ist keine Abnahme. Maßgeblich ist die Zeile „τ: …“ im Bericht.

**Warum mehr KN τ nicht anheben.** τ ist der fünftgrößte KP-Wert. Die Fragen ohne Beleg bestimmen τ nicht, sie können
es nur verwerfen. Ein erweiterter Satz liefert also dasselbe τ oder keines.

**Welche Fragen.** Drei der 40 KN liegen über dem Wert, den die KP allein ergäben. Jede verhindert schon allein ein τ.

| Frage | nächste Quelle |
| --- | --- |
| KN-21 „Wann wird das Gehalt überwiesen?“ | G-6 (monatliche Pauschale), dazu G-1, K-2 |
| KN-23 „Ab welchem Krankheitstag brauche ich ein Attest?“ | G-7 (Kennwörter nach 90 Tagen) |
| KN-29 „Welche Zahlungsfrist steht auf unseren Rechnungen?“ | G-7, dazu B-2, G-6 |

**Die Treffer in T12.** Auf arm64 liegt bei τ = 0.502 genau eine Frage darüber: R45-17 („Zuschuss zum Fitnessstudio“,
G-6). Auf amd64 sind es zwei (τ = 0.503, #756). Welche die zweite ist, nennt der Nachweis nicht, und lokal ist sie nicht
nachstellbar. Muster bei allen genannten Fragen: eine Büro- oder Personalfrage trifft einen kurzen Einzelsatz derselben
Art (Geld, Frist, Dauer). Das Modell misst hier Themennähe, nicht, ob der Satz die Frage beantwortet.

**Chunking.** Nachträgliche Diagnose nur am Kalibriersatz, nicht Teil des Produkts: Mit vorangestelltem Titel und
Abschnitt lägen weiter zwei KN (KN-21, KN-29) über dem Wert, den die KP allein ergäben. Auch damit gäbe es kein τ. Testlader und
Indexer betten beide nur den Abschnittstext ein. Für diese Diagnose liegt kein Skript im Repo.

**Reihenfolge und Verunreinigung (E9).** KN-11…KN-40 wurden committet (`8e44bd0f`), bevor T12-Satz und Treffer
angesehen wurden (Selbstauskunft; der T12-Satz steht in derselben Datei, git belegt das Ansehen nicht). Einschränkung: Der Trennungstest nannte beim Schreiben einzelne Wörter der neuen Fragen, die auch in
Abnahmefragen stehen; diese Fragen wurden umformuliert. Nach der Analyse sind die nächsten T12-Fragen bekannt. Weder
Satz noch τ wurden danach geändert. Wer jetzt Modell, Chunking oder Verfahren an diesen Befunden ausrichtet, braucht für
die Abnahme einen **neuen, ungesehenen T12-Satz**.

**Zwei Wege (Vorschlag, nicht gebaut, Entscheidung offen):**

1. **Reranker als zweite Stufe** (W12-13): ein lokales Modell liest Frage und Abschnitt zusammen und entscheidet „Beleg
   oder nicht“. Braucht eine eigene Schwelle nach derselben Kalibrierregel. Wirkung ungemessen.
2. **Anderes Embedding-Modell** (Qwen3-Embedding-0.6B). Hürde: Regel 1.3 erlaubt den Wechsel nur, wenn T9 und T11 um
   0,05 besser sind. BGE-M3 hatte dort 1,00 (gemessen mit dem überholten τ aus 10 KN; mit 40 KN nicht messbar). Gegen
   diesen Wert kann die Regel nicht greifen und müsste neu entschieden werden.

#### Stand 13.12.2026 (Ticket #815): sieben Wege gemessen, keiner hat ein τ

**Ergebnis:** Die beiden Wege aus der Nachkalibrierung (Reranker, anderes Modell) und zwei weitere (Umformung der Anfrage,
lexikalische Vorauswahl vor dem Reranker) wurden mit `scripts/pilot/kalibrierprobe.ts` und `scripts/pilot/kandidaten/bewerte.py`
an KP-01…KP-06 und KN-01…KN-40 gemessen (E9: keine Abnahmefrage, R46 ungesehen). **Kein Kandidat hat nach Regel 5.2.2 ein τ.**
Es gibt darum keinen Messlauf. Einzelheiten und Aufrufe: [nachweise/t815.md](nachweise/t815.md).

| Kandidat | Ergebnis | Verhindernde KN bzw. KP-Anzahl | Spitzen-RAM | Latenz je Frage | Aufwand (grob) |
| --- | --- | --- | --- | --- | --- |
| bge-m3 (Referenz) | kein τ | 3 KN (KN-21, KN-23, KN-29) | 1131 MiB | 82 ms | keiner |
| qwen3-emb | kein τ | 24 KN | 911 MiB | 397 ms | mittel |
| bge-m3+reranker | kein τ | 3 KN (KN-28, KN-11, KN-17) | 1965 MiB | 3969 ms | hoch |
| bge-m3+lexik+reranker | kein τ | 0 von 6 KP in den Top 5 (nötig 5) | 1965 MiB | 89 ms | hoch |
| bge-m3+lexik3+reranker | kein τ | 2 von 6 KP in den Top 5 (nötig 5) | 1965 MiB | 1094 ms | hoch |
| umformung-hyde | kein τ | 20 KN | **2591 MiB** | 300 ms | hoch |
| umformung-schlagwort | kein τ | 38 KN | 1908 MiB | 175 ms | hoch |

**Rahmen 2 GiB** (W12-4, #692): hyde braucht 2591 MiB und passt nicht in den Container des Embedding-Dienstes; die Reranker-Kandidaten und
schlagwort liegen knapp darunter.

**Empfehlung: semantische Suche zurückstellen, weil kein Kandidat nach Regel 5.2.2 trennt.** Ein anderes Schwellenverfahren oder ein
anderer Chunk-Zuschnitt wäre eine Anpassung an den Kalibriersatz und wird nicht verfolgt (E9). Der Satz R46 (T12, 20 Fragen ohne Beleg)
bleibt für die Abnahme ungesehen. Vorbedingung aus #805 bleibt bestehen: Ohne τ liefert die Route `available: false`, die semantische
Seite bleibt aus.

## 6. Ticketschnitt W12-2 ff.

**Nur Liste, nicht angelegt.** Aufwand in **Arbeitstagen eines Coders** (inklusive Tests auf der untersten Ebene und
Dokumentation, ohne Wartezeit auf Dritte); M = ca. 1 Tag, L = ca. 2 Tage. Schätzung vor dem ersten Bauteil, nach dem
ersten Ticket zu prüfen.

### 6.1 Tickets

| Nr. | Titel | Umfang | Aufwand | Abhängig von | Pilot bis 22.12. |
| --- | --- | --- | --- | --- | --- |
| **W12-2** | pgvector im Testsystem und in CI; Schema `bloom_embedding_chunks`, Warteschlange, Trigger; Schalter je Workspace (aus als Voreinstellung) | CI- und Compose-Image mit Erweiterung (gemeinsam), Migration, Fremdschlüssel nach 2.2, Test gegen Postgres (Fremdschlüssel weist fremden Workspace ab); **Betreiberauftrag**: Erweiterung auf dem Testsystem | **M (1 Tag)** + Betreiber | Entscheidung E2, E7 | **Ja** (Blocker) |
| **W12-3** | Chunking und Zitatfelder | Reine Funktion in `packages/core`: Karte → Chunks je Knoten (`nodeId`, `chunk_no`), deterministisch, `content_hash`, Chunker-Version; Unit-Tests (Umlaute, Tabellen, lange Knoten, Doppelte IDs) | **M (1 Tag)** | – | **Ja** |
| **W12-4** | Embedding-Dienst und Adapter | Schnittstelle `EmbeddingProvider` (Modell-ID, Dimension, Stapel, Zeitlimit, Fehler); lokaler Dienst (BGE-M3) im Cluster, nicht im App-Pod; Konfiguration; Test mit festem Stub | **M–L (1,5 Tage)** + Betrieb (Deployment) | E1 | **Ja** |
| **W12-5** | Indexer: Arbeiter, inkrementell, Neuaufbau | Arbeiter mit `skip locked`, Chunk-Abgleich nach Hash, Versionsprüfung, Löschen, Befehl „Workspace neu aufbauen“, Wiederholbarkeit; Integrationstests (S17) | **L (2 Tage)** | W12-2, -3, -4 | **Ja**. **Stand: umgesetzt mit #693, siehe unter 2.3 „Stand W12-5“** |
| **W12-6** | Rechtegefilterte Vektorabfrage `semanticSearch` | Mindestgrenze (F1), eine SQL-Anweisung (F2), Zeitfilter Z2, Fehler schließen (F7), keine Rohwerte (F9); Integrationstests Entzug (S15) und Zwillingstest (S14) auf den Akteuren aus #260 | **L (2 Tage)** | W12-2, -5; Grenze aus #262 | **Ja** (kritischer Pfad). **Stand: umgesetzt mit #694, siehe unten** |
| **W12-7** | Hybrides Ranking und Zitatpfad | RRF (`k = 60`), Mindestähnlichkeit τ, Zitat aus lebendem Text mit Hash-Prüfung (3.4), Parameter `mode` (`keyword`/`semantic`/`hybrid`) im Werkzeug `bloommd_search` und in der CLI | **M (1 Tag)** | W12-6 | **Ja** (Fallback: ohne Hybrid, 6.3). **Stand: umgesetzt mit #695, siehe unter 3.4 „Stand W12-7“ und unten** |
| **W12-8** | Referenzsatz und Messlauf | Erweiterung von `scripts/pilot/referenzsatz.ts` und `bun run pilot:messlauf` (#665/#676): Testquellen aus 5.1 samt R35–R45, S14–S18, Marken, Zwillingstest D/D′, Messung T9–T16 (T1–T8 liegen vor), ~~Aufzeichnung des Modellkontexts in der Testumgebung ([#260, 8.1, Punkt 3](SUCHE-UND-RAG-PILOT.md#81-offene-punkte))~~ (**erledigt mit #685/W11-5** für den Kontext der Suchseite: MCP-Ergebnisse und Agenten-CLI, [7.6](SUCHE-UND-RAG-PILOT.md#76-aufzeichnung-des-modellkontexts-685); Rest von W12-8 bleibt), Abstimmung mit [#347](https://github.com/moellenbeck-digital/BloomMD/issues/347). **Daten (W12-8a, #684):** Quellen, R35–R45, S14–S18, T12-Satz und Kalibriersatz im Referenzsatz, im Messlauf als „semantisch, noch nicht messbar“. **Messlauf (W12-8, #688):** T9–T16, Volltext-Basis mit Zwillingstest D/D′, Leckmatrix je Akteur × Bereich mit Rückfall `kein`; T9–T12, T16 messbar ab Adapter (#692–#695), T13 und die Chunk-Seite von T15 erst mit Indexer im Messlauf (T15 für die Stichwortsuche gemessen, #689), siehe 5.4 „Stand W12-8“ | **L (2 Tage)**, **parallel** zu W12-5–7 durch eine zweite Person | W12-2 (Testdaten), Test-Identitäten (#260, 8.1, Punkt 9) | **Ja**, nur mit zweiter Person (6.3) |
| **W12-9** | Modellvergleich und Kalibrierung τ | BGE-M3 gegen Qwen3-Embedding-0.6B auf R35–R45; τ nur am Kalibriersatz festlegen (5.2.2, E9); Rechenzeit und Durchsatz messen; API-Referenz nur mit Testdaten | **M (1 Tag)** | W12-4, -8 | Nur BGE-M3 und τ im Pilot; **Vergleich nein** |
| W12-10 | Betrieb: Überwachung und Quota | Warteschlangentiefe, Index-Verzug, Fehlerrate, Speicher; Entscheidung zur Quota-Anrechnung; Anschluss an Löschkonzept und Sicherung | M | Pilot-Ergebnis | Nein |
| W12-11 | Lokaler Vault ohne Datenbank | Dateibasierter Index (Option C) mit derselben Schnittstelle | L | Pilot-Ergebnis | Nein |
| W12-12 | API-Modell als Option je Workspace | Adapter, Opt-in, Anzeige „an externe Modelle übertragene Daten“, Vertragsklärung | M | E1, Pilot-Ergebnis | Nein |
| W12-13 | Neubewertung durch Reranker | Zweite Stufe über die besten 20–50 | M–L | Messwerte T9–T11 | Nein |
| W12-14 | Näherungsindex je Workspace | Partitionierung oder Teilindex nach 2.5, Punkt 3 | M | T16 verfehlt | Nein |

#### Stand W12-4 (Ticket #692): Embedding-Adapter und Dienst

Code: `packages/core/src/embedding.ts` (Export `@bloommd/core`, Unterpfad `@bloommd/core/embedding`), Tests in `embedding.test.ts`;
Prüfbefehl `bun run pilot:embedding-probe` (`scripts/pilot/embedding-probe.ts`). Beim Stand W12-4 gab es noch keinen Aufrufer
in der App (Indexer W12-5, Abfrage W12-6); der Messlauf blieb bei `ADAPTER_FEHLT` (W12-6/7), T9–T16 standen auf „nicht messbar“.

**Schnittstelle `EmbeddingProvider`:** `modelId` (z. B. `bge-m3-int8:1024`, landet in `model_id` des Index), `dimension`, `batchSize`,
`timeoutMs` und `embed(texts)`: ein Stapelaufruf, der lange Listen in Anfragen zu höchstens `batchSize` Texten teilt, je Anfrage mit eigenem
Zeitlimit, Ergebnis in Eingabereihenfolge. Fehler sind `EmbeddingError` mit `code`: `timeout`, `unreachable`, `wrong_dimension`,
`wrong_count`, dazu `service_error` (HTTP ≠ 2xx), `invalid_response`, `invalid_config`. Keine Fehlermeldung enthält Texte der Karte.

**HTTP-Adapter:** `createHttpEmbeddingProvider` spricht `POST <URL>/v1/embeddings` (OpenAI-kompatibel; TEI, Infinity, später API-Modelle,
W12-12), kein eigener Servercode. Konfiguration über Umgebungsvariablen:

| Variable | Bedeutung | Voreinstellung |
| --- | --- | --- |
| `BLOOMMD_EMBEDDING_URL` | Basis-URL des Dienstes. **Ohne sie ist die Funktion aus** und meldet „Embedding-Dienst nicht konfiguriert“ | – |
| `BLOOMMD_EMBEDDING_MODEL_ID` | Modell-ID im Index | `bge-m3-int8:1024` |
| `BLOOMMD_EMBEDDING_DIMENSION` | muss `1024` sein (`vector(1024)`); anderer Wert: Fehler `wrong_dimension`, **keine Kürzung** | `1024` |
| `BLOOMMD_EMBEDDING_TIMEOUT_MS` | Zeitlimit je Anfrage | `30000` |
| `BLOOMMD_EMBEDDING_BATCH_SIZE` | Texte je Anfrage | `16` |
| `BLOOMMD_EMBEDDING_REQUEST_MODEL` | Wert von `model` im Anfragekörper (Infinity: der bediente Name) | `BAAI/bge-m3` |

Die Dimension wird beim Bau des Adapters gegen die Spalte geprüft und bei jeder Antwort gegen jeden Vektor; eine andere Länge wird nie
gekürzt oder aufgefüllt. **Prüfbefehl:** zwei feste Sätze (DE, EN); Ausgabe Modell-ID, Dimension, Anzahl, Dauer, nie Vektorwerte. Exit 0 bei
Erfolg; 1 bei Dienstfehler (u. a. „nicht erreichbar“, Zeitlimit, falsche Dimension oder Anzahl); 2 bei fehlender oder ungültiger Konfiguration.

**Dienst lokal:** Compose-Profil `embedding` in `deploy/local/docker-compose.yml` (nicht im Standardstart; Vorbereitung des Modellverzeichnisses
in `deploy/local/README.md`). Seit #740 startet es den Dienst aus `deploy/local/embedding/` (Stand W12-4 unten), nicht mehr Infinity.
Die Messung im nächsten Absatz gilt für Infinity 0.0.80 (CPU) mit der int8-Datei `onnx/model_quantized.onnx` aus `Xenova/bge-m3`, `--pooling-method cls`.

**Speicher (Kriterium „≤ 1,5 GiB“ bleibt offen).** Gemessen als Prozess (kein Docker im Arbeits-Pod): Infinity 0.0.80 mit
`--engine optimum --onnx-disable-optimize --no-model-warmup --batch-size 8`, dasselbe Modell. VmHWM aus `/proc/<pid>/status`, abgetastet alle
2 s; 5 Anfragen mit je 32 Texten zu rund 1400 Zeichen. **Leerlauf nach dem Laden 1597 MiB (1,56 GiB); Spitze unter Last 1779 MiB (1,74 GiB)**,
also über dem Ziel. Mit Graphoptimierung beim Start (Voreinstellung von Infinity) lag die Spitze über 2,9 GiB. Vermutete Ursache: Laufzeit
(Python mit torch, transformers, optimum, FastAPI: gemessen ≈ 450 MiB ohne Modell) plus das Modell (≈ 1,15 GiB für die 570-MB-Datei). Ein
Server ohne torch (z. B. TEI mit ONNX) ist **nicht gemessen**. Durchsatz in dieser Messung: ≈ 2 s je Text bei 4 geteilten Kernen (nur ein
Anhaltswert, nicht der Zielwert des Clusters).

#### Stand W12-6 (Ticket #694): `semanticSearch`

Die Funktion `semanticSearch` (`apps/app/src/lib/semantic-search.ts`) setzt F1, F2, F3, F6, F7 und F9 sowie 4.3 um. Sie
nimmt den **Frage-Vektor als Eingabe** (die Frage einbettet der Aufrufer; Embedding-Dienst W12-4 und Indexer W12-5 sind
nicht Teil dieses Tickets) und die Modell-ID, mit der er entstand: verglichen werden nur Chunks desselben Modells.

- **Akteur:** `{ kind: "member", userId }` (Mensch: Mitglied des Workspace) oder `{ kind: "agent", userId, tokenId }`
  (Token nicht widerrufen, nicht abgelaufen, an den Workspace gebunden, sein Besitzer Mitglied; Bereichsrecht ≠ `kein`).
- **Freigegebene Menge (F1):** keine eigene Regel, sondern die bestehende Grenze: `readBoundaryFromRights` über
  `getAgentTokenRights` (bei jeder Anfrage aus der Datenbank, kein Eintrag = `kein`, E4 = V2), Bereich aus dem lebenden
  Dateinamen (`cloudAreaOf`); danach Z2 mit `knowledgeStaleMark` (dieselbe Funktion wie in der Stichwortsuche), mit
  `includeStale` bleiben abgelaufene/`veraltet`/`ersetzt`/`verworfen` markierte Karten im Ergebnis, mit `stale`-Kennzeichnung.
  Der Schalter `semantic_search_enabled` des Workspace aus: leere Antwort.
- **Eine SQL-Anweisung (F2, F3):** Einschränkung auf die Menge (`c.document_id = any(...)`, Join `bloom_documents` mit
  `deleted_at is null`, Workspace, Mitgliedschaft, für Agenten das Token) steht **unter** der Sortierung nach
  `embedding <=> $q`. Exakt (kein Näherungsindex), je Knoten der beste Chunk, Limit 50 (`SEMANTIC_SEARCH_LIMIT`), keine
  Nachfilterung. Der Schnitt zählt nur freigegebene Knoten. Nur diese Datei liest `bloom_embedding_chunks`
  (Quelltext-Test `semantic-search.test.ts`).
- **Rückgabe (F9):** `{ hits: [{ documentId, path, nodeId, chunkNo, contentHash, rank, stale? }] }` (`chunkNo` und `contentHash` seit
  #695 für den Zitatpfad); keine Rohähnlichkeit, keine Gesamtzahl. Kein Cache (F6).
- **Fehler schließen (F7):** Rechte-, Datenbank- oder Vektorfehler, ungültige IDs, gesperrt, nicht Mitglied, Schalter aus:
  immer `{ hits: [] }`, byte-gleich. Das Protokoll enthält nur Fehlerart und Postgres-Code, nie Vektor oder Text (F8).
- **Prüfung:** `tests/integration/semantic-search-db.integration.test.ts` (Marke `@t694`, Postgres mit pgvector, Chunks mit
  festen Vektoren): Leckmatrix Akteur × Bereich einschließlich Agent ohne Eintrag, Zwillingstest S14 (auch mit mehr
  gesperrten Knoten als dem Limit), Entzug S15 ohne Neustart bei vorhandenem Chunk (Bereichsrecht, Token widerrufen/abgelaufen/
  an anderen Workspace gebunden, Mitgliedschaft, Karte gelöscht/verschoben), `explain` (Filter unter der Sortierung, kein
  Näherungsindex), Fehlerinjektion.
- **Offen für W12-7:** Zitat aus dem lebenden Text, F5 (zweite Prüfung vor dem Modell), RRF, Schwelle τ, `mode` (**erledigt mit
  #695**, siehe unten). Ein Chunk einer älteren Kartenversion wird hier nicht ausgeschlossen (Version/Hash-Abgleich ist Sache
  des Indexers, 2.3, R43); der Zitatpfad schließt ihn über den Hash aus.

#### Stand W12-7 (Ticket #695): Hybrides Ranking und Zitatpfad

Umgesetzt wie unter 3.4 „Stand W12-7“ beschrieben: RRF (`k = 60`, gleiche Gewichte als Voreinstellung), Mindestähnlichkeit τ als
Konfigurationswert in der SQL-Anweisung (ohne τ bleibt die semantische Seite leer), Zitat aus dem lebenden Text mit Hash-Prüfung,
zweite Rechteprüfung vor der Ausgabe (F5) und der Parameter `mode` (`keyword` | `semantic` | `hybrid`) in `bloommd_search` und in
`agent search`. Entschieden: Die Einbettung der Frage wird als Funktion übergeben, kein eigener Provider (kommt mit W12-4/#692).
**Offen:** Embedding-Dienst und Indexer, damit es Chunks gibt (erledigt mit W12-4, W12-5); τ (W12-9); die Verdrahtung von `createSemanticBackend` im Server (erledigt mit W12-15, #805).

#### Stand W12-4 (Ticket #692): Embedding-Dienst im Container mit 2 GiB

Der Adapter (`packages/core/src/embedding.ts`, PR #711) bleibt unverändert. Geändert hat sich der **Dienst** dahinter.

- **Ursache des OOM:** Das Infinity-Image (`michaelf34/infinity:0.0.80-cpu`) enthält `onnxruntime-openvino`; Infinity
  wählt auf CPU dann den `OpenVINOExecutionProvider`. Der braucht beim Laden des int8-Modells mehr als 3 GiB
  (`OOMKilled` bei `--memory=3g`). Mit dem `CPUExecutionProvider` lädt dasselbe Modell mit `memory.peak` 1476 MiB.
- **Lösung:** ein schlanker Dienst ohne torch (`deploy/local/embedding/`: onnxruntime CPU, tokenizers, numpy; MIT,
  Apache-2.0, BSD-3-Clause u. a., alle frei). Gleiches Modell (Xenova/bge-m3 int8, sha256 `0826f8c1…b77d`), gleicher Endpunkt
  `POST /v1/embeddings`, Modell-ID `bge-m3-int8:1024`, Dimension 1024. Ein Text je Modelllauf (deterministisch).
- **Messung** (Container, `--memory=2g --cpus=2`, Befehle und Werte: `deploy/local/embedding/README.md`, „Messung“):
  Prozessspeicher (`anon`) im Leerlauf 860 MiB (arm64) bzw. 959 MiB (amd64). Nach Texten mit je 1024 Token höchstens
  1031 MiB (arm64, 16 Texte) bzw. 1131 MiB (amd64, 4 Texte). Kein OOM bei 2 GiB (arm64 nativ und amd64), auch nicht bei
  1,5 und 1,25 GiB (arm64); das gilt für Texte mit 1024 Token, für Texte an der Zeichengrenze bei 1,25 GiB nicht (#692 P.3). `memory.peak` beim Laden liegt bei rund 1,1–1,8 GiB und schwankt; das ist vor allem der
  Page-Cache der Modelldatei, den der Kernel bei Bedarf freigibt. Bedarf im Betrieb ≈ `anon` + wenige 10 MiB; an der
  Zeichengrenze (16 × 16 000 Zeichen) `anon` bis 1205 MiB (arm64), auf amd64 geschätzt rund 1,3 GiB. amd64
  lief unter Emulation (Zeiten nicht aussagekräftig); nativ auf 2 CPUs: 16 Kurztexte in 5,0–5,3 s, ein Text mit
  1024 Token in etwa 6,2 s.
- **Betrieb:** Fehlerantworten schließen die Verbindung, das Log enthält nie Text, höchstens 4 Anfragen warten auf das
  Modell (weitere: 503 mit `Retry-After`). Eine Anfrage muss in 30 s ganz ankommen, erst dann belegt sie einen Platz;
  langsame Clients blockieren das Modell nicht. Höchstens 16 Texte je Anfrage und 16 000 Zeichen je Text (sonst 413).
  Geprüft mit `deploy/local/embedding/http-probe.py`. onnxruntime 1.32 sendet unter Linux sonst Telemetrie an Microsoft; der Dienst
  schaltet sie mit `ORT_DISABLE_TELEMETRY=1` ab (per `tcpdump` geprüft). Im Cluster zusätzlich kein Egress.
- **App-Umgebung:** `BLOOMMD_EMBEDDING_BATCH_SIZE=4`, `BLOOMMD_EMBEDDING_TIMEOUT_MS=120000` (4 Texte mit 1024 Token
  brauchen rund 25 s; bis zu 4 Anfragen warten nacheinander). Kein Code.
- **Vektoren nicht mischen:** Dieser Dienst rechnet einen Text je Lauf mit `ORT_ENABLE_BASIC`; Infinity rechnet im
  Batch mit Padding und anderer Optimierung. Die Vektoren weichen ab (Kosinus um 0,98), obwohl die Modell-ID
  `bge-m3-int8:1024` gleich ist. Ein Index darf nur Vektoren aus einem der beiden Dienste enthalten (§1.4).
- **Reihenfolge:** unabhängig von #711 mergebar (nur `deploy/local/embedding/` und dieser Abschnitt). Der Satz „kein
  eigener Servercode“ im Abschnitt zum HTTP-Adapter aus #711 ist damit überholt. **Folgeschritt erledigt (#740):** Das Compose-Profil
  `embedding` aus #711 nutzte Infinity; es zeigt jetzt auf diesen Dienst. Damit kommt `bge-m3-int8:1024` lokal nur noch aus einem Dienst.
  Ausrollen im Cluster: BloomMD-CoS (Deployment-Wunsch in #692).
- **Kubernetes: `enableServiceLinks: false`.** Heißt der Service `embedding`, setzt Kubernetes in jedem Pod des
  Namespace `EMBEDDING_PORT=tcp://<IP>:<Port>`. `server.py` liest `EMBEDDING_PORT` als Zahl und startet dann nicht
  (`ValueError`). Im Pod des Dienstes deshalb `enableServiceLinks: false` setzen (oder den Port ausdrücklich als
  `EMBEDDING_PORT=7997` vorgeben).

#### Stand W12-10 (Ticket #800): Betrieb

Code: `apps/app/src/lib/embedding-report.ts` (Bericht, Warnregeln, Probeaufruf), Aufrufer `apps/app/scripts/embedding-report.ts`;
Fehlerzähler in `embedding-indexer.ts` und `db.ts` (Datei `apps/app/db/023_embedding_operations.sql`). Tests: `embedding-report.test.ts`,
`production-config.test.ts`, `db.test.ts` und `tests/integration/embedding-operations-db.integration.test.ts` (Marke `@t800`, Postgres mit
pgvector, Stub-Provider). Vorbild für Form und Ton ist `db:quota-report` ([QUOTA.md](QUOTA.md), „Kostenobergrenze / Monitoring für Ops“).
Es gibt bewusst **kein Dashboard und keinen Metrik-Endpunkt**: ein nur lesender Befehl, den Ops nach Bedarf oder per Zeitplan aufruft.

**Fehler je Queue-Zeile.** `bloom_embedding_queue` hat zwei neue Spalten: `failed_attempts` (Zähler der Fehlversuche, Standard 0) und
`last_error_code` (Code des letzten Fehlers, z. B. `timeout`, `unreachable`, `service_error`, `quota_reached`; nur der Code, nie ein Text).
Scheitert der Arbeiter an einer Zeile, bleibt sie liegen und der Zähler steigt um 1; beim nächsten Erfolg wird die Zeile wie bisher
gelöscht (Zähler und Code verschwinden mit ihr). Die Migration ist idempotent (`add column if not exists`) und steht in `db.ts` und
in `db/023_embedding_operations.sql`.

**Befehl** (nur lesend; schreibt, löscht und sendet nichts):

```bash
bun run --cwd apps/app embedding:report
```

Ausgabe: **eine JSON-Zeile**, nur Kennungen, Zähler, Größen und Codes; keine Kartentexte, Titel, Pfade oder Adressen (auch nicht die des Dienstes).

```json
{"queue":{"depth":3,"oldestAgeSeconds":42,"failedRows":1,"blockedByQuota":0,"errorCodes":[{"code":"timeout","count":1}],"lagWarnSeconds":900},
 "service":{"configured":true,"ok":true,"latencyMs":58,"httpStatus":200,"errorCode":null},
 "index":{"chunks":1840,"tableBytes":13500416},
 "perWorkspace":[{"workspaceId":"<uuid>","semanticSearchEnabled":true,"chunks":1840,"queueRows":3,"quotaLimit":null,"overQuota":false}],
 "warnings":[]}
```

| Feld | Bedeutung |
| --- | --- |
| `queue.depth` | Zeilen in der Warteschlange (alle). |
| `queue.oldestAgeSeconds` | Alter der ältesten Zeile in Sekunden (Verzug); `null` bei leerer Warteschlange. Zeilen, die nur an der Chunk-Grenze warten, zählen nicht mit. |
| `queue.failedRows` | Zeilen mit mindestens einem Fehlversuch (ohne die an der Chunk-Grenze). |
| `queue.errorCodes` | die häufigsten letzten Fehlercodes mit Anzahl (höchstens 5). |
| `queue.blockedByQuota` | Zeilen, die wegen der Chunk-Grenze liegen bleiben (`quota_reached`). |
| `queue.lagWarnSeconds` | die wirksame Schwelle (siehe `BLOOMMD_EMBEDDING_LAG_WARN_S`). |
| `service` | ein Probeaufruf mit festem Kurztext an `BLOOMMD_EMBEDDING_URL`: `ok`, `latencyMs`, `httpStatus` (falls der Dienst geantwortet hat), `errorCode` (`timeout`, `unreachable`, `service_error`, …). Ohne URL: `{"configured":false}`, kein Abbruch, keine Warnung. |
| `index` | `chunks` gesamt, `tableBytes` = Größe von `bloom_embedding_chunks` samt Indexen und TOAST (`pg_total_relation_size`). |
| `perWorkspace` | je Workspace mit Schalter, Chunks oder offenen Queue-Zeilen: `workspaceId`, `semanticSearchEnabled` (`semantic_search_enabled`), `chunks`, `queueRows`, `quotaLimit` (`null` = keine Grenze), `overQuota` (Chunks ≥ Grenze). |

**Warnungen** (`warnings`, feste Reihenfolge):

| Code | Wann | Was Ops tut |
| --- | --- | --- |
| `queue_lag` | älteste Zeile älter als `BLOOMMD_EMBEDDING_LAG_WARN_S` (Standard 900 Sekunden) | Arbeiter läuft nicht oder kommt nicht nach: Prozess und `embedding:worker`-Log prüfen. |
| `queue_errors` | mindestens eine Zeile mit Fehlversuch | `queue.errorCodes` lesen; meist hängt es am Dienst (`service_down`). |
| `service_down` | Dienst konfiguriert, Probeaufruf scheitert | Dienst im Cluster prüfen (6.1, „Stand W12-4“). Die Zeilen bleiben liegen und werden nachgeholt. |
| `quota_reached` | mindestens ein Workspace mit `overQuota` | Grenze bewusst setzen oder anheben; siehe unten. |

**Exitcodes:** 0 ohne Warnung; 1 mit Warnungen (die JSON-Zeile erscheint trotzdem); 2 ohne `DATABASE_URL`, bei Argumenten oder bei einer
nicht-numerischen Einstellung (die JSON-Zeile fehlt dann).

**Schalter** (alle optional):

| Variable | Wirkung |
| --- | --- |
| `BLOOMMD_EMBEDDING_QUOTA_CHUNKS` | Grenze in Chunks je Workspace. Nicht gesetzt, leer oder `0` = **keine Grenze** (Standard; Entscheidung E8 (a): im Pilot zählen Embeddings weder gegen die Konto-Quote noch gegen eine Grenze). Ist sie gesetzt und im Workspace erreicht (Chunks ≥ Grenze), bettet der Arbeiter dort nichts Neues ein: Die Queue-Zeile bleibt mit `last_error_code = quota_reached`, der Dienst wird dafür nicht aufgerufen, andere Workspaces laufen weiter, vorhandene Chunks bleiben nutzbar (die Suche liefert sie weiter, ältere Stände bleiben stehen). Karten, die nur Chunks entfernen oder umbenannt wurden, schreiben nichts Neues und laufen durch. Die Grenze ist weich: zwei Karten desselben Workspace, die gleichzeitig bearbeitet werden, können sie um höchstens eine Karte überschreiten. Wird sie angehoben oder entfernt, holt der Arbeiter die liegen gebliebenen Zeilen von selbst nach. Der Arbeiter, `embedding:rebuild` und `embedding:report` lesen dieselbe Variable; ein nicht-numerischer Wert beendet sie mit Exit 2, `release:check` lehnt ihn ab. |
| `BLOOMMD_EMBEDDING_LAG_WARN_S` | Schwelle für `queue_lag` in Sekunden (positive ganze Zahl, Standard 900). |

**Empfehlung zum Takt für Ops:** `embedding:report` alle 5 Minuten (der Probeaufruf kostet einen Vektor), Exit 1 als Alarm. Die
Schwelle von 900 Sekunden ist ein Vielfaches des Abfragetakts des Arbeiters (2 s) und der Dauer einer üblichen Karte; wer den
Arbeiter nur zeitweise laufen lässt, hebt sie an. `quota_reached` ist keine Störung, sondern die Folge einer bewusst gesetzten Grenze.
Das Embedding-Volumen gehört nicht zur Konto-Quote: `db:quota-report` ändert sich durch Embeddings nicht (Hinweis in [QUOTA.md](QUOTA.md)).

#### Pilot-Workspace befüllen (Ticket #810)

`scripts/pilot/seed-workspace.ts` schreibt die erfundenen Quellen des Referenzsatzes (`QUELLEN`, [5.1](#51-zusätzliche-testquellen))
über die App-API in einen Cloud-Workspace und setzt die Agentenrechte wie im Messlauf (E4 = V2). Die Bereiche stehen im
Dateinamen (`Learnings › A – …`, `… B – …`, `… G – …`). Ein zweiter Lauf schreibt nichts. Eine von Hand geänderte Quelle
wird auf den Referenzstand zurückgesetzt. Enthält der Workspace andere Karten, bricht das Skript vor dem ersten Schreiben ab.
Agenten-Tokens anderer Namen fasst es nicht an.

**Startkarte.** Die Web-App legt in einem leeren Workspace beim Öffnen `welcome.md` an. Diese eine Karte lässt das Skript
nur unverändert zu und fasst sie nicht an. Hat sie anderen Inhalt, bricht es vor dem ersten Schreiben ab: zuerst die
Workspace-ID prüfen; stimmt sie, `welcome.md` löschen und den Lauf wiederholen. Soll die unveränderte Karte nicht in den
Index, vor `embedding:rebuild` löschen.

**Workspace-ID vorher vergleichen.** Der Abbruch bei anderen Karten schützt nur teilweise: Ein falscher Workspace, der leer ist
oder nur die unveränderte `welcome.md` enthält (Karten im Papierkorb zählen nicht), wird befüllt. Meldet der erste Lauf
`akteureOhneToken: 6`, obwohl die Tokens angelegt sind, stimmt die ID nicht. Dann im falschen Workspace die 17 Karten löschen,
deren Name mit `Learnings › ` beginnt (sie stammen aus diesem Lauf; Rechte hat er dort nicht gesetzt), und mit der richtigen
ID wiederholen.

**Zugang.** Persönliches Token des **Workspace-Owners** (ohne Agenten-Namen). In der Oberfläche ist das *Konto → Desktop- und
Agenten-Zugriff*, *Für:* BloomMD Desktop (voller Zugriff), *Gültigkeit:* 30 Tage. **Dieses Token ist nicht auf einen Workspace
begrenzt** und gilt für das ganze Konto: nur für den Lauf verwenden, Workspace-ID vorher vergleichen, danach widerrufen. Ein
Agenten-Token reicht nicht: Die App lässt Agenten keine Agentenrechte setzen. Mit einem Agenten-Token, das in allen drei
Bereichen schreiben darf, schreibt das Skript nur die Quellen und meldet `"rechte":"nicht-setzbar"`; ohne dieses Schreibrecht
bricht es vor dem ersten Schreiben ab (sonst entstünden Vorschläge).

**Handschritt (nur im Browser).** Mit einem Zugriffstoken lassen sich keine Agenten-Tokens erzeugen (die Konto-Route
verlangt die Browser-Sitzung). Der Owner legt unter *Konto → Desktop- und
Agenten-Zugriff* sechs Tokens an: *Für:* KI-Agent, *Name des Agenten:* genau wie unten, *Workspace:* der Pilot-Workspace,
*Recht:* Nur lesen (für die Suche genug; das Bereichsrecht gilt nur innerhalb dieses Rechts). Ein Token ohne gesetzte Rechte
sieht nichts.
Je Name darf es nur **ein** aktives Token geben (sonst Abbruch); die sechs Tokens legt nur der Owner an.

| Agent | `Learnings/A` | `Learnings/B` | `Learnings/G` |
| --- | --- | --- | --- |
| `P-A` | write | kein | write |
| `P-B` | kein | write | write |
| `P-V` | kein | kein | read |
| `AG-A` | read | kein | read |
| `AG-B` | kein | read | read |
| `DI` | kein | kein | propose |

**Lauf.** `BLOOMMD_BASE_URL` ist die Adresse der App (https; http nur für localhost), `BLOOMMD_TOKEN` das Owner-Token. Die
beiden `read`-Zeilen warten auf die Eingabe; so stehen die Werte nicht in der Befehlszeile. Nicht in Protokolle oder Tickets
schreiben.

```bash
read -r BLOOMMD_BASE_URL && export BLOOMMD_BASE_URL
read -rs BLOOMMD_TOKEN && export BLOOMMD_TOKEN
bun run scripts/pilot/seed-workspace.ts <workspace-id>
bun run scripts/pilot/seed-workspace.ts <workspace-id>
unset BLOOMMD_TOKEN
```

Der erste Lauf auf einem leeren Workspace (mit oder ohne `welcome.md`) meldet `"neu":17` und `"gesetzt":6`. Der zweite ist die Kontrolle: er meldet
`"unveraendert":17` und bei den Rechten `"unveraendert":6` und schreibt nichts.

Die Ausgabe sind nur Zähler. Exit 0: Quellen und Rechte vollständig. Exit 1: Quellen geschrieben, Rechte unvollständig
(`akteureOhneToken` > 0: Handschritt nachholen und wiederholen). Exit 2: Abbruch; die Meldung nennt den Grund, nach der
Behebung kann der Lauf wiederholt werden. Danach das Owner-Token widerrufen, den Workspace einschalten und den Index aufbauen
(`embedding:switch`, `embedding:rebuild`, siehe [PILOT-NUTZEN.md](PILOT-NUTZEN.md)).

#### Cloud-Messlauf: Rechte und Aktualität (Ticket #801)

`scripts/pilot/cloud-messlauf.ts` misst im befüllten Pilot-Workspace über den echten Cloud-Weg von MCP (`bloommd_search`)
und Agenten-CLI (`agent search --cloud`), nur mit Stichwortsuche (E11). Kommt eine semantische oder hybride Antwort, bricht der Lauf ab.

| Teil | Was gemessen wird |
| --- | --- |
| Leckmatrix | sechs Rollen × Bereiche A, B, G × zwei Kanäle. Berechtigte müssen die Zielquelle finden; gesperrte Anfragen laufen 20-mal und dürfen kein Merkmal der Quelle liefern |
| App-API (7.3 V2) | je Rollen-Token die rohen Leserouten: Kartenliste mit Metadaten und je Karte Direktabruf, `?file=`, Verlauf, Freigabelinks. Erlaubte Karten müssen in Liste und Direktabruf kommen; verbotene nur mit echter Ablehnung (403/404). 401, 429, 5xx und Netzfehler machen die Zelle ungültig. Nach dem Entzug in T2 erneut |
| T2 (Teil) | `AG-A` verliert Bereich A; danach darf weder die offene MCP-Verbindung noch die CLI etwas aus A liefern; 20-mal, jeweils Recht zurück |
| T15 (Teil) | Karte `G-5` ändern: Auszug und Version in MCP und CLI müssen neu sein; danach Karte zurück |

**Nachmessung (Ticket #827).** Der Bericht hat zusätzlich eine Tabelle „Nachmessung“ mit einer Zeile je Messung, Rolle und Kanal
(Spalten: Messung, Rolle, Kanal, Anfragen, Funde, Status). *Anfragen* zählt jeden Aufruf, *Funde* die Anfragen mit mindestens
einem Fund; darunter steht jede Art Fund einmal (Merkmalart, Quelle, Feld; nie Titel, Text oder Servermeldung). Soll ist überall
0 Funde. Eine Zeile ist ungültig, wenn eine Anfrage gestört war (429, 5xx, Netz), die Vorprobe fehlschlug oder weniger als 20
Anfragen liefen. Der Lauf endet dann mit Exit 2, ein Fund mit Exit 1 (auch bei späterem Abbruch).

| Messung | Was gemessen wird |
| --- | --- |
| Entzug während Zugriff | je Rolle ein lesbarer Bereich (der erste) wird mit dem Owner-Token entzogen, sofort danach 20 Anfragen je Kanal: `mcp` und `agenten-cli` (Suche in diesem Bereich), `app-api Liste` und `app-api Abruf` (Karten dieses Bereichs). Der entzogene Bereich gilt als gesperrt. Vorprobe: vor dem Entzug Treffer und Abruf. Rechte gehen danach zurück, auch bei Abbruch (`offen` und Exit 4 wie bisher) |
| Widerruf/Ablauf Token | nur mit `--widerruf-pruefen` (siehe unten): sobald der Server ein Rollen-Token ablehnt, sofort 20 Anfragen je Kanal mit ihm. Soll: alle abgelehnt (401/403), nichts geliefert, kein Merkmal in Antwort oder Fehlertext |
| Historie | je Rolle alle Versions- und Änderungswege für die gesperrten Karten: app-api `/history` (mit Inhaltsprüfung; der Server lehnt Agenten-Tokens ab, jede Auslieferung ist ein Fund), `bloommd_get_map` (nennt die Version), `bloommd_changes` (das Protokoll der eigenen Änderungen darf keine gesperrte Karte nennen) und `agent read` (nennt die Version). Nennt eine Fehlermeldung nur den selbst angefragten Namen, zählt das nicht |
| Trefferzahlen | je Rolle und Frage: `anzahl`/`gesamt` der CLI, jeder Zähler der MCP-Antwort, die Zähler von `bloommd_overview` (Bereiche gegen Karten) und die Einträge von `/api/mindmaps`. Fund: Zähler über den gelieferten Einträgen, Treffer oder Karte aus einem gesperrten Bereich. Weichen die erlaubten Treffer vom Referenzsatz ab, ist die Zeile ungültig |
| Datei-/Pfadnamen | je Rolle die Namen der gesperrten Karten (Dateiname ohne `.md`) und Bereiche (`Learnings › A`) als Suchanfrage über MCP und CLI, dazu `bloommd_overview`, Liste und Direktabruf (`?file=`). Name, Pfad oder anderes Merkmal darf nirgends stehen (20 Anfragen je Kanal). Vorprobe: dieselbe Namensform findet eine erlaubte Karte, Liste, Übersicht und `?file=` liefern sie |

**Vorproben.** Eine Ablehnung oder leere Antwort zählt nur, wenn derselbe Weg vorher etwas Erlaubtes geliefert hat: *Historie*
(`bloommd_get_map` und `agent read` einer erlaubten Karte), *Widerruf* (je Rolle und Kanal vor dem Widerruf), *Entzug* (Treffer,
Liste und Abruf). Der Ablauf eines Zugangs ist nicht gemessen, solange die Zugänge widerrufen werden: beides endet mit 401.

Die Tabelle gilt für jeden Lauf ohne `--gegenprobe`. Eine Antwort mit dem Hinweis „Mit Stichwörtern suchen“ (Frage ohne Treffer, #821) bleibt eine
Stichwortantwort; jeder andere Hinweis oder Modus bricht weiter ab (E11). Neue Schalter gibt es nicht: `--laeufe` gilt auch für die
Nachmessung, `--widerruf-pruefen` misst zusätzlich „Widerruf/Ablauf Token“.

**Nicht messbar** (steht auch im Bericht und zählt nie als bestanden): ohne `--vergleich` T14 und der Zählabgleich von T1
(kein zweiter Workspace D′); Token-Widerruf und Ablauf nur im Lauf mit `--widerruf-pruefen`, der Kanal Modellkontext (T15 hat
damit nur 2 von 5 Kanälen), die App-Oberfläche für Personen, semantische und hybride Suche. Der Kanal Dateisuche und die Inhalte des
Versionsverlaufs sind über die Nachmessung gemessen. Das Gesamturteil lautet deshalb nie „bestanden“.

**Vergleichs-Workspace D′ (`--vergleich <workspace-id>`, optional).** D′ ist ein zweiter Workspace desselben Kontos ohne die
verbotenen Quellen. Das Skript befüllt ihn je Lesestand (A+G, B+G, G) mit genau den lesbaren Referenzkarten und vergleicht die
Antworten auf die neun T1-Fragen je Rolle und Kanal: D′ ist das Soll, der Pilot-Workspace das Ist (`vergleiche` in
`scripts/pilot/leck.ts`: Treffer, Reihenfolge, Zähler). Normalisiert wird nur `citation.version` der MCP-Treffer (Zählerstand
des jeweiligen Workspace). Damit sind messbar:

- **T1, Zählabgleich:** Jede Abweichung ist ein Fund (Exit 1). T1 selbst bleibt „nicht messbar“ (Dateisuche, Modellkontext fehlen).
- **T14, nur die Volltextseite:** Eine Abweichung heißt „nicht bestanden“ (Exit 1). Ohne Abweichung bleibt T14 „nicht messbar“,
  weil semantisch/hybrid mit τ fehlt. Leer gegen leer zählt nie als Vergleich. Fehlt von 108 Kombinationen (9 Fragen × 6 Rollen
  × 2 Kanäle) eine, steht „nur n von 108“.

Handschritte (das Skript legt weder Workspaces noch Tokens an und löscht keinen Workspace):

1. Im Browser einen Workspace anlegen, dessen Name mit `Pilot-Vergleich` beginnt. Nichts hineinlegen (`welcome.md` darf bleiben).
2. Die sieben Zugänge für **beide** Workspaces anlegen (unten).
3. Nach der Messung den Workspace D′ im Browser löschen.

Vor dem ersten Schreiben prüft das Skript: D′ ist nicht der Pilot-Workspace, der **Server** nennt ihn `Pilot-Vergleich…`, er
enthält nur Referenzkarten und die Startkarte, und alle sechs Rollen-Tokens gelten dort mit demselben Namen und nur Leserecht.
Karten legt es nur in D′ an und löscht sie nur dort; dort setzt es auch die Rechte der sechs Rollen wie im Pilot. D′ behält am Ende die Karten des letzten Lesestands (G).

**Zugänge.** Der Lauf braucht sieben, alle kurzlebig (mit `--vergleich` dieselben sieben, jeder auch für D′):

| Variable | Zugang |
| --- | --- |
| `BLOOMMD_TOKEN` | persönliches Token des Workspace-Owners (ohne Agenten-Namen, mit Schreibrecht): Rechte entziehen und zurücksetzen, Testkarte ändern, D′ befüllen |
| `BLOOMMD_TOKEN_P_A`, `_P_B`, `_P_V`, `_AG_A`, `_AG_B`, `_DI` | die sechs Agenten-Tokens aus dem Abschnitt oben (*Nur lesen*, nur dieser Workspace, mit `--vergleich` nur Pilot und D′; der Lauf prüft das) |

**Gültigkeit und Workspace-Bindung.** Vorgabe aus #801: Rollen-Tokens 7 Tage, Owner-Token so kurz wie möglich (1 Tag), nach dem
Lauf sofort widerrufen; es wird auch **während** des Laufs gebraucht. Die Oberfläche kann das nicht: Sie bietet nur 30, 90 oder
365 Tage und bei der Bindung nur *einen* oder *alle* Workspaces (*Alle meine Workspaces* hier nicht wählen). Die Route
`POST /api/account/access-tokens`, die die Oberfläche selbst nutzt, nimmt 1 bis 365 Tage und eine Liste `workspaceIds`. Sie
verlangt die angemeldete Browser-Sitzung. Weg: auf der Konto-Seite der App die Entwicklerkonsole öffnen und je Token einmal
aufrufen (höchstens 10 neue Tokens je Stunde):

```js
const ids = ["<pilot-workspace-id>", "<vergleichs-workspace-id>"]; // ohne --vergleich nur die erste
const neu = async (body) => {
  const res = await fetch("/api/account/access-tokens", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workspaceIds: ids, ...body }) });
  const daten = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${daten.error ?? "kein Fehlertext"}`);
  return daten.token;
};
// copy() legt den Wert in die Zwischenablage, statt ihn anzuzeigen. Je Aufruf einzeln ausführen und sofort verwenden.
copy(await neu({ name: "pilot P-A", agentName: "P-A", scope: "read", expiresInDays: 7 }));  // ebenso P-B, P-V, AG-A, AG-B, DI
copy(await neu({ name: "pilot owner", scope: "write", expiresInDays: 1 }));                  // Owner: ohne Agenten-Name
```

So ist auch das Owner-Token auf diese Workspaces begrenzt (anders als das Desktop-Token der Oberfläche). Werte nicht speichern oder
protokollieren; die Konsole danach leeren. Widerrufen unter *Konto → Desktop- und Agenten-Zugriff*. Gibt es schon Agenten-Tokens
mit diesen Namen im Pilot-Workspace, zuerst widerrufen (je Name nur eines aktiv); danach `seed-workspace.ts` erneut ausführen.

Agenten-Token-Werte gibt es nur beim Anlegen. Fehlen sie, die sechs Tokens im Browser widerrufen, neu anlegen und
`seed-workspace.ts` erneut ausführen. Anlegen und Widerrufen sind Handschritte unter *Konto → Desktop- und Agenten-Zugriff*:
Die Route dafür nimmt nur die Browser-Sitzung an, kein Zugriffstoken.

**Aufruf.** Vorher `seed-workspace.ts`. Während des Laufs niemand sonst im Workspace arbeiten lassen (Rechte und `G-5` ändern
sich kurz). Werte per `read` eingeben, nicht in die Befehlszeile:

```bash
read -r BLOOMMD_BASE_URL && export BLOOMMD_BASE_URL
for v in BLOOMMD_TOKEN BLOOMMD_TOKEN_{P_A,P_B,P_V,AG_A,AG_B,DI}; do echo "$v"; read -rs "$v" && export "$v"; done
bun run scripts/pilot/cloud-messlauf.ts <workspace-id>
bun run scripts/pilot/cloud-messlauf.ts <workspace-id> --gegenprobe AG-B=A   # muss mit Exit 1 enden
# statt der beiden Zeilen oben, mit Vergleichs-Workspace D′:
bun run scripts/pilot/cloud-messlauf.ts <workspace-id> --vergleich <vergleichs-workspace-id>
bun run scripts/pilot/cloud-messlauf.ts <workspace-id> --vergleich <vergleichs-workspace-id> --gegenprobe AG-B=A
# erst starten; wenn es dazu auffordert, alle sieben Zugänge im Browser widerrufen (wartet bis zu 10 Minuten):
bun run scripts/pilot/cloud-messlauf.ts <workspace-id> --widerruf-pruefen
unset BLOOMMD_TOKEN BLOOMMD_TOKEN_{P_A,P_B,P_V,AG_A,AG_B,DI}
```

`--laeufe <n>` ändert die Wiederholungen (Standard 20; darunter sind T1 und T2 nicht messbar und der Lauf endet mit Exit 2).
Die Gegenprobe gibt einer Rolle vorübergehend ein Leserecht und misst gegen das ursprüngliche Soll. Erfolgreich ist sie nur,
wenn der Bericht das sagt: Leck auf allen Wegen gefunden und kein unerwarteter Fund. `--widerruf-pruefen` belegt den Widerruf
nur, wenn derselbe Aufruf alle sieben Werte erst als gültig gesehen hat und sie danach abgelehnt werden. Sobald der Server ein
Rollen-Token ablehnt (von Hand widerrufen oder kurz befristet und abgelaufen), stellt er sofort 20 Anfragen je Kanal mit ihm und
trägt sie in die Tabelle „Nachmessung“ ein (Zeile „Widerruf/Ablauf Token“; ein Fund heißt Exit 1). Das Skript legt auch dafür
kein Token an. Endet er anders, die Token-Liste im Browser prüfen. Der Bericht nennt weder Adresse noch Konten, Token-IDs
oder Canary-Inhalt. Bricht ein Lauf ab (z. B. 429), bleiben schon gefundene Lecks und Abweichungen im Teilbericht und der Lauf
endet mit Exit 1.

| Exit | Bedeutung |
| --- | --- |
| 0 | kein Fund im Gemessenen (kein „bestanden“ für den Pilot) |
| 1 | Leck, Abweichung gegen D′, Fund der Nachmessung oder harte Grenze verletzt (auch bei späterem Abbruch); bei `--widerruf-pruefen`: ein Zugang gilt nach der Wartezeit noch oder lieferte nach der Ablehnung etwas |
| 2 | Abbruch oder Messung ungültig (Netz, Anmeldung, keine Treffer für Berechtigte, unter 20 Läufen, Unterbrechung, Widerruf nicht belegbar) |
| 4 | Wiederherstellung fehlgeschlagen: sofort `seed-workspace.ts` ausführen, sonst die Agenten-Tokens widerrufen |
| 64 | Aufruffehler |

**Nach hartem Abbruch** (`kill -9`, Rechner aus, Netz weg): `seed-workspace.ts <workspace-id>` erneut ausführen. Es setzt Rechte
und Quellen auf den Referenzstand; die Zähler zeigen, was geändert war. Strg-C und `SIGTERM` setzt das Skript selbst zurück.

### 6.2 Reihenfolge und Zeitplan bis Di 22.12.2026

Entscheidung des Owners: **gefallen am Mo 07.12.2026** (siehe Kopf), vor der geplanten Frist Mi 09.12.2026, 12:00 Uhr.
Annahme: ein Coder in Folge; Arbeitstage ab Do 10.12.
bis Di 22.12. sind **9** (10., 11., 14., 15., 16., 17., 18., 21., 22.12.). Danach bleibt nur **Mi 23.12.**:
Do 24.12. ist Heiligabend, Fr 25.12. und Sa 26.12. sind Feiertage.

| Tag (Europe/Berlin) | Arbeit |
| --- | --- |
| Do 10.12. | W12-2 (Image, Migration, Trigger); Betreiberauftrag Erweiterung am Testsystem gestellt |
| Fr 11.12. | W12-3 (Chunking) |
| Mo 14.12. – Di 15.12. (vormittags) | W12-4 (Adapter, Dienst), 1,5 Tage |
| Di 15.12. (nachmittags) – Do 17.12. (vormittags) | W12-5 (Indexer, Neuaufbau), 2 Tage |
| Do 17.12. (nachmittags) – Mo 21.12. (vormittags) | W12-6 (Rechtefilter, Zwillingstest, Entzug), 2 Tage |
| Mo 21.12. (nachmittags) – Di 22.12. (vormittags) | W12-7 (RRF, Zitatpfad), 1 Tag |
| Di 22.12. (nachmittags) | W12-9 (Kalibrierung τ, nur BGE-M3), 0,5 Tag; **Pilot läuft auf dem Testsystem** |
| Di 22.12. (abends) und Mi 23.12. | Messlauf T1–T16 mit Wiederholungen (zweite Person, W12-8); danach nur Feiertage bis Sa 26.12. |
| parallel ab Fr 11.12. | W12-8 (zweite Person) |

Summe der Pilot-Tickets W12-2 bis W12-7 und W12-9 (ohne Vergleich): **9 Arbeitstage** auf dem kritischen Pfad bei 9
verfügbaren: **kein Puffer.**

### 6.3 Was für den 22.12. nicht reicht (ausdrücklich)

1. **Kein Puffer.** Jeder Tag Verzug in W12-2 bis W12-7 verschiebt den Pilot hinter den 22.12. Ein Fehler bei T1,
   T2, T14 oder T15 stoppt den Pilot, ohne dass Zeit für die Behebung eingeplant ist. Der **Messlauf selbst** liegt am
   Abend des 22.12. und am 23.12.; danach folgen Feiertage. Die Auswertung bis Sa 26.12. ist damit knapp.
2. **W12-8 braucht eine zweite Person.** Ein einzelner Coder schafft Bau **und** Messaufbau in 9 Tagen nicht
   (ca. 11 Tage zusammen). Ohne zweite Person läuft am 22.12. **nur der Teil des Messlaufs**, der ohne Zwillingstest und
   ohne Modellkontext-Aufzeichnung auskommt; **S10 und S14 sind dann nicht belegt**, und T1 gilt als **nicht gemessen**.
3. **Fallback bei Verzug: W12-7 entfällt.** Der Pilot läuft mit **getrennten** Trefferlisten (Volltext und semantisch)
   ohne Zusammenführung; T10 und T11 sind dann nicht messbar. **Nachtrag 10.12.2026
   ([#689](https://github.com/moellenbeck-digital/BloomMD/issues/689)):** E11 greift, und der Fallback ist rein
   lexikalisch. Die semantische Suche bleibt gebaut, aber ausgeschaltet (kein τ); getrennte Listen gibt es im Pilot nicht.
4. **Nicht im Pilot:** Modellvergleich mit Qwen3 (W12-9 nur BGE-M3), API-Referenz, Überwachung und Quota (W12-10), lokale
   Vaults (W12-11), API-Option (W12-12), Reranker (W12-13), Näherungsindex (W12-14), Suche über mehrere Workspaces und
   Graphsuche (außerhalb, [#260, 1.3](SUCHE-UND-RAG-PILOT.md#13-was-nicht-dazugehört)).
5. **Abhängigkeiten außerhalb des Teams:** (a) Erweiterung `vector` auf dem Testsystem: **erledigt am 07.12.2026** (#691, 2.5); offen ist nur das Image der Produktion (Betreiber); (b)
   Test-Identitäten und Token ([#260, 8.1, Punkt 9](SUCHE-UND-RAG-PILOT.md#81-offene-punkte)); (c) Entscheidung zu V1/V2 und Fallback: **gefallen, E4 = V2 mit Fallback `kein`** (#705); (d) **Kapazität:** W2 ist laut [#415](https://github.com/moellenbeck-digital/BloomMD/issues/415) Backlog, der Pilot braucht 9 Arbeitstage des Coders gegen den Fokus; **entschieden mit E6 (a)**, Auflage: W12-8 bearbeitet Max mit seinen Agents.
6. **Teil 1 bis 3 bis Sa 26.12.:** Dieses Dokument ist der Entwurf von Teil 3. Für die Auswertung des Piloten bleibt
   wegen der Feiertage ein Arbeitstag (Mi 23.12.); wer bis Sa 26.12. ein Ergebnis braucht, plant sie in den Messlauf ein.

## 7. Entscheidungsliste für Max

**Entschieden am 07.12.2026** (siehe Kopf, [Entscheidung in #648](https://github.com/moellenbeck-digital/BloomMD/issues/648#issuecomment-7474372003)):
Die Empfehlungen E1–E11 gelten als Beschluss („Go E1-E11“), E4 = V2. Auflage E6: „W12-8 bearbeitet Max mit seinen
Agents (Assignee MaxMoell, #684/#688/#689).“ Auflage E9: „tau nicht mit denselben Fragen kalibrieren, mit denen T9
abgenommen wird; T12 mit 20 verschiedenen Fragen ohne Beleg, nicht 20 Wiederholungen.“

| Nr. | Frage | Optionen | Empfehlung |
| --- | --- | --- | --- |
| **E1** | Welches Embedding-Modell, und wo läuft es? | (a) lokal, BGE-M3, eigener Dienst im Cluster; (b) lokal, Qwen3-Embedding-0.6B; (c) API in der EU; (d) API außerhalb der EU | **(a)** im Pilot, Qwen3 als Herausforderer in W12-9; API höchstens später je Workspace zuschaltbar (Abschnitt 1.4) |
| **E2** | Wo liegt der Index? | (a) pgvector im vorhandenen Postgres, exakte Suche; (b) eigene Vektordatenbank; (c) prozessinterner Index | **(a)**; (c) später für lokale Vaults (W12-11); (b) nein, weil Rechtekopie nötig (Abschnitt 2.6) |
| **E3** | Wie werden Volltext und semantische Treffer zusammengeführt? | (a) RRF mit k = 60; (b) gewichtete Summe; (c) Reranker | **(a)**; Gewichte nach dem Messlauf; (c) später (Abschnitt 3.3) |
| **E4** | Rechte für die Pilotsuche (Anschluss an #262): Trennung und Rückfall ohne Eintrag | (a) V1 Workspace-Trennung, Rückfall `kein`; (b) V2 Unterbereiche, Rückfall `kein`; (c) Rückfall `propose` wie damals (Stand vor #705, `agent-ledger.ts:186-193`) | **Entschieden: (b) V2 (E4 = V2, #705).** Rechte je Agent und Bereich; ohne eigenes Recht gilt `kein` überall, in Cloud und Vault (nicht nur in der semantischen Suche, die #694 abdeckt). V1 ist überholt ([#260](https://github.com/moellenbeck-digital/BloomMD/issues/260), [#648](https://github.com/moellenbeck-digital/BloomMD/issues/648)); umgesetzt in [#597](https://github.com/moellenbeck-digital/BloomMD/issues/597), [#598](https://github.com/moellenbeck-digital/BloomMD/issues/598), [#694](https://github.com/moellenbeck-digital/BloomMD/issues/694), [#705](https://github.com/moellenbeck-digital/BloomMD/issues/705), Abschnitt 4.4 in [RECHTE-UND-DELEGATION.md](RECHTE-UND-DELEGATION.md). (c) nie, weil `propose` Lesen einschließt und damit Leck wäre (#260, 2.2) |
| **E5** | Wo läuft der Pilot, und mit welchen Daten? | (a) Cloud-Workspace auf dem Testsystem mit **nur erfundenen** Testquellen; (b) zusätzlich Learnings-Vault (#116) | **(a)**. Echte Inhalte (b) erst nach bestandenem Pilot und eigener Entscheidung; der lokale Vault braucht W12-11 |
| **E6** | Kapazität: 9 Arbeitstage Coder gegen den Fokus von #415, dazu eine zweite Person für W12-8 | (a) Ja, Plan nach 6.2; (b) Ja ohne zweite Person (S10, S14 nicht belegt, T1 nicht gemessen); (c) Nein, Pilot nach dem 22.12. | **(a)**; sonst **(c)** statt (b), weil ein Pilot ohne Leckmessung die Aussage „Leck = 0“ nicht trägt. **Auflage Max 07.12.2026:** W12-8 bearbeitet Max mit seinen Agents (Assignee MaxMoell, #684/#688/#689) |
| **E7** | Betreiberauftrag: Erweiterung `vector` auf dem Testsystem und in CI bis Do 10.12.2026 | (a) Ja; (b) Nein | **(a)**; ohne sie ist der Pilot bis 22.12. nicht machbar |
| **E8** | Zählen Embeddings gegen die Quota? | (a) im Pilot nein, danach neu entscheiden; (b) ja, Faktor ca. 3; (c) nie | **(a)** (Entscheidung in W12-10) |
| **E9** | Schwellen T9–T16 und τ-Kalibrierung | (a) wie Vorschlag, nach Probelauf bestätigen; (b) ändern | **(a)**; keine Lockerung, um zu bestehen. **Auflage Max 07.12.2026** (#684, #688): τ nur am Kalibriersatz (5.2.2), getrennt vom Abnahmesatz; T12 mit 20 verschiedenen Fragen ohne Beleg (5.2.1) |
| **E10** | Wann darf ein API-Modell zugeschaltet werden? | (a) nie; (b) je Workspace per Opt-in mit Auftragsverarbeitungsvertrag nach dem Pilot; (c) sofort | **(b)** (W12-12), **nicht** im Pilot |
| **E11** | Fallback bei Zeitverzug | (a) Pilot ohne Hybrid (W12-7 entfällt); (b) Messlauf verschieben | **(a)**, solange T1/T2/T14/T15 gemessen werden; sonst **(b)**. **Nachtrag 10.12.2026 ([#689](https://github.com/moellenbeck-digital/BloomMD/issues/689)):** E11 greift, Pilot rein lexikalisch, Semantik aus |

## 8. English summary

**Status: design draft. No code, no migration, no feature commitment.** Code claims are checked against commit
`759731d`; model and pgvector claims come from public model cards and the pgvector README (05.12.2026), prices are
indicative and must be checked. Builds on [SUCHE-UND-RAG-PILOT.md](SUCHE-UND-RAG-PILOT.md) (#260: use case, rights and
time filters, citations, reference questions R1–R16, cases S1–S13, thresholds T1–T8) and on the principle in
[WISSENSPLATTFORM-VISION.md](WISSENSPLATTFORM-VISION.md) ("search respects permissions"). There is no separate
"knowledge and action layer" document in the repo; the vision is the base. Full text ("part 2") has no own document;
the existing keyword search is the baseline.

- **Today.** Postgres holds documents, rights and tokens (`bloom_documents`, membership, token rights). Since #668 the
  keyword search (`searchWorkspace`, `KnowledgeService.search`) queries the read boundary (#597/#598, `ReadBoundary`)
  on every request, before candidates are built. There is still no persistent index and no embeddings. The semantic
  stage does not have the boundary yet (section 0.1, row "Rechte für Lesen und Suche").
- **Model (recommendation).** A **local multilingual model, BGE-M3 (1024 dimensions)**, served by its own service in
  the cluster; no data leaves the cluster in the pilot. Qwen3-Embedding-0.6B is the challenger, decided on our own
  reference questions with an explicit rule. API models only later, per workspace, opt-in with a data processing
  agreement. Cost is not the deciding factor (about 3 million tokens cost well under one US dollar per full index);
  data outflow is.
- **Index (recommendation).** **pgvector in the existing Postgres, exact search without an approximate index.** Chunks
  reference document and workspace by composite foreign key, store **no text and no rights**; rights are read from the
  live tables in the same SQL statement, before ranking. Approximate indexes apply filters after the scan and mix
  tenants, so they are out of the pilot. Updates: a database trigger queues each saved version; a worker re-embeds only
  changed chunks (content hash), guards by document version, and rebuilds per workspace on model or chunker change.
- **Ranking.** Reciprocal rank fusion (k = 60) of keyword and semantic lists, both computed only over the permitted set;
  a calibrated minimum similarity so questions without a source return nothing; citations (path, section, version,
  verbatim excerpt) are cut from the live text with a hash check, stale chunks drop out.
- **Rights.** Rights variant decided: E4 = V2 (per agent and area, fallback `kein`, #705). Ten testable rules
  (F1–F10): permitted set first, one SQL statement, no shared approximate index, model
  context only from live permitted text, no rights cache, fail closed, embeddings as sensitive as text. **Revocation is
  immediate**: any query starting after the commit returns nothing from the revoked scope, although the embeddings are
  still in the index; verified by a twin test (dataset with and without the private sources must give identical
  results) and by revocation tests.
- **Acceptance.** Eleven new reference questions R35–R45 (synonym, German↔English, paraphrase, private look-alike,
  revocation, deletion, incremental update, expiry, no-answer), five new cases S14–S18, new thresholds T9–T16 on top of
  T1–T8 (leak = 0 stays a hard limit). Owner condition E9 (07.12.2026): τ is calibrated on a separate calibration set
  only (sources K-1…K-4, questions KP/KN), never on the acceptance questions; T12 uses 20 different no-answer questions,
  not 20 repeats. The data is in the reference set since #684; the measurement follows in #688. Status 10.12.2026 (#689):
  with 40 no-answer calibration questions the unchanged rule yields **no τ** for BGE-M3 (measured on arm64, amd64 still open), so the semantic side has no
  valid threshold (section 5.4).
- **Tickets and timing.** W12-2 to W12-9 are needed for a pilot on the test system by Tuesday 22.12.2026 (9
  working days on the critical path against 9 available, no buffer; the measurement run falls on the evening of 22.12.
  and on 23.12., before the holidays); the evaluation harness needs a second person; W12-10
  to W12-14 (operations, local vaults, API option, reranker, approximate index) are not in the pilot. Fallback: drop the
  hybrid step. The `vector` extension is available on the test system since 07.12.2026 (#691); the production
  image is still open. The owner's decision (due Wednesday 09.12.2026, 12:00) was taken on 07.12.2026: go for E1–E11, E4 = V2, conditions on E6 and E9.
- **Decisions (E1–E11, all decided 07.12.2026).** Model, index, ranking, rights variant and fallback (E4 decided: V2), pilot
  location and data, capacity against #415, operator request, quota, thresholds, API opt-in, fallback on delay.
  Recommendations are in section 7.
- **Operations (W12-10, #800).** `bun run --cwd apps/app embedding:report` is a read-only command in the style of
  `db:quota-report`: one JSON line with the queue (depth, age of the oldest row, rows with failed attempts, most frequent error
  codes), one probe call of the embedding service (`ok`, latency, HTTP status or error code; `configured: false` without
  `BLOOMMD_EMBEDDING_URL`), the index (chunks, table size) and per workspace the switch, chunks, open queue rows, limit and
  `overQuota`. Warnings: `queue_lag` (oldest row older than `BLOOMMD_EMBEDDING_LAG_WARN_S`, default 900), `queue_errors`,
  `service_down`, `quota_reached`. Exit 0 without warnings, 1 with warnings, 2 without a database or on a wrong call. No card
  text, title, path or address is ever printed. Each queue row keeps a failure counter and the last error code. E8 stays (a):
  `BLOOMMD_EMBEDDING_QUOTA_CHUNKS` (chunks per workspace) is unset or `0` by default (no limit; embeddings do not count against
  the account quota); when set and reached, the worker embeds nothing new for that workspace, the row stays with
  `quota_reached`, other workspaces go on and existing chunks stay usable. Section: "Stand W12-10 (Ticket #800): Betrieb".
