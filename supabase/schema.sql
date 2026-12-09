-- Spazio Staff Attendance: phase 1 schema (run in Supabase SQL editor)

create table public.staff (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null,
  employee_code text,
  role text not null default 'staff' check (role in ('owner','manager','staff')),
  can_view_all boolean not null default false,
  can_edit boolean not null default false,
  can_download boolean not null default false,
  can_manage_staff boolean not null default false,
  hours_mode text not null default 'default' check (hours_mode in ('default','custom')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.settings (
  id int primary key default 1 check (id = 1),
  company_name text not null default 'Spazio Properties',
  office_name text,
  office_lat double precision,
  office_lng double precision,
  radius_m int not null default 150,
  timezone text not null default 'Asia/Kolkata',
  trial_mode boolean not null default true,
  updated_at timestamptz not null default now()
);

-- staff_id null = default hours for everyone on "default"
create table public.schedules (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid references public.staff(id) on delete cascade,
  day_of_week smallint not null check (day_of_week between 0 and 6),
  is_off boolean not null default false,
  start_time time,
  end_time time,
  late_after_min int not null default 10
);
create unique index schedules_one_per_day
  on public.schedules (coalesce(staff_id,'00000000-0000-0000-0000-000000000000'::uuid), day_of_week);

create table public.holidays (
  day date primary key,
  name text not null
);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id) on delete cascade,
  credential_id text not null unique,
  public_key text not null,
  counter bigint not null default 0,
  label text,
  approved boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.attendance (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id) on delete cascade,
  kind text not null check (kind in ('in','out')),
  at timestamptz not null default now(),
  mode text not null default 'office' check (mode in ('office','field')),
  note text,
  lat double precision,
  lng double precision,
  accuracy_m double precision,
  distance_m double precision,
  device_id uuid references public.devices(id),
  status text not null default 'ok' check (status in ('ok','flagged')),
  flag_reason text
);
create index attendance_staff_at on public.attendance (staff_id, at desc);

create table public.attendance_audit (
  id uuid primary key default gen_random_uuid(),
  attendance_id uuid not null,
  changed_by uuid,
  changed_at timestamptz not null default now(),
  old_row jsonb,
  new_row jsonb
);

-- permission helpers
create or replace function public.has_perm(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.staff s
    where s.id = auth.uid() and s.active and (
      s.role = 'owner' or case p
        when 'view_all' then s.can_view_all
        when 'edit' then s.can_edit
        when 'download' then s.can_download
        when 'manage_staff' then s.can_manage_staff
        else false end)
  )
$$;

create or replace function public.audit_attendance() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.attendance_audit(attendance_id, changed_by, old_row, new_row)
  values (old.id, auth.uid(), to_jsonb(old), to_jsonb(new));
  return new;
end $$;
create trigger attendance_audit_trg before update on public.attendance
  for each row execute function public.audit_attendance();

-- security
alter table public.staff enable row level security;
alter table public.settings enable row level security;
alter table public.schedules enable row level security;
alter table public.holidays enable row level security;
alter table public.devices enable row level security;
alter table public.attendance enable row level security;
alter table public.attendance_audit enable row level security;

create policy staff_select on public.staff for select to authenticated
  using (id = auth.uid() or has_perm('view_all') or has_perm('manage_staff'));
create policy staff_write on public.staff for all to authenticated
  using (has_perm('manage_staff')) with check (has_perm('manage_staff'));

create policy settings_select on public.settings for select to authenticated using (true);
create policy settings_update on public.settings for update to authenticated
  using (has_perm('manage_staff')) with check (has_perm('manage_staff'));

create policy schedules_select on public.schedules for select to authenticated
  using (staff_id is null or staff_id = auth.uid() or has_perm('view_all') or has_perm('manage_staff'));
create policy schedules_write on public.schedules for all to authenticated
  using (has_perm('manage_staff')) with check (has_perm('manage_staff'));

create policy holidays_select on public.holidays for select to authenticated using (true);
create policy holidays_write on public.holidays for all to authenticated
  using (has_perm('manage_staff')) with check (has_perm('manage_staff'));

create policy devices_select on public.devices for select to authenticated
  using (staff_id = auth.uid() or has_perm('manage_staff'));
create policy devices_update on public.devices for update to authenticated
  using (has_perm('manage_staff')) with check (has_perm('manage_staff'));
create policy devices_delete on public.devices for delete to authenticated
  using (has_perm('manage_staff'));

-- attendance rows are only added by the server check-in function (no insert policy)
create policy attendance_select on public.attendance for select to authenticated
  using (staff_id = auth.uid() or has_perm('view_all'));
create policy attendance_update on public.attendance for update to authenticated
  using (has_perm('edit')) with check (has_perm('edit'));

create policy audit_select on public.attendance_audit for select to authenticated
  using (has_perm('view_all'));

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.staff, public.schedules, public.holidays to authenticated;
grant select, update on public.settings to authenticated;
grant select, update, delete on public.devices to authenticated;
grant select, update on public.attendance to authenticated;
grant select on public.attendance_audit to authenticated;
grant execute on function public.has_perm(text) to authenticated;

-- starting values (the owner changes all of these in Settings)
insert into public.settings (id) values (1);
insert into public.schedules (staff_id, day_of_week, is_off, start_time, end_time)
select null, d, d = 0, case when d = 0 then null else '09:30'::time end,
       case when d = 0 then null else '18:30'::time end
from generate_series(0, 6) d;
