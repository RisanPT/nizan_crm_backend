#!/usr/bin/env bash
# RESTORE TEST: proves a backup from backupDb.sh can be restored, by restoring it into a TEST database. It never touches the live one.
#
#   bash scripts/restoreDbTest.sh ~/Backups/teamn/crm-2026-12-01-0300.archive.gz
#       restores into mongodb://127.0.0.1:27099, database crm_restore
#   bash scripts/restoreDbTest.sh <archive> mongodb://127.0.0.1:27017 crm_restore_dec
#
# Safety:
#   - It refuses any Atlas address (mongodb.net or mongodb+srv) and any address that equals MONGO_URI in the backend .env.
#   - It writes only to <test database> (default crm_restore) and replaces only that database's collections.
# It passes when every collection and document count matches the .txt list saved next to the backup.
# Restoring onto the LIVE database after a disaster is a separate, deliberate step that this script will not do.
set -euo pipefail

ARCHIVE="${1:-}"
TARGET="${2:-mongodb://127.0.0.1:27099}"
DST="${3:-crm_restore}"
ENV_FILE="${ENV_FILE:-$(cd "$(dirname "$0")/.." && pwd)/.env}"

die() { echo "✖ $*" >&2; exit 1; }
ok() { echo "✔ $*"; }
# Hides the user and password in a connection address before it is printed.
redact() { printf '%s' "$1" | sed -E 's#(mongodb(\+srv)?://)[^@/[:space:]]*@#\1***@#g'; }

[ -n "$ARCHIVE" ] && [ -r "$ARCHIVE" ] || die "usage: restoreDbTest.sh <backup .archive.gz> [test address] [test database]"
command -v mongorestore >/dev/null 2>&1 || die "mongorestore is not installed (package: mongodb-database-tools)"

case "$TARGET" in
  *mongodb.net*|mongodb+srv://*) die "refusing: $(redact "$TARGET") looks like Atlas. Restore tests go to a test MongoDB only" ;;
esac
if [ -r "$ENV_FILE" ]; then
  LIVE="$(grep -E '^(export[[:space:]]+)?MONGO_URI=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '\r')"
  LIVE="${LIVE#\"}"; LIVE="${LIVE%\"}"; LIVE="${LIVE#\'}"; LIVE="${LIVE%\'}"
  [ "$TARGET" != "$LIVE" ] || die "refusing: that is the live database address"
fi

BASE="$(basename "$ARCHIVE")"
SRC="${BASE%%-*}"               # crm-2026-12-01-0300.archive.gz → crm
LIST="${ARCHIVE%.archive.gz}.txt"
[ "$DST" != "$SRC" ] || die "the test database must have a different name from the backed-up one ($SRC)"
case "$DST" in *[!A-Za-z0-9_-]*) die "unexpected test database name" ;; esac

LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT
echo "▶ restoring $BASE into $(redact "$TARGET"), database $DST"
# --drop applies to the renamed $DST collections only.
if ! mongorestore --uri="$TARGET" --gzip --archive="$ARCHIVE" --nsInclude="$SRC.*" --nsFrom="$SRC.*" --nsTo="$DST.*" \
      --drop --numParallelCollections=1 2>"$LOG"; then
  sed -E 's#(mongodb(\+srv)?://)[^@/[:space:]]*@#\1***@#g' "$LOG" | tail -20 >&2
  die "mongorestore failed"
fi
SUMMARY="$(grep -E 'document\(s\) restored successfully' "$LOG" | tail -1 | sed -E 's/^[^[:space:]]+[[:space:]]+//')"
echo "  $SUMMARY"
FAILED="$(printf '%s' "$SUMMARY" | sed -nE 's/.* ([0-9]+) document\(s\) failed.*/\1/p')"
[ "${FAILED:-0}" -eq 0 ] || die "$FAILED document(s) failed to restore"

if [ ! -r "$LIST" ]; then
  echo "⚠ no collection list ($LIST) beside the backup, so the counts were not compared"
  exit 0
fi
command -v mongosh >/dev/null 2>&1 || { echo "⚠ mongosh is not installed, so the counts were not compared"; exit 0; }

GOT="$(mongosh "$TARGET" --quiet --eval "
  const d = db.getSiblingDB('$DST');
  d.getCollectionInfos({ type: 'collection' }).map(c => c.name).sort()
    .forEach(n => print(n + ' ' + d.getCollection(n).countDocuments({})));" | sort)"
WANT="$(sort "$LIST")"
if [ "$GOT" = "$WANT" ]; then
  ok "restore test passed: $(wc -l <<<"$WANT" | tr -d ' ') collections, $(awk '{s += $2} END {print s + 0}' <<<"$WANT") documents, every count matches the backup's list"
else
  echo "✖ counts differ (< in the backup's list, > restored):" >&2
  diff <(echo "$WANT") <(echo "$GOT") >&2 || true
  exit 1
fi
