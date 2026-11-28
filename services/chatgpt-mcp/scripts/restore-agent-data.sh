#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <R2 object key of the .tar.gz backup>" >&2
  exit 2
fi

: "${AGENT_DATA_DIR:?AGENT_DATA_DIR is required}"
: "${R2_ENDPOINT:?R2_ENDPOINT is required}"
: "${R2_BUCKET:?R2_BUCKET is required}"
: "${AWS_ACCESS_KEY_ID:?AWS_ACCESS_KEY_ID is required}"
: "${AWS_SECRET_ACCESS_KEY:?AWS_SECRET_ACCESS_KEY is required}"

KEY="$1"
DATA_DIR="$(realpath -m "$AGENT_DATA_DIR")"
PARENT_DIR="$(dirname "$DATA_DIR")"
BASE_DIR="$(basename "$DATA_DIR")"
WORK_DIR="$(mktemp -d)"
ARCHIVE="$WORK_DIR/backup.tar.gz"

cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT

aws s3 cp "s3://$R2_BUCKET/$KEY" "$ARCHIVE" --endpoint-url "$R2_ENDPOINT" --region auto
aws s3 cp "s3://$R2_BUCKET/$KEY.sha256" "$ARCHIVE.sha256" --endpoint-url "$R2_ENDPOINT" --region auto
EXPECTED_SHA="$(awk '{print $1}' "$ARCHIVE.sha256")"
ACTUAL_SHA="$(sha256sum "$ARCHIVE" | awk '{print $1}')"
if [[ -z "$EXPECTED_SHA" || "$EXPECTED_SHA" != "$ACTUAL_SHA" ]]; then
  echo "Backup checksum validation failed." >&2
  exit 1
fi

mkdir "$WORK_DIR/extracted"
tar -xzf "$ARCHIVE" -C "$WORK_DIR/extracted" --no-same-owner
if [[ ! -d "$WORK_DIR/extracted/$BASE_DIR" ]]; then
  echo "Backup does not contain the expected directory: $BASE_DIR" >&2
  exit 1
fi

if [[ -e "$DATA_DIR" ]]; then
  SAVED="$DATA_DIR.pre-restore.$(date -u +%Y%m%dT%H%M%SZ)"
  mv "$DATA_DIR" "$SAVED"
  echo "Previous data preserved at: $SAVED"
fi
mv "$WORK_DIR/extracted/$BASE_DIR" "$DATA_DIR"
echo "Restore completed to: $DATA_DIR"
