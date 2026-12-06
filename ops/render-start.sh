#!/bin/sh
# Render start command. With B2 configured: restore the database from the bucket when the disk has none, then run the API
# under Litestream so every write is replicated. Without it: just run the API (no backups) and say so loudly.
set -eu
API="npm run serve -w @autark/api"
if [ -z "${B2_BUCKET:-}" ] || [ -z "${B2_KEY_ID:-}" ] || [ -z "${B2_APP_KEY:-}" ] || [ -z "${B2_ENDPOINT:-}" ] || [ ! -x bin/litestream ]; then
  echo "WARNING: backups are OFF (B2_* settings or bin/litestream missing). A lost disk loses all data." >&2
  exec $API
fi
: "${DB_PATH:?DB_PATH must be an absolute path on the persistent disk}"
export B2_REGION="${B2_REGION:-us-west-004}"
if [ ! -f "$DB_PATH" ]; then
  echo "litestream: no database at $DB_PATH, restoring from the bucket if a replica exists"
  bin/litestream restore -config ops/litestream.yml -if-replica-exists "$DB_PATH"
fi
exec bin/litestream replicate -config ops/litestream.yml -exec "$API"
