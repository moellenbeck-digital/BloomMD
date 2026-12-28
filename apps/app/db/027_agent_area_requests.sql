-- Bereichsanfragen von Agenten (#1297): ein Agent bittet den Workspace-Owner um einen Bereich (MCP-Tool `bloommd_propose_area`).
-- Die Anfrage liegt in `bloom_agent_token_proposals` (Tool `bloommd_propose_area`, `area` = Bereich, `reason` = Begründung,
-- `filename` und `proposed_markdown` leer); es gibt kein eigenes Anfrage-System. Neu ist nur das gewünschte Recht.
-- Rein additiv und idempotent: Vorschläge für Maps behalten `requested_access = null`.
-- Fehlt die Spalte (Migration noch nicht gelaufen), legt `ensureMarketSchema` sie beim ersten Zugriff an.
alter table bloom_agent_token_proposals add column if not exists requested_access text check (requested_access is null or requested_access in ('read', 'propose', 'write'));
