-- Multi-platform device registry.
-- Additive only: does not alter notes, memory, provider credentials, or agent access.
-- Device IDs identify a client installation; they are not authentication credentials.

create table if not exists public.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null,
  client_type text not null check (client_type in ('web', 'android', 'desktop')),
  display_name text not null check (char_length(trim(display_name)) between 1 and 100),
  app_version text check (app_version is null or char_length(app_version) <= 40),
  platform_version text check (platform_version is null or char_length(platform_version) <= 80),
  safe_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(safe_metadata) = 'object'),
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_devices_owner_device_unique unique (user_id, device_id),
  constraint user_devices_id_owner_unique unique (id, user_id)
);

create index if not exists user_devices_owner_last_seen_idx
  on public.user_devices (user_id, last_seen_at desc)
  where revoked_at is null;

alter table public.user_devices enable row level security;
revoke all on public.user_devices from anon;
grant select, insert, update, delete on public.user_devices to authenticated;

drop policy if exists "Users manage their own devices" on public.user_devices;
create policy "Users manage their own devices"
  on public.user_devices
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create table if not exists public.device_capabilities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_row_id uuid not null,
  capability_key text not null check (capability_key in (
    'camera.capture',
    'files.read_selected',
    'desktop.app_control',
    'os.notification',
    'audio.record',
    'audio.playback',
    'vault.read',
    'vault.write',
    'jarvis.chat',
    'jarvis.voice',
    'memory.manage',
    'providers.manage',
    'tools.manage',
    'tasks.manage'
  )),
  is_available boolean not null default false,
  schema_version text check (schema_version is null or char_length(schema_version) <= 40),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint device_capabilities_device_key_unique unique (device_row_id, capability_key),
  constraint device_capabilities_device_owner_fk
    foreign key (device_row_id, user_id)
    references public.user_devices (id, user_id)
    on delete cascade
);

create index if not exists device_capabilities_owner_device_idx
  on public.device_capabilities (user_id, device_row_id);

alter table public.device_capabilities enable row level security;
revoke all on public.device_capabilities from anon;
grant select, insert, update, delete on public.device_capabilities to authenticated;

drop policy if exists "Users manage capabilities for their own devices" on public.device_capabilities;
create policy "Users manage capabilities for their own devices"
  on public.device_capabilities
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.user_devices d
      where d.id = device_row_id
        and d.user_id = (select auth.uid())
    )
  );

-- Keep updated_at consistent for client edits.
create or replace function public.set_device_registry_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists user_devices_set_updated_at on public.user_devices;
create trigger user_devices_set_updated_at
  before update on public.user_devices
  for each row execute function public.set_device_registry_updated_at();

drop trigger if exists device_capabilities_set_updated_at on public.device_capabilities;
create trigger device_capabilities_set_updated_at
  before update on public.device_capabilities
  for each row execute function public.set_device_registry_updated_at();
