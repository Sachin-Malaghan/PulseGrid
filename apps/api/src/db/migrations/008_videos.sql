-- Videos PulseGrid makes itself, and the daily plans that ask for them.
create table video_series (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  name text not null, settings jsonb not null, enabled boolean not null default true,
  created_by text not null, created_at timestamptz not null default now()
);
create table videos (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  series_id text references video_series(id) on delete set null, created_by text not null,
  request jsonb not null, work jsonb not null default '{}', status text not null default 'queued', progress int not null default 0,
  title text, media_id text, post_id text, publish_at timestamptz, note text, error text,
  attempts int not null default 0, next_try_at timestamptz not null, lease_until timestamptz,
  created_at timestamptz not null default now(), unique (series_id, publish_at)
);
create index videos_workspace on videos (workspace_id, created_at desc);
create index videos_due on videos (next_try_at) where status not in ('ready', 'failed');
