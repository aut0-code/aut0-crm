#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
node -e 'if (process.versions.node.split(".")[0] !== "24") throw Error("Use Node 24")'
docker info >/dev/null
HUSKY=0 npm ci --no-audit --no-fund
npx --no-install playwright install chromium-headless-shell
npm run build
