-- Staff can register their own face; the office approves it by looking at the photo.
alter table public.face_templates add column if not exists approved boolean not null default true;
alter table public.face_templates add column if not exists photo text;

create policy face_self_select on public.face_templates for select to authenticated using (staff_id = auth.uid());
create policy face_self_insert on public.face_templates for insert to authenticated
  with check (staff_id = auth.uid() and approved = false
    and not exists (select 1 from public.face_templates f where f.staff_id = auth.uid()));
grant update on public.face_templates to authenticated;
