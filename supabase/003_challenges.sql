-- Short-lived phone-lock challenges. Only the server function touches this table (no policies = no browser access).
create table public.webauthn_challenges (
  user_id uuid primary key references auth.users(id) on delete cascade,
  challenge text not null,
  kind text not null check (kind in ('reg','auth')),
  created_at timestamptz not null default now()
);
alter table public.webauthn_challenges enable row level security;
