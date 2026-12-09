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
revoke all on public.user_devices from public, anon, authenticated;
grant select, insert, update on public.user_devices to authenticated;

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
revoke all on public.device_capabilities from public, anon, authenticated;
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

-- Revocation is terminal for a device installation. Owners may revoke but cannot
-- reactivate a previously revoked installation by updating the row directly.
create or replace function public.prevent_device_reactivation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.revoked_at is not null and new.revoked_at is null then
    raise exception 'A revoked device installation cannot be reactivated' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_device_reactivation() from public, anon, authenticated;

drop trigger if exists user_devices_prevent_reactivation on public.user_devices;
create trigger user_devices_prevent_reactivation
  before update on public.user_devices
  for each row execute function public.prevent_device_reactivation();

drop trigger if exists user_devices_set_updated_at on public.user_devices;
create trigger user_devices_set_updated_at
  before update on public.user_devices
  for each row execute function public.set_device_registry_updated_at();

drop trigger if exists device_capabilities_set_updated_at on public.device_capabilities;
create trigger device_capabilities_set_updated_at
  before update on public.device_capabilities
  for each row execute function public.set_device_registry_updated_at();


-- Replace the complete capability snapshot atomically. A heartbeat is a full
-- snapshot: capabilities omitted by a client are removed, not left stale.
create or replace function public.sync_device_capabilities(
  p_device_row_id uuid,
  p_capabilities jsonb
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  item jsonb;
  v_capability_key text;
  v_available boolean;
  v_schema_version text;
  capability_keys text[] := array[]::text[];
  affected_count integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_capabilities is null or jsonb_typeof(p_capabilities) is distinct from 'array' then
    raise exception 'Capabilities must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_capabilities) > 40 then
    raise exception 'Too many capabilities' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.user_devices d
    where d.id = p_device_row_id
      and d.user_id = auth.uid()
      and d.revoked_at is null
  ) then
    raise exception 'Active device not found' using errcode = 'P0002';
  end if;

  for item in select value from jsonb_array_elements(p_capabilities)
  loop
    v_capability_key := item ->> 'key';
    v_available := case when jsonb_typeof(item -> 'available') = 'boolean' then (item ->> 'available')::boolean else null end;
    v_schema_version := nullif(item ->> 'schemaVersion', '');
    if jsonb_typeof(item) <> 'object'
      or v_capability_key is null
      or v_capability_key = any(capability_keys)
      or v_capability_key <> all(array[
        'camera.capture', 'files.read_selected', 'desktop.app_control',
        'os.notification', 'audio.record', 'audio.playback',
        'vault.read', 'vault.write', 'jarvis.chat', 'jarvis.voice',
        'memory.manage', 'providers.manage', 'tools.manage', 'tasks.manage'
      ])
      or jsonb_typeof(item -> 'available') is distinct from 'boolean'
      or (item ? 'schemaVersion' and char_length(coalesce(item ->> 'schemaVersion', '')) > 40)
    then
      raise exception 'Capability report is invalid or not allow-listed' using errcode = '22023';
    end if;
    capability_keys := array_append(capability_keys, v_capability_key);

    insert into public.device_capabilities (
      user_id, device_row_id, capability_key, is_available, schema_version, last_seen_at
    ) values (
      auth.uid(), p_device_row_id, v_capability_key, v_available, v_schema_version, now()
    )
    on conflict (device_row_id, capability_key) do update set
      is_available = excluded.is_available,
      schema_version = excluded.schema_version,
      last_seen_at = excluded.last_seen_at;
  end loop;

  delete from public.device_capabilities c
  where c.user_id = auth.uid()
    and c.device_row_id = p_device_row_id
    and not (c.capability_key = any(capability_keys));

  get diagnostics affected_count = row_count;
  return affected_count;
end;
$$;

revoke all on function public.sync_device_capabilities(uuid, jsonb) from public, anon;
grant execute on function public.sync_device_capabilities(uuid, jsonb) to authenticated;


-- Register or refresh a client without ever clearing a prior revocation.
create or replace function public.register_platform_device(
  p_device_id uuid,
  p_client_type text,
  p_display_name text,
  p_app_version text default null,
  p_platform_version text default null
)
returns setof public.user_devices
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_device_id is null
    or p_client_type is null
    or p_client_type not in ('web', 'android', 'desktop')
    or char_length(trim(coalesce(p_display_name, ''))) not between 1 and 100
    or char_length(coalesce(p_app_version, '')) > 40
    or char_length(coalesce(p_platform_version, '')) > 80
  then
    raise exception 'Device registration payload is invalid' using errcode = '22023';
  end if;

  return query
    insert into public.user_devices (
      user_id, device_id, client_type, display_name, app_version, platform_version, last_seen_at
    ) values (
      auth.uid(), p_device_id, p_client_type, trim(p_display_name), p_app_version, p_platform_version, now()
    )
    on conflict (user_id, device_id) do update set
      client_type = excluded.client_type,
      display_name = excluded.display_name,
      app_version = excluded.app_version,
      platform_version = excluded.platform_version,
      last_seen_at = now()
    where public.user_devices.revoked_at is null
    returning *;
end;
$$;

revoke all on function public.register_platform_device(uuid, text, text, text, text) from public, anon;
grant execute on function public.register_platform_device(uuid, text, text, text, text) to authenticated;
