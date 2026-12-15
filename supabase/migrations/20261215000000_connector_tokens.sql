-- The Receipts connector for AI assistants (receipts.wabble.ca/mcp, served by the
-- receipts-mcp Edge Function). Someone signs in with their Wabble account on
-- receipts.wabble.ca/connect, approves the assistant, and it gets a long-lived
-- rcp_… token tied to that account. Only the function reads or writes these.

create table public.connector_tokens (
  id            uuid primary key default gen_random_uuid(),
  token_hash    text not null unique,          -- sha256 of the rcp_… token; the token itself isn't kept
  owner         text not null,                 -- u:<Wabble user id>
  client_name   text,                          -- "Claude", "ChatGPT" … as the assistant registered itself
  can_write     boolean not null default true, -- may create and change bills
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
create index connector_tokens_owner on public.connector_tokens (owner);

-- One-time sign-in codes (OAuth authorization codes), five minutes each.
create table public.connector_codes (
  code_hash     text primary key,
  owner         text not null,
  client_id     text not null,
  client_name   text,
  redirect_uri  text not null,
  challenge     text not null,                 -- PKCE S256
  can_write     boolean not null,
  expires_at    timestamptz not null
);

alter table public.connector_tokens enable row level security;
alter table public.connector_codes enable row level security;
-- No policies: the public key can't touch either table.
