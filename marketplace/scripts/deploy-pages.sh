#!/usr/bin/env bash
# Build the mainnet site and upload it to Cloudflare Pages.
#
#   marketplace/scripts/deploy-pages.sh            # production (mingomart.nakamingos.io)
#   marketplace/scripts/deploy-pages.sh preview    # a preview URL only
#
# Needs `yarn wrangler login` (run from marketplace/) once on this machine.
set -euo pipefail

PROJECT="${PAGES_PROJECT:-mingomart}"
# Match this project's Cloudflare Pages production branch (and the indexer deployment branch).
BRANCH="${PAGES_PRODUCTION_BRANCH:-development}"
[[ "${1:-}" == "preview" ]] && BRANCH=preview

cd "$(dirname "$0")/.."
yarn build:mainnet
OUT="$(ls -td dist/mingo-mart-mainnet_* | head -1)"
echo "Deploying $OUT to Cloudflare Pages project \"$PROJECT\" (branch $BRANCH)"
yarn wrangler pages deploy "$OUT" --project-name "$PROJECT" --branch "$BRANCH" --commit-dirty=true
