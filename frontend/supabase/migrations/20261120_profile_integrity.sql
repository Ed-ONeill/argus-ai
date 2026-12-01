-- Targeted repair for the observed four-column profiles schema.
-- Review and rehearse before deployment. Never replay schema.sql over live data.
begin;
set local lock_timeout = '5s';

alter table public.profiles
  add column if not exists first_name text,
  add column if not exists last_name text,
  add column if not exists onboarding_completed boolean not null default false;

-- Existing values, including completed onboarding, are never overwritten.
-- A new false value means completion has not been recorded, not inferred history.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, first_name, last_name, display_name)
  values (
    new.id,
    nullif(trim(new.raw_user_meta_data->>'first_name'), ''),
    nullif(trim(new.raw_user_meta_data->>'last_name'), ''),
    coalesce(nullif(trim(new.raw_user_meta_data->>'display_name'), ''),
             nullif(trim(new.raw_user_meta_data->>'first_name'), ''))
  )
  on conflict (id) do update set
    first_name = coalesce(public.profiles.first_name, excluded.first_name),
    last_name = coalesce(public.profiles.last_name, excluded.last_name),
    display_name = coalesce(public.profiles.display_name, excluded.display_name);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public'
      and tablename = 'profiles' and policyname = 'own profile insert') then
    create policy "own profile insert" on public.profiles
      for insert to authenticated with check ((select auth.uid()) = id);
  end if;
end $$;
grant select, insert, update on public.profiles to authenticated;

update public.profiles p
set first_name = coalesce(p.first_name, nullif(trim(u.raw_user_meta_data->>'first_name'), '')),
    last_name = coalesce(p.last_name, nullif(trim(u.raw_user_meta_data->>'last_name'), '')),
    display_name = coalesce(p.display_name,
      nullif(trim(u.raw_user_meta_data->>'display_name'), ''),
      nullif(trim(u.raw_user_meta_data->>'first_name'), ''))
from auth.users u
where p.id = u.id
  and (p.first_name is null or p.last_name is null or p.display_name is null);

commit;
