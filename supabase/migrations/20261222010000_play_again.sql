-- Play again: the host puts a finished table back in its lobby, with the same code and the same seats.
-- What was remembered about who left the last game (20261222000000_seat_kept.sql) ends with it, so that
-- somebody who left it can take any free chair for the next.
create or replace function public.forget_seats() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.table_left where table_id = new.id;
  return new;
end;
$$;

revoke execute on function public.forget_seats() from public, anon, authenticated;

drop trigger if exists tables_forget_seats on public.tables;
create trigger tables_forget_seats after update of status on public.tables for each row
  when (old.status = 'done' and new.status = 'lobby') execute function public.forget_seats();
