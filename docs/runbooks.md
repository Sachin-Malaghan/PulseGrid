# Runbooks

## First deployment

1. A Linux server (2 vCPU, 4 GB is enough to start) with Docker and the Compose plugin. Open ports 22, 80 and 443 only; use SSH keys, not passwords.
2. Point your domain's DNS at the server.
3. `git clone` into `/opt/pulsegrid`, `cp .env.example .env`, fill it in, `chmod 600 .env`.
4. `docker compose up -d --build --wait`. Caddy obtains the certificate by itself.
5. Sign in, connect one account and publish one post.
6. Add `deploy/backup.sh` to cron with `BACKUP_REMOTE` set, then **do the restore drill below** before relying on it.
7. Watch `https://your-domain/healthz` from an outside uptime monitor. `/metrics` is not exposed publicly; read it from inside the server with `METRICS_TOKEN`.

Keep a copy of `MASTER_KEY` somewhere other than the server and its backups.

## Update and roll back

`git pull && docker compose up -d --build --wait`. To roll back, check out the previous commit and run the same command. The **Deploy** workflow does this over SSH (secrets `DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`).

## Restore drill

On a spare server with the same `.env`: copy a backup folder into `backups/`, run `deploy/restore.sh backups/<stamp>`, sign in, check posts, media and connected accounts. Repeat every quarter.

Point-in-time recovery (to a moment between nightly backups): stop Postgres, replace its data volume with `base.tar.gz`, put the WAL files where `restore_command = 'cp /wal/%f %p'` can read them, set `recovery_target_time`, create `recovery.signal`, start.

## Posts are not going out

1. `docker compose ps` and `docker compose logs --tail 100 worker`.
2. Queue: `docker compose exec postgres psql -U pulsegrid -c "select type, state, attempts, run_at, last_error from jobs where state <> 'done' order by run_at limit 20"`.
3. One account only: its status on Connections. `needs_reauth` means reconnect.
4. One platform only: check its status page and whether your app's access or quota changed.

## A leaked key or a misbehaving agent

AI & Integrations: **Kill switch** revokes every agent and key in the workspace. Then read the agent activity list. A leaked platform app secret is rotated in that platform's console and in `.env`; a leaked `MASTER_KEY` means reconnecting every account.

## Data requests

Settings has Export and Delete my account. Set a privacy contact and policy before taking real users (DPDP, GDPR).
