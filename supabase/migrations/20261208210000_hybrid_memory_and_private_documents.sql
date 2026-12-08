-- Hybrid memory approval and private document ingestion.
alter table public.memory_items
  add column if not exists is_sensitive boolean not null default false,
  add column if not exists auto_approval_reason text,
  add column if not exists embedding_policy text not null default 'automatic'
    check (embedding_policy in ('automatic','manual'));

-- A private per-user document bucket. Paths must begin with auth.uid().
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'jarvis-documents', 'jarvis-documents', false, 20971520,
  array[
    'text/plain','text/markdown','text/csv','application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists jarvis_documents_owner_read on storage.objects;
create policy jarvis_documents_owner_read on storage.objects
  for select to authenticated
  using (bucket_id = 'jarvis-documents' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists jarvis_documents_owner_insert on storage.objects;
create policy jarvis_documents_owner_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'jarvis-documents' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists jarvis_documents_owner_delete on storage.objects;
create policy jarvis_documents_owner_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'jarvis-documents' and (storage.foldername(name))[1] = (select auth.uid())::text);
