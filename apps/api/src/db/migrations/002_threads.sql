-- Threads, alt text, quotas and pre-flight (update checklist section 2).
alter table post_targets add column content_type text not null default 'feed';
alter table post_targets add column schedule_mode text not null default 'internal';
alter table post_targets add column platform_fields jsonb not null default '{}';
alter table post_targets add column first_comment text;
alter table post_targets add column pin_first_reply boolean not null default false;
alter table social_accounts add column preflight jsonb;
alter table social_accounts add column preflight_checked_at timestamptz;

create table post_segments (
  id text primary key, post_id text not null references posts(id) on delete cascade, position int not null,
  text text not null default '', unique (post_id, position)
);
create table segment_media (
  segment_id text not null references post_segments(id) on delete cascade, media_id text not null references media_assets(id),
  position int not null, alt_text text not null default '', crop jsonb, focal_point jsonb, cover_time_s real,
  primary key (segment_id, position)
);
create table post_target_segments (
  id text primary key, target_id text not null references post_targets(id) on delete cascade, position int not null,
  segment_position int, text text not null default '', status text not null default 'pending', external_id text, external_url text,
  idempotency_key text not null unique, send_started_at timestamptz, published_at timestamptz, error text,
  unique (target_id, position)
);
create table post_actions (
  id text primary key, workspace_id text not null, target_id text not null references post_targets(id) on delete cascade,
  type text not null, payload jsonb not null default '{}', status text not null default 'pending', error text,
  created_at timestamptz not null default now()
);
create table quota_usage (
  platform text not null, scope_key text not null, day date not null, used int not null default 0,
  primary key (platform, scope_key, day)
);

-- Backfill: every existing post becomes a one-segment post.
insert into post_segments (id, post_id, position, text) select 'seg_' || id, id, 0, base_text from posts;
insert into segment_media (segment_id, media_id, position) select 'seg_' || post_id, media_id, position from post_media;
