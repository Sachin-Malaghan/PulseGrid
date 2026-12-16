-- Actions taken when a post gets engagement, and keys for outside tools.
create table automation_rules (
  id text primary key, workspace_id text not null references workspaces(id) on delete cascade,
  name text not null, metric text not null, threshold int not null, action text not null,
  text text not null default '', account_ids jsonb not null default '[]', target_account_ids jsonb not null default '[]',
  mode text not null default 'draft', created_by text not null, created_at timestamptz not null default now()
);
create table automation_runs (
  rule_id text not null references automation_rules(id) on delete cascade,
  target_id text not null references post_targets(id) on delete cascade,
  status text not null, detail text, result_post_id text, at timestamptz not null,
  primary key (rule_id, target_id)
);
create table workspace_tools (
  workspace_id text not null references workspaces(id) on delete cascade, kind text not null,
  secret_enc text not null, meta jsonb not null default '{}', primary key (workspace_id, kind)
);
