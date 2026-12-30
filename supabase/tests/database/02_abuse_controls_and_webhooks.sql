begin;
select plan(15);

-- Seed two auth users inside rolled-back test transaction
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('11111111-1111-1111-1111-111111111111', 'authenticated', 'authenticated', 'usera@example.test', '{}'::jsonb, '{}'::jsonb, now(), now()),
  ('22222222-2222-2222-2222-222222222222', 'authenticated', 'authenticated', 'userb@example.test', '{}'::jsonb, '{}'::jsonb, now(), now())
on conflict (id) do nothing;

insert into public.profiles (id, email, full_name)
values
  ('11111111-1111-1111-1111-111111111111', 'usera@example.test', 'User A'),
  ('22222222-2222-2222-2222-222222222222', 'userb@example.test', 'User B')
on conflict (id) do nothing;

insert into public.tracked_files (id, user_id, source_type, access_mode, title)
values ('cccccccc-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'upload_txt', 'uploaded', 'Abuse Test File');

insert into public.drive_watch_channels (id, user_id, google_channel_id, webhook_token_hash, expires_at)
values ('cccccccc-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'cccccccc-0000-0000-0000-000000000003', repeat('e', 64), now() + interval '1 day');

-- 1. Anon isolation on private schema tables and webhook channels (5 tests)
set local role anon;
select throws_ok($$select 1 from private.google_tokens$$, '42501', null, 'anon cannot read private.google_tokens');
select throws_ok($$select 1 from private.oauth_states$$, '42501', null, 'anon cannot read private.oauth_states');
select throws_ok($$select 1 from private.ai_usage_daily$$, '42501', null, 'anon cannot read private.ai_usage_daily');
select throws_ok($$insert into public.drive_watch_channels (user_id, google_channel_id, webhook_token_hash, expires_at) values ('22222222-2222-2222-2222-222222222222', gen_random_uuid(), repeat('f', 64), now())$$, '42501', null, 'anon cannot insert drive_watch_channels');
select throws_ok($$delete from public.drive_watch_channels where id = 'cccccccc-0000-0000-0000-000000000002'$$, '42501', null, 'anon cannot delete drive_watch_channels');

-- 2. Authenticated write isolation on private.ai_usage_daily (3 tests)
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select throws_ok($$insert into private.ai_usage_daily (user_id, call_count) values ('11111111-1111-1111-1111-111111111111', 0)$$, '42501', null, 'authenticated cannot insert private.ai_usage_daily');
select throws_ok($$update private.ai_usage_daily set call_count = 0 where user_id = '22222222-2222-2222-2222-222222222222'$$, '42501', null, 'authenticated cannot update private.ai_usage_daily');
select throws_ok($$delete from private.ai_usage_daily where user_id = '22222222-2222-2222-2222-222222222222'$$, '42501', null, 'authenticated cannot delete private.ai_usage_daily');

-- 3. Service-role checks on backoff columns, abuse-control constraints, quota RPC, and webhook channels (7 tests)
reset role;
set local role service_role;
select results_eq(
  $$select consecutive_failures from public.tracked_files where id = 'cccccccc-0000-0000-0000-000000000001'$$,
  $$values (0)$$,
  'tracked_files.consecutive_failures defaults to 0'
);
select throws_ok(
  $$update public.tracked_files set consecutive_failures = -1 where id = 'cccccccc-0000-0000-0000-000000000001'$$,
  '23514',
  null,
  'tracked_files.consecutive_failures rejects negative values'
);
select lives_ok(
  $$update public.tracked_files set next_check_after = now() + interval '5 minutes' where id = 'cccccccc-0000-0000-0000-000000000001'$$,
  'service_role can set tracked_files.next_check_after'
);
select throws_ok(
  $$insert into private.ai_usage_daily (user_id, call_count) values ('11111111-1111-1111-1111-111111111111', -1)$$,
  '23514',
  null,
  'private.ai_usage_daily.call_count rejects negative values'
);
select results_eq(
  $$select (public.consume_ai_summary_quota('11111111-1111-1111-1111-111111111111'::uuid, 0) ->> 'allowed')::boolean$$,
  $$values (false)$$,
  'consume_ai_summary_quota returns allowed=false when limit is 0'
);
select throws_ok(
  $$select public.consume_ai_summary_quota(null::uuid, 5)$$,
  '22023',
  null,
  'consume_ai_summary_quota rejects null user_id'
);
select results_eq(
  $$select count(*)::int from public.drive_watch_channels where id = 'cccccccc-0000-0000-0000-000000000002'$$,
  $$values (1)$$,
  'service_role can read seeded drive_watch_channels row'
);

select * from finish();
rollback;
