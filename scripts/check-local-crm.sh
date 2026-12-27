#!/bin/sh
# Proves that the committed checkout installs, builds and boots on a local lane.
# The lane contract, slots and guards are in factory-setup.sh.
#
#   CHECK_LOCAL_CRM_TIMEOUT  seconds to wait for both endpoints (default 600)
#
# Prints one KEY=value evidence block on stdout, on failure too. It never holds
# keys, refused URLs or raw logs. Exit codes:
#   0  both endpoints healthy and /config.js points at this lane
#   1  unexpected error
#   2  refused before any write: uncommitted changes, bad timeout or a lane guard
#   3  install or build failed
#   4  boot exited, or an endpoint stayed unhealthy
#   5  /config.js is missing or points outside this lane
#   6  teardown left something behind
#   129, 130, 143  interrupted by HUP, INT or TERM
set -eu
cd "$(dirname "$0")/.."

started_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
failure=
commit=unknown
fixture=unknown
lane_slot=unknown
api_health=unchecked
app_health=unchecked
config_url=
scratch=
boot_pid=
teardown=not-started

fail() {
    failure=$2
    echo "$3" >&2
    exit "$1"
}

# Boot prints the lane only after its own guards pass. Without that line, a stack
# in this slot belongs to someone else.
boot_owns_lane() {
    grep -qx "project_id=$project_id" "$scratch/boot.log"
}

lane_is_clean() {
    sh scripts/factory-setup.sh --preflight >/dev/null
}

tear_down_lane() {
    [ -n "$boot_pid" ] || return 0
    kill "$boot_pid" 2>/dev/null
    wait "$boot_pid" 2>/dev/null
    boot_owns_lane || return 0
    teardown=failed
    if [ -e .supabase-e2e/supabase/config.toml ]; then
        npx --no-install supabase stop --workdir .supabase-e2e --no-backup >/dev/null 2>&1 || return 0
    fi
    rm -rf .supabase-e2e && lane_is_clean && teardown=stopped
}

finish() {
    exit_code=$?
    trap - EXIT
    trap '' HUP INT TERM
    set +e
    [ "$exit_code" = 0 ] || failure=${failure:-unexpected}
    tear_down_lane
    [ -z "$scratch" ] || rm -rf "$scratch"
    if [ "$teardown" = failed ]; then
        exit_code=6
        failure=${failure:+$failure,}teardown:failed
        echo "Teardown failed. Lane slot $lane_slot still holds part of this run." >&2
    fi
    result=PASS
    [ "$exit_code" = 0 ] || result=FAIL
    echo "check=local-crm-boot"
    echo "result=$result"
    echo "exit_code=$exit_code"
    [ -z "$failure" ] || echo "failure=$failure"
    echo "revision=$commit"
    echo "fixture=$fixture"
    echo "node=$(node -v 2>/dev/null || echo missing)"
    echo "lane_slot=$lane_slot"
    echo "api_health=$api_health"
    echo "app=$app_health"
    [ -z "$config_url" ] || echo "config_supabase_url=$config_url"
    echo "teardown=$teardown"
    echo "started_at=$started_at"
    echo "finished_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    exit "$exit_code"
}
trap finish EXIT
trap 'failure=interrupted; exit 129' HUP
trap 'failure=interrupted; exit 130' INT
trap 'failure=interrupted; exit 143' TERM

timeout=${CHECK_LOCAL_CRM_TIMEOUT:-600}
case "$timeout" in
    *[!0-9]*) fail 2 timeout:invalid "CHECK_LOCAL_CRM_TIMEOUT must be a whole number of seconds." ;;
esac
changes=$(git status --porcelain --untracked-files=normal) && commit=$(git rev-parse HEAD) &&
    fixture=supabase/seed.sql@$(git rev-parse HEAD:supabase/seed.sql) ||
    fail 2 tree:unknown "Not a git checkout of this project."
[ -z "$changes" ] || fail 2 tree:dirty "Uncommitted changes. Evidence must match one commit."
lane=$(sh scripts/factory-setup.sh --preflight) || fail 2 lane:refused "The lane guards refused this lane."
eval "$lane"
api_url=http://127.0.0.1:$api_port
app_url=http://127.0.0.1:$app_port

scratch=$(mktemp -d "${TMPDIR:-/tmp}/check-local-crm.XXXXXX")
sh scripts/factory-setup.sh >"$scratch/setup.log" 2>&1 ||
    fail 3 setup:failed "Setup failed. Run sh scripts/factory-setup.sh to see why."

# Boot gets its own process group, because killing npm alone can leave Vite
# holding the port. sh cannot do this portably: dash has no job control without
# a terminal, and macOS has no setsid.
node -e '
const boot = require("node:child_process").spawn("sh", ["scripts/factory-boot.sh"], {
  detached: true,
  stdio: "inherit",
});
const stop = () => {
  let polls = 60;
  const signalGroup = () => {
    const signal = { 60: "SIGTERM", 20: "SIGKILL" }[polls] ?? 0;
    if (polls-- === 0) process.exit(1);
    try {
      process.kill(-boot.pid, signal);
    } catch {
      process.exit(1);
    }
  };
  signalGroup();
  setInterval(signalGroup, 250);
};
for (const event of ["SIGHUP", "SIGINT", "SIGTERM"]) process.once(event, stop);
boot.once("exit", stop);
' </dev/null >"$scratch/boot.log" 2>&1 &
boot_pid=$!

probe() {
    curl -s -o /dev/null -w '%{http_code}' --max-time 5 --noproxy '*' "$1" || true
}
deadline=$(($(date +%s) + timeout))
while :; do
    api_code=$(probe "$api_url/auth/v1/health")
    app_code=$(probe "$app_url/")
    api_health="$api_url/auth/v1/health $api_code"
    app_health="$app_url/ $app_code"
    kill -0 "$boot_pid" 2>/dev/null ||
        fail 4 boot:exited "Boot exited early. Run sh scripts/factory-boot.sh to see why."
    [ "$api_code $app_code" != "200 200" ] || break
    if [ "$(date +%s)" -ge "$deadline" ]; then
        [ "$api_code" = 200 ] || fail 4 api:unhealthy "The API was not healthy within ${timeout}s."
        fail 4 app:unhealthy "The app was not healthy within ${timeout}s."
    fi
    sleep 2
done

serves_local_config() {
    node -e '
const [app, api] = process.argv.slice(1);
const main = async () => {
  const response = await fetch(`${app}/config.js`, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const window = {};
  require("node:vm").runInNewContext(await response.text(), { window }, { timeout: 1000 });
  const { supabaseUrl, ...others } = window._atomicCrmConfig;
  if (supabaseUrl !== api || JSON.stringify(others).includes("://")) process.exit(1);
};
main().catch(() => process.exit(1));
' "$app_url" "$api_url"
}
serves_local_config || fail 5 config:nonlocal "/config.js is missing or points outside this lane."
config_url=$api_url
