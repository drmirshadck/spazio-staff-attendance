-- Staff profile, pay (owner only), advances, notices, missed-tap corrections, documents, phone notifications

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff s where s.id = auth.uid() and s.active and s.role = 'owner')
$$;
grant execute on function public.is_owner() to authenticated;

alter table public.staff add column if not exists position text;
alter table public.staff add column if not exists birthday date;
alter table public.staff add column if not exists joined_on date;
alter table public.settings add column if not exists late_to_half_day int not null default 3;
alter table public.attendance add column if not exists corrected_by uuid references public.staff(id);

-- pay: only the owner can see or change it
create table if not exists public.staff_pay (
  staff_id uuid primary key references public.staff(id) on delete cascade,
  monthly_salary numeric(12,2) not null default 0
);
create table if not exists public.advances (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id) on delete cascade,
  day date not null default current_date,
  amount numeric(12,2) not null check (amount > 0),
  note text,
  created_at timestamptz not null default now()
);
alter table public.staff_pay enable row level security;
alter table public.advances enable row level security;
create policy pay_owner on public.staff_pay for all to authenticated using (is_owner()) with check (is_owner());
create policy adv_owner on public.advances for all to authenticated using (is_owner()) with check (is_owner());
grant select, insert, update, delete on public.staff_pay, public.advances to authenticated;

-- notices from the office
create table if not exists public.notices (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text,
  created_by uuid references public.staff(id),
  created_at timestamptz not null default now()
);
alter table public.notices enable row level security;
create policy notices_read on public.notices for select to authenticated using (true);
create policy notices_write on public.notices for all to authenticated using (has_perm('manage_staff')) with check (has_perm('manage_staff'));
grant select, insert, update, delete on public.notices to authenticated;

-- missed-tap corrections
create table if not exists public.corrections (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id) on delete cascade,
  day date not null,
  in_time time,
  out_time time,
  reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid references public.staff(id),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.corrections enable row level security;
create policy corr_select on public.corrections for select to authenticated
  using (staff_id = auth.uid() or has_perm('edit') or has_perm('view_all'));
create policy corr_insert on public.corrections for insert to authenticated
  with check (staff_id = auth.uid() and status = 'pending');
create policy corr_update on public.corrections for update to authenticated
  using (has_perm('edit')) with check (has_perm('edit'));
create policy corr_delete on public.corrections for delete to authenticated
  using (staff_id = auth.uid() and status = 'pending');
grant select, insert, update, delete on public.corrections to authenticated;

-- documents per person
create table if not exists public.staff_documents (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id) on delete cascade,
  name text not null,
  path text not null,
  created_at timestamptz not null default now()
);
alter table public.staff_documents enable row level security;
create policy docs_read on public.staff_documents for select to authenticated using (staff_id = auth.uid() or has_perm('manage_staff'));
create policy docs_write on public.staff_documents for all to authenticated using (has_perm('manage_staff')) with check (has_perm('manage_staff'));
grant select, insert, update, delete on public.staff_documents to authenticated;
insert into storage.buckets (id, name, public) values ('documents', 'documents', false) on conflict (id) do nothing;
create policy documents_read on storage.objects for select to authenticated
  using (bucket_id = 'documents' and (public.has_perm('manage_staff') or (storage.foldername(name))[1] = auth.uid()::text));
create policy documents_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and public.has_perm('manage_staff'));
create policy documents_delete on storage.objects for delete to authenticated
  using (bucket_id = 'documents' and public.has_perm('manage_staff'));

-- phone notifications
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  unique (staff_id, endpoint)
);
alter table public.push_subscriptions enable row level security;
create policy push_own on public.push_subscriptions for all to authenticated using (staff_id = auth.uid()) with check (staff_id = auth.uid());
grant select, insert, update, delete on public.push_subscriptions to authenticated;

create table if not exists public.reminders_sent (
  staff_id uuid not null references public.staff(id) on delete cascade,
  day date not null,
  kind text not null,
  primary key (staff_id, day, kind)
);
alter table public.reminders_sent enable row level security;

create table if not exists public.app_secrets (key text primary key, value text not null);
alter table public.app_secrets enable row level security;

-- names and dates only, for birthdays and anniversaries
create or replace function public.team_dates()
returns table(id uuid, full_name text, "position" text, birthday date, joined_on date)
language sql stable security definer set search_path = public as $$
  select s.id, s.full_name, s.position, s.birthday, s.joined_on from public.staff s where s.active
$$;
grant execute on function public.team_dates() to authenticated;

grant all on all tables in schema public to service_role;
