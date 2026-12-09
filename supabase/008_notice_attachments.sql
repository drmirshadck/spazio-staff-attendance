-- Attach a photo or PDF to a notice
alter table public.notices add column if not exists attachment_path text;
alter table public.notices add column if not exists attachment_name text;
insert into storage.buckets (id, name, public) values ('notices', 'notices', false) on conflict (id) do nothing;
create policy notices_files_read on storage.objects for select to authenticated using (bucket_id = 'notices');
create policy notices_files_insert on storage.objects for insert to authenticated with check (bucket_id = 'notices' and public.has_perm('manage_staff'));
create policy notices_files_delete on storage.objects for delete to authenticated using (bucket_id = 'notices' and public.has_perm('manage_staff'));
