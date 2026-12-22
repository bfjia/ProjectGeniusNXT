#!/usr/bin/env bash
# Local preview at http://localhost:8788 (or: dev/start.sh <port>). Run it in WSL.
set -e
cd "$(dirname "$0")"
command -v wrangler >/dev/null || export PATH="$HOME/.nvm/versions/node/v24.16.0/bin:$PATH"

# Keep Wrangler itself from contacting Cloudflare
export WRANGLER_SEND_METRICS=false CLOUDFLARE_CF_FETCH_ENABLED=false
exec wrangler dev --local --ip 127.0.0.1 --port "${1:-8788}"
