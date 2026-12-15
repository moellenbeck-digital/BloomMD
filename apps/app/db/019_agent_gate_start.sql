-- `agent gate start` (#599, W9-5): the start note an agent writes before it works on a task, and the
-- refusal when it has no access to the area, go into the change log of the agent token.
-- details holds task, access and the maps read (path, version) of a start note; `gate finish` (W9-6)
-- looks the note up by token and task. Applied explicitly with `bun run --cwd apps/app db:migrate`;
-- idempotent, `ensureMarketSchema` does the same.

alter table bloom_agent_token_changes add column if not exists details jsonb;

alter table bloom_agent_token_changes drop constraint if exists bloom_agent_token_changes_event_check;
alter table bloom_agent_token_changes
  add constraint bloom_agent_token_changes_event_check
  check (event in ('written', 'proposed', 'approved', 'rejected', 'undone', 'renamed', 'deleted', 'gate_start', 'gate_denied'));
