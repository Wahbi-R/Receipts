-- Opt-in email when someone tags you on a receipt (links one of the people on a
-- bill to your account with link_friend). Off unless you turn it on, at sign-up
-- or in Account. Only the Edge Functions read or write these (RLS, no policies).

alter table public.accounts
  -- null = never chosen (treated as off); a sign-up choice only fills a null.
  add column if not exists notify_tagged boolean,
  -- Where the emails go: the account's sign-in email, kept only while it's on.
  add column if not exists notify_email text,
  -- For the "turn these emails off" link in each email (works without signing in).
  add column if not exists unsubscribe_token uuid not null default gen_random_uuid();
create unique index if not exists accounts_unsubscribe_token on public.accounts(unsubscribe_token);

-- One email per person per bill, even if they're unlinked and linked again.
create table if not exists public.tag_emails (
  split_id uuid not null references public.receipt_splits(id) on delete cascade,
  user_id  uuid not null,
  sent_at  timestamptz not null default now(),
  primary key (split_id, user_id)
);
alter table public.tag_emails enable row level security;
