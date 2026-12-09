-- Face match, selfies, review of flagged check-ins, leave requests

alter table public.settings add column if not exists face_required boolean not null default false;

alter table public.attendance
  add column if not exists selfie_path text,
  add column if not exists face_distance real,
  add column if not exists review_status text check (review_status in ('accepted','rejected')),
  add column if not exists reviewed_by uuid references public.staff(id),
  add column if not exists reviewed_at timestamptz,
  add column if not exists review_note text;

-- face templates: numbers only, registered at the office by an admin
create table if not exists public.face_templates (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id) on delete cascade,
  descriptor jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.face_templates enable row level security;
create policy face_select on public.face_templates for select to authenticated using (has_perm('manage_staff'));
create policy face_write on public.face_templates for all to authenticated using (has_perm('manage_staff')) with check (has_perm('manage_staff'));
grant select, insert, delete on public.face_templates to authenticated;

-- leave requests
create table if not exists public.leave_requests (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id) on delete cascade,
  from_day date not null,
  to_day date not null,
  reason text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid references public.staff(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check (to_day >= from_day)
);
alter table public.leave_requests enable row level security;
create policy leave_select on public.leave_requests for select to authenticated
  using (staff_id = auth.uid() or has_perm('view_all') or has_perm('manage_staff'));
create policy leave_insert on public.leave_requests for insert to authenticated
  with check (staff_id = auth.uid() and status = 'pending');
create policy leave_update on public.leave_requests for update to authenticated
  using (has_perm('manage_staff')) with check (has_perm('manage_staff'));
create policy leave_delete on public.leave_requests for delete to authenticated
  using (staff_id = auth.uid() and status = 'pending');
grant select, insert, update, delete on public.leave_requests to authenticated;

-- private storage for check-in selfies
insert into storage.buckets (id, name, public) values ('selfies', 'selfies', false) on conflict (id) do nothing;
create policy selfies_read on storage.objects for select to authenticated
  using (bucket_id = 'selfies' and public.has_perm('view_all'));

grant all on all tables in schema public to service_role;
