-- Forward-only corrective migration.
-- Does NOT edit any applied migration (the 13 recorded versions stay byte-identical).
-- Test in an isolated Supabase branch or disposable database before any production apply.

-- 1) R2 defect: reserve_ai_credential_usage() inserts outcome = 'pending' before the
--    provider call. The proxy finalizes each row to 'success' or 'provider_error'.
--    The CHECK constraint must allow the reservation state. Widening the set is safe:
--    no existing row changes and no existing value is removed.
alter table public.ai_credential_usage
  drop constraint if exists ai_credential_usage_outcome_check;
alter table public.ai_credential_usage
  add constraint ai_credential_usage_outcome_check
  check (outcome in ('pending', 'success', 'provider_error', 'quota_denied'));

-- 2) Folders: UNIQUE (user_id, parent_id, name) treats NULL parent_id as distinct,
--    so two root-level folders can share a name. Rename existing root-level duplicates
--    (keeps the oldest name), then rebuild the constraint with NULLS NOT DISTINCT.
with ranked as (
  select id,
         row_number() over (partition by user_id, name order by created_at, id) as rn
  from public.folders
  where parent_id is null
)
update public.folders f
set name = left(f.name, 70) || ' (' || r.rn || ')'
from ranked r
where f.id = r.id and r.rn > 1;

alter table public.folders
  drop constraint if exists folders_user_id_parent_id_name_key;
alter table public.folders
  add constraint folders_user_id_parent_id_name_key
  unique nulls not distinct (user_id, parent_id, name);

-- 3) Approvals: expire pending requests whose window has passed, so they stop
--    blocking new requests and show the correct status.
update public.agent_approvals
set status = 'expired'
where status = 'pending' and expires_at <= now();

-- 4) Approvals: keep one pending request per user, action and target.
--    Older duplicates are rejected first so the unique index can be created.
with ranked as (
  select id,
         row_number() over (
           partition by user_id, action_type,
                        coalesce(action_payload->>'noteId', action_payload->>'folderId')
           order by created_at desc, id desc
         ) as rn
  from public.agent_approvals
  where status = 'pending'
)
update public.agent_approvals a
set status = 'rejected', decided_at = now()
from ranked r
where a.id = r.id and r.rn > 1;

create unique index if not exists agent_approvals_one_pending_per_target_idx
  on public.agent_approvals (
    user_id,
    action_type,
    (coalesce(action_payload->>'noteId', action_payload->>'folderId'))
  )
  where status = 'pending';

-- 5) Audit: record which OAuth client performed an action. OAuth actions have no
--    agent_tokens row, so agent_token_id is null and the client was not recorded.
alter table public.agent_activity
  add column if not exists client_id text;
grant select (client_id) on public.agent_activity to authenticated;
