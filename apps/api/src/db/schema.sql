-- Initial schema (design §10). Every tenant table carries workspace_id (the future shard key).
create table users (
  id text primary key, email text unique, name text, password_hash text,
  totp_secret_enc text, totp_enabled boolean not null default false, recovery_hashes jsonb not null default '[]',
  status text not null default 'active', created_at timestamptz not null default now()
);
create table identities (
  id text primary key, user_id text not null references users(id) on delete cascade,
  provider text not null, provider_subject text not null, created_at timestamptz not null default now(),
  unique (provider, provider_subject)
);
create table passkeys (
  id text primary key, user_id text not null references users(id) on delete cascade,
  credential_id text not null unique, public_key text not null, sign_count bigint not null default 0,
  transports jsonb not null default '[]', created_at timestamptz not null default now()
);
create table sessions (
  id text primary key, user_id text not null references users(id) on delete cascade,
  token_hash text not null unique, device_info text, ip text,
  step_up_at timestamptz, created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(), expires_at timestamptz not null
);
create table login_codes (
  id text primary key, email text not null, token_hash text not null unique, code_hash text not null,
  attempts int not null default 0, expires_at timestamptz not null, used_at timestamptz
);
create table auth_challenges (id text primary key, data jsonb not null, expires_at timestamptz not null);

create table workspaces (
  id text primary key, name text not null, owner_id text not null references users(id),
  plan_id text not null default 'free', cell_id text not null default 'default', region text not null default 'in',
  created_at timestamptz not null default now()
);
create table workspace_members (
  workspace_id text not null references workspaces(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  role text not null, primary key (workspace_id, user_id)
);
create table invites (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  email text not null, role text not null, token_hash text not null unique, expires_at timestamptz not null
);

create table social_accounts (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  platform text not null, external_account_id text not null, display_name text not null,
  access_token_enc text, refresh_token_enc text, token_expires_at timestamptz, scopes text,
  meta jsonb not null default '{}', status text not null default 'valid', inbox_synced_at timestamptz,
  created_at timestamptz not null default now(), unique (workspace_id, platform, external_account_id)
);
create index on social_accounts (workspace_id);

create table media_assets (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  storage_key text not null, thumb_key text, filename text not null, folder text not null default '',
  mime_type text not null, size_bytes bigint not null, width int, height int, duration_s real,
  checksum text not null, created_at timestamptz not null default now()
);
create index on media_assets (workspace_id, created_at desc);

create table posts (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  author_type text not null, author_id text not null, base_text text not null default '',
  status text not null default 'draft', scheduled_at timestamptz, timezone text not null default 'UTC',
  repeat_every_days int, approval_state text not null default 'none',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on posts (workspace_id, created_at desc);
create table post_media (
  post_id text not null references posts(id) on delete cascade,
  media_id text not null references media_assets(id), position int not null, primary key (post_id, position)
);
create table post_targets (
  id text primary key, workspace_id text not null, post_id text not null references posts(id) on delete cascade,
  social_account_id text not null references social_accounts(id) on delete cascade, platform text not null,
  text_override text, override_payload jsonb not null default '{}', status text not null default 'draft',
  external_post_id text, external_url text, attempt_count int not null default 0, last_error text,
  published_at timestamptz, idempotency_key text not null unique, send_started_at timestamptz
);
create index on post_targets (workspace_id);
create index on post_targets (post_id);
create table approvals (
  id text primary key, workspace_id text not null, post_id text references posts(id) on delete cascade,
  message_id text, requested_by_type text not null, requested_by text not null, approver_id text,
  intent jsonb not null default '{}', state text not null default 'pending', comment text,
  created_at timestamptz not null default now(), decided_at timestamptz
);
create index on approvals (workspace_id, state);
create table templates (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  name text not null, body text not null, kind text not null default 'post', created_at timestamptz not null default now()
);

create table inbox_threads (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  social_account_id text not null references social_accounts(id) on delete cascade, platform text not null,
  external_thread_id text not null, type text not null, status text not null default 'open',
  assignee_id text, labels jsonb not null default '[]', snoozed_until timestamptz,
  last_message_at timestamptz not null, unique (social_account_id, external_thread_id)
);
create index on inbox_threads (workspace_id, last_message_at desc);
create table inbox_messages (
  id text primary key, workspace_id text not null, thread_id text not null references inbox_threads(id) on delete cascade,
  external_id text, author_handle text, body text not null, direction text not null,
  state text not null default 'received', error text, received_at timestamptz not null default now(),
  unique (thread_id, external_id)
);
create index on inbox_messages (thread_id, received_at);
create table inbox_rules (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  name text not null, conditions jsonb not null, actions jsonb not null, created_at timestamptz not null default now()
);

create table metrics_raw (
  post_target_id text not null references post_targets(id) on delete cascade, workspace_id text not null,
  captured_at timestamptz not null default now(), impressions bigint, reach bigint, likes bigint, comments bigint,
  shares bigint, clicks bigint, views bigint, platform_specific jsonb not null default '{}'
);
create index on metrics_raw (workspace_id, post_target_id, captured_at desc);
create table metrics_daily (
  workspace_id text not null, social_account_id text not null references social_accounts(id) on delete cascade,
  date date not null, followers bigint, primary key (social_account_id, date)
);

create table api_keys (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  user_id text not null references users(id) on delete cascade, name text not null, hash text not null unique,
  prefix text not null, grant_id text not null, ip_allowlist jsonb not null default '[]',
  expires_at timestamptz, last_used_at timestamptz, created_at timestamptz not null default now()
);
create table agent_grants (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  user_id text not null references users(id) on delete cascade, client_id text not null, client_name text not null,
  scopes jsonb not null, platform_allowlist jsonb not null default '[]', autonomy_level text not null default 'draft_only',
  limits jsonb not null default '{}', status text not null default 'active', paused_reason text,
  last_untrusted_read_at timestamptz, created_at timestamptz not null default now(), revoked_at timestamptz
);
create index on agent_grants (workspace_id);
create table agent_actions (
  id text primary key, workspace_id text not null, grant_id text not null references agent_grants(id) on delete cascade,
  tool text not null, input_summary text not null, result text not null, created_at timestamptz not null default now()
);
create index on agent_actions (grant_id, created_at desc);

create table webhooks (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  url text not null, secret_enc text not null, events jsonb not null, status text not null default 'active',
  created_at timestamptz not null default now()
);
create table webhook_deliveries (
  id text primary key, workspace_id text not null, webhook_id text not null references webhooks(id) on delete cascade,
  event_id text not null, event_type text not null, payload jsonb not null, status text not null default 'pending',
  attempts int not null default 0, last_response text, created_at timestamptz not null default now()
);

create table outbox (
  id text primary key, workspace_id text not null, event_type text not null, payload jsonb not null,
  created_at timestamptz not null default now(), published_at timestamptz
);
create index on outbox (created_at) where published_at is null;
create table jobs (
  id text primary key, type text not null, workspace_id text, payload jsonb not null,
  run_at timestamptz not null default now(), status text not null default 'pending', attempts int not null default 0,
  max_attempts int not null default 5, locked_until timestamptz, dedupe_key text, last_error text,
  created_at timestamptz not null default now()
);
create index on jobs (status, run_at);
create unique index jobs_dedupe on jobs (dedupe_key) where status in ('pending', 'running');
create table rate_buckets (key text primary key, tokens double precision not null, updated_at timestamptz not null);
create table idempotency_keys (
  workspace_id text not null, key text not null, request_hash text not null, response jsonb,
  created_at timestamptz not null default now(), primary key (workspace_id, key)
);

create table device_tokens (
  id text primary key, user_id text not null references users(id) on delete cascade,
  platform text not null, push_token text not null unique
);
create table notifications (
  id text primary key, user_id text not null references users(id) on delete cascade, workspace_id text not null,
  type text not null, payload jsonb not null, read_at timestamptz, created_at timestamptz not null default now()
);
create index on notifications (user_id, created_at desc);

create table subscriptions (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade, plan_id text not null,
  provider text not null, provider_sub_id text not null unique, status text not null,
  period_start timestamptz, period_end timestamptz
);
create table usage_events (
  id text primary key, workspace_id text not null, type text not null, quantity double precision not null,
  occurred_at timestamptz not null default now(), ref_id text
);
create index on usage_events (workspace_id, type, occurred_at);
create table invoices (
  id text primary key, workspace_id text not null, provider_invoice_id text not null unique,
  amount bigint not null, currency text not null, status text not null, issued_at timestamptz not null default now()
);
create table webhook_events (provider text not null, event_id text not null, processed_at timestamptz not null default now(), primary key (provider, event_id));
create table audit_log (
  id text primary key, workspace_id text not null, actor_type text not null, actor_id text not null,
  action text not null, metadata jsonb not null default '{}', created_at timestamptz not null default now()
);
create index on audit_log (workspace_id, created_at desc);
-- State of the embedded OAuth 2.1 / OIDC authorization server.
create table oidc_models (
  model text not null, id text not null, payload jsonb not null, grant_id text, user_code text, uid text,
  expires_at timestamptz, primary key (model, id)
);
create index on oidc_models (grant_id);
create index on oidc_models (uid);
create table server_keys (name text primary key, value_enc text not null);
