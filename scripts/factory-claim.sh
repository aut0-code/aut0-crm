# Sourced by check-local-crm.sh and factory-boot.sh after they load the lane.
#
# The lane guards cannot see a run that has passed them but has no stack yet. So
# a run claims its checkout and slot before it boots, and keeps both claims at
# least until its stack is visible to the guards. ln creates a claim in one step,
# and the link target names the run that holds it.
checkout_claim=.factory-lane.lock
# Slots are shared by every checkout on the host, so this ignores TMPDIR.
slot_claim=/tmp/check-local-crm-$project_id.claim

claim_lane() {
    for claim in "$checkout_claim" "$slot_claim"; do
        ln -sn "$1" "$claim" 2>/dev/null || {
            echo "Another run holds this lane. If none is alive, delete $claim." >&2
            return 1
        }
    done
}

holds_lane() {
    [ -n "$1" ] && [ "$(readlink "$checkout_claim")" = "$1" ] && [ "$(readlink "$slot_claim")" = "$1" ]
}

release_lane() {
    for claim in "$checkout_claim" "$slot_claim"; do
        [ "$(readlink "$claim")" != "$1" ] || rm -f "$claim"
    done
}
