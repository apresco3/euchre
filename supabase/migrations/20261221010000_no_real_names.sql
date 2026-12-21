-- Don't put anyone's real name on show: a new profile starts as "Player" until the player picks a name,
-- instead of taking the full name from Google or the start of the email address.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name) values (new.id, case when new.is_anonymous then 'Guest' else 'Player' end)
  on conflict (id) do nothing;
  return new;
end;
$$;

-- Profiles that still carry the name copied from Google (or the email's start) go back to "Player".
update public.profiles p
set display_name = 'Player'
from auth.users u
where u.id = p.id
  and p.display_name in (
    left(trim(coalesce(u.raw_user_meta_data ->> 'full_name', '')), 20),
    left(trim(coalesce(u.raw_user_meta_data ->> 'name', '')), 20),
    left(split_part(coalesce(u.email, ''), '@', 1), 20)
  );
