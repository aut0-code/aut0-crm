#!/bin/sh
# Boots the lane that factory-setup.sh prepared and serves it in the foreground.
# The lane contract, slots and guards are in factory-setup.sh.
set -eu
cd "$(dirname "$0")/.."
test -f dist/index.html || { echo "Missing build. Run the lane setup first." >&2; exit 1; }
lane=$(sh scripts/factory-setup.sh --preflight)
echo "$lane"
eval "$lane"
api_url=http://127.0.0.1:$api_port

target=.supabase-e2e/supabase
mkdir -p "$target"
node -e '
const [project, apiPort, appPort] = process.argv.slice(1);
const offset = apiPort - 54341;
process.stdout.write(
  require("node:fs").readFileSync("supabase/config.e2e.toml", "utf8")
    .replace(/^project_id = .*$/m, `project_id = "${project}"`)
    .replace(/\b5434\d\b/g, (port) => Number(port) + offset)
    .replaceAll(":5175", `:${appPort}`),
);' "$project_id" "$api_port" "$app_port" > "$target/config.toml"
cp -R supabase/migrations supabase/schemas supabase/functions supabase/templates "$target/"
cp supabase/seed.sql supabase/signing_keys.json "$target/"
sed "s|^SB_JWT_ISSUER=.*|SB_JWT_ISSUER=$api_url/auth/v1|" supabase/functions/.env > "$target/functions/.env"
npx --no-install supabase start --workdir .supabase-e2e >/dev/null ||
    { echo "Supabase failed to start for $project_id." >&2; exit 1; }
# --env-file keeps a value that is already set, so the lane URL wins over .env.e2e.
VITE_SUPABASE_URL=$api_url node --env-file=.env.e2e scripts/renderRuntimeConfig.ts dist/config.js
node -e '
global.window = {};
require("node:vm").runInThisContext(require("node:fs").readFileSync("dist/config.js", "utf8"));
const { supabaseUrl, supabasePublishableKey } = window._atomicCrmConfig;
if (supabaseUrl !== process.argv[1] || !supabasePublishableKey) throw Error("Nonlocal API");
' "$api_url"
exec npm run preview -- --host 127.0.0.1 --port "$app_port" --strictPort
