-- Server-only RPC helpers for private.oauth_states and private.google_tokens
-- Keeps the private schema unexposed from PostgREST while allowing Edge Functions safe access.

create or replace function public.store_oauth_state(
  p_user_id uuid,
  p_state_hash text,
  p_code_verifier_encrypted text,
  p_code_verifier_iv text,
  p_return_to text,
  p_expires_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.oauth_states
  where expires_at < now() or used_at is not null;

  insert into private.oauth_states (
    user_id,
    state_hash,
    code_verifier_encrypted,
    code_verifier_iv,
    return_to,
    expires_at
  )
  values (
    p_user_id,
    p_state_hash,
    p_code_verifier_encrypted,
    p_code_verifier_iv,
    p_return_to,
    p_expires_at
  );
end;
$$;

revoke all on function public.store_oauth_state(uuid, text, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.store_oauth_state(uuid, text, text, text, text, timestamptz)
  to service_role;

create or replace function public.consume_oauth_state(p_state_hash text)
returns table (
  user_id uuid,
  code_verifier_encrypted text,
  code_verifier_iv text,
  return_to text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  update private.oauth_states s
  set used_at = now()
  where s.state_hash = p_state_hash
    and s.used_at is null
    and s.expires_at > now()
  returning
    s.user_id,
    s.code_verifier_encrypted,
    s.code_verifier_iv,
    s.return_to;
end;
$$;

revoke all on function public.consume_oauth_state(text)
  from public, anon, authenticated;
grant execute on function public.consume_oauth_state(text)
  to service_role;

create or replace function public.upsert_google_tokens(
  p_user_id uuid,
  p_encrypted_refresh_token text,
  p_refresh_token_iv text,
  p_encrypted_access_token text,
  p_access_token_iv text,
  p_access_token_expires_at timestamptz,
  p_encryption_key_version integer default 1
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_has_existing boolean;
begin
  select exists (
    select 1 from private.google_tokens where user_id = p_user_id
  ) into v_has_existing;

  if not v_has_existing and (
    p_encrypted_refresh_token is null or p_refresh_token_iv is null
  ) then
    raise exception 'Refresh token is required for initial Google connection'
      using errcode = '22023';
  end if;

  if v_has_existing then
    update private.google_tokens
    set
      encrypted_refresh_token = coalesce(p_encrypted_refresh_token, encrypted_refresh_token),
      refresh_token_iv = coalesce(p_refresh_token_iv, refresh_token_iv),
      encrypted_access_token = p_encrypted_access_token,
      access_token_iv = p_access_token_iv,
      access_token_expires_at = p_access_token_expires_at,
      encryption_key_version = p_encryption_key_version,
      updated_at = now()
    where user_id = p_user_id;
  else
    insert into private.google_tokens (
      user_id,
      encrypted_refresh_token,
      refresh_token_iv,
      encrypted_access_token,
      access_token_iv,
      access_token_expires_at,
      encryption_key_version,
      updated_at
    )
    values (
      p_user_id,
      p_encrypted_refresh_token,
      p_refresh_token_iv,
      p_encrypted_access_token,
      p_access_token_iv,
      p_access_token_expires_at,
      p_encryption_key_version,
      now()
    );
  end if;
end;
$$;

revoke all on function public.upsert_google_tokens(uuid, text, text, text, text, timestamptz, integer)
  from public, anon, authenticated;
grant execute on function public.upsert_google_tokens(uuid, text, text, text, text, timestamptz, integer)
  to service_role;

create or replace function public.get_google_tokens(p_user_id uuid)
returns table (
  user_id uuid,
  encrypted_refresh_token text,
  refresh_token_iv text,
  encrypted_access_token text,
  access_token_iv text,
  access_token_expires_at timestamptz,
  encryption_key_version integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    t.user_id,
    t.encrypted_refresh_token,
    t.refresh_token_iv,
    t.encrypted_access_token,
    t.access_token_iv,
    t.access_token_expires_at,
    t.encryption_key_version
  from private.google_tokens t
  where t.user_id = p_user_id;
$$;

revoke all on function public.get_google_tokens(uuid)
  from public, anon, authenticated;
grant execute on function public.get_google_tokens(uuid)
  to service_role;

create or replace function public.delete_google_tokens(p_user_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.google_tokens where user_id = p_user_id;
$$;

revoke all on function public.delete_google_tokens(uuid)
  from public, anon, authenticated;
grant execute on function public.delete_google_tokens(uuid)
  to service_role;
