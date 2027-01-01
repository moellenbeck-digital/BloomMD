-- Raum-Verlauf eines Dokuments (#861 Teil 4).
-- Der Sync-Server speichert hier den Yjs-Verlauf eines geöffneten Dokuments, damit ein Gerät nach einem
-- Neustart des Servers seinen Offline-Stand auf denselben Verlauf aufsetzen kann.
-- Rein additiv und idempotent. Keine bestehende Tabelle wird geändert, kein Backfill.
-- Fehlt die Tabelle (Migration noch nicht gelaufen), öffnet der Server den Raum wie bisher aus dem Markdown.
create table if not exists bloom_document_lineage (
  document_id uuid primary key,
  workspace_id uuid not null,
  lineage_id uuid not null,
  version bigint not null,
  fingerprint text not null,
  state bytea not null,
  authors jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  constraint bloom_document_lineage_document_workspace_fk
    foreign key (document_id, workspace_id)
    references bloom_documents (id, workspace_id)
    on delete cascade
);
