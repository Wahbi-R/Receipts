-- History, "This is me" claims and optional accounts for receipts.wabble.ca.
--
-- An "owner" is who did something, as a string:
--   d:<sha256 of the device token>   a browser that hasn't signed in
--   u:<user id>                      a signed-in wabble.ca account (WabWay's Supabase auth)
-- Everything here is read and written only by the Edge Functions (service role);
-- RLS is on with no policies, so the public key can't touch these tables.

-- Links no longer expire (the column stays for old clients; new rows leave it empty).
alter table public.receipt_splits alter column expires_at drop default;
alter table public.receipt_splits add column if not exists created_by text;

-- "This is me": one owner per person on a split.
create table if not exists public.split_claims (
  split_id   uuid not null references public.receipt_splits(id) on delete cascade,
  person_id  int  not null,
  owner      text not null,
  claimed_by text not null,            -- who made the link (the owner, or the creator for a friend)
  created_at timestamptz not null default now(),
  primary key (split_id, person_id)
);
create index if not exists split_claims_owner on public.split_claims(owner);

-- Each owner's list of splits (made, opened or claimed), for History and the dashboard.
create table if not exists public.split_access (
  owner        text not null,
  split_id     uuid not null references public.receipt_splits(id) on delete cascade,
  role         text not null check (role in ('creator', 'viewer')),
  hidden       boolean not null default false,
  last_seen_at timestamptz not null default now(),
  primary key (owner, split_id)
);
create index if not exists split_access_split on public.split_access(split_id);

-- Optional profile for signed-in accounts: a display name and a findable @username.
create table if not exists public.accounts (
  user_id      uuid primary key,
  display_name text,
  username     text unique check (username ~ '^[a-z0-9_.]{3,24}$'),
  discoverable boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table public.split_claims enable row level security;
alter table public.split_access enable row level security;
alter table public.accounts     enable row level security;

-- Live updates without exposing the table: every change to a split (from the site,
-- WabWay or the AI tools) is broadcast on the public channel split-<id>; viewers
-- then re-read it through the receipt-api function.
create or replace function public.notify_split_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare sid uuid;
begin
  if tg_op = 'DELETE' then sid := old.split_id; else sid := new.split_id; end if;
  perform realtime.send(jsonb_build_object('id', sid), 'changed', 'split-' || sid::text, false);
  return null;
end $$;

create or replace function public.notify_split_row_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('id', new.id), 'changed', 'split-' || new.id::text, false);
  return null;
end $$;

drop trigger if exists receipt_splits_broadcast on public.receipt_splits;
create trigger receipt_splits_broadcast after update on public.receipt_splits
  for each row execute function public.notify_split_row_change();
drop trigger if exists split_claims_broadcast on public.split_claims;
create trigger split_claims_broadcast after insert or update or delete on public.split_claims
  for each row execute function public.notify_split_change();

-- Read one split by its id (the link). For clients that can't use receipt-api yet
-- (the WabWay app) — lets them keep working once the table's public read goes.
create or replace function public.get_split(p_id uuid) returns setof public.receipt_splits
language sql stable security definer set search_path = '' as $$
  select * from public.receipt_splits where id = p_id
$$;

-- What a link preview (iMessage, WhatsApp…) shows: title, total, names, first photo.
create or replace function public.split_preview(p_id uuid) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'title', s.receipt->>'title',
    'total', s.receipt->'total',
    'currency', s.receipt->>'currency',
    'names', (select json_agg(p->>'name') from jsonb_array_elements(s.people) p),
    'image', (select o.name from storage.objects o
              where o.bucket_id = 'receipt-images' and o.name like p_id::text || '/%'
              order by o.name limit 1))
  from public.receipt_splits s where s.id = p_id
$$;

revoke all on function public.get_split(uuid), public.split_preview(uuid) from public;
grant execute on function public.get_split(uuid), public.split_preview(uuid) to anon, authenticated;
revoke all on function public.notify_split_change(), public.notify_split_row_change() from public, anon, authenticated;
