begin;
select plan(10);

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
values ('dddddddd-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'upload_txt', 'uploaded', 'Shared Test File');

insert into public.share_links (id, user_id, file_id, token_hash, title, version_number, summary, expires_at)
values ('dddddddd-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'dddddddd-0000-0000-0000-000000000001', repeat('a', 64), 'Shared Test File', 1, 'Initial', now() + interval '7 days');

set local role anon;
select throws_ok($$select 1 from public.share_links$$, '42501', null, 'anon cannot read share_links');
select throws_ok($$insert into public.share_links (user_id, file_id, token_hash, title, version_number, expires_at) values ('22222222-2222-2222-2222-222222222222', 'dddddddd-0000-0000-0000-000000000001', repeat('b', 64), 'X', 1, now())$$, '42501', null, 'anon cannot insert share_links');
select throws_ok($$delete from public.share_links where id = 'dddddddd-0000-0000-0000-000000000002'$$, '42501', null, 'anon cannot delete share_links');

reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select results_eq($$select count(*)::int from public.share_links$$, $$values (0)$$, 'user A cannot read user B share_links');
select throws_ok($$insert into public.share_links (user_id, file_id, token_hash, title, version_number, expires_at) values ('11111111-1111-1111-1111-111111111111', 'dddddddd-0000-0000-0000-000000000001', repeat('c', 64), 'X', 1, now())$$, '42501', null, 'authenticated cannot insert share_links directly');
select throws_ok($$delete from public.share_links where id = 'dddddddd-0000-0000-0000-000000000002'$$, '42501', null, 'authenticated cannot delete share_links directly');

reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select results_eq($$select count(*)::int from public.share_links$$, $$values (1)$$, 'user B can read own share_link');
select lives_ok($$update public.share_links set revoked_at = now() where id = 'dddddddd-0000-0000-0000-000000000002'$$, 'user B can revoke own share_link');

reset role;
set local role service_role;
select results_eq($$select revoked_at is not null from public.share_links where id = 'dddddddd-0000-0000-0000-000000000002'$$, $$values (true)$$, 'revoked_at persisted');
select throws_ok($$insert into public.share_links (user_id, file_id, token_hash, title, version_number, expires_at) values ('22222222-2222-2222-2222-222222222222', 'dddddddd-0000-0000-0000-000000000001', 'short', 'X', 1, now())$$, '23514', null, 'token_hash enforces 64-char sha256 hex');

select * from finish();
rollback;
