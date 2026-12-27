#!/bin/sh
# Proves that the committed checkout installs, builds and boots on a local lane.
# The lane contract, slots and guards are in factory-setup.sh.
#
#   CHECK_LOCAL_CRM_TIMEOUT  seconds to wait for both endpoints, 0 to 99999
#                            (default 600)
#
# Prints one KEY=value evidence block on stdout, on failure too. It never holds
# keys, refused URLs or raw logs. Exit codes:
#   0  both endpoints healthy and /config.js points at this lane
#   1  unexpected error
#   2  refused before install: uncommitted changes, bad timeout, a lane guard or
#      another run's claim on this checkout or slot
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
checkout_claim=
slot_claim=
teardown=not-started

fail() {
    trap '' HUP INT TERM
    failure=$2
    echo "$3" >&2
    exit "$1"
}

# Boot's guards cannot see a run that is between its own guards and its first
# write, so two runs could both boot and then tear down each other's stack. ln
# creates the claim in one step, and the link target names the run that owns it.
claim() {
    ln -sn "${scratch##*/}" "$1" 2>/dev/null ||
        fail 2 lane:claimed "Another run holds this lane. If none is alive, delete $1."
}

release_claims() {
    for path in "$checkout_claim" "$slot_claim"; do
        [ "$(readlink "$path")" != "${scratch##*/}" ] || rm -f "$path"
    done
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
    boot_pid=$!
    [ -n "$boot_pid" ] || return 0
    teardown=failed
    kill "$boot_pid" 2>/dev/null
    wait "$boot_pid" 2>/dev/null
    # 0 means the boot group is gone. These signals only kill the supervisor
    # before it starts boot.
    case $? in
        0 | 129 | 130 | 143) ;;
        *) return 0 ;;
    esac
    boot_owns_lane || { teardown=not-started; return 0; }
    if [ -e .supabase-e2e/supabase/config.toml ]; then
        npx --no-install supabase stop --workdir .supabase-e2e --no-backup >/dev/null 2>&1 || return 0
    fi
    rm -rf .supabase-e2e && lane_is_clean && teardown=stopped
}

finish() {
    exit_code=$?
    trap '' HUP INT TERM
    trap - EXIT
    set +eu
    [ "$exit_code" = 0 ] || failure=${failure:-unexpected}
    tear_down_lane
    [ -z "$scratch" ] || [ "$teardown" = failed ] || release_claims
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

interrupted() {
    trap '' HUP INT TERM
    failure=interrupted
    exit "$1"
}
trap finish EXIT
trap 'interrupted 129' HUP
trap 'interrupted 130' INT
trap 'interrupted 143' TERM

timeout=${CHECK_LOCAL_CRM_TIMEOUT:-600}
case "$timeout" in
    # Shells read a leading zero as octal and disagree on overflow.
    *[!0-9]* | 0?* | ??????*)
        fail 2 timeout:invalid "CHECK_LOCAL_CRM_TIMEOUT must be 0 to 99999 without leading zeros."
        ;;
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
checkout_claim=$(git rev-parse --absolute-git-dir)/check-local-crm.claim
# Slots are shared by every checkout on the host, so this ignores TMPDIR.
slot_claim=/tmp/check-local-crm-$project_id.claim
claim "$checkout_claim"
claim "$slot_claim"
sh scripts/factory-setup.sh >"$scratch/setup.log" 2>&1 ||
    fail 3 setup:failed "Setup failed. Run sh scripts/factory-setup.sh to see why."

# Boot gets its own process group, because killing npm alone can leave Vite
# holding the port. sh cannot do this portably: dash has no job control without
# a terminal, and macOS has no setsid.
# It exits 0 only when no process is left in that group. Handlers come before the
# spawn, so no signal can orphan boot, and repeated signals change nothing.
node -e '
let boot;
let polls = 0;
const signalGroup = () => {
  const signal = { 0: "SIGTERM", 40: "SIGKILL" }[polls] ?? 0;
  if (polls++ === 60) process.exit(1);
  try {
    process.kill(-boot.pid, signal);
  } catch ({ code }) {
    if (code === "ESRCH") process.exit(0);
  }
};
const stop = () => {
  if (polls > 0) return;
  signalGroup();
  setInterval(signalGroup, 250);
};
for (const event of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(event, stop);
boot = require("node:child_process").spawn("sh", ["scripts/factory-boot.sh"], {
  detached: true,
  stdio: "inherit",
});
boot.once("exit", stop);
' </dev/null >"$scratch/boot.log" 2>&1 &

probe() {
    curl -s -o /dev/null -w '%{http_code}' --max-time 5 --noproxy '*' "$1" ||
        echo " curl_exit=$?"
}
deadline=$(($(date +%s) + timeout))
while :; do
    api_code=$(probe "$api_url/auth/v1/health")
    app_code=$(probe "$app_url/")
    api_health="$api_url/auth/v1/health $api_code"
    app_health="$app_url/ $app_code"
    kill -0 "$!" 2>/dev/null ||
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
  if (response.status !== 200) process.exit(1);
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
trap '' HUP INT TERM
