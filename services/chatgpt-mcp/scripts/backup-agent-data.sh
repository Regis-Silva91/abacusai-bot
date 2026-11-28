#!/usr/bin/env bash
set -euo pipefail

: "${AGENT_DATA_DIR:?AGENT_DATA_DIR is required}"
: "${R2_ENDPOINT:?R2_ENDPOINT is required}"
: "${R2_BUCKET:?R2_BUCKET is required}"
: "${AWS_ACCESS_KEY_ID:?AWS_ACCESS_KEY_ID is required}"
: "${AWS_SECRET_ACCESS_KEY:?AWS_SECRET_ACCESS_KEY is required}"

DATA_DIR="$(realpath "$AGENT_DATA_DIR")"
PARENT_DIR="$(dirname "$DATA_DIR")"
BASE_DIR="$(basename "$DATA_DIR")"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK_DIR="$(mktemp -d)"
ARCHIVE="$WORK_DIR/abacus-agent-data-$STAMP.tar.gz"
KEY="${R2_PREFIX:-abacusai-bot}/$STAMP/$(basename "$ARCHIVE")"

cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT

if [[ ! -d "$DATA_DIR" ]]; then
  echo "AGENT_DATA_DIR does not exist: $DATA_DIR" >&2
  exit 1
fi

tar -czf "$ARCHIVE" -C "$PARENT_DIR" "$BASE_DIR"
sha256sum "$ARCHIVE" > "$ARCHIVE.sha256"

aws s3 cp "$ARCHIVE" "s3://$R2_BUCKET/$KEY" --endpoint-url "$R2_ENDPOINT" --region auto
aws s3 cp "$ARCHIVE.sha256" "s3://$R2_BUCKET/$KEY.sha256" --endpoint-url "$R2_ENDPOINT" --region auto

echo "Backup uploaded: s3://$R2_BUCKET/$KEY"
