-- DocWatch initial database schema (idempotent, least-privilege RLS)

create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

-- Generic updated_at trigger helper
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;

-- 1. User profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  avatar_url text,
  timezone text not null default 'Asia/Kolkata' check (char_length(trim(timezone)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name, avatar_url, timezone) on public.profiles to authenticated;
grant all on public.profiles to service_role;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- Auto-create profile row when a user signs up
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture')
  )
  on conflict (id) do update
  set
    email = excluded.email,
    full_name = coalesce(public.profiles.full_name, excluded.full_name),
    avatar_url = coalesce(public.profiles.avatar_url, excluded.avatar_url),
    updated_at = now();
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.handle_user_email_updated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
  set email = new.email, updated_at = now()
  where id = new.id;
  return new;
end;
$$;

revoke all on function public.handle_user_email_updated() from public, anon, authenticated;

drop trigger if exists on_auth_user_email_updated on auth.users;
create trigger on_auth_user_email_updated
  after update of email on auth.users
  for each row
  when (old.email is distinct from new.email)
  execute function public.handle_user_email_updated();

-- Backfill profiles for any account created before this migration
insert into public.profiles (id, email, full_name, avatar_url)
select
  u.id,
  u.email,
  coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
  coalesce(u.raw_user_meta_data ->> 'avatar_url', u.raw_user_meta_data ->> 'picture')
from auth.users u
on conflict (id) do nothing;

-- 2. Safe UI-visible Google connection status (NO tokens)
create table if not exists public.google_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  google_sub text,
  google_email text,
  scopes text[] not null default '{}',
  status text not null default 'disconnected'
    check (status in ('connected', 'needs_reauth', 'disconnected')),
  has_drive_readonly boolean not null default false,
  last_error text,
  connected_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.google_connections enable row level security;
revoke all on public.google_connections from public, anon, authenticated;
grant select on public.google_connections to authenticated;
grant all on public.google_connections to service_role;

drop policy if exists "google_connections_select_own" on public.google_connections;
create policy "google_connections_select_own"
  on public.google_connections for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop trigger if exists trg_google_connections_updated_at on public.google_connections;
create trigger trg_google_connections_updated_at
  before update on public.google_connections
  for each row execute function public.set_updated_at();

-- 3. Tracked files and links
create table if not exists public.tracked_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_type text not null check (
    source_type in (
      'google_doc',
      'google_sheet',
      'google_drive_other',
      'upload_docx',
      'upload_xlsx',
      'upload_csv',
      'upload_pdf',
      'upload_txt'
    )
  ),
  access_mode text not null check (access_mode in ('oauth_drive', 'public_link', 'uploaded')),
  google_file_id text,
  source_url text,
  title text not null check (char_length(trim(title)) > 0),
  mime_type text,
  status text not null default 'active'
    check (status in ('active', 'paused', 'access_lost', 'error')),
  can_read_revisions boolean,
  history_started_at timestamptz not null default now(),
  latest_version_number integer not null default 0 check (latest_version_number >= 0),
  latest_raw_storage_path text,
  latest_raw_size_bytes bigint not null default 0 check (latest_raw_size_bytes >= 0),
  total_compressed_bytes bigint not null default 0 check (total_compressed_bytes >= 0),
  last_revision_id text,
  last_content_hash text,
  last_remote_modified_at timestamptz,
  last_checked_at timestamptz,
  last_synced_at timestamptz,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists uq_tracked_files_user_google_id
  on public.tracked_files (user_id, google_file_id)
  where google_file_id is not null;

create index if not exists idx_tracked_files_user_updated
  on public.tracked_files (user_id, updated_at desc);

create index if not exists idx_tracked_files_poll
  on public.tracked_files (access_mode, status);

do $$
declare
  trgm_schema text;
begin
  select n.nspname into trgm_schema
  from pg_extension e
  join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pg_trgm';

  if trgm_schema is not null then
    execute format(
      'create index if not exists idx_tracked_files_title_trgm on public.tracked_files using gin (title %I.gin_trgm_ops)',
      trgm_schema
    );
  end if;
end $$;

alter table public.tracked_files enable row level security;
revoke all on public.tracked_files from public, anon, authenticated;
grant select on public.tracked_files to authenticated;
grant update (title) on public.tracked_files to authenticated;
grant all on public.tracked_files to service_role;

drop policy if exists "tracked_files_select_own" on public.tracked_files;
create policy "tracked_files_select_own"
  on public.tracked_files for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "tracked_files_update_own" on public.tracked_files;
create policy "tracked_files_update_own"
  on public.tracked_files for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop trigger if exists trg_tracked_files_updated_at on public.tracked_files;
create trigger trg_tracked_files_updated_at
  before update on public.tracked_files
  for each row execute function public.set_updated_at();

-- 4. Open file tabs synced across devices
create table if not exists public.user_tabs (
  user_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid not null references public.tracked_files(id) on delete cascade,
  position integer not null default 0 check (position >= 0),
  is_active boolean not null default false,
  opened_at timestamptz not null default now(),
  primary key (user_id, file_id)
);

alter table public.user_tabs enable row level security;
revoke all on public.user_tabs from public, anon, authenticated;
grant select, insert, update, delete on public.user_tabs to authenticated;
grant all on public.user_tabs to service_role;

drop policy if exists "user_tabs_select_own" on public.user_tabs;
create policy "user_tabs_select_own"
  on public.user_tabs for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "user_tabs_insert_own" on public.user_tabs;
create policy "user_tabs_insert_own"
  on public.user_tabs for insert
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

drop policy if exists "user_tabs_update_own" on public.user_tabs;
create policy "user_tabs_update_own"
  on public.user_tabs for update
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

drop policy if exists "user_tabs_delete_own" on public.user_tabs;
create policy "user_tabs_delete_own"
  on public.user_tabs for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- 5. Permanent compressed file versions
create table if not exists public.file_versions (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references public.tracked_files(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  version_number integer not null check (version_number > 0),
  origin text not null check (
    origin in (
      'initial_import',
      'google_revision_import',
      'webhook',
      'live_poll',
      'user_upload'
    )
  ),
  google_revision_id text,
  snapshot_storage_path text,
  snapshot_compressed_bytes bigint not null default 0 check (snapshot_compressed_bytes >= 0),
  snapshot_uncompressed_bytes bigint not null default 0 check (snapshot_uncompressed_bytes >= 0),
  raw_upload_storage_path text,
  raw_upload_size_bytes bigint not null default 0 check (raw_upload_size_bytes >= 0),
  content_hash text not null,
  author_name text,
  author_email text,
  source_modified_at timestamptz,
  detected_at timestamptz not null default now(),
  is_imported_history boolean not null default false,
  unique (file_id, version_number)
);

create unique index if not exists uq_file_versions_google_rev
  on public.file_versions (file_id, google_revision_id)
  where google_revision_id is not null;

create index if not exists idx_file_versions_file_num
  on public.file_versions (file_id, version_number desc);

create index if not exists idx_file_versions_user_detected
  on public.file_versions (user_id, detected_at desc);

alter table public.file_versions enable row level security;
revoke all on public.file_versions from public, anon, authenticated;
grant select on public.file_versions to authenticated;
grant all on public.file_versions to service_role;

drop policy if exists "file_versions_select_own" on public.file_versions;
create policy "file_versions_select_own"
  on public.file_versions for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 6. AI summary batches (groups edits within 2 minutes into one Gemini call)
create table if not exists public.ai_summary_batches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid not null references public.tracked_files(id) on delete cascade,
  window_started_at timestamptz not null default now(),
  process_after timestamptz not null,
  status text not null default 'collecting'
    check (status in ('collecting', 'processing', 'completed', 'skipped', 'failed')),
  summary text,
  model text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ai_batches_due
  on public.ai_summary_batches (file_id, status, process_after);

alter table public.ai_summary_batches enable row level security;
revoke all on public.ai_summary_batches from public, anon, authenticated;
grant select on public.ai_summary_batches to authenticated;
grant all on public.ai_summary_batches to service_role;

drop policy if exists "ai_summary_batches_select_own" on public.ai_summary_batches;
create policy "ai_summary_batches_select_own"
  on public.ai_summary_batches for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop trigger if exists trg_ai_batches_updated_at on public.ai_summary_batches;
create trigger trg_ai_batches_updated_at
  before update on public.ai_summary_batches
  for each row execute function public.set_updated_at();

-- 7. Permanent change entries (raw diffs shown immediately)
create table if not exists public.file_changes (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references public.tracked_files(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  from_version_id uuid references public.file_versions(id) on delete set null,
  to_version_id uuid not null references public.file_versions(id) on delete cascade,
  change_type text not null check (
    change_type in ('initial', 'added', 'removed', 'edited', 'mixed', 'structure', 'metadata')
  ),
  diff_json jsonb not null default '{}'::jsonb,
  diff_storage_path text,
  diff_stats jsonb not null default '{}'::jsonb,
  author_name text,
  author_email text,
  ai_batch_id uuid references public.ai_summary_batches(id) on delete set null,
  ai_summary text,
  ai_status text not null default 'pending'
    check (ai_status in ('pending', 'batched', 'completed', 'skipped', 'failed')),
  ai_model text,
  ai_error text,
  changed_at timestamptz not null default now(),
  detected_at timestamptz not null default now()
);

create index if not exists idx_file_changes_file_changed
  on public.file_changes (file_id, changed_at desc);

create index if not exists idx_file_changes_user_detected
  on public.file_changes (user_id, detected_at desc);

create index if not exists idx_file_changes_batch
  on public.file_changes (ai_batch_id)
  where ai_batch_id is not null;

alter table public.file_changes enable row level security;
revoke all on public.file_changes from public, anon, authenticated;
grant select on public.file_changes to authenticated;
grant all on public.file_changes to service_role;

drop policy if exists "file_changes_select_own" on public.file_changes;
create policy "file_changes_select_own"
  on public.file_changes for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 8. Google Drive push webhook channels (server-only)
create table if not exists public.drive_watch_channels (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  channel_type text not null default 'account_changes'
    check (channel_type in ('account_changes')),
  google_channel_id uuid not null unique,
  google_resource_id text,
  page_token text,
  webhook_token_hash text not null,
  expires_at timestamptz not null,
  status text not null default 'active'
    check (status in ('active', 'renewed', 'expired', 'stopped', 'failed')),
  last_notification_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_watch_channels_user_status
  on public.drive_watch_channels (user_id, status);

create index if not exists idx_watch_channels_expiring
  on public.drive_watch_channels (status, expires_at);

alter table public.drive_watch_channels enable row level security;
revoke all on public.drive_watch_channels from public, anon, authenticated;
grant all on public.drive_watch_channels to service_role;

-- 9. Deduplicated background job queue (server-only)
create table if not exists public.sync_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid references public.tracked_files(id) on delete cascade,
  job_type text not null check (
    job_type in (
      'sync_file',
      'import_revisions',
      'explain_batch',
      'renew_channel',
      'check_account_changes'
    )
  ),
  dedupe_key text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts > 0),
  run_after timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists uq_sync_jobs_active_dedupe
  on public.sync_jobs (dedupe_key)
  where dedupe_key is not null and status in ('queued', 'running');

create index if not exists idx_sync_jobs_due
  on public.sync_jobs (status, run_after)
  where status = 'queued';

alter table public.sync_jobs enable row level security;
revoke all on public.sync_jobs from public, anon, authenticated;
grant all on public.sync_jobs to service_role;

drop trigger if exists trg_sync_jobs_updated_at on public.sync_jobs;
create trigger trg_sync_jobs_updated_at
  before update on public.sync_jobs
  for each row execute function public.set_updated_at();

-- 10. Private encrypted token & OAuth PKCE state tables (unreachable from browser)
create table if not exists private.google_tokens (
  user_id uuid primary key references auth.users(id) on delete cascade,
  encrypted_refresh_token text not null,
  refresh_token_iv text not null,
  encrypted_access_token text,
  access_token_iv text,
  access_token_expires_at timestamptz,
  encryption_key_version integer not null default 1,
  updated_at timestamptz not null default now()
);

revoke all on private.google_tokens from public, anon, authenticated;
grant all on private.google_tokens to service_role;

create table if not exists private.oauth_states (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  state_hash text not null unique,
  code_verifier_encrypted text not null,
  code_verifier_iv text not null,
  return_to text not null default '/settings',
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_oauth_states_expires
  on private.oauth_states (expires_at);

revoke all on private.oauth_states from public, anon, authenticated;
grant all on private.oauth_states to service_role;

-- 11. Per-user storage meter RPC (powers UI meter + 80% warning)
create or replace function public.get_my_storage_usage()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_storage_bytes bigint := 0;
  v_raw_latest_bytes bigint := 0;
  v_compressed_bytes bigint := 0;
  v_db_bytes bigint := 0;
  v_file_count integer := 0;
  v_version_count integer := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select
    coalesce(count(*), 0)::integer,
    coalesce(sum(latest_raw_size_bytes), 0)::bigint,
    coalesce(sum(total_compressed_bytes), 0)::bigint
  into v_file_count, v_raw_latest_bytes, v_compressed_bytes
  from public.tracked_files
  where user_id = v_uid;

  select coalesce(count(*), 0)::integer
  into v_version_count
  from public.file_versions
  where user_id = v_uid;

  select coalesce(sum(
    case
      when (o.metadata ->> 'size') ~ '^[0-9]+$' then (o.metadata ->> 'size')::bigint
      else 0
    end
  ), 0)::bigint
  into v_storage_bytes
  from storage.objects o
  where o.bucket_id = 'tracked-files'
    and (storage.foldername(o.name))[1] = v_uid::text;

  select
    coalesce((select sum(pg_column_size(tf)) from public.tracked_files tf where tf.user_id = v_uid), 0) +
    coalesce((select sum(pg_column_size(fv)) from public.file_versions fv where fv.user_id = v_uid), 0) +
    coalesce((select sum(pg_column_size(fc)) from public.file_changes fc where fc.user_id = v_uid), 0) +
    coalesce((select sum(pg_column_size(ab)) from public.ai_summary_batches ab where ab.user_id = v_uid), 0)
  into v_db_bytes;

  return jsonb_build_object(
    'storage_bytes', greatest(v_storage_bytes, v_raw_latest_bytes + v_compressed_bytes),
    'storage_objects_bytes', v_storage_bytes,
    'raw_latest_bytes', v_raw_latest_bytes,
    'compressed_snapshots_bytes', v_compressed_bytes,
    'db_bytes_estimate', v_db_bytes,
    'file_count', v_file_count,
    'version_count', v_version_count,
    'storage_limit_bytes', 1073741824::bigint,
    'db_limit_bytes', 524288000::bigint,
    'warning_threshold', 0.8
  );
end;
$$;

revoke all on function public.get_my_storage_usage() from public, anon;
grant execute on function public.get_my_storage_usage() to authenticated, service_role;

-- 12. Private Storage bucket (50 MB max per object) + strict folder policies
insert into storage.buckets (id, name, public, file_size_limit)
values ('tracked-files', 'tracked-files', false, 52428800)
on conflict (id) do update
set public = false, file_size_limit = 52428800;

drop policy if exists "tracked_files_bucket_select" on storage.objects;
create policy "tracked_files_bucket_select"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'tracked-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "tracked_files_bucket_insert" on storage.objects;
create policy "tracked_files_bucket_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'tracked-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "tracked_files_bucket_update" on storage.objects;
create policy "tracked_files_bucket_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'tracked-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'tracked-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "tracked_files_bucket_delete" on storage.objects;
create policy "tracked_files_bucket_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'tracked-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- 13. Realtime publication (idempotent)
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
      'tracked_files',
      'file_changes',
      'ai_summary_batches',
      'google_connections',
      'user_tabs'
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
