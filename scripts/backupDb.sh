#!/usr/bin/env bash
# DATABASE BACKUP: on the server, as ubuntu, no sudo. Each run makes one full backup of the live database.
#
#   bash ~/scripts/backupDb.sh
#
# Nightly from cron. Server time is UTC, so 21:30 UTC is 03:00 India time:
#   30 21 * * * bash /home/ubuntu/scripts/backupDb.sh >> /home/ubuntu/backups/backup.log 2>&1
#
# Steps:
#   1. Reads MONGO_URI from the backend's .env. The address is never printed and never put on the command line: it reaches mongodump
#      through a private config file that is deleted at the end.
#   2. Stops if less than MIN_FREE_MB is free on the disk, or if another backup is still running.
#   3. Runs mongodump into BACKUP_DIR/<db>-YYYY-MM-DD-HHMM.archive.gz. The file is written as .partial and renamed only when it is
#      complete and passes the gzip check. A .txt file beside it lists every collection with its document count; restoreDbTest.sh
#      compares against that list.
#   4. Deletes backups older than KEEP_DAYS. This runs only after today's backup succeeded, and the newest KEEP_MIN are always kept.
#   5. If BACKUP_S3_URI is set, also copies the new backup there (needs the aws CLI and credentials).
#
# Restore into a test database ONLY: scripts/restoreDbTest.sh.
# Settings: ENV_FILE, BACKUP_DIR, DB_NAME (only if MONGO_URI has no database in it), KEEP_DAYS (30), KEEP_MIN (7),
#           MIN_FREE_MB (1024), BACKUP_S3_URI, MONGODUMP_BIN.
set -euo pipefail
umask 077

ENV_FILE="${ENV_FILE:-$HOME/Nizan_ERP_CRM/backend/.env}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"
KEEP_DAYS="${KEEP_DAYS:-30}"
KEEP_MIN="${KEEP_MIN:-7}"
MIN_FREE_MB="${MIN_FREE_MB:-1024}"
MONGODUMP="${MONGODUMP_BIN:-mongodump}"

stamp() { date '+%Y-%m-%d %H:%M:%S %Z'; }
say() { echo "[$(stamp)] ▶ $*"; }
ok() { echo "[$(stamp)] ✔ $*"; }
die() { echo "[$(stamp)] ✖ $*" >&2; exit 1; }
# Hides the user and password in any connection address before it is printed or saved.
redact() { sed -E 's#(mongodb(\+srv)?://)[^@/[:space:]]*@#\1***@#g'; }

command -v "$MONGODUMP" >/dev/null 2>&1 || die "mongodump is not installed (package: mongodb-database-tools)"
[ -r "$ENV_FILE" ] || die "cannot read $ENV_FILE"

URI="$(grep -E '^(export[[:space:]]+)?MONGO_URI=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '\r')"
URI="${URI#\"}"; URI="${URI%\"}"; URI="${URI#\'}"; URI="${URI%\'}"
[ -n "$URI" ] || die "MONGO_URI is not set in $ENV_FILE"

# The database name comes from the address (…mongodb.net/crm?…). DB_NAME is used only when the address has none.
DB_IN_URI="$(printf '%s' "$URI" | sed -E 's#^[a-z+]+://[^/]*/?##; s#\?.*$##')"
DB="${DB_IN_URI:-${DB_NAME:-}}"
[ -n "$DB" ] || die "MONGO_URI has no database name in it; set DB_NAME"
case "$DB" in *[!A-Za-z0-9_-]*) die "unexpected database name in MONGO_URI" ;; esac

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# One backup at a time. A lock left by a crash or a reboot is cleared after 6 hours.
LOCK="$BACKUP_DIR/.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +360 2>/dev/null)" ]; then
    rmdir "$LOCK" 2>/dev/null || true
    mkdir "$LOCK" 2>/dev/null || die "another backup is running"
  else
    die "another backup is running (lock $LOCK)"
  fi
fi

NAME="$DB-$(date '+%Y-%m-%d-%H%M')"
FINAL="$BACKUP_DIR/$NAME.archive.gz"
PARTIAL="$FINAL.partial"
LIST="$BACKUP_DIR/$NAME.txt"
CONF="$(mktemp "$BACKUP_DIR/.dump-conf.XXXXXX")"
LOG="$(mktemp "$BACKUP_DIR/.dump-log.XXXXXX")"
cleanup() { rm -f "$CONF" "$LOG" "$PARTIAL"; rmdir "$LOCK" 2>/dev/null || true; }
trap cleanup EXIT

FREE_MB="$(df -Pm "$BACKUP_DIR" | awk 'NR==2 {print $4}')"
[ "${FREE_MB:-0}" -ge "$MIN_FREE_MB" ] || die "only ${FREE_MB} MB free in $BACKUP_DIR (need $MIN_FREE_MB); no backup taken"

# YAML single quotes: a ' inside the value is written twice.
printf "uri: '%s'\n" "$(printf '%s' "$URI" | sed "s/'/''/g")" > "$CONF"
DB_ARG=()
[ -n "$DB_IN_URI" ] || DB_ARG=(--db="$DB")

say "backing up database '$DB' to $FINAL"
START=$(date +%s)
# One collection at a time keeps memory low on the small server; secondaryPreferred reads from a copy, not the main node.
if ! nice -n 10 "$MONGODUMP" --config="$CONF" ${DB_ARG[@]+"${DB_ARG[@]}"} --readPreference=secondaryPreferred \
      --numParallelCollections=1 --gzip --archive="$PARTIAL" 2>"$LOG"; then
  redact < "$LOG" | tail -20 >&2
  die "mongodump failed; earlier backups were not touched"
fi
gzip -t "$PARTIAL" 2>/dev/null || die "the new backup failed its gzip check; earlier backups were not touched"
[ -s "$PARTIAL" ] || die "the new backup is empty; earlier backups were not touched"

# The collection list, e.g. "bookings 1234", taken from mongodump's own "done dumping crm.bookings (1234 documents)" lines.
redact < "$LOG" | sed -nE "s/.*done dumping $DB\.([^ ]+) \(([0-9]+) documents?\).*/\1 \2/p" | sort > "$LIST"
COLLECTIONS=$(wc -l < "$LIST" | tr -d ' ')
DOCS=$(awk '{s += $2} END {print s + 0}' "$LIST")
[ "$COLLECTIONS" -gt 0 ] || die "mongodump wrote no collections; earlier backups were not touched"

mv "$PARTIAL" "$FINAL"
chmod 600 "$FINAL" "$LIST"
SIZE="$(du -h "$FINAL" | cut -f1 | tr -d ' ')"
printf '%s %s %s collections %s documents\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$FINAL" "$COLLECTIONS" "$DOCS" > "$BACKUP_DIR/LAST_SUCCESS"
ok "backup done in $(( $(date +%s) - START ))s: $FINAL ($SIZE, $COLLECTIONS collections, $DOCS documents)"

# Older backups are deleted only now that today's one succeeded. The newest KEEP_MIN always stay.
# The names hold no spaces, so a plain listing is safe.
REMOVED=0
# shellcheck disable=SC2012
for f in $(ls -1t "$BACKUP_DIR"/"$DB"-*.archive.gz 2>/dev/null | tail -n +"$((KEEP_MIN + 1))"); do
  if [ -n "$(find "$f" -maxdepth 0 -mtime +"$KEEP_DAYS" 2>/dev/null)" ]; then
    rm -f "$f" "${f%.archive.gz}.txt"
    REMOVED=$((REMOVED + 1))
  fi
done
find "$BACKUP_DIR" -maxdepth 1 -name '*.partial' -mmin +360 -delete 2>/dev/null || true
[ "$REMOVED" -eq 0 ] || ok "deleted $REMOVED backup(s) older than $KEEP_DAYS days"

if [ -n "${BACKUP_S3_URI:-}" ]; then
  if command -v aws >/dev/null 2>&1 && aws s3 cp "$FINAL" "${BACKUP_S3_URI%/}/" --only-show-errors \
       && aws s3 cp "$LIST" "${BACKUP_S3_URI%/}/" --only-show-errors; then
    ok "copied to ${BACKUP_S3_URI%/}/"
  else
    echo "[$(stamp)] ⚠ the backup is saved on this server, but the copy to S3 failed" >&2
    exit 2
  fi
fi
