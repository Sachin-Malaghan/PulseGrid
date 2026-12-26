-- Links that count clicks, and automatic replies to a word in a comment.
create table links (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  code text not null unique, title text not null, url text not null, is_ad boolean not null default false,
  created_at timestamptz not null default now()
);
create table link_clicks (
  link_id text not null references links(id) on delete cascade, date date not null, clicks int not null default 0,
  primary key (link_id, date)
);
create table keyword_replies (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  word text not null, text text not null, public_text text not null default '', account_ids jsonb not null default '[]',
  created_by text not null, created_at timestamptz not null default now()
);
create table keyword_reply_runs (
  reply_id text not null references keyword_replies(id) on delete cascade,
  account_id text not null references social_accounts(id) on delete cascade,
  author text not null, date date not null, message_id text not null,
  primary key (reply_id, account_id, author, date)
);
