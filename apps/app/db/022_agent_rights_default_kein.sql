-- E4 = V2 (#705): without a right of its own an agent token has none (`kein`: no reading, listing, searching,
-- proposing or writing). The column default of a rights row changes from 'propose' to 'kein'; `ensureMarketSchema`
-- does the same. Idempotent. The migration does NOT touch stored rows: a token the owner set to `propose`
-- (or read, write) keeps it, so running agents are not locked out.
--
-- Existing state: a token WITHOUT a row used to get `propose` and now gets `kein`. List them with
--   `agent rights --cloud <url>` (marked "kein (kein Eintrag)") or under "Agenten verwalten" ("Noch nichts gesetzt").
-- To keep an agent as before, set `propose` explicitly (owner, in the browser, or):
--   `agent setup --cloud <url> --agent <name> --access propose`
-- Raw SQL for all tokens that currently have no row (use deliberately; it grants what E4 = V2 withdrew):
--   insert into bloom_agent_token_rights (access_token_id, workspace_id, default_access)
--   select t.id, m.workspace_id, 'propose' from bloom_access_tokens t
--   join bloom_workspace_members m on m.user_id = t.user_id
--   where t.agent_name is not null and t.revoked_at is null
--   on conflict do nothing;

alter table bloom_agent_token_rights alter column default_access set default 'kein';
