-- Auto-posting from feeds, and named groups of channels.
create table feeds (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  url text not null, account_ids jsonb not null, template text not null, mode text not null default 'draft',
  seen jsonb not null default '[]', created_by text not null, created_at timestamptz not null default now(),
  last_checked_at timestamptz, last_error text
);
create table channel_sets (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  name text not null, account_ids jsonb not null, created_at timestamptz not null default now()
);
