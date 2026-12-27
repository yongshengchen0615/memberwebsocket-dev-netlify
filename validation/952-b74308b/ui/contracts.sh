cd /workspace/scratch/b74308b1-ui/source/MemberWebsocket-dev
export NODE_PATH=/workspace/lab/MemberWebsocket-dev/tests/integration/node_modules
node --test --test-concurrency=1 tests/{snapshot_group_review,mobilerun_recognition_admin,mobilerun_recognition_cycle,mobilerun_oa_submission}.test.js
