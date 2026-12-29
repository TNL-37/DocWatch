begin;
select plan(82);

-- Seed two auth users (User A and User B) inside rolled-back test transaction
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('11111111-1111-1111-1111-111111111111', 'authenticated', 'authenticated', 'usera@example.test', '{}'::jsonb, '{}'::jsonb, now(), now()),
  ('22222222-2222-2222-2222-222222222222', 'authenticated', 'authenticated', 'userb@example.test', '{}'::jsonb, '{}'::jsonb, now(), now())
on conflict (id) do nothing;

-- Ensure profiles exist even if trigger differs
insert into public.profiles (id, email, full_name)
values
  ('11111111-1111-1111-1111-111111111111', 'usera@example.test', 'User A'),
  ('22222222-2222-2222-2222-222222222222', 'userb@example.test', 'User B')
on conflict (id) do nothing;

-- Seed User B rows across every public table
insert into public.google_connections (user_id, google_sub, google_email, status)
values ('22222222-2222-2222-2222-222222222222', 'sub-b', 'b@gmail.test', 'connected')
on conflict (user_id) do nothing;

insert into public.tracked_files (id, user_id, source_type, access_mode, title)
values ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'upload_txt', 'uploaded', 'User B Secret File');

insert into public.user_tabs (user_id, file_id, position, is_active)
values ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001', 0, true);

insert into public.file_versions (id, file_id, user_id, version_number, origin, content_hash)
values ('bbbbbbbb-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 1, 'user_upload', repeat('b', 64));

insert into public.ai_summary_batches (id, user_id, file_id, process_after, status)
values ('bbbbbbbb-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001', now() + interval '2 minutes', 'collecting');

insert into public.file_changes (id, file_id, user_id, to_version_id, change_type)
values ('bbbbbbbb-0000-0000-0000-000000000004', 'bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000002', 'initial');

insert into public.drive_watch_channels (id, user_id, google_channel_id, webhook_token_hash, expires_at)
values ('bbbbbbbb-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000006', repeat('c', 64), now() + interval '1 day');

insert into public.sync_jobs (id, user_id, file_id, job_type)
values ('bbbbbbbb-0000-0000-0000-000000000007', '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001', 'sync_file');

insert into public.watch_rules (id, user_id, file_id, rule_type, pattern)
values ('bbbbbbbb-0000-0000-0000-000000000008', '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001', 'keyword', 'secret');

insert into public.watch_alerts (id, user_id, file_id, rule_id, change_id, rule_type, title, snippet)
values ('bbbbbbbb-0000-0000-0000-000000000009', '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000008', 'bbbbbbbb-0000-0000-0000-000000000004', 'keyword', 'Alert B', 'Snippet B');

insert into public.notification_preferences (user_id, push_enabled)
values ('22222222-2222-2222-2222-222222222222', true)
on conflict (user_id) do nothing;

insert into public.push_subscriptions (id, user_id, endpoint, p256dh, auth_key)
values ('bbbbbbbb-0000-0000-0000-000000000010', '22222222-2222-2222-2222-222222222222', 'https://push.example.test/b', 'p256dh-b', 'auth-b');

-- Seed User B storage object
insert into storage.objects (id, bucket_id, name, owner, metadata)
values ('bbbbbbbb-0000-0000-0000-000000000099', 'tracked-files', '22222222-2222-2222-2222-222222222222/bbbbbbbb-0000-0000-0000-000000000001/uploads/secret.txt', '22222222-2222-2222-2222-222222222222', '{}'::jsonb);

-- 1. Every public table has RLS enabled (1 test)
select is_empty(
  $$
    select tablename
    from pg_tables
    where schemaname = 'public'
      and rowsecurity = false
  $$,
  'all public tables have RLS enabled'
);

-- 2. Private storage bucket config (1 test)
select results_eq(
  $$select public from storage.buckets where id = 'tracked-files'$$,
  $$values (false)$$,
  'tracked-files storage bucket is private'
);

-- 3. Switch to User A and assert isolation on all 13 public tables (SELECT = 0, INSERT/UPDATE/DELETE blocked)
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';

-- SELECT isolation (13 tests)
select is_empty($$select 1 from public.profiles where id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B profiles');
select is_empty($$select 1 from public.google_connections where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B google_connections');
select is_empty($$select 1 from public.tracked_files where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B tracked_files');
select is_empty($$select 1 from public.user_tabs where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B user_tabs');
select is_empty($$select 1 from public.file_versions where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B file_versions');
select is_empty($$select 1 from public.ai_summary_batches where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B ai_summary_batches');
select is_empty($$select 1 from public.file_changes where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B file_changes');
select throws_ok($$select 1 from public.drive_watch_channels where user_id = '22222222-2222-2222-2222-222222222222'$$, '42501', null, 'user A cannot select user B drive_watch_channels');
select throws_ok($$select 1 from public.sync_jobs where user_id = '22222222-2222-2222-2222-222222222222'$$, '42501', null, 'user A cannot select user B sync_jobs');
select is_empty($$select 1 from public.watch_rules where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B watch_rules');
select is_empty($$select 1 from public.watch_alerts where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B watch_alerts');
select is_empty($$select 1 from public.notification_preferences where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B notification_preferences');
select is_empty($$select 1 from public.push_subscriptions where user_id = '22222222-2222-2222-2222-222222222222'$$, 'user A cannot select user B push_subscriptions');

-- INSERT isolation for user B rows (13 tests - must fail with SQLSTATE 42501)
select throws_ok($$insert into public.profiles (id, email) values ('33333333-3333-3333-3333-333333333333', 'x@test')$$, '42501', null, 'user A cannot insert profiles');
select throws_ok($$insert into public.google_connections (user_id) values ('22222222-2222-2222-2222-222222222222')$$, '42501', null, 'user A cannot insert user B google_connections');
select throws_ok($$insert into public.tracked_files (user_id, source_type, access_mode, title) values ('22222222-2222-2222-2222-222222222222', 'upload_txt', 'uploaded', 'bad')$$, '42501', null, 'user A cannot insert user B tracked_files');
select throws_ok($$insert into public.user_tabs (user_id, file_id) values ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001')$$, '42501', null, 'user A cannot insert user B user_tabs');
select throws_ok($$insert into public.file_versions (file_id, user_id, version_number, origin, content_hash) values ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 99, 'user_upload', repeat('a', 64))$$, '42501', null, 'user A cannot insert user B file_versions');
select throws_ok($$insert into public.ai_summary_batches (user_id, file_id, process_after) values ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001', now())$$, '42501', null, 'user A cannot insert user B ai_summary_batches');
select throws_ok($$insert into public.file_changes (file_id, user_id, to_version_id, change_type) values ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000002', 'edited')$$, '42501', null, 'user A cannot insert user B file_changes');
select throws_ok($$insert into public.drive_watch_channels (user_id, google_channel_id, webhook_token_hash, expires_at) values ('22222222-2222-2222-2222-222222222222', gen_random_uuid(), repeat('d', 64), now())$$, '42501', null, 'user A cannot insert user B drive_watch_channels');
select throws_ok($$insert into public.sync_jobs (user_id, job_type) values ('22222222-2222-2222-2222-222222222222', 'sync_file')$$, '42501', null, 'user A cannot insert user B sync_jobs');
select throws_ok($$insert into public.watch_rules (user_id, file_id, rule_type, pattern) values ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001', 'keyword', 'x')$$, '42501', null, 'user A cannot insert user B watch_rules');
select throws_ok($$insert into public.watch_alerts (user_id, file_id, change_id, rule_type, title, snippet) values ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000004', 'keyword', 't', 's')$$, '42501', null, 'user A cannot insert user B watch_alerts');
select throws_ok($$insert into public.notification_preferences (user_id, push_enabled) values ('22222222-2222-2222-2222-222222222222', false)$$, '42501', null, 'user A cannot insert user B notification_preferences');
select throws_ok($$insert into public.push_subscriptions (user_id, endpoint, p256dh, auth_key) values ('22222222-2222-2222-2222-222222222222', 'https://push.example.test/evil', 'p', 'a')$$, '42501', null, 'user A cannot insert user B push_subscriptions');

-- UPDATE isolation for user B rows (tables with update grant return 0 rows; revoked tables throw 42501) (13 tests)
select is_empty($$update public.profiles set full_name = 'hacked' where id = '22222222-2222-2222-2222-222222222222' returning id$$, 'user A cannot update user B profiles');
select throws_ok($$update public.google_connections set status = 'disconnected' where user_id = '22222222-2222-2222-2222-222222222222'$$, '42501', null, 'user A cannot update user B google_connections');
select is_empty($$update public.tracked_files set title = 'hacked' where id = 'bbbbbbbb-0000-0000-0000-000000000001' returning id$$, 'user A cannot update user B tracked_files');
select is_empty($$update public.user_tabs set position = 9 where user_id = '22222222-2222-2222-2222-222222222222' returning file_id$$, 'user A cannot update user B user_tabs');
select throws_ok($$update public.file_versions set content_hash = repeat('0', 64) where id = 'bbbbbbbb-0000-0000-0000-000000000002'$$, '42501', null, 'user A cannot update user B file_versions');
select throws_ok($$update public.ai_summary_batches set status = 'failed' where id = 'bbbbbbbb-0000-0000-0000-000000000003'$$, '42501', null, 'user A cannot update user B ai_summary_batches');
select throws_ok($$update public.file_changes set ai_summary = 'x' where id = 'bbbbbbbb-0000-0000-0000-000000000004'$$, '42501', null, 'user A cannot update user B file_changes');
select throws_ok($$update public.drive_watch_channels set status = 'stopped' where id = 'bbbbbbbb-0000-0000-0000-000000000005'$$, '42501', null, 'user A cannot update user B drive_watch_channels');
select throws_ok($$update public.sync_jobs set status = 'failed' where id = 'bbbbbbbb-0000-0000-0000-000000000007'$$, '42501', null, 'user A cannot update user B sync_jobs');
select is_empty($$update public.watch_rules set pattern = 'hacked' where id = 'bbbbbbbb-0000-0000-0000-000000000008' returning id$$, 'user A cannot update user B watch_rules');
select is_empty($$update public.watch_alerts set is_read = true where id = 'bbbbbbbb-0000-0000-0000-000000000009' returning id$$, 'user A cannot update user B watch_alerts');
select is_empty($$update public.notification_preferences set push_enabled = false where user_id = '22222222-2222-2222-2222-222222222222' returning user_id$$, 'user A cannot update user B notification_preferences');
select is_empty($$update public.push_subscriptions set active = false where id = 'bbbbbbbb-0000-0000-0000-000000000010' returning id$$, 'user A cannot update user B push_subscriptions');

-- DELETE isolation for user B rows (13 tests)
select throws_ok($$delete from public.profiles where id = '22222222-2222-2222-2222-222222222222'$$, '42501', null, 'user A cannot delete user B profiles');
select throws_ok($$delete from public.google_connections where user_id = '22222222-2222-2222-2222-222222222222'$$, '42501', null, 'user A cannot delete user B google_connections');
select throws_ok($$delete from public.tracked_files where id = 'bbbbbbbb-0000-0000-0000-000000000001'$$, '42501', null, 'user A cannot delete user B tracked_files');
select is_empty($$delete from public.user_tabs where user_id = '22222222-2222-2222-2222-222222222222' returning file_id$$, 'user A cannot delete user B user_tabs');
select throws_ok($$delete from public.file_versions where id = 'bbbbbbbb-0000-0000-0000-000000000002'$$, '42501', null, 'user A cannot delete user B file_versions');
select throws_ok($$delete from public.ai_summary_batches where id = 'bbbbbbbb-0000-0000-0000-000000000003'$$, '42501', null, 'user A cannot delete user B ai_summary_batches');
select throws_ok($$delete from public.file_changes where id = 'bbbbbbbb-0000-0000-0000-000000000004'$$, '42501', null, 'user A cannot delete user B file_changes');
select throws_ok($$delete from public.drive_watch_channels where id = 'bbbbbbbb-0000-0000-0000-000000000005'$$, '42501', null, 'user A cannot delete user B drive_watch_channels');
select throws_ok($$delete from public.sync_jobs where id = 'bbbbbbbb-0000-0000-0000-000000000007'$$, '42501', null, 'user A cannot delete user B sync_jobs');
select is_empty($$delete from public.watch_rules where id = 'bbbbbbbb-0000-0000-0000-000000000008' returning id$$, 'user A cannot delete user B watch_rules');
select is_empty($$delete from public.watch_alerts where id = 'bbbbbbbb-0000-0000-0000-000000000009' returning id$$, 'user A cannot delete user B watch_alerts');
select throws_ok($$delete from public.notification_preferences where user_id = '22222222-2222-2222-2222-222222222222'$$, '42501', null, 'user A cannot delete user B notification_preferences');
select is_empty($$delete from public.push_subscriptions where id = 'bbbbbbbb-0000-0000-0000-000000000010' returning id$$, 'user A cannot delete user B push_subscriptions');

-- 4. Storage isolation for User A (4 tests)
select is_empty($$select 1 from storage.objects where bucket_id = 'tracked-files' and name like '22222222-2222-2222-2222-222222222222/%'$$, 'user A cannot select user B storage objects');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('tracked-files', '22222222-2222-2222-2222-222222222222/evil.txt')$$, '42501', null, 'user A cannot insert into user B storage prefix');
select is_empty($$update storage.objects set name = '11111111-1111-1111-1111-111111111111/stolen.txt' where id = 'bbbbbbbb-0000-0000-0000-000000000099' returning id$$, 'user A cannot update user B storage object');
select throws_ok($$delete from storage.objects where id = 'bbbbbbbb-0000-0000-0000-000000000099'$$, null::text, 'Direct deletion from storage tables is not allowed. Use the Storage API instead.', 'user A cannot delete user B storage object');

-- 5. Private schema isolation for User A (2 tests)
select throws_ok($$select 1 from private.google_tokens$$, '42501', null, 'authenticated cannot read private.google_tokens');
select throws_ok($$select 1 from private.oauth_states$$, '42501', null, 'authenticated cannot read private.oauth_states');

-- 6. Anonymous user gets nothing across all 13 public tables + storage (14 tests)
reset role;
set local role anon;
select throws_ok($$select 1 from public.profiles$$, '42501', null, 'anon cannot read profiles');
select throws_ok($$select 1 from public.google_connections$$, '42501', null, 'anon cannot read google_connections');
select throws_ok($$select 1 from public.tracked_files$$, '42501', null, 'anon cannot read tracked_files');
select throws_ok($$select 1 from public.user_tabs$$, '42501', null, 'anon cannot read user_tabs');
select throws_ok($$select 1 from public.file_versions$$, '42501', null, 'anon cannot read file_versions');
select throws_ok($$select 1 from public.ai_summary_batches$$, '42501', null, 'anon cannot read ai_summary_batches');
select throws_ok($$select 1 from public.file_changes$$, '42501', null, 'anon cannot read file_changes');
select throws_ok($$select 1 from public.drive_watch_channels$$, '42501', null, 'anon cannot read drive_watch_channels');
select throws_ok($$select 1 from public.sync_jobs$$, '42501', null, 'anon cannot read sync_jobs');
select throws_ok($$select 1 from public.watch_rules$$, '42501', null, 'anon cannot read watch_rules');
select throws_ok($$select 1 from public.watch_alerts$$, '42501', null, 'anon cannot read watch_alerts');
select throws_ok($$select 1 from public.notification_preferences$$, '42501', null, 'anon cannot read notification_preferences');
select throws_ok($$select 1 from public.push_subscriptions$$, '42501', null, 'anon cannot read push_subscriptions');
select is_empty($$select 1 from storage.objects where bucket_id = 'tracked-files'$$, 'anon cannot list tracked-files storage objects');

-- 7. Server-only storage quota RPC isolation (3 tests)
select throws_ok($$select public.get_user_storage_bytes('22222222-2222-2222-2222-222222222222'::uuid)$$, '42501', null, 'anon cannot execute get_user_storage_bytes');

reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select throws_ok($$select public.get_user_storage_bytes('22222222-2222-2222-2222-222222222222'::uuid)$$, '42501', null, 'authenticated cannot execute get_user_storage_bytes');

reset role;
set local role service_role;
select results_eq(
  $$select (public.get_user_storage_bytes('22222222-2222-2222-2222-222222222222'::uuid) ->> 'storage_limit_bytes')::bigint$$,
  $$values (1073741824::bigint)$$,
  'service_role can execute get_user_storage_bytes'
);

-- 8. Daily AI usage table & atomic quota RPC isolation (5 tests)
reset role;
set local role anon;
select throws_ok($$select public.consume_ai_summary_quota('22222222-2222-2222-2222-222222222222'::uuid, 5)$$, '42501', null, 'anon cannot execute consume_ai_summary_quota');

reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select throws_ok($$select 1 from private.ai_usage_daily$$, '42501', null, 'authenticated cannot read private.ai_usage_daily');
select throws_ok($$select public.consume_ai_summary_quota('22222222-2222-2222-2222-222222222222'::uuid, 5)$$, '42501', null, 'authenticated cannot execute consume_ai_summary_quota');

reset role;
set local role service_role;
select results_eq(
  $$select (public.consume_ai_summary_quota('22222222-2222-2222-2222-222222222222'::uuid, 1) ->> 'allowed')::boolean$$,
  $$values (true)$$,
  'service_role first AI quota call succeeds within limit'
);
select results_eq(
  $$select (public.consume_ai_summary_quota('22222222-2222-2222-2222-222222222222'::uuid, 1) ->> 'allowed')::boolean$$,
  $$values (false)$$,
  'service_role second AI quota call blocked at daily limit'
);

select * from finish();
rollback;
