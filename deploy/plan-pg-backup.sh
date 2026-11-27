#!/bin/bash
# Backup of the ai-plan database: pg_dump -Fc of the compose project's plan-db into $PLAN_BACKUP_DIR (default /var/backups/ai-plan),
# one file per run, kept for $PLAN_BACKUP_DAYS days (default 14). Run by plan-pg-backup.timer; by hand: systemctl start plan-pg-backup.
# Copy the directory off the host with your usual tool (restic, rclone, S3 sync): a backup on the same disk is not a backup.
set -euo pipefail
cd "${PLAN_DEPLOY_DIR:-/opt/ai-plan/deploy}"
dir=${PLAN_BACKUP_DIR:-/var/backups/ai-plan}
days=${PLAN_BACKUP_DAYS:-14}
stamp=$(date -u +%Y%m%d-%H%M)
umask 077
mkdir -p "$dir"
docker compose exec -T plan-db pg_dump -U plan -d plan -Fc > "$dir/plan-$stamp.dump.tmp"
[ -s "$dir/plan-$stamp.dump.tmp" ] || { echo "empty dump" >&2; exit 1; }
# read the archive through: a truncated dump fails here, not on the day of a restore
docker compose exec -T plan-db pg_restore --list < "$dir/plan-$stamp.dump.tmp" > /dev/null
mv "$dir/plan-$stamp.dump.tmp" "$dir/plan-$stamp.dump"
find "$dir" -name 'plan-*.dump' -mtime +"$days" -delete
echo "backup $stamp: $(du -h "$dir/plan-$stamp.dump" | cut -f1) → $dir"
