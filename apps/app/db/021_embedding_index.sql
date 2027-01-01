-- Data basis of the semantic search (#691, W12-2; docs/SEMANTISCHE-SUCHE.md 2.2, 2.3, 2.5): the extension, the chunk
-- index, the queue of the worker, the switch per workspace and the trigger that fills the queue. No worker, no
-- embedding and no query yet (W12-3 to W12-7): nothing changes for users. The switch is off for every workspace.
-- Applied explicitly with `bun run --cwd apps/app db:migrate`; idempotent, `ensureMarketSchema` does the same.
-- Needs a Postgres with pgvector (image pgvector/pgvector:pg17); `create extension` needs the right to do so.

create extension if not exists vector;

-- Per workspace switch of the semantic search. Off by default; there is no API or UI to change it yet.
alter table bloom_workspaces add column if not exists semantic_search_enabled boolean not null default false;

-- One row per chunk of a map version. The index stores neither text nor rights: excerpt and access come from the
-- living map at query time (2.2). workspace_id only narrows and is checked by the foreign key, it grants nothing.
-- No ANN index (HNSW, IVFFlat) on purpose: exact search on the set the filter leaves (2.5, point 2).
create table if not exists bloom_embedding_chunks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  document_id uuid not null,
  document_version bigint not null,
  node_id text not null,
  chunk_no int not null,
  content_hash text not null,
  model_id text not null,
  embedding vector(1024) not null,
  created_at timestamptz not null default now(),
  unique (document_id, model_id, node_id, chunk_no),
  constraint bloom_embedding_chunks_document_workspace_fk
    foreign key (document_id, workspace_id)
    references bloom_documents (id, workspace_id)
    on delete cascade
);
create index if not exists bloom_embedding_chunks_workspace_model_idx
  on bloom_embedding_chunks(workspace_id, model_id);

-- Queue of the worker (W12-5): it takes a row with `for update skip locked ... order by enqueued_at, id`. One row per
-- map version; a second insert of the same version is ignored by the trigger.
create table if not exists bloom_embedding_queue (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  document_id uuid not null,
  document_version bigint not null,
  enqueued_at timestamptz not null default now(),
  unique (document_id, document_version),
  constraint bloom_embedding_queue_document_workspace_fk
    foreign key (document_id, workspace_id)
    references bloom_documents (id, workspace_id)
    on delete cascade
);
create index if not exists bloom_embedding_queue_enqueued_idx
  on bloom_embedding_queue(enqueued_at, id);

-- Writes one queue row for the new version of a map, only if the switch of its workspace is on. Embedding never runs in
-- the write path. A map that is deleted softly is not queued (it is not found anyway; a restore is a new version).
create or replace function bloom_embedding_enqueue() returns trigger language plpgsql as $$
begin
  if new.deleted_at is null and exists (
    select 1 from bloom_workspaces w where w.id = new.workspace_id and w.semantic_search_enabled
  ) then
    insert into bloom_embedding_queue (workspace_id, document_id, document_version)
    values (new.workspace_id, new.id, new.version)
    on conflict (document_id, document_version) do nothing;
  end if;
  return null;
end
$$;

create or replace trigger bloom_documents_embedding_insert_trg
  after insert on bloom_documents
  for each row execute function bloom_embedding_enqueue();
create or replace trigger bloom_documents_embedding_update_trg
  after update of version on bloom_documents
  for each row when (old.version is distinct from new.version) execute function bloom_embedding_enqueue();
