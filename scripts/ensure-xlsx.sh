#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

STORE_DIR="node_modules/.bun/xlsx@https+++cdn.sheetjs.com+xlsx-0.20.3+xlsx-0.20.3.tgz/node_modules/xlsx"
XLSX_URL="https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz"

relink() {
  ln -sfn "$ROOT/$STORE_DIR" node_modules/xlsx
  mkdir -p apps/backend/node_modules
  ln -sfn "../../../$STORE_DIR" apps/backend/node_modules/xlsx
}

if [ -f "$STORE_DIR/package.json" ]; then
  relink
  [ -f node_modules/xlsx/package.json ] && exit 0
fi

echo "[ensure-xlsx] xlsx missing from the bun store — fetching $XLSX_URL" >&2
TARBALL="$(mktemp)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$TARBALL" "$STAGE"' EXIT

curl -fsSL --max-time 120 -o "$TARBALL" "$XLSX_URL"
tar -xzf "$TARBALL" -C "$STAGE" --strip-components=1
if [ ! -f "$STAGE/package.json" ]; then
  echo "[ensure-xlsx] extracted tarball has no package.json — aborting" >&2
  exit 1
fi

rm -rf "$STORE_DIR"
mkdir -p "$(dirname "$STORE_DIR")"
mv "$STAGE" "$STORE_DIR"
trap 'rm -f "$TARBALL"' EXIT
relink

echo "[ensure-xlsx] xlsx repaired ($(grep -o '\"version\": *\"[^\"]*\"' "$STORE_DIR/package.json" | head -1))" >&2
