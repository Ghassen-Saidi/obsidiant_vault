-- Forward-only reconciliation of live drift (memory chunk sync + service-role grants).
-- These objects exist in production but were added after migration 20261206003048
-- was applied, so no repo migration created them. Source: feat/jarvis-memory-engine.
-- Before applying to production, compare the function body with:
--   select pg_get_functiondef('public.memory_sync_chunks'::regproc);
-- Idempotent: create or replace, drop/create trigger, grants can be repeated.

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
