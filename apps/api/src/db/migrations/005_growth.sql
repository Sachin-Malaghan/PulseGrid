-- Demo requests, the customer photo page and the brand voice assistants read.
create table leads (
  id text primary key, name text not null, email text not null, company text not null default '',
  plan text not null default '', message text not null default '', created_at timestamptz not null default now()
);
create table upload_links (
  workspace_id text primary key references workspaces(id) on delete cascade,
  token text not null unique, message text not null default ''
);
create table customer_photos (
  media_id text primary key references media_assets(id) on delete cascade,
  workspace_id text not null references workspaces(id) on delete cascade,
  handle text not null default '', note text not null default '', created_at timestamptz not null default now()
);
alter table workspaces add column brand_voice text not null default '';
