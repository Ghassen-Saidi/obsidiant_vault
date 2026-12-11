create table if not exists public.ai_provider_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('openrouter','gemini','groq','cloudflare','openai-compatible')),
  label text not null check (char_length(label) between 1 and 100),
  encrypted_secret text not null,
  encryption_iv text not null,
  is_enabled boolean not null default true,
  priority integer not null default 100,
  metadata jsonb not null default '{}'::jsonb,
  last_tested_at timestamptz,
  last_test_status text check (last_test_status is null or last_test_status in ('success','failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_provider_credentials_user_provider_idx
  on public.ai_provider_credentials(user_id, provider, is_enabled, priority);
alter table public.ai_provider_credentials enable row level security;
revoke all on public.ai_provider_credentials from anon, authenticated;
create table if not exists public.ai_model_routes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  capability text not null check (capability in ('reasoning','classification','embeddings','speech_to_text','text_to_speech')),
  primary_credential_id uuid not null references public.ai_provider_credentials(id) on delete cascade,
  primary_model text not null check (char_length(primary_model) between 1 and 200),
  fallback_chain jsonb not null default '[]'::jsonb check (jsonb_typeof(fallback_chain) = 'array'),
  updated_at timestamptz not null default now(),
  unique(user_id, capability)
);
create index if not exists ai_model_routes_user_idx on public.ai_model_routes(user_id);
alter table public.ai_model_routes enable row level security;
revoke all on public.ai_model_routes from anon, authenticated;

