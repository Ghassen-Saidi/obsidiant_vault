-- Shared device registry and capability inventory for all first-party clients.
-- Additive only: does not alter existing vault, memory, provider or agent data.

create table if not exists public.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null,
  client_type text not null check (client_type in ('web','android','desktop')),
  display_name text not null check (char_length(trim(display_name)) between 1 and 100),
  app_version text,
  platform_version text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (user_id, device_id),
  unique (id, user_id)
);

create index if not exists user_devices_user_active_idx
  on public.user_devices(user_id, last_seen_at desc)
  where revoked_at is null;

alter table public.user_devices enable row level security;
revoke all on public.user_devices from anon, authenticated;
grant select on public.user_devices to authenticated;
grant insert (user_id, device_id, client_type, display_name, app_version, platform_version, last_seen_at, revoked_at)
  on public.user_devices to authenticated;
grant update (device_id, client_type, display_name, app_version, platform_version, last_seen_at, revoked_at)
  on public.user_devices to authenticated;

drop policy if exists "Users read their own devices" on public.user_devices;
create policy "Users read their own devices"
  on public.user_devices for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users register their own devices" on public.user_devices;
create policy "Users register their own devices"
  on public.user_devices for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update their own devices" on public.user_devices;
create policy "Users update their own devices"
  on public.user_devices for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create table if not exists public.device_capabilities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_row_id uuid not null,
  capability_key text not null check (capability_key in (
    'camera.capture','files.read_selected','desktop.app_control',
    'os.notification','audio.record','audio.playback',
    'vault.read','vault.write','jarvis.chat','jarvis.voice',
    'memory.manage','providers.manage','tools.manage','tasks.manage'
  )),
  is_available boolean not null default false,
  schema_version text,
  last_seen_at timestamptz not null default now(),
  unique (device_row_id, capability_key),
  foreign key (device_row_id, user_id)
    references public.user_devices(id, user_id) on delete cascade
);

create index if not exists device_capabilities_user_key_idx
  on public.device_capabilities(user_id, capability_key);

alter table public.device_capabilities enable row level security;
revoke all on public.device_capabilities from anon, authenticated;
grant select on public.device_capabilities to authenticated;
grant insert (user_id, device_row_id, capability_key, is_available, schema_version, last_seen_at)
  on public.device_capabilities to authenticated;
grant update (is_available, schema_version, last_seen_at)
  on public.device_capabilities to authenticated;

drop policy if exists "Users read their own device capabilities" on public.device_capabilities;
create policy "Users read their own device capabilities"
  on public.device_capabilities for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users manage capabilities on their own devices" on public.device_capabilities;
create policy "Users manage capabilities on their own devices"
  on public.device_capabilities for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
