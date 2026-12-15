-- Operation of the semantic search (#800, W12-10; docs/SEMANTISCHE-SUCHE.md, "Stand W12-10").
-- A failed attempt of the embedding worker is kept on its queue row: how often it failed and the code of the last error.
-- A code only (timeout, unreachable, service_error, ...), never a message and never text of a map. The worker deletes the row
-- on success as before, so the counter lives exactly as long as the row. Both statements can be run again.
alter table bloom_embedding_queue add column if not exists failed_attempts int not null default 0;
alter table bloom_embedding_queue add column if not exists last_error_code text;
