-- Server-backed read-only share links with hashed opaque tokens, expiry, and revocation.
create table if not exists public.share_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid not null references public.tracked_files(id) on delete cascade,
  token_hash text not null unique check (char_length(token_hash) = 64),
  title text not null check (char_length(trim(title)) > 0),
  version_number integer not null check (version_number >= 1),
  summary text,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_share_links_user_file
  on public.share_links (user_id, file_id, created_at desc);

alter table public.share_links enable row level security;
revoke all on public.share_links from public, anon, authenticated;
grant select on public.share_links to authenticated;
grant update (revoked_at) on public.share_links to authenticated;
grant all on public.share_links to service_role;

drop policy if exists "share_links_select_own" on public.share_links;
create policy "share_links_select_own"
  on public.share_links for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "share_links_revoke_own" on public.share_links;
create policy "share_links_revoke_own"
  on public.share_links for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
