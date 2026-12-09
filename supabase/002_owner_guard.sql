-- Only the owner can create/change/remove an owner, change roles, or give "manage staff" rights.
create or replace function public.staff_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare caller_is_owner boolean;
begin
  -- dashboard / server functions (no signed-in user) are trusted
  if auth.uid() is null then return coalesce(new, old); end if;
  select exists (select 1 from public.staff where id = auth.uid() and role = 'owner' and active)
    into caller_is_owner;
  if caller_is_owner then return coalesce(new, old); end if;

  if tg_op = 'DELETE' then
    if old.role = 'owner' then raise exception 'Only the owner can change the owner'; end if;
    return old;
  elsif tg_op = 'INSERT' then
    if new.role = 'owner' or new.can_manage_staff then
      raise exception 'Only the owner can create owners or managers';
    end if;
    return new;
  else
    if old.role = 'owner' or new.role = 'owner'
       or new.role is distinct from old.role
       or new.can_manage_staff is distinct from old.can_manage_staff then
      raise exception 'Only the owner can change roles or manager rights';
    end if;
    return new;
  end if;
end $$;

create trigger staff_guard_trg before insert or update or delete on public.staff
  for each row execute function public.staff_guard();
