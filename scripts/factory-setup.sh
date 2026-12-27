#!/bin/sh
# Local lane contract.
#
# A lane is one fresh checkout with Node 24, a private Docker daemon and
# FACTORY_LANE_SLOT=N (0-9, default 0). Give each lane on a host its own
# checkout and slot. The slot isolates its Supabase containers and data volume.
#
#   factory-setup.sh              guards, npm ci from package-lock.json, Playwright
#                                 browser, build
#   factory-setup.sh --preflight  guards only, then print the lane as KEY=value
#   factory-boot.sh               guards, Supabase API at 127.0.0.1:54341+20N,
#                                 loopback dist/config.js, app on 127.0.0.1:5175+N
#
# A failed guard exits non-zero before any write. Nothing here stops, resets or
# removes an existing stack.
set -eu
cd "$(dirname "$0")/.."

fail() {
    echo "$1" >&2
    exit 1
}

node -e 'if (process.versions.node.split(".")[0] !== "24") process.exit(1)' || fail "Use Node 24."

lane_slot=${FACTORY_LANE_SLOT:-0}
case "$lane_slot" in
    [0-9]) ;;
    *) fail "FACTORY_LANE_SLOT must be a single digit, 0 to 9." ;;
esac
project_id=atomic-crm-e2e
[ "$lane_slot" = 0 ] || project_id=atomic-crm-e2e-lane-$lane_slot
port_base=$((54340 + 20 * lane_slot))
api_port=$((port_base + 1))
app_port=$((5175 + lane_slot))

for name in VITE_SUPABASE_URL VITE_SB_PUBLISHABLE_KEY SERVICE_ROLE_KEY SUPABASE_SERVICE_ROLE_KEY \
    SUPABASE_DB_URL SUPABASE_URL SUPABASE_ACCESS_TOKEN SUPABASE_PROJECT_ID; do
    eval "value=\${$name:-}"
    [ -z "$value" ] || fail "$name is set. Use a clean, isolated lane without injected database settings."
done
# Reports names only, because a refused value may hold credentials.
node -e '
const isLoopback = (host) => /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i.test(host);
const isLocalUrl = (value) =>
  URL.canParse(value) && isLoopback(new URL(value).hostname) && !/[?&]host(addr)?=/i.test(value);
const isHostedVariable = ([name, value]) => {
  if (/^postgres[^:]*:\/\//i.test(value)) return !isLocalUrl(value);
  if (!value || !/SUPABASE|DATABASE|POSTGRES|^PG|^(DB|SB|S3|VITE)_/.test(name)) return false;
  if (/HOST(ADDR)?$/.test(name)) return !value.startsWith("/") && !isLoopback(value);
  return (/UR[LI]$/.test(name) || value.includes("://")) && !isLocalUrl(value);
};
const hasHostedUrl = (file) =>
  require("node:fs").readFileSync(file, "utf8")
    .replace(/^\s*#.*$/gm, "")
    .match(/[a-z][a-z\d+.-]*:\/\/[^\s"\x27]*/gi)
    ?.some((url) => !isLocalUrl(url));
const hosted = [
  ...Object.entries(process.env).filter(isHostedVariable).map(([name]) => name),
  ...process.argv.slice(1).filter(hasHostedUrl),
];
if (hosted.length) {
  console.error(`Hosted endpoint in ${hosted.join(", ")}. A lane only uses loopback endpoints.`);
  process.exit(1);
}' .env.e2e supabase/config.e2e.toml supabase/functions/.env
for file in .env .env.local .env.production .env.production.local; do
    test ! -e "$file" || fail "$file exists and the build would read it. Use a fresh checkout."
done

command -v docker >/dev/null || fail "Docker is not installed."
docker info >/dev/null 2>&1 || fail "Docker daemon unreachable. This lane needs a private one."
test ! -e .supabase-e2e || fail ".supabase-e2e exists. Use a fresh checkout."
stacks=$(docker ps -a --format '{{.Names}}' && docker volume ls --format '{{.Name}}') ||
    fail "Cannot list Docker containers and volumes."
if echo "$stacks" | grep -q "_$project_id\$"; then
    fail "Existing $project_id stack or data volume found. Provide a fresh lane or another FACTORY_LANE_SLOT."
fi
# Docker publishes the stack ports on every host address, so a listener on any of
# them blocks the lane. The preview binds 127.0.0.1 only.
node -e '
const [base, app] = process.argv.slice(1).map(Number);
const dockerPorts = Array.from({ length: 10 }, (_, i) => base + i);
const probes = [[app, "127.0.0.1"], ...dockerPorts.flatMap((port) => [[port, "0.0.0.0"], [port, "::"]])];
for (const [port, host] of probes) {
  const server = require("node:net").createServer();
  server.once("error", ({ code }) => {
    // A host without IPv6 fails the "::" probe with another code.
    if (host === "::" && code !== "EADDRINUSE") return;
    console.error(`Port ${port} is unavailable (${code}). Provide a fresh lane or another FACTORY_LANE_SLOT.`);
    process.exit(1);
  });
  server.listen({ port, host, ipv6Only: host === "::" }, () => server.close());
}' "$port_base" "$app_port"

revision=$(git --no-optional-locks describe --always --dirty --exclude='*' 2>/dev/null) || revision=unknown
cat <<LANE
lane_slot=$lane_slot
project_id=$project_id
api_port=$api_port
app_port=$app_port
revision=$revision
LANE
[ "${1:-}" != --preflight ] || exit 0

HUSKY=0 npm ci --no-audit --no-fund
npx --no-install playwright install chromium-headless-shell
# vite.config.ts opens the bundle report in a browser unless NODE_ENV=CI, and the
# build dies where there is none. Vite would also build React in development mode
# under that value, so only the config load sees it.
cat > node_modules/.factory-vite.config.mjs <<'CONFIG'
process.env.NODE_ENV = "CI";
const { default: config } = await import("../vite.config.ts");
process.env.NODE_ENV = "production";
export default config;
CONFIG
npm run build -- --config node_modules/.factory-vite.config.mjs
