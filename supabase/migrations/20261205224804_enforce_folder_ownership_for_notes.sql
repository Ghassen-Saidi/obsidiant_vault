drop policy if exists "Users manage their own notes" on public.notes;
create policy "Users manage their own notes" on public.notes
for all to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and (
    folder_id is null
    or exists (
      select 1 from public.folders f
      where f.id = folder_id and f.user_id = (select auth.uid())
    )
  )
);
