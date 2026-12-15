#!/usr/bin/env bash
# Nightly: database dump, base backup (for point-in-time recovery with the WAL), media. Run from cron:
#   15 2 * * * /opt/pulsegrid/deploy/backup.sh >> /var/log/pulsegrid-backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
stamp=$(date -u +%Y%m%dT%H%M%SZ)
out="backups/$stamp"
mkdir -p "$out"

docker compose exec -T postgres pg_dump -U pulsegrid -Fc pulsegrid > "$out/db.dump"
docker compose exec -T postgres pg_basebackup -U pulsegrid -D - -Ft -z -X none > "$out/base.tar.gz"
docker compose exec -T postgres tar -C /wal -cf - . > "$out/wal.tar"
docker compose exec -T api tar -C /data -cf - . > "$out/data.tar"
test -s "$out/db.dump"

# Offsite copy: set BACKUP_REMOTE to an rclone destination (encrypt it with an rclone "crypt" remote).
if [ -n "${BACKUP_REMOTE:-}" ]; then rclone copy "$out" "$BACKUP_REMOTE/$stamp"; fi

# Keep two weeks locally, and WAL files that are still needed by those backups.
find backups -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
docker compose exec -T postgres find /wal -type f -mtime +15 -delete
echo "backup $stamp ok"
