-- DocWatch Phase 3 migration: watchlists, alerts, device notification prefs, push subscriptions, and sync queue RPCs (idempotent)

-- 1. Per-file watch rules (keywords, cells, rows, formulas)
create table if not exists public.watch_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid not null references public.tracked_files(id) on delete cascade,
  rule_type text not null check (rule_type in ('keyword', 'cell', 'row', 'formula')),
  pattern text not null check (char_length(trim(pattern)) > 0 and char_length(pattern) <= 200),
  sheet_name text check (sheet_name is null or char_length(trim(sheet_name)) <= 120),
  label text check (label is null or char_length(label) <= 120),
  case_sensitive boolean not null default false,
  enabled boolean not null default true,
  match_count integer not null default 0 check (match_count >= 0),
  last_matched_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_watch_rules_file_enabled
  on public.watch_rules (file_id, enabled);

create index if not exists idx_watch_rules_user_created
  on public.watch_rules (user_id, created_at desc);

alter table public.watch_rules enable row level security;
revoke all on public.watch_rules from public, anon, authenticated;
grant select, delete on public.watch_rules to authenticated;
grant insert (user_id, file_id, rule_type, pattern, sheet_name, label, case_sensitive, enabled)
  on public.watch_rules to authenticated;
grant update (rule_type, pattern, sheet_name, label, case_sensitive, enabled)
  on public.watch_rules to authenticated;
grant all on public.watch_rules to service_role;

drop policy if exists "watch_rules_select_own" on public.watch_rules;
create policy "watch_rules_select_own"
  on public.watch_rules for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "watch_rules_insert_own" on public.watch_rules;
create policy "watch_rules_insert_own"
  on public.watch_rules for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.tracked_files tf
      where tf.id = file_id
        and tf.user_id = (select auth.uid())
    )
  );

drop policy if exists "watch_rules_update_own" on public.watch_rules;
create policy "watch_rules_update_own"
  on public.watch_rules for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.tracked_files tf
      where tf.id = file_id
        and tf.user_id = (select auth.uid())
    )
  );

drop policy if exists "watch_rules_delete_own" on public.watch_rules;
create policy "watch_rules_delete_own"
  on public.watch_rules for delete
  to authenticated
  using ((select auth.uid()) = user_id);

drop trigger if exists trg_watch_rules_updated_at on public.watch_rules;
create trigger trg_watch_rules_updated_at
  before update on public.watch_rules
  for each row execute function public.set_updated_at();

-- 2. Triggered change & watchlist alerts
create table if not exists public.watch_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid not null references public.tracked_files(id) on delete cascade,
  rule_id uuid references public.watch_rules(id) on delete set null,
  change_id uuid not null references public.file_changes(id) on delete cascade,
  rule_type text not null check (rule_type in ('keyword', 'cell', 'row', 'formula', 'file_change')),
  title text not null,
  snippet text not null,
  location text,
  is_read boolean not null default false,
  push_status text not null default 'pending'
    check (push_status in ('pending', 'sent', 'skipped', 'failed')),
  created_at timestamptz not null default now()
);

create index if not exists idx_watch_alerts_user_unread
  on public.watch_alerts (user_id, is_read, created_at desc);

create index if not exists idx_watch_alerts_file_created
  on public.watch_alerts (file_id, created_at desc);

alter table public.watch_alerts enable row level security;
revoke all on public.watch_alerts from public, anon, authenticated;
grant select, delete on public.watch_alerts to authenticated;
grant update (is_read) on public.watch_alerts to authenticated;
grant all on public.watch_alerts to service_role;

drop policy if exists "watch_alerts_select_own" on public.watch_alerts;
create policy "watch_alerts_select_own"
  on public.watch_alerts for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "watch_alerts_update_own" on public.watch_alerts;
create policy "watch_alerts_update_own"
  on public.watch_alerts for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "watch_alerts_delete_own" on public.watch_alerts;
create policy "watch_alerts_delete_own"
  on public.watch_alerts for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- 3. Per-user device notification preferences
create table if not exists public.notification_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  push_enabled boolean not null default false,
  notify_all_changes boolean not null default true,
  notify_watch_matches boolean not null default true,
  include_diff_preview boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.notification_preferences enable row level security;
revoke all on public.notification_preferences from public, anon, authenticated;
grant select on public.notification_preferences to authenticated;
grant insert (user_id, push_enabled, notify_all_changes, notify_watch_matches, include_diff_preview)
  on public.notification_preferences to authenticated;
grant update (push_enabled, notify_all_changes, notify_watch_matches, include_diff_preview)
  on public.notification_preferences to authenticated;
grant all on public.notification_preferences to service_role;

drop policy if exists "notification_prefs_select_own" on public.notification_preferences;
create policy "notification_prefs_select_own"
  on public.notification_preferences for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "notification_prefs_insert_own" on public.notification_preferences;
create policy "notification_prefs_insert_own"
  on public.notification_preferences for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "notification_prefs_update_own" on public.notification_preferences;
create policy "notification_prefs_update_own"
  on public.notification_preferences for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop trigger if exists trg_notification_prefs_updated_at on public.notification_preferences;
create trigger trg_notification_prefs_updated_at
  before update on public.notification_preferences
  for each row execute function public.set_updated_at();

-- 4. Device Web Push subscriptions (browser/OS renders notifications in user's chosen device style)
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth_key text not null,
  user_agent text,
  active boolean not null default true,
  last_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_push_subscriptions_user_active
  on public.push_subscriptions (user_id, active);

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from public, anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
grant insert (user_id, endpoint, p256dh, auth_key, user_agent, active)
  on public.push_subscriptions to authenticated;
grant update (p256dh, auth_key, user_agent, active)
  on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions to service_role;

drop policy if exists "push_subscriptions_select_own" on public.push_subscriptions;
create policy "push_subscriptions_select_own"
  on public.push_subscriptions for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "push_subscriptions_insert_own" on public.push_subscriptions;
create policy "push_subscriptions_insert_own"
  on public.push_subscriptions for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "push_subscriptions_update_own" on public.push_subscriptions;
create policy "push_subscriptions_update_own"
  on public.push_subscriptions for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "push_subscriptions_delete_own" on public.push_subscriptions;
create policy "push_subscriptions_delete_own"
  on public.push_subscriptions for delete
  to authenticated
  using ((select auth.uid()) = user_id);

drop trigger if exists trg_push_subscriptions_updated_at on public.push_subscriptions;
create trigger trg_push_subscriptions_updated_at
  before update on public.push_subscriptions
  for each row execute function public.set_updated_at();

-- 5. Server-only sync queue & watchlist helper RPCs
create or replace function public.enqueue_sync_job(
  p_user_id uuid,
  p_file_id uuid,
  p_job_type text,
  p_dedupe_key text,
  p_payload jsonb default '{}'::jsonb,
  p_run_after timestamptz default now()
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.sync_jobs (
    user_id,
    file_id,
    job_type,
    dedupe_key,
    payload,
    status,
    run_after
  )
  values (
    p_user_id,
    p_file_id,
    p_job_type,
    p_dedupe_key,
    coalesce(p_payload, '{}'::jsonb),
    'queued',
    coalesce(p_run_after, now())
  )
  on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'running')
  do nothing;
$$;

revoke all on function public.enqueue_sync_job(uuid, uuid, text, text, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.enqueue_sync_job(uuid, uuid, text, text, jsonb, timestamptz)
  to service_role;

create or replace function public.claim_sync_jobs(
  p_limit integer default 10,
  p_job_types text[] default null
)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with picked as (
    select j.id
    from public.sync_jobs j
    where j.status = 'queued'
      and j.run_after <= now()
      and (p_job_types is null or j.job_type = any(p_job_types))
    order by j.run_after asc, j.created_at asc
    limit greatest(1, least(coalesce(p_limit, 10), 50))
    for update skip locked
  )
  update public.sync_jobs s
  set
    status = 'running',
    attempts = s.attempts + 1,
    updated_at = now()
  from picked
  where s.id = picked.id
  returning s.*;
end;
$$;

revoke all on function public.claim_sync_jobs(integer, text[])
  from public, anon, authenticated;
grant execute on function public.claim_sync_jobs(integer, text[])
  to service_role;

create or replace function public.requeue_stale_sync_jobs(p_stale_minutes integer default 5)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer := 0;
begin
  update public.sync_jobs
  set
    status = case when attempts >= max_attempts then 'failed' else 'queued' end,
    last_error = coalesce(last_error, 'Recovered after worker timeout'),
    updated_at = now()
  where status = 'running'
    and updated_at < now() - make_interval(mins => greatest(1, coalesce(p_stale_minutes, 5)));

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;

revoke all on function public.requeue_stale_sync_jobs(integer)
  from public, anon, authenticated;
grant execute on function public.requeue_stale_sync_jobs(integer)
  to service_role;

create or replace function public.increment_watch_rule_match(
  p_rule_id uuid,
  p_matched_at timestamptz default now()
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.watch_rules
  set
    match_count = match_count + 1,
    last_matched_at = greatest(coalesce(last_matched_at, p_matched_at), p_matched_at),
    updated_at = now()
  where id = p_rule_id;
$$;

revoke all on function public.increment_watch_rule_match(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.increment_watch_rule_match(uuid, timestamptz)
  to service_role;

-- 6. Realtime publication for live watchlists, alerts & notification preferences
do $$
declare
  tbl text;
  pub_exists boolean;
begin
  select exists (
    select 1 from pg_publication where pubname = 'supabase_realtime'
  ) into pub_exists;

  if pub_exists then
    foreach tbl in array array[
      'watch_rules',
      'watch_alerts',
      'notification_preferences'
    ] loop
      if not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = tbl
      ) then
        execute format('alter publication supabase_realtime add table public.%I', tbl);
      end if;
    end loop;
  end if;
end $$;
