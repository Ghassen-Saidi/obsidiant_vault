alter table public.memory_approval_settings
  add column if not exists require_trusted_assessment boolean not null default true;
