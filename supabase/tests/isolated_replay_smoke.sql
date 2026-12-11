-- Disposable local Supabase smoke tests only.
-- Every inserted fixture is rolled back. Never run this against production.
\set ON_ERROR_STOP on
begin;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at
) values
(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'replay-owner-a@example.test',
  crypt('Replay-only-Password-123!', gen_salt('bf')),
  now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
  now(), now()
),
(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'replay-owner-b@example.test',
  crypt('Replay-only-Password-123!', gen_salt('bf')),
  now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
  now(), now()
)
on conflict (id) do nothing;

-- Owner A: exercise note/folder RLS, memory write, trigger event, chunks,
-- full-text search, vector search, and private Storage object creation.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}', true);

insert into public.folders(id,user_id,name)
values ('aaaaaaaa-0000-4000-8000-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Replay folder');

insert into public.notes(id,user_id,folder_id,title,content)
values ('aaaaaaaa-0000-4000-8000-000000000002','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'aaaaaaaa-0000-4000-8000-000000000001','Replay note','isolated replay needle');

insert into public.memory_items(
 id,user_id,memory_type,title,content,status,source_type,created_by
) values (
 'aaaaaaaa-0000-4000-8000-000000000003','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
 'knowledge','Replay memory','isolated replay memory needle','active','manual','user'
);

insert into public.memory_chunks(
 id,user_id,memory_id,chunk_index,content,token_estimate,embedding,embedding_model
) values (
 'aaaaaaaa-0000-4000-8000-000000000004','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
 'aaaaaaaa-0000-4000-8000-000000000003',0,'isolated replay memory needle',5,
 ('[' || array_to_string(array_fill('0'::text, array[1024]), ',') || ']')::extensions.vector,
 'ci-replay-vector'
);

do $$
begin
  if not exists (
    select 1 from public.memory_events
    where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      and memory_id='aaaaaaaa-0000-4000-8000-000000000003'
      and event_type='created'
  ) then
    raise exception 'Memory insertion did not create the expected event';
  end if;

  if not exists (
    select 1 from public.search_memory_items(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,'needle',null,10
    ) where id='aaaaaaaa-0000-4000-8000-000000000003'
  ) then
    raise exception 'Full-text memory search did not return the fixture';
  end if;

  if not exists (
    select 1 from public.search_memory_semantic(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
      (select embedding from public.memory_chunks where id='aaaaaaaa-0000-4000-8000-000000000004'),
      'ci-replay-vector',null,10,0.0
    ) where id='aaaaaaaa-0000-4000-8000-000000000003'
  ) then
    raise exception 'Vector memory search did not return the fixture';
  end if;
end;
$$;

insert into storage.objects(bucket_id,name)
values
 ('vault-attachments','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/replay-private.txt'),
 ('jarvis-documents','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/replay-private.txt');

-- Owner B must not see Owner A's note, folder, memory, event, or Storage object.
select set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","role":"authenticated"}', true);

do $$
begin
  if exists (select 1 from public.notes where id='aaaaaaaa-0000-4000-8000-000000000002') then
    raise exception 'Cross-user note visibility: RLS failure';
  end if;
  if exists (select 1 from public.folders where id='aaaaaaaa-0000-4000-8000-000000000001') then
    raise exception 'Cross-user folder visibility: RLS failure';
  end if;
  if exists (select 1 from public.memory_items where id='aaaaaaaa-0000-4000-8000-000000000003') then
    raise exception 'Cross-user memory visibility: RLS failure';
  end if;
  if exists (select 1 from public.memory_events where memory_id='aaaaaaaa-0000-4000-8000-000000000003') then
    raise exception 'Cross-user memory-event visibility: RLS failure';
  end if;
  if exists (select 1 from storage.objects where bucket_id in ('vault-attachments','jarvis-documents')
             and name='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/replay-private.txt') then
    raise exception 'Cross-user Storage visibility: RLS failure';
  end if;

  begin
    insert into public.notes(user_id,title,content)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Cross-owner write','must fail');
    raise exception 'Cross-user note insert unexpectedly succeeded';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform count(*) from public.ai_provider_credentials;
    raise exception 'Authenticated role unexpectedly has provider-credential table access';
  exception when insufficient_privilege then
    null;
  end;
end;
$;

-- Provider credential tables are intentionally server-only. Exercise their
-- relationships using service_role, never with a real provider secret.
reset role;
set local role service_role;

insert into public.ai_provider_credentials(
 id,user_id,provider,label,encrypted_secret,encryption_iv,encryption_tag
) values (
 'cccccccc-0000-4000-8000-000000000001',
 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','gemini','Replay fixture',
 'not-a-real-encrypted-secret','not-a-real-iv','not-a-real-tag'
);

insert into public.ai_model_routes(
 id,user_id,capability,primary_credential_id,primary_model,fallback_chain
) values (
 'cccccccc-0000-4000-8000-000000000002',
 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','reasoning',
 'cccccccc-0000-4000-8000-000000000001','ci-replay-model','[]'::jsonb
);

insert into public.ai_credential_share_requests(
 id,credential_id,owner_user_id,requester_user_id,requested_capabilities,requested_models
) values (
 'cccccccc-0000-4000-8000-000000000003',
 'cccccccc-0000-4000-8000-000000000001',
 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
 array['reasoning'],array['ci-replay-model']
);

insert into public.ai_credential_grants(
 id,credential_id,source_request_id,owner_user_id,grantee_user_id,
 allowed_capabilities,allowed_models,max_requests_per_day,max_tokens_per_day
) values (
 'cccccccc-0000-4000-8000-000000000004',
 'cccccccc-0000-4000-8000-000000000001',
 'cccccccc-0000-4000-8000-000000000003',
 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
 array['reasoning'],array['ci-replay-model'],10,1000
);

-- R2 is a known historical defect, not a replay failure. Assert that the
-- reservation currently fails specifically on the outcome CHECK constraint.
do $$
declare
  v_message text;
begin
  begin
    perform * from public.reserve_ai_credential_usage(
      'cccccccc-0000-4000-8000-000000000004',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'reasoning','ci-replay-model',10
    );
    raise exception 'Expected known R2 quota-reservation CHECK violation did not occur';
  exception when check_violation then
    get stacked diagnostics v_message = message_text;
    if v_message not ilike '%ai_credential_usage_outcome_check%' then
      raise exception 'R2 failed for an unexpected CHECK constraint: %', v_message;
    end if;
    raise notice 'KNOWN R2 DEFECT CONFIRMED: %', v_message;
  end;
end;
$$;

rollback;
