-- Antworten auf Kommentare an Knoten (#469, Phase 1, PR 2).
-- Eine Antwort ist ein Kommentar der Tabelle `bloom_node_comments` mit gesetztem `parent_id` (der Kommentar, auf den sie antwortet).
-- Es gibt genau eine Ebene: der Elternkommentar hat selbst kein `parent_id`; das prüft der Anwendungscode beim Anlegen.
-- Rein additiv und idempotent: eine neue, optionale Spalte. Bestehende Zeilen behalten `parent_id = null` (= Kommentar auf oberster Ebene),
-- kein Backfill, das Markdown der Map bleibt unverändert.
-- Fehlt die Spalte (Migration noch nicht gelaufen), legt `ensureMarketSchema` sie beim ersten Zugriff an.
alter table bloom_node_comments add column if not exists parent_id uuid references bloom_node_comments(id) on delete cascade;
create index if not exists bloom_node_comments_parent_idx on bloom_node_comments(parent_id) where parent_id is not null;
