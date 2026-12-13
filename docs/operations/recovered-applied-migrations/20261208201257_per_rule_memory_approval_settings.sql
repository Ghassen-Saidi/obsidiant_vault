-- Per-user, per-rule approval requirements for JARVIS memory ingestion.
create table if not exists public.memory_approval_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  require_sensitive_review boolean not null default true,
  require_personal_review boolean not null default true,
  require_project_review boolean not null default true,
  require_episodic_review boolean not null default true,
  require_low_confidence_review boolean not null default true,
  require_untrusted_source_review boolean not null default true,
  require_document_review boolean not null default true,
  require_conversation_review boolean not null default true,
  minimum_auto_approval_confidence numeric(4,3) not null default 0.950
    check (minimum_auto_approval_confidence between 0 and 1),
  updated_at timestamptz not null default now()
);
alter table public.memory_approval_settings enable row level security;
drop policy if exists memory_approval_settings_owner_select on public.memory_approval_settings;
create policy memory_approval_settings_owner_select on public.memory_approval_settings
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists memory_approval_settings_owner_insert on public.memory_approval_settings;
create policy memory_approval_settings_owner_insert on public.memory_approval_settings
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists memory_approval_settings_owner_update on public.memory_approval_settings;
create policy memory_approval_settings_owner_update on public.memory_approval_settings
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update on public.memory_approval_settings to authenticated;
