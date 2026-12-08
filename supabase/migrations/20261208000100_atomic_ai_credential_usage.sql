-- Serialize per-grant quota checks and create a usage reservation before calling a provider.
-- The function is SECURITY INVOKER and is executable only by service_role.
create or replace function public.reserve_ai_credential_usage(
  p_grant_id uuid,
  p_requester_user_id uuid,
  p_capability text,
  p_model text,
  p_reserved_tokens bigint
)
returns table(status text, usage_id bigint)
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_grant public.ai_credential_grants%rowtype;
  v_requests bigint;
  v_tokens bigint;
  v_usage_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_grant_id::text, 0));

  select * into v_grant
  from public.ai_credential_grants
  where id = p_grant_id
    and grantee_user_id = p_requester_user_id
    and is_active = true
    and (expires_at is null or expires_at > now());

  if not found
     or not (p_capability = any(v_grant.allowed_capabilities))
     or not (p_model = any(v_grant.allowed_models)) then
    return query select 'not_allowed'::text, null::bigint;
    return;
  end if;

  select count(*),
         coalesce(sum(coalesce(request_tokens,0) + coalesce(response_tokens,0)),0)
    into v_requests, v_tokens
  from public.ai_credential_usage
  where grant_id = p_grant_id
    and created_at >= now() - interval '24 hours';

  if v_grant.max_requests_per_day is not null
     and v_requests >= v_grant.max_requests_per_day then
    return query select 'request_limit'::text, null::bigint;
    return;
  end if;

  if v_grant.max_tokens_per_day is not null
     and v_tokens + greatest(p_reserved_tokens,0) > v_grant.max_tokens_per_day then
    return query select 'token_limit'::text, null::bigint;
    return;
  end if;

  insert into public.ai_credential_usage(
    grant_id, credential_id, owner_user_id, requester_user_id,
    capability, model, request_tokens, response_tokens, outcome
  ) values (
    v_grant.id, v_grant.credential_id, v_grant.owner_user_id, p_requester_user_id,
    p_capability, p_model, greatest(p_reserved_tokens,0), 0, 'pending'
  ) returning id into v_usage_id;

  return query select 'reserved'::text, v_usage_id;
end;
$$;

revoke all on function public.reserve_ai_credential_usage(uuid,uuid,text,text,bigint) from public, anon, authenticated;
grant execute on function public.reserve_ai_credential_usage(uuid,uuid,text,text,bigint) to service_role;
