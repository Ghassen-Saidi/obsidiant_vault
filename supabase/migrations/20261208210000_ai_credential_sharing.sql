-- AI provider credential sharing: proxy-only grants, configurable approval, and usage ledger.
-- Secrets are never exposed to grantees. All access is mediated by server-side API routes.

alter table public.ai_provider_credentials
  add column if not exists encryption_tag text,
  add column if not exists sharing_policy jsonb not null default
    '{"enabled":false,"approval_mode":"manual","auto_approve_rules":{"allowed_capabilities":[],"allowed_models":[],"max_requests_per_day":0,"max_tokens_per_day":0,"max_duration_days":0}}'::jsonb;

alter table public.ai_provider_credentials
  add constraint ai_provider_credentials_sharing_policy_check
  check (
    jsonb_typeof(sharing_policy) = 'object'
    and sharing_policy ? 'enabled'
    and jsonb_typeof(sharing_policy->'enabled') = 'boolean'
    and sharing_policy->>'approval_mode' in ('manual','automatic','both')
  );

create table if not exists public.ai_credential_share_requests (
  id uuid primary key default gen_random_uuid(),
  credential_id uuid not null references public.ai_provider_credentials(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  requester_user_id uuid not null references auth.users(id) on delete cascade,
  requested_capabilities text[] not null default '{}',
  requested_models text[] not null default '{}',
  requested_max_requests_per_day integer,
  requested_max_tokens_per_day bigint,
  requested_expires_at timestamptz,
  message text,
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','cancelled','expired')),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  constraint ai_credential_share_requests_distinct_users check (owner_user_id <> requester_user_id),
  constraint ai_credential_share_requests_capabilities_check check (
    requested_capabilities <@ array['reasoning','classification','embeddings','speech_to_text','text_to_speech']::text[]
  ),
  constraint ai_credential_share_requests_positive_limits check (
    (requested_max_requests_per_day is null or requested_max_requests_per_day > 0)
    and (requested_max_tokens_per_day is null or requested_max_tokens_per_day > 0)
  )
);

create index if not exists ai_credential_share_requests_owner_status_idx
  on public.ai_credential_share_requests(owner_user_id,status,created_at desc);
create index if not exists ai_credential_share_requests_requester_idx
  on public.ai_credential_share_requests(requester_user_id,status,created_at desc);
create unique index if not exists ai_credential_share_requests_one_pending_idx
  on public.ai_credential_share_requests(credential_id,requester_user_id)
  where status='pending';

create table if not exists public.ai_credential_grants (
  id uuid primary key default gen_random_uuid(),
  credential_id uuid not null references public.ai_provider_credentials(id) on delete cascade,
  source_request_id uuid references public.ai_credential_share_requests(id) on delete set null,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  grantee_user_id uuid not null references auth.users(id) on delete cascade,
  allowed_capabilities text[] not null default '{}',
  allowed_models text[] not null default '{}',
  max_requests_per_day integer,
  max_tokens_per_day bigint,
  expires_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint ai_credential_grants_distinct_users check (owner_user_id <> grantee_user_id),
  constraint ai_credential_grants_capabilities_check check (
    allowed_capabilities <@ array['reasoning','classification','embeddings','speech_to_text','text_to_speech']::text[]
  ),
  constraint ai_credential_grants_positive_limits check (
    (max_requests_per_day is null or max_requests_per_day > 0)
    and (max_tokens_per_day is null or max_tokens_per_day > 0)
  )
);

create index if not exists ai_credential_grants_owner_idx
  on public.ai_credential_grants(owner_user_id,is_active,created_at desc);
create index if not exists ai_credential_grants_grantee_idx
  on public.ai_credential_grants(grantee_user_id,is_active,created_at desc);
create unique index if not exists ai_credential_grants_one_active_pair_idx
  on public.ai_credential_grants(credential_id,grantee_user_id)
  where is_active=true;

create table if not exists public.ai_credential_usage (
  id bigint generated always as identity primary key,
  grant_id uuid not null references public.ai_credential_grants(id) on delete cascade,
  credential_id uuid not null references public.ai_provider_credentials(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  requester_user_id uuid not null references auth.users(id) on delete cascade,
  capability text not null check (capability in ('reasoning','classification','embeddings','speech_to_text','text_to_speech')),
  model text not null,
  request_tokens bigint,
  response_tokens bigint,
  outcome text not null check (outcome in ('success','provider_error','quota_denied')),
  created_at timestamptz not null default now()
);

create index if not exists ai_credential_usage_grant_created_idx
  on public.ai_credential_usage(grant_id,created_at desc);
create index if not exists ai_credential_usage_owner_created_idx
  on public.ai_credential_usage(owner_user_id,created_at desc);

alter table public.ai_credential_share_requests enable row level security;
alter table public.ai_credential_grants enable row level security;
alter table public.ai_credential_usage enable row level security;

-- All reads and writes go through authenticated server routes using the Supabase secret key.
-- Do not grant direct Data API access to browser roles.
revoke all on public.ai_credential_share_requests from anon, authenticated;
revoke all on public.ai_credential_grants from anon, authenticated;
revoke all on public.ai_credential_usage from anon, authenticated;
revoke all on sequence public.ai_credential_usage_id_seq from anon, authenticated;
