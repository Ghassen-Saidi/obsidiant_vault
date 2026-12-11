create index if not exists folders_parent_id_idx on public.folders(parent_id);
create index if not exists notes_folder_id_idx on public.notes(folder_id);
