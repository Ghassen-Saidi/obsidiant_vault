-- Agent access for Obsidian't Vault.
-- Existing notes, folders, storage objects, and their RLS policies are not altered.

create table if not exists public.agent_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 80),
  token_hash text not null unique,
  token_prefix text not null,
  scopes text[] not null default array['vault:read','vault:write'],
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists agent_tokens_user_active_idx
  on public.agent_tokens(user_id, created_at desc)
  where revoked_at is null;

alter table public.agent_tokens enable row level security;
revoke all on public.agent_tokens from anon, authenticated;
grant select (id, user_id, name, token_prefix, scopes, created_at, last_used_at, revoked_at)
  on public.agent_tokens to authenticated;
grant insert (user_id, name, token_hash, token_prefix, scopes)
  on public.agent_tokens to authenticated;
grant update (revoked_at) on public.agent_tokens to authenticated;

drop policy if exists "Users view their own agent tokens" on public.agent_tokens;
create policy "Users view their own agent tokens"
  on public.agent_tokens for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users create their own agent tokens" on public.agent_tokens;
create policy "Users create their own agent tokens"
  on public.agent_tokens for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users revoke their own agent tokens" on public.agent_tokens;
create policy "Users revoke their own agent tokens"
  on public.agent_tokens for update to authenticated
  using ((select auth.uid()) = user_id and revoked_at is null)
  with check ((select auth.uid()) = user_id and revoked_at is not null);

create table if not exists public.agent_approvals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  agent_token_id uuid references public.agent_tokens(id) on delete set null,
  action_type text not null check (action_type in ('delete_note','delete_folder')),
  action_payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','approved','rejected','executed','expired')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  expires_at timestamptz not null default (now() + interval '24 hours')
);

create index if not exists agent_approvals_user_pending_idx
  on public.agent_approvals(user_id, created_at desc)
  where status = 'pending';

alter table public.agent_approvals enable row level security;
revoke all on public.agent_approvals from anon, authenticated;
grant select (id, user_id, agent_token_id, action_type, action_payload, status, created_at, decided_at, expires_at)
  on public.agent_approvals to authenticated;
grant update (status, decided_at) on public.agent_approvals to authenticated;

drop policy if exists "Users view their own agent approvals" on public.agent_approvals;
create policy "Users view their own agent approvals"
  on public.agent_approvals for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users decide their own pending agent approvals" on public.agent_approvals;
create policy "Users decide their own pending agent approvals"
  on public.agent_approvals for update to authenticated
  using ((select auth.uid()) = user_id and status = 'pending' and expires_at > now())
  with check ((select auth.uid()) = user_id and status in ('approved','rejected'));

create table if not exists public.agent_activity (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  agent_token_id uuid references public.agent_tokens(id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists agent_activity_user_created_idx
  on public.agent_activity(user_id, created_at desc);

alter table public.agent_activity enable row level security;
revoke all on public.agent_activity from anon, authenticated;
grant select (id, user_id, agent_token_id, action, target_type, target_id, details, created_at)
  on public.agent_activity to authenticated;

drop policy if exists "Users view their own agent activity" on public.agent_activity;
create policy "Users view their own agent activity"
  on public.agent_activity for select to authenticated
  using ((select auth.uid()) = user_id);

grant all on public.agent_tokens, public.agent_approvals, public.agent_activity to service_role;
grant usage, select on sequence public.agent_activity_id_seq to service_role;

-- Bind Supabase OAuth access tokens to this MCP resource. Regular magic-link
-- sessions remain unchanged because they do not contain a client_id claim.
create or replace function public.mcp_resource_audience_hook(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  claims jsonb;
begin
  claims := event->'claims';
  if claims ? 'client_id' then
    claims := jsonb_set(
      claims,
      '{aud}',
      to_jsonb('https://obsidiant-vault-git-main-ghassaidien03-5526s-projects.vercel.app/api/mcp'::text),
      true
    );
    event := jsonb_set(event, '{claims}', claims, true);
  end if;
  return event;
end;
$$;

grant usage on schema public to supabase_auth_admin;
grant execute on function public.mcp_resource_audience_hook(jsonb) to supabase_auth_admin;
revoke execute on function public.mcp_resource_audience_hook(jsonb) from public, anon, authenticated;

-- Indexed full-text search across note titles, Markdown content and tags.
alter table public.notes
  add column if not exists search_vector tsvector
  generated always as (
    setweight(to_tsvector('simple'::regconfig, coalesce(title, '')), 'A') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(content, '')), 'B') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(array_to_string(tags, ' '), '')), 'C')
  ) stored;

create index if not exists notes_search_vector_idx
  on public.notes using gin (search_vector);
