-- Multilingual semantic retrieval for the JARVIS memory engine.
-- Qwen3-Embedding-0.6B uses 1024 dimensions by default. Keep this model/dimension
-- stable per embedding namespace; changing models requires a full re-embedding pass.

create extension if not exists vector with schema extensions;

alter table public.memory_chunks
  add column if not exists embedding extensions.vector(1024),
  add column if not exists embedding_model text,
  add column if not exists embedded_at timestamptz;

create index if not exists memory_chunks_embedding_hnsw_idx
  on public.memory_chunks using hnsw (embedding extensions.vector_cosine_ops)
  where embedding is not null;

-- Cover the foreign keys flagged by the database performance advisor.
create index if not exists agent_activity_agent_token_id_idx on public.agent_activity(agent_token_id);
create index if not exists agent_approvals_agent_token_id_idx on public.agent_approvals(agent_token_id);
create index if not exists memory_events_memory_id_idx on public.memory_events(memory_id);
create index if not exists memory_items_source_note_id_idx on public.memory_items(source_note_id);
create index if not exists memory_items_supersedes_id_idx on public.memory_items(supersedes_id);
create index if not exists memory_links_source_memory_id_idx on public.memory_links(source_memory_id);
create index if not exists memory_links_target_memory_id_idx on public.memory_links(target_memory_id);

create or replace function public.search_memory_semantic(
  p_user_id uuid,
  p_query_embedding extensions.vector(1024),
  p_embedding_model text,
  p_memory_type text default null,
  p_limit integer default 20,
  p_min_similarity real default 0.20
)
returns table(
  id uuid,
  memory_type text,
  title text,
  content text,
  summary text,
  confidence numeric,
  status text,
  source_type text,
  source_note_id uuid,
  source_ref text,
  tags text[],
  metadata jsonb,
  updated_at timestamptz,
  similarity real
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    m.id, m.memory_type, m.title, m.content, m.summary, m.confidence,
    m.status, m.source_type, m.source_note_id, m.source_ref, m.tags,
    m.metadata, m.updated_at,
    max((1 - (c.embedding OPERATOR(extensions.<=>) p_query_embedding))::real) as similarity
  from public.memory_chunks c
  join public.memory_items m
    on m.id = c.memory_id and m.user_id = c.user_id
  where c.user_id = p_user_id
    and m.user_id = p_user_id
    and m.status = 'active'
    and c.embedding is not null
    and c.embedding_model = p_embedding_model
    and (p_memory_type is null or m.memory_type = p_memory_type)
  group by m.id
  having max((1 - (c.embedding OPERATOR(extensions.<=>) p_query_embedding))::real) >= p_min_similarity
  order by similarity desc, m.updated_at desc
  limit least(greatest(p_limit, 1), 100);
$$;

revoke all on function public.search_memory_semantic(uuid, extensions.vector, text, text, integer, real) from public;
grant execute on function public.search_memory_semantic(uuid, extensions.vector, text, text, integer, real) to authenticated, service_role;
