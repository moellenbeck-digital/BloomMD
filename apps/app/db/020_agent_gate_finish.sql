-- `agent gate finish` (#600, W9-6): the finish note an agent writes after it worked on a task (event
-- gate_finish; details: task, startId, ok, the maps checked, the findings or the reason for "nothing new")
-- goes into the change log of the agent token, next to the start note of `agent gate start` (019).
-- Applied explicitly with `bun run --cwd apps/app db:migrate`; idempotent, `ensureMarketSchema` does the same.

alter table bloom_agent_token_changes add column if not exists details jsonb;

alter table bloom_agent_token_changes drop constraint if exists bloom_agent_token_changes_event_check;
alter table bloom_agent_token_changes
  add constraint bloom_agent_token_changes_event_check
  check (event in ('written', 'proposed', 'approved', 'rejected', 'undone', 'renamed', 'deleted', 'gate_start', 'gate_denied', 'gate_finish'));
