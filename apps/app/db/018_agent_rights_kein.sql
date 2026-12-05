-- Agent token rights know the state `kein` (#598): no access at all, not even to the existence, titles or
-- metadata of maps in the area. Replaces the check of 009; idempotent, `ensureMarketSchema` does the same.

alter table bloom_agent_token_rights drop constraint if exists bloom_agent_token_rights_default_access_check;
alter table bloom_agent_token_rights
  add constraint bloom_agent_token_rights_default_access_check check (default_access in ('kein', 'read', 'propose', 'write'));

alter table bloom_agent_token_area_rights drop constraint if exists bloom_agent_token_area_rights_access_check;
alter table bloom_agent_token_area_rights
  add constraint bloom_agent_token_area_rights_access_check check (access in ('kein', 'read', 'propose', 'write'));
