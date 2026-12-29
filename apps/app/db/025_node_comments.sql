-- Kommentare an Knoten einer Cloud-Map (#469, Phase 1, PR 1).
-- Ein Kommentar gehört einem Workspace, einem Dokumentpfad (Dateiname der Map) und einer Knoten-ID (`bloommd:id` der
-- Überschrift, nicht ihr Text). Das Markdown der Map bleibt unverändert; der Kommentartext steht nur hier.
-- Rein additiv und idempotent. Keine bestehende Tabelle wird geändert, kein Backfill.
-- Fehlt die Tabelle (Migration noch nicht gelaufen), legt `ensureMarketSchema` sie beim ersten Zugriff an.
-- Der Verfasser wird beim Löschen des Kontos auf NULL gesetzt, der Kommentar bleibt; beim Löschen des Workspace entfällt er.
create table if not exists bloom_node_comments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references bloom_workspaces(id) on delete cascade,
  document_path text not null,
  node_id text not null,
  body text not null,
  author_id uuid references bloom_users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists bloom_node_comments_node_idx on bloom_node_comments(workspace_id, lower(document_path), node_id, created_at);
