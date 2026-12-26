-- Business details and progress for the guided account setup page.
alter table workspaces add column setup jsonb not null default '{}';
