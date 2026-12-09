create table if not exists public.memory_items (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 memory_type text not null check(memory_type in ('personal','knowledge','project','episodic','operational')),
 title text not null check(char_length(btrim(title)) between 1 and 240),
 content text not null check(char_length(content) between 1 and 100000), summary text,
 confidence numeric(4,3) not null default 0.8 check(confidence between 0 and 1),
 status text not null default 'draft' check(status in ('draft','active','superseded','archived')),
 source_type text not null default 'manual' check(source_type in ('manual','note','conversation','document','agent','system')),
 source_note_id uuid references public.notes(id) on delete set null, source_ref text, source_hash text,
 provenance jsonb not null default '{}'::jsonb, tags text[] not null default '{}', metadata jsonb not null default '{}'::jsonb,
 valid_from timestamptz not null default now(), valid_until timestamptz,
 supersedes_id uuid references public.memory_items(id) on delete set null,
 created_by text not null default 'user' check(created_by in ('user','agent','system')),
 reviewed_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists memory_items_owner_status_idx on public.memory_items(user_id,status,updated_at desc);
create index if not exists memory_items_owner_type_idx on public.memory_items(user_id,memory_type,status);
create index if not exists memory_items_tags_idx on public.memory_items using gin(tags);
create table if not exists public.memory_chunks (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 memory_id uuid not null references public.memory_items(id) on delete cascade,
 chunk_index integer not null check(chunk_index>=0), content text not null check(char_length(content) between 1 and 12000),
 token_estimate integer not null default 0 check(token_estimate>=0),
 search_vector tsvector generated always as(to_tsvector('simple'::regconfig,coalesce(content,''))) stored,
 created_at timestamptz not null default now(), unique(memory_id,chunk_index)
);
create index if not exists memory_chunks_owner_memory_idx on public.memory_chunks(user_id,memory_id);
create index if not exists memory_chunks_search_idx on public.memory_chunks using gin(search_vector);
create table if not exists public.memory_links (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 source_memory_id uuid not null references public.memory_items(id) on delete cascade,
 target_memory_id uuid not null references public.memory_items(id) on delete cascade,
 relation text not null check(relation in ('related','supports','contradicts','supersedes','derived_from','part_of')),
 created_at timestamptz not null default now(), check(source_memory_id<>target_memory_id),
 unique(user_id,source_memory_id,target_memory_id,relation)
);
create index if not exists memory_links_source_idx on public.memory_links(user_id,source_memory_id);
create index if not exists memory_links_target_idx on public.memory_links(user_id,target_memory_id);
create table if not exists public.memory_events (
 id bigint generated always as identity primary key, user_id uuid not null references auth.users(id) on delete cascade,
 memory_id uuid references public.memory_items(id) on delete set null,
 event_type text not null check(event_type in ('created','updated','reviewed','superseded','archived','restored','deleted','linked')),
 actor text not null default 'system' check(actor in ('user','agent','system')),
 details jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
create index if not exists memory_events_owner_time_idx on public.memory_events(user_id,created_at desc);
create or replace function public.memory_touch_updated_at() returns trigger language plpgsql set search_path='' as $$
begin new.updated_at=now(); return new; end; $$;
drop trigger if exists memory_items_touch_updated_at on public.memory_items;
create trigger memory_items_touch_updated_at before update on public.memory_items for each row execute function public.memory_touch_updated_at();
create or replace function public.memory_log_event() returns trigger language plpgsql security invoker set search_path='' as $$
declare ev text;
begin
 if TG_OP='INSERT' then ev:='created';
 elsif TG_OP='DELETE' then
  insert into public.memory_events(user_id,memory_id,event_type,actor,details) values(old.user_id,old.id,'deleted','system',jsonb_build_object('title',old.title)); return old;
 else
  ev:=case when old.status is distinct from new.status and new.status='archived' then 'archived'
   when old.status is distinct from new.status and new.status='active' then 'restored'
   when old.status is distinct from new.status and new.status='superseded' then 'superseded' else 'updated' end;
 end if;
 insert into public.memory_events(user_id,memory_id,event_type,actor,details)
 values(new.user_id,new.id,ev,case when auth.uid() is not null then 'user' else 'system' end,jsonb_build_object('title',new.title,'status',new.status));
 return new;
end; $$;
drop trigger if exists memory_items_event_log on public.memory_items;
create trigger memory_items_event_log after insert or update or delete on public.memory_items for each row execute function public.memory_log_event();
alter table public.memory_items enable row level security;
alter table public.memory_chunks enable row level security;
alter table public.memory_links enable row level security;
alter table public.memory_events enable row level security;
create policy memory_items_owner_all on public.memory_items for all to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);
create policy memory_chunks_owner_all on public.memory_chunks for all to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);
create policy memory_links_owner_all on public.memory_links for all to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);
create policy memory_events_owner_read on public.memory_events for select to authenticated using((select auth.uid())=user_id);
grant select,insert,update,delete on public.memory_items,public.memory_chunks,public.memory_links to authenticated;
grant select on public.memory_events to authenticated;
grant usage,select on sequence public.memory_events_id_seq to authenticated;
create or replace function public.search_memory_items(p_user_id uuid,p_query text,p_memory_type text default null,p_limit integer default 20)
returns table(id uuid,memory_type text,title text,content text,summary text,confidence numeric,status text,source_type text,source_note_id uuid,source_ref text,tags text[],metadata jsonb,updated_at timestamptz,rank real)
language sql stable security invoker set search_path='' as $$
 select m.id,m.memory_type,m.title,m.content,m.summary,m.confidence,m.status,m.source_type,m.source_note_id,m.source_ref,m.tags,m.metadata,m.updated_at,
 greatest(ts_rank(to_tsvector('simple'::regconfig,coalesce(m.title,'')||' '||coalesce(m.content,'')||' '||coalesce(array_to_string(m.tags,' '),'')),websearch_to_tsquery('simple'::regconfig,p_query)),
 coalesce(max(ts_rank(c.search_vector,websearch_to_tsquery('simple'::regconfig,p_query))),0))::real
 from public.memory_items m left join public.memory_chunks c on c.memory_id=m.id and c.user_id=p_user_id
 where m.user_id=p_user_id and m.status='active' and (p_memory_type is null or m.memory_type=p_memory_type)
 and (p_query='' or to_tsvector('simple'::regconfig,coalesce(m.title,'')||' '||coalesce(m.content,'')||' '||coalesce(array_to_string(m.tags,' '),'')) @@ websearch_to_tsquery('simple'::regconfig,p_query) or c.search_vector @@ websearch_to_tsquery('simple'::regconfig,p_query))
 group by m.id order by 14 desc,m.updated_at desc limit least(greatest(p_limit,1),100);
$$;
revoke all on function public.search_memory_items(uuid,text,text,integer) from public;
grant execute on function public.search_memory_items(uuid,text,text,integer) to authenticated;

-- Keep chunk rows synchronized with memory content. Chunks are derived indexes,
-- not independent sources of truth.
create or replace function public.memory_sync_chunks() returns trigger
language plpgsql security invoker set search_path='' as $$
declare part text; idx integer := 0; start_at integer := 1;
begin
 delete from public.memory_chunks where memory_id = new.id and user_id = new.user_id;
 while start_at <= char_length(new.content) loop
   part := substr(new.content, start_at, 4000);
   insert into public.memory_chunks(user_id,memory_id,chunk_index,content,token_estimate)
   values(new.user_id,new.id,idx,part,greatest(1,ceil(char_length(part)::numeric/4)::integer));
   idx := idx + 1;
   start_at := start_at + 4000;
 end loop;
 return new;
end; $$;
drop trigger if exists memory_items_sync_chunks on public.memory_items;
create trigger memory_items_sync_chunks after insert or update of content on public.memory_items
for each row execute function public.memory_sync_chunks();

-- The existing MCP personal-token path uses the server-only Supabase service key.
grant all on public.memory_items,public.memory_chunks,public.memory_links,public.memory_events to service_role;
grant usage,select on sequence public.memory_events_id_seq to service_role;
grant execute on function public.search_memory_items(uuid,text,text,integer) to service_role;
