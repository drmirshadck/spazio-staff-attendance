-- Travel allowance: kms with speedometer photos
alter table public.staff add column if not exists travel_allowed boolean not null default false;
alter table public.staff add column if not exists travel_rate numeric not null default 0;

create table if not exists public.travel_logs (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id) on delete cascade,
  day date not null,
  purpose text,
  start_km numeric not null,
  start_photo text,
  end_km numeric,
  end_photo text,
  rate numeric not null default 0,
  created_at timestamptz not null default now()
);
alter table public.travel_logs enable row level security;
create policy travel_select on public.travel_logs for select to authenticated using (staff_id = auth.uid() or has_perm('view_all'));
create policy travel_insert on public.travel_logs for insert to authenticated with check (staff_id = auth.uid() and exists (select 1 from public.staff s where s.id = auth.uid() and s.travel_allowed));
create policy travel_update on public.travel_logs for update to authenticated using (staff_id = auth.uid() and end_km is null) with check (staff_id = auth.uid());
create policy travel_delete on public.travel_logs for delete to authenticated using (has_perm('manage_staff'));

insert into storage.buckets (id, name, public) values ('travel', 'travel', false) on conflict (id) do nothing;
create policy travel_files_read on storage.objects for select to authenticated using (bucket_id = 'travel' and (public.has_perm('view_all') or (storage.foldername(name))[1] = auth.uid()::text));
create policy travel_files_insert on storage.objects for insert to authenticated with check (bucket_id = 'travel' and (storage.foldername(name))[1] = auth.uid()::text);
create policy travel_files_delete on storage.objects for delete to authenticated using (bucket_id = 'travel' and public.has_perm('manage_staff'));

-- vehicle and rates
alter table public.travel_logs add column if not exists vehicle text not null default 'bike';
alter table public.settings add column if not exists bike_rate numeric not null default 5;
alter table public.settings add column if not exists car_rate numeric not null default 12;

-- admin can change a trip amount
alter table public.travel_logs add column if not exists amount_override numeric;
create policy travel_admin_update on public.travel_logs for update to authenticated using (has_perm('manage_staff')) with check (has_perm('manage_staff'));

-- table permissions
grant select, insert, update, delete on public.travel_logs to authenticated;
grant all on public.travel_logs to service_role;
