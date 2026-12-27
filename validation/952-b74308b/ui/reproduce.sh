#!/bin/bash
set -euo pipefail
set -x
cd /workspace/line
ref=b74308b154eb8789979682e227c6ad6f6f529b4f
git rev-parse "$ref"
mkdir -p /workspace/scratch/b74308b1-ui/source
git archive "$ref" | tar xf - -C /workspace/scratch/b74308b1-ui/source
cd /workspace/scratch/b74308b1-ui/source
ln -sfn /workspace/line/MemberWebsocket-dev/tests/browser/node_modules MemberWebsocket-dev/tests/browser/node_modules
export NODE_PATH=/workspace/lab/MemberWebsocket-dev/tests/integration/node_modules
dir=/workspace/scratch/b74308b1-ui
ADMIN_JOURNEY_FILTER='AC952-LINE-DELIVERY|BOOKING_LINE_REPLY_MEMBER_NOTICE' node --test --test-concurrency=1 MemberWebsocket-dev/tests/{mobilerun_reply_withdrawal,admin_human_inventory,native_root_booking_status_records,native_root_relay_sent_rooms,canonical_development_api}.test.js MemberWebsocket-dev/tests/integration/{booking_copy,admin_human_journeys}.cjs > "$dir/node.log" 2>&1
tail -9 "$dir/node.log"
cd MemberWebsocket-dev/tests/browser
./node_modules/.bin/playwright test --config="$dir/isolated.cjs" --workers=1 mobilerun-private-pair.spec.cjs admin-human.spec.cjs:2834 admin-human.spec.cjs:2870 > "$dir/chromium12.log" 2>&1
tail -3 "$dir/chromium12.log"
./node_modules/.bin/playwright test --config="$dir/isolated.cjs" --workers=1 mobilerun-legacy-contact.spec.cjs platform-access.spec.cjs:{2552,2610,3281,8282,8332,8397,8414,8441,8476,9409,9474,9497} > "$dir/chromium21.log" 2>&1
tail -3 "$dir/chromium21.log"
cd /workspace/scratch/b74308b1-ui
bash contracts.sh > contracts.log 2>&1
tail -8 contracts.log
