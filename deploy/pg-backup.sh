#!/usr/bin/env bash
# Daily Postgres backups for the knowledge-bot stack (runs in the `backup` service).
#
#   pg-backup.sh          loop: back up at BACKUP_HOUR every day (and at start if the last
#                         backup is older than a day), keep BACKUP_KEEP_DAYS days of dumps
#   pg-backup.sh --once   one backup, then exit (used by CI and for manual backups)
#
# Dumps are pg_dump custom format (-Fc): restore with pg_restore (see docs/DEPLOY.md).
set -euo pipefail

: "${PGHOST:=postgres}" "${PGUSER:=postgres}" "${PGDATABASE:=knowbot}"
: "${BACKUP_DIR:=/backups}" "${BACKUP_HOUR:=3}" "${BACKUP_KEEP_DAYS:=14}"
export PGHOST PGUSER PGDATABASE

log() { echo "$(date -u +%FT%TZ) [backup] $*"; }

backup() {
  local name tmp
  name="knowbot-$(date -u +%Y%m%d-%H%M%S).dump"
  tmp="$BACKUP_DIR/.$name.partial"
  pg_dump -Fc --no-owner -f "$tmp"
  pg_restore --list "$tmp" >/dev/null # refuse to keep a dump that can't be read back
  mv "$tmp" "$BACKUP_DIR/$name"
  log "wrote $name ($(du -h "$BACKUP_DIR/$name" | cut -f1))"
  find "$BACKUP_DIR" -maxdepth 1 -name 'knowbot-*.dump' -mtime +"$BACKUP_KEEP_DAYS" -print -delete |
    sed 's/^/  pruned /'
}

mkdir -p "$BACKUP_DIR"
if [[ "${1:-}" == "--once" ]]; then
  backup
  exit 0
fi

log "daily at ${BACKUP_HOUR}:00 UTC, keeping ${BACKUP_KEEP_DAYS} days, into $BACKUP_DIR"
if [[ -z "$(find "$BACKUP_DIR" -maxdepth 1 -name 'knowbot-*.dump' -mmin -1440 -print -quit)" ]]; then
  backup || log "backup failed; retrying at the next scheduled time"
fi
while true; do
  now=$(date -u +%s)
  next=$(date -u -d "today ${BACKUP_HOUR}:00" +%s)
  (( next <= now )) && next=$(date -u -d "tomorrow ${BACKUP_HOUR}:00" +%s)
  sleep $(( next - now ))
  backup || log "backup failed; retrying at the next scheduled time"
done
