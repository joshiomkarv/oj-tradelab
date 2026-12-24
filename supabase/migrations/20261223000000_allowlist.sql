-- OJ TradeLab: restrict trading_state to explicitly authorized accounts.
--
-- Non-destructive: creates an allow-list table, a helper function and one
-- RESTRICTIVE policy. Existing data, existing policies and RLS stay as they are.
-- A restrictive policy is AND-ed with the existing "own row" policies, so access
-- now requires BOTH: auth.uid() = user_id AND the user is on the allow-list.
--
-- Run in Supabase > SQL Editor. Then add your account (see the bottom of this file).
-- Do NOT commit your email address; run the insert in the SQL Editor only.

create table if not exists public.allowed_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  note text,
  created_at timestamptz not null default now()
);
-- RLS on with no policies: browser clients can neither read nor change the list.
alter table public.allowed_users enable row level security;
revoke all on table public.allowed_users from anon, authenticated;

-- True when the calling user is on the allow-list. SECURITY DEFINER so policies
-- can consult the list without granting clients access to it. Reveals only the
-- caller's own status.
create or replace function public.is_allowed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.allowed_users where user_id = (select auth.uid()));
$$;
revoke all on function public.is_allowed() from public, anon;
grant execute on function public.is_allowed() to authenticated;

drop policy if exists "allow-listed accounts only" on public.trading_state;
create policy "allow-listed accounts only"
  on public.trading_state
  as restrictive
  for all
  to anon, authenticated
  using ((select public.is_allowed()))
  with check ((select public.is_allowed()));

-- ---------------------------------------------------------------------------
-- Then authorize your account (replace the email; sign in once with Google first
-- so the user exists in Authentication > Users):
--
--   insert into public.allowed_users (user_id, note)
--   select id, 'owner' from auth.users where email = 'YOUR-EMAIL@gmail.com'
--   on conflict (user_id) do nothing;
--
-- Check:   select u.email, a.created_at from public.allowed_users a join auth.users u on u.id = a.user_id;
-- Remove:  delete from public.allowed_users where user_id = '<uuid>';   -- revokes access, keeps data
-- ---------------------------------------------------------------------------
