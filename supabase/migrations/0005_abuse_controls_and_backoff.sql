-- Task A5: Cost & abuse controls (daily per-user AI summary quota + exponential backoff columns).
-- Idempotent migration; all privileged tables/RPCs restricted strictly to service_role.

alter table public.tracked_files
  add column if not exists consecutive_failures integer not null default 0
    check (consecutive_failures >= 0),
  add column if not exists next_check_after timestamptz;

create index if not exists idx_tracked_files_poll_due
  on public.tracked_files (status, next_check_after, last_checked_at)
  where status = 'active' and access_mode in ('oauth_drive', 'public_link');

create table if not exists private.ai_usage_daily (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_date date not null default ((now() at time zone 'utc')::date),
  call_count integer not null default 0 check (call_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, usage_date)
);

revoke all on table private.ai_usage_daily from public, anon, authenticated;
grant all on table private.ai_usage_daily to service_role;

create or replace function public.consume_ai_summary_quota(
  p_user_id uuid,
  p_daily_limit integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_date date := (now() at time zone 'utc')::date;
  v_limit integer := greatest(0, coalesce(p_daily_limit, 50));
  v_used integer;
begin
  if p_user_id is null then
    raise exception 'p_user_id is required' using errcode = '22023';
  end if;

  if v_limit = 0 then
    select call_count into v_used
    from private.ai_usage_daily
    where user_id = p_user_id and usage_date = v_date;

    return jsonb_build_object(
      'allowed', false,
      'used', coalesce(v_used, 0),
      'limit', 0,
      'remaining', 0,
      'usage_date', v_date::text
    );
  end if;

  insert into private.ai_usage_daily (user_id, usage_date, call_count, updated_at)
  values (p_user_id, v_date, 1, now())
  on conflict (user_id, usage_date) do update
  set
    call_count = private.ai_usage_daily.call_count + 1,
    updated_at = now()
  where private.ai_usage_daily.call_count < v_limit
  returning call_count into v_used;

  if v_used is not null then
    return jsonb_build_object(
      'allowed', true,
      'used', v_used,
      'limit', v_limit,
      'remaining', greatest(0, v_limit - v_used),
      'usage_date', v_date::text
    );
  end if;

  select call_count into v_used
  from private.ai_usage_daily
  where user_id = p_user_id and usage_date = v_date;

  v_used := coalesce(v_used, v_limit);

  return jsonb_build_object(
    'allowed', false,
    'used', v_used,
    'limit', v_limit,
    'remaining', 0,
    'usage_date', v_date::text
  );
end;
$$;

revoke all on function public.consume_ai_summary_quota(uuid, integer) from public, anon, authenticated;
grant execute on function public.consume_ai_summary_quota(uuid, integer) to service_role;
