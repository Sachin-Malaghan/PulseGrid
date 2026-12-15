#!/usr/bin/env bash
# Restore the database and media from one backup folder. Replaces current data.
#   deploy/restore.sh backups/20270101T021500Z
set -euo pipefail
cd "$(dirname "$0")/.."
src=${1:?usage: restore.sh backups/<stamp>}
test -s "$src/db.dump"
read -r -p "This replaces the current database and media with $src. Type RESTORE to continue: " answer
[ "$answer" = RESTORE ] || exit 1

docker compose stop api worker caddy
docker compose up -d --wait postgres
docker compose exec -T postgres dropdb -U pulsegrid --force pulsegrid
docker compose exec -T postgres createdb -U pulsegrid pulsegrid
docker compose exec -T postgres pg_restore -U pulsegrid -d pulsegrid --no-owner < "$src/db.dump"
docker compose run --rm -T --no-deps --entrypoint tar api -C /data -xf - < "$src/data.tar"
docker compose up -d
echo "restored from $src"
