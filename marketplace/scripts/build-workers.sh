#!/usr/bin/env bash
# Build a fixed Workers asset directory without changing a running local Vite environment.
set -euo pipefail
cd "$(dirname "$0")/.."

BUILD_OUT_DIR=dist/site yarn build:mainnet
# Workers handles deep links itself, without the Pages catch-all rewrite.
rm -f dist/site/_routes.json dist/site/_redirects
