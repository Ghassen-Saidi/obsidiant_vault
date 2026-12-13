alter table public.memory_items
  add column if not exists classification_status text not null default 'pending',
  add column if not exists classification_provider text,
  add column if not exists classification_model text,
  add column if not exists classification_confidence numeric(4,3),
  add column if not exists classification_labels text[] not null default '{}',
  add column if not exists classification_version text,
  add column if not exists classification_checked_at timestamptz;

alter table public.memory_items
  drop constraint if exists memory_items_classification_status_check;
alter table public.memory_items
  add constraint memory_items_classification_status_check
  check (classification_status in ('pending','complete','unavailable','failed'));

create index if not exists memory_items_classification_status_idx
  on public.memory_items(user_id, classification_status, created_at desc);
