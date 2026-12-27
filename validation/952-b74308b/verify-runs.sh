#!/bin/bash
set -eu
: "${PYTHON:?Supply interpreter}" "${LINE_OCR_MODEL:?Supply model dir}"
E="$(cd "$(dirname "$0")" && pwd)"
test "$(git rev-parse HEAD)" = b74308b154eb8789979682e227c6ad6f6f529b4f
sha256sum --quiet -c "$E/sources.sha256"
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MAGICK_THREAD_LIMIT=1
unset ROOM WITHHOLD DELAYED
function run_check {
    local name=$1 rc=0
    shift
    {
        git rev-parse HEAD
        date -u -Iseconds
        printf '%q ' "$@"
        printf '\n'
        node --version
        "$@" || rc=$?
        echo exit_code=$rc
        date -u -Iseconds
    } > "$E/logs/$name-$round.log" 2>&1
    printf '%s-%s -> %d\n' "$name" "$round" "$rc"
    return $rc
}
function run_slice {
    for round in 2 3; do
        case "$1" in
          1) run_check dispatch node --liftoff-only --test "$E/dispatch.cjs"
             run_check delayed env DELAYED=1 node --liftoff-only --test "$E/dispatch.cjs";;
          2) run_check three node --liftoff-only --test "$E/three.cjs"
             run_check withhold env WITHHOLD=1 node --liftoff-only --test "$E/three.cjs";;
          3) for room in CAB CA; do run_check room-$room env ROOM=$room node --liftoff-only --test "$E/three.cjs"; done;;
          4) for room in B CABB; do run_check room-$room env ROOM=$room node --liftoff-only --test "$E/three.cjs"; done;;
        esac
    done
}
ids=()
for i in 1 2 3 4; do run_slice "$i" & ids+=($!); done
status=0
for i in "${ids[@]}"; do wait "$i" || status=1; done
exit "$status"
