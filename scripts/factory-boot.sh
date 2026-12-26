#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# This lane requires a disposable Docker daemon. Never remove an existing stack.
test -f dist/index.html || { echo "Missing build. Run the lane setup first." >&2; exit 1; }
if [ -n "${VITE_SUPABASE_URL:-}${SERVICE_ROLE_KEY:-}${SUPABASE_SERVICE_ROLE_KEY:-}${SUPABASE_DB_URL:-}" ]; then
    echo "Use a clean, isolated lane without injected database settings." >&2
    exit 1
fi
containers=$(docker ps -a --filter name=atomic-crm-e2e --format '{{.Names}}')
if [ -n "$containers" ]; then
    echo "Existing e2e stack found. Provide a fresh lane." >&2
    exit 1
fi
# Fresh staging directory, copied from the upstream harness. No reset or stop of other containers.
test ! -e .supabase-e2e || { echo "Expected a fresh checkout" >&2; exit 1; }
target=.supabase-e2e/supabase
mkdir -p "$target"
cp supabase/config.e2e.toml "$target/config.toml"
cp -R supabase/migrations supabase/schemas supabase/functions supabase/templates "$target/"
cp supabase/seed.sql supabase/signing_keys.json "$target/"
sed 's|^SB_JWT_ISSUER=.*|SB_JWT_ISSUER=http://127.0.0.1:54341/auth/v1|' supabase/functions/.env > "$target/functions/.env"
npx --no-install supabase start --workdir .supabase-e2e >/dev/null
make config-e2e
node -e 'global.window={};require("node:vm").runInThisContext(require("node:fs").readFileSync("dist/config.js","utf8"));if(window._atomicCrmConfig.supabaseUrl!=="http://127.0.0.1:54341")throw Error("Nonlocal API")'
exec npm run preview -- --host 127.0.0.1 --port 5175 --strictPort
