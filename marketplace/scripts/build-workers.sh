#!/usr/bin/env bash
# Build a fixed Workers asset directory without changing a running local Vite environment.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE=src/environments/environment.ts
BACKUP=""
if [[ -f "$ENV_FILE" ]]; then
  BACKUP="$(mktemp)"
  cp "$ENV_FILE" "$BACKUP"
fi
restore() {
  if [[ -n "$BACKUP" ]]; then cp "$BACKUP" "$ENV_FILE"; rm -f "$BACKUP"; fi
}
trap restore EXIT

BUILD_OUT_DIR=dist/site yarn build:mainnet
# Workers uses assets.not_found_handling instead of the Pages catch-all rewrite.
rm -f dist/site/_routes.json dist/site/_redirects
