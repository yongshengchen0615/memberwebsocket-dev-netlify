# #952 來源核對與跨語言測試

`b74308b154eb8789979682e227c6ad6f6f529b4f` 以 git archive 匯出，測試程式與 SQL 逐檔對照 Git。執行環境為 Linux x86-64，Python 3.12.14、Node v24.22.3、Mobilerun Core 2.0.0、SDK 6.8.2、OpenCV 5.1.0.95 及 PaddleOCR 官方 PP-OCRv5_mobile_rec 模型。

開始於 Sun Dec 27 15:02:23 UTC 2026，結束於 Sun Dec 27 15:04:04 UTC 2026。三輪合計 Python 90/90、Node 3/3，沒有略過項目。各輪獨立執行，未修改驗證規則或逾時設定。

| 輪次 | Python | Python 計時 | Node | Node 計時 | 結束碼 |
|---|---|---|---|---|---|
| 1 | 30/30 | 9.905 秒 | 1/1 | 26.260 秒 | 0、0 |
| 2 | 30/30 | 6.843 秒 | 1/1 | 18.785 秒 | 0、0 |
| 3 | 30/30 | 6.494 秒 | 1/1 | 22.862 秒 | 0、0 |

每輪 Node 測試透過本機管線依序啟動八個 Python 行程，包含正向和負向案例。總時間不可用來推估單次網路請求延遲。測試替身提供 SDK HTTP 傳輸、裝置、帳本、離機前遮蔽及兩圖原生事件紀錄。實際執行 SDK、CPU 推論、WSGI 雙向簽驗和 Edge 分類。這份檢查僅靜態核對 SQL，未連接資料庫、外部網路、真機或會員資料。

## 三層資料交換

- SQL worker 第 437–443、467–476 行與 processor.py 第 19–71 行對應。送件回執查詢使用 8 個欄位。觀察請求在此基礎上僅增加 operationId、expiresAt、originKey，合計 11 個。傳入任何舊明文識別欄位皆拒絕。
- 完整事件 UUID 決定送件身分，十碼只用於畫面比對。Python 從原始任務帳本重新取得 accountId、roomId、nativeId、receiptId，重算摘要後移除 originKey，以 14 個欄位建立內部許可。缺回執、換事件、四個識別欄位任一不符，均在裝置存取之前拒絕。
- Python 第 26–30 行、recognition.mjs 第 58–80 行、SQL worker 第 259–265 行使用相同欄位順序，採 UTF-8、單一 LF 分隔、無尾端換行及 SHA-256。Edge 會核對觀察回應中的四個識別欄位，僅在驗證通過時交由 SQL 於當次交易重新核對。新增的原件表不含這四個明文欄位。來源摘要只有比對功能，不能替代獨立原件證明。
- line_reply.py 第 218–249、319–339 行，recognition.mjs 第 50–80 行和 SQL worker 第 269–282、474–482 行皆驗證兩張圖的原始位元組、角色、原生影格、回覆、操作及事件。拒絕影格或圖像摘要重複。兩側各 160,000 像素與 SQL 限長識別欄位的 Python JSON 估算為 1,282,747 位元組，小於 Edge 上限 1,284,096。
- SQL worker 第 39–109、144–255 行依原始會員請求及會員識別判斷資格。正常取消、撤權或路由更新會嘗試於同交易清除來源與收件人比對值。若遇到鎖或錯誤，清除工作可能延至維護排程。用於去重的摘要與尚未到期的操作狀態仍會保留。

## 接線限制

核發 18 秒授權需 Python 與 SQL 時鐘同步及 UTC 回傳。Edge 限制 ready、receipt 最長 2.5 秒，observe 最長 16.5 秒。Python 在第一幀取回後重驗到點擊前還要求低於 2 秒。同步測試管線無法驗證真實 HTTP 中止及網路期限。可信帳本、原生事件證明、離機前遮蔽、既有受保護的常駐執行點及真機授權仍待確認。

## 重跑

```bash
cd /workspace/scratch/verify952-b74308b1
bash ./run-offline.sh b74308b154eb8789979682e227c6ad6f6f529b4f | tee run-offline.log
```

## run-offline.sh

```text
#!/usr/bin/env bash
set -euo pipefail
umask 077
rev="${1:?Supply a full Git revision}"
[[ "$rev" =~ ^[a-f0-9]{40}$ ]]
dest="$(cd "$(dirname "$0")" && pwd)"
git -C /workspace/line archive "$rev" workers/line-reply MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay MemberWebsocket-dev/supabase/functions/_shared MemberWebsocket-dev/supabase/migrations | tar -x -C "$dest"
cd "$dest/workers/line-reply"
export PYTHON=/workspace/scratch/line-v5/bin/python LINE_OCR_MODEL=/workspace/scratch/assets OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MAGICK_THREAD_LIMIT=1
printf 'Revision %s\n' "$rev"
date -u
"$PYTHON" --version
node --version
uname -srmo
magick -version | head -1
cat /sys/fs/cgroup/cpu.max
"$PYTHON" -B -c 'from importlib.metadata import version; print({k:version(k) for k in ("numpy","opencv-python-headless","mobilerun-core","mobilerun-sdk")})'
sha256sum requirements.lock *.py test_transport.cjs ../../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/{recognition,oa-confirmation}.mjs ../../MemberWebsocket-dev/supabase/migrations/*mobilerun_recognition*.sql > "$dest"/hashes.txt
sha256sum -c "$dest"/hashes.txt
sha256sum "$LINE_OCR_MODEL"/{inference.onnx,config.json}
for file in $(cut -c67- "$dest"/hashes.txt); do
    path="$(realpath --relative-to="$dest" "$file")"
    cmp "$file" <(git -C /workspace/line show "$rev:$path")
done
run_test() {
   local label=$1
   shift
   local status=0
   {
      printf 'Revision %s\n' "$rev"
      date -u
      printf 'Command '
      printf '%q ' "$@"
      printf '\n'
      "$@" || status=$?
      date -u
      printf 'Exit code %s\n' "$status"
   } > "$dest/$label.log" 2>&1
   printf '%s\n' "$label"
   tail -n 11 "$dest/$label.log"
   if (( status )); then fail=1; fi
}
fail=0
for n in 1 2 3; do
   run_test "unittest-$n" "$PYTHON" -B -m unittest -v
   run_test "bridge-$n" node --test test_transport.cjs
done
cd "$dest"
"$PYTHON" -B inspect-contract.py | tee inspect-contract.log
exit "$fail"

```

## inspect-contract.py

```text
"""Check the archived Python, SQL and Edge observation contract without reading any real data."""
import ast, json, re
from pathlib import Path
src = Path('workers/line-reply')
supabase = Path('MemberWebsocket-dev/supabase')
sql = next((supabase / 'migrations').glob('*mobilerun_recognition_worker.sql')).read_text()
edge = (supabase / 'functions/mobilerun-booking-relay/recognition.mjs').read_text()
py = {node.targets[0].id: node.value for path in ['processor.py','line_reply.py']
      for node in ast.parse((src/path).read_text()).body if isinstance(node, ast.Assign)}
fields = re.findall(r"identity_fields:=(?:identity_fields\|\|)?jsonb_build_object\((.*?)\);", sql, re.S)
assert len(fields) == 2
identity, extras = [set(re.findall(r"'([A-Za-z]+)',", field)) for field in fields]
assert identity == ast.literal_eval(py['BASE']) and len(identity)==8
assert extras == {'operationId', 'originKey'} and "jsonb_build_object('expiresAt',o.deadline)" in sql
assert isinstance(py["CLAIM"].op, ast.BitOr) and py["CLAIM"].left.id == 'BASE'
claim = identity | extras | {'expiresAt'}
assert claim == identity | ast.literal_eval(py['CLAIM'].right) and len(claim)==11
receipt = ast.literal_eval(py['RECEIPT'])
assert receipt == {'accountId','roomId','nativeId','receiptId'} and not (receipt & claim)
permit = (claim - {'originKey'}) | receipt
assert permit == set(ast.literal_eval(py['IDS'].func.value).split()) | {'reference','expiresAt'} and len(permit)==14
print('MATCH base fields',sorted(identity))
print('MATCH observation claim fields',sorted(claim))
print('MATCH hydrated permit fields',sorted(permit))
assert not re.search(r'\b(account_id|room_id|native_id|receipt_id)\b',sql)
assert "concat_ws(chr(10),'normal-line-origin/v1',ref::text,d->>'accountId',d->>'roomId',d->>'nativeId',d->>'receiptId')" in ''.join(sql.split())
assert r"['normal-line-origin/v1',ids.replyReference,accountId,roomId,nativeId,receiptId].join('\n')" in ''.join(edge.split())
print('MATCH SQL comparator and Edge comparator order, no raw source ID columns in the recognition worker migration')
ids=dict.fromkeys("tenantId jobId deviceId destinationId routeEpoch replyReference operationId".split(),"a"*36)
ids.update(dict.fromkeys('accountId roomId nativeId receiptId replyId'.split(),'a'*128))
ids.update(taskId='b'*100,reference='0'*10,status='observed',replyText='字'*48)
ids.update(dict.fromkeys('firstAt jumpAt secondAt'.split(),'2000-01-01T00:00:00.000Z'))
for role in ('quote','original'):
    ids[role+'Image']=dict(width=1250,height=128,rgb='A'*640000)
    ids[role+'Proof']=dict(operationId=ids['operationId'],replyReference=ids['replyReference'],replyId=ids['replyId'],role=role,frameId='a'*128,sha256='b'*64)
n=len(json.dumps(ids,separators=(',',':')).encode())
assert n <= 1284096
print('Size estimate for SQL identifier limits + 2 x 160000 pixels:',n,'bytes. Headroom:',1284096-n,'bytes.')

```

## inspect-contract.log

```text
MATCH base fields ['destinationId', 'deviceId', 'jobId', 'reference', 'replyReference', 'routeEpoch', 'taskId', 'tenantId']
MATCH observation claim fields ['destinationId', 'deviceId', 'expiresAt', 'jobId', 'operationId', 'originKey', 'reference', 'replyReference', 'routeEpoch', 'taskId', 'tenantId']
MATCH hydrated permit fields ['accountId', 'destinationId', 'deviceId', 'expiresAt', 'jobId', 'nativeId', 'operationId', 'receiptId', 'reference', 'replyReference', 'roomId', 'routeEpoch', 'taskId', 'tenantId']
MATCH SQL comparator and Edge comparator order, no raw source ID columns in the recognition worker migration
Size estimate for SQL identifier limits + 2 x 160000 pixels: 1282747 bytes. Headroom: 1349 bytes.

```

## hashes.txt

```text
2db381962219d9ecc3b87db4d75de8b975fd836b5434f0ccb02421efd90f0adc  requirements.lock
acc52219612d1a1d6f84bd731aaadf8b3da58b8e8e63098bc252396355be2dee  line_reply.py
dd2b4bb740145be778ee48ffe3aced9a46b12c7433cb1fc67a82d3956fa1e6dc  line_vision.py
ff710e31da7dfa5b68164b0c005a1ef33a7c87b66f9eefdfc0ad467f57c99b91  measure.py
fd6490e75a8879db0680d545c647428abae3d998e4b310a0d0b38ed22576d096  processor.py
48e1fc6c2651cb10fda3a678bcb683ccc13cf0d229bb73c87a2c6ae06f8cf51b  test_line_reply.py
e44a15b42dc760834cb6f81f6ddb2b17468df88f567cf0144860a7d0c6f097c1  test_processor.py
30d3b6892df075b285b953988729efe334963684275fba9b0baa49a6ed0bb8b9  test_transport.cjs
5ba7135f782942ba97558fbe802a33b44663c23b9a6383860251f7867dcd9b8d  ../../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/recognition.mjs
dcc59f91b58246076cd262ef8a0a2476f2a843728128579bb58d154796676f69  ../../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/oa-confirmation.mjs
431ce382945584fcf4eb4e8d960205715e88e27db4181b51bc9aed242eb62478  ../../MemberWebsocket-dev/supabase/migrations/20261227145000_mobilerun_recognition.sql
208802a1b9700b6c5a32b477a431a424a7832de7dac42f971093e8882931b93e  ../../MemberWebsocket-dev/supabase/migrations/20261227145100_mobilerun_recognition_worker.sql

```

## run-offline.log

```text
Revision b74308b154eb8789979682e227c6ad6f6f529b4f
Sun Dec 27 15:02:23 UTC 2026
Python 3.12.14
v24.22.3
Linux 6.18.64 x86_64 GNU/Linux
Version: ImageMagick 7.1.1-43 Q16 x86_64 22550 https://imagemagick.org
400000 100000
{'numpy': '2.2.6', 'opencv-python-headless': '5.1.0.95', 'mobilerun-core': '2.0.0', 'mobilerun-sdk': '6.8.2'}
requirements.lock: OK
line_reply.py: OK
line_vision.py: OK
measure.py: OK
processor.py: OK
test_line_reply.py: OK
test_processor.py: OK
test_transport.cjs: OK
../../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/recognition.mjs: OK
../../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/oa-confirmation.mjs: OK
../../MemberWebsocket-dev/supabase/migrations/20261227145000_mobilerun_recognition.sql: OK
../../MemberWebsocket-dev/supabase/migrations/20261227145100_mobilerun_recognition_worker.sql: OK
da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092  /workspace/scratch/assets/inference.onnx
6df1587ae056f0b987125fc894b17f62ae3a12644fa2488d108f19377da9c1a8  /workspace/scratch/assets/config.json
unittest-1
test_origin_comparator_requires_independent_matching_receipt (test_processor.LedgerTest.test_origin_comparator_requires_independent_matching_receipt) ... ok
test_origin_key_wire_format (test_processor.LedgerTest.test_origin_key_wire_format) ... ok
test_same_prefix_different_ledger_uuid (test_processor.LedgerTest.test_same_prefix_different_ledger_uuid) ... ok
test_unavailable_source_and_masking (test_processor.LedgerTest.test_unavailable_source_and_masking) ... ok

----------------------------------------------------------------------
Ran 30 tests in 9.905s

OK
Sun Dec 27 15:02:37 UTC 2026
Exit code 0
bridge-1
✔ AC-952-BRIDGE protected adapter, SDK boundary, inference and Edge classification (26042.411659ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 26260.295743
Sun Dec 27 15:03:03 UTC 2026
Exit code 0
unittest-2
test_origin_comparator_requires_independent_matching_receipt (test_processor.LedgerTest.test_origin_comparator_requires_independent_matching_receipt) ... ok
test_origin_key_wire_format (test_processor.LedgerTest.test_origin_key_wire_format) ... ok
test_same_prefix_different_ledger_uuid (test_processor.LedgerTest.test_same_prefix_different_ledger_uuid) ... ok
test_unavailable_source_and_masking (test_processor.LedgerTest.test_unavailable_source_and_masking) ... ok

----------------------------------------------------------------------
Ran 30 tests in 6.843s

OK
Sun Dec 27 15:03:13 UTC 2026
Exit code 0
bridge-2
✔ AC-952-BRIDGE protected adapter, SDK boundary, inference and Edge classification (18638.975693ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 18785.221731
Sun Dec 27 15:03:32 UTC 2026
Exit code 0
unittest-3
test_origin_comparator_requires_independent_matching_receipt (test_processor.LedgerTest.test_origin_comparator_requires_independent_matching_receipt) ... ok
test_origin_key_wire_format (test_processor.LedgerTest.test_origin_key_wire_format) ... ok
test_same_prefix_different_ledger_uuid (test_processor.LedgerTest.test_same_prefix_different_ledger_uuid) ... ok
test_unavailable_source_and_masking (test_processor.LedgerTest.test_unavailable_source_and_masking) ... ok

----------------------------------------------------------------------
Ran 30 tests in 6.494s

OK
Sun Dec 27 15:03:42 UTC 2026
Exit code 0
bridge-3
✔ AC-952-BRIDGE protected adapter, SDK boundary, inference and Edge classification (22011.33588ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 22861.994892
Sun Dec 27 15:04:04 UTC 2026
Exit code 0
MATCH base fields ['destinationId', 'deviceId', 'jobId', 'reference', 'replyReference', 'routeEpoch', 'taskId', 'tenantId']
MATCH observation claim fields ['destinationId', 'deviceId', 'expiresAt', 'jobId', 'operationId', 'originKey', 'reference', 'replyReference', 'routeEpoch', 'taskId', 'tenantId']
MATCH hydrated permit fields ['accountId', 'destinationId', 'deviceId', 'expiresAt', 'jobId', 'nativeId', 'operationId', 'receiptId', 'reference', 'replyReference', 'roomId', 'routeEpoch', 'taskId', 'tenantId']
MATCH SQL comparator and Edge comparator order, no raw source ID columns in the recognition worker migration
Size estimate for SQL identifier limits + 2 x 160000 pixels: 1282747 bytes. Headroom: 1349 bytes.

```

## unittest-1.log

```text
Revision b74308b154eb8789979682e227c6ad6f6f529b4f
Sun Dec 27 15:02:23 UTC 2026
Command /workspace/scratch/line-v5/bin/python -B -m unittest -v
test_boolean_pair_insufficient (test_line_reply.WorkerTest.test_boolean_pair_insufficient) ... ok
test_busy_device_and_unverified_reply_id (test_line_reply.WorkerTest.test_busy_device_and_unverified_reply_id) ... ok
test_display_code_alone_is_not_a_permit (test_line_reply.WorkerTest.test_display_code_alone_is_not_a_permit) ... ok
test_identical_rgb_even_with_distinct_frames (test_line_reply.WorkerTest.test_identical_rgb_even_with_distinct_frames) ... ok
test_incorrect_pair_receipts_fail_before_ocr (test_line_reply.WorkerTest.test_incorrect_pair_receipts_fail_before_ocr) ... ok
test_independent_target_with_same_reply_and_other_messages (test_line_reply.WorkerTest.test_independent_target_with_same_reply_and_other_messages) ... ok
test_invalid_or_drifted_event_uuid (test_line_reply.WorkerTest.test_invalid_or_drifted_event_uuid) ... ok
test_invalid_reference (test_line_reply.WorkerTest.test_invalid_reference) ... ok
test_missing_or_wrong_origin (test_line_reply.WorkerTest.test_missing_or_wrong_origin) ... ok
test_negative_text_is_never_classified_here (test_line_reply.WorkerTest.test_negative_text_is_never_classified_here) ... ok
test_no_tap_without_unique_locked_reservation (test_line_reply.WorkerTest.test_no_tap_without_unique_locked_reservation) ... ok
test_one_changed_pixel_after_capture (test_line_reply.WorkerTest.test_one_changed_pixel_after_capture) ... ok
test_ordinary_self_duplicate_clipped_and_wrong_landing (test_line_reply.WorkerTest.test_ordinary_self_duplicate_clipped_and_wrong_landing) ... ok
test_origin_required_before_sdk (test_line_reply.WorkerTest.test_origin_required_before_sdk) ... ok
test_pair_unverified_no_output (test_line_reply.WorkerTest.test_pair_unverified_no_output) ... ok
test_real_sdk_tap_and_real_ocr (test_line_reply.WorkerTest.test_real_sdk_tap_and_real_ocr) ... ok
test_recheck_room_before_tap (test_line_reply.WorkerTest.test_recheck_room_before_tap) ... ok
test_scope_expiry_or_unavailable_navigation (test_line_reply.WorkerTest.test_scope_expiry_or_unavailable_navigation) ... ok
test_sdk_empty_active_task (test_line_reply.WorkerTest.test_sdk_empty_active_task) ... ok
test_stale_lease_after_first_image (test_line_reply.WorkerTest.test_stale_lease_after_first_image) ... ok
test_swapped_pair_and_reply (test_line_reply.WorkerTest.test_swapped_pair_and_reply) ... ok
test_tap_timeout_no_retry (test_line_reply.WorkerTest.test_tap_timeout_no_retry) ... ok
test_truncated_ocr_rejected_and_images_erased (test_line_reply.WorkerTest.test_truncated_ocr_rejected_and_images_erased) ... ok
test_invalid_origin_key_no_device (test_processor.LedgerTest.test_invalid_origin_key_no_device) ... ok
test_observe_rejects_plaintext_even_with_valid_key (test_processor.LedgerTest.test_observe_rejects_plaintext_even_with_valid_key) ... ok
test_operation_reserved_once_at_source (test_processor.LedgerTest.test_operation_reserved_once_at_source) ... ok
test_origin_comparator_requires_independent_matching_receipt (test_processor.LedgerTest.test_origin_comparator_requires_independent_matching_receipt) ... ok
test_origin_key_wire_format (test_processor.LedgerTest.test_origin_key_wire_format) ... ok
test_same_prefix_different_ledger_uuid (test_processor.LedgerTest.test_same_prefix_different_ledger_uuid) ... ok
test_unavailable_source_and_masking (test_processor.LedgerTest.test_unavailable_source_and_masking) ... ok

----------------------------------------------------------------------
Ran 30 tests in 9.905s

OK
Sun Dec 27 15:02:37 UTC 2026
Exit code 0

```

## unittest-2.log

```text
Revision b74308b154eb8789979682e227c6ad6f6f529b4f
Sun Dec 27 15:03:03 UTC 2026
Command /workspace/scratch/line-v5/bin/python -B -m unittest -v
test_boolean_pair_insufficient (test_line_reply.WorkerTest.test_boolean_pair_insufficient) ... ok
test_busy_device_and_unverified_reply_id (test_line_reply.WorkerTest.test_busy_device_and_unverified_reply_id) ... ok
test_display_code_alone_is_not_a_permit (test_line_reply.WorkerTest.test_display_code_alone_is_not_a_permit) ... ok
test_identical_rgb_even_with_distinct_frames (test_line_reply.WorkerTest.test_identical_rgb_even_with_distinct_frames) ... ok
test_incorrect_pair_receipts_fail_before_ocr (test_line_reply.WorkerTest.test_incorrect_pair_receipts_fail_before_ocr) ... ok
test_independent_target_with_same_reply_and_other_messages (test_line_reply.WorkerTest.test_independent_target_with_same_reply_and_other_messages) ... ok
test_invalid_or_drifted_event_uuid (test_line_reply.WorkerTest.test_invalid_or_drifted_event_uuid) ... ok
test_invalid_reference (test_line_reply.WorkerTest.test_invalid_reference) ... ok
test_missing_or_wrong_origin (test_line_reply.WorkerTest.test_missing_or_wrong_origin) ... ok
test_negative_text_is_never_classified_here (test_line_reply.WorkerTest.test_negative_text_is_never_classified_here) ... ok
test_no_tap_without_unique_locked_reservation (test_line_reply.WorkerTest.test_no_tap_without_unique_locked_reservation) ... ok
test_one_changed_pixel_after_capture (test_line_reply.WorkerTest.test_one_changed_pixel_after_capture) ... ok
test_ordinary_self_duplicate_clipped_and_wrong_landing (test_line_reply.WorkerTest.test_ordinary_self_duplicate_clipped_and_wrong_landing) ... ok
test_origin_required_before_sdk (test_line_reply.WorkerTest.test_origin_required_before_sdk) ... ok
test_pair_unverified_no_output (test_line_reply.WorkerTest.test_pair_unverified_no_output) ... ok
test_real_sdk_tap_and_real_ocr (test_line_reply.WorkerTest.test_real_sdk_tap_and_real_ocr) ... ok
test_recheck_room_before_tap (test_line_reply.WorkerTest.test_recheck_room_before_tap) ... ok
test_scope_expiry_or_unavailable_navigation (test_line_reply.WorkerTest.test_scope_expiry_or_unavailable_navigation) ... ok
test_sdk_empty_active_task (test_line_reply.WorkerTest.test_sdk_empty_active_task) ... ok
test_stale_lease_after_first_image (test_line_reply.WorkerTest.test_stale_lease_after_first_image) ... ok
test_swapped_pair_and_reply (test_line_reply.WorkerTest.test_swapped_pair_and_reply) ... ok
test_tap_timeout_no_retry (test_line_reply.WorkerTest.test_tap_timeout_no_retry) ... ok
test_truncated_ocr_rejected_and_images_erased (test_line_reply.WorkerTest.test_truncated_ocr_rejected_and_images_erased) ... ok
test_invalid_origin_key_no_device (test_processor.LedgerTest.test_invalid_origin_key_no_device) ... ok
test_observe_rejects_plaintext_even_with_valid_key (test_processor.LedgerTest.test_observe_rejects_plaintext_even_with_valid_key) ... ok
test_operation_reserved_once_at_source (test_processor.LedgerTest.test_operation_reserved_once_at_source) ... ok
test_origin_comparator_requires_independent_matching_receipt (test_processor.LedgerTest.test_origin_comparator_requires_independent_matching_receipt) ... ok
test_origin_key_wire_format (test_processor.LedgerTest.test_origin_key_wire_format) ... ok
test_same_prefix_different_ledger_uuid (test_processor.LedgerTest.test_same_prefix_different_ledger_uuid) ... ok
test_unavailable_source_and_masking (test_processor.LedgerTest.test_unavailable_source_and_masking) ... ok

----------------------------------------------------------------------
Ran 30 tests in 6.843s

OK
Sun Dec 27 15:03:13 UTC 2026
Exit code 0

```

## unittest-3.log

```text
Revision b74308b154eb8789979682e227c6ad6f6f529b4f
Sun Dec 27 15:03:32 UTC 2026
Command /workspace/scratch/line-v5/bin/python -B -m unittest -v
test_boolean_pair_insufficient (test_line_reply.WorkerTest.test_boolean_pair_insufficient) ... ok
test_busy_device_and_unverified_reply_id (test_line_reply.WorkerTest.test_busy_device_and_unverified_reply_id) ... ok
test_display_code_alone_is_not_a_permit (test_line_reply.WorkerTest.test_display_code_alone_is_not_a_permit) ... ok
test_identical_rgb_even_with_distinct_frames (test_line_reply.WorkerTest.test_identical_rgb_even_with_distinct_frames) ... ok
test_incorrect_pair_receipts_fail_before_ocr (test_line_reply.WorkerTest.test_incorrect_pair_receipts_fail_before_ocr) ... ok
test_independent_target_with_same_reply_and_other_messages (test_line_reply.WorkerTest.test_independent_target_with_same_reply_and_other_messages) ... ok
test_invalid_or_drifted_event_uuid (test_line_reply.WorkerTest.test_invalid_or_drifted_event_uuid) ... ok
test_invalid_reference (test_line_reply.WorkerTest.test_invalid_reference) ... ok
test_missing_or_wrong_origin (test_line_reply.WorkerTest.test_missing_or_wrong_origin) ... ok
test_negative_text_is_never_classified_here (test_line_reply.WorkerTest.test_negative_text_is_never_classified_here) ... ok
test_no_tap_without_unique_locked_reservation (test_line_reply.WorkerTest.test_no_tap_without_unique_locked_reservation) ... ok
test_one_changed_pixel_after_capture (test_line_reply.WorkerTest.test_one_changed_pixel_after_capture) ... ok
test_ordinary_self_duplicate_clipped_and_wrong_landing (test_line_reply.WorkerTest.test_ordinary_self_duplicate_clipped_and_wrong_landing) ... ok
test_origin_required_before_sdk (test_line_reply.WorkerTest.test_origin_required_before_sdk) ... ok
test_pair_unverified_no_output (test_line_reply.WorkerTest.test_pair_unverified_no_output) ... ok
test_real_sdk_tap_and_real_ocr (test_line_reply.WorkerTest.test_real_sdk_tap_and_real_ocr) ... ok
test_recheck_room_before_tap (test_line_reply.WorkerTest.test_recheck_room_before_tap) ... ok
test_scope_expiry_or_unavailable_navigation (test_line_reply.WorkerTest.test_scope_expiry_or_unavailable_navigation) ... ok
test_sdk_empty_active_task (test_line_reply.WorkerTest.test_sdk_empty_active_task) ... ok
test_stale_lease_after_first_image (test_line_reply.WorkerTest.test_stale_lease_after_first_image) ... ok
test_swapped_pair_and_reply (test_line_reply.WorkerTest.test_swapped_pair_and_reply) ... ok
test_tap_timeout_no_retry (test_line_reply.WorkerTest.test_tap_timeout_no_retry) ... ok
test_truncated_ocr_rejected_and_images_erased (test_line_reply.WorkerTest.test_truncated_ocr_rejected_and_images_erased) ... ok
test_invalid_origin_key_no_device (test_processor.LedgerTest.test_invalid_origin_key_no_device) ... ok
test_observe_rejects_plaintext_even_with_valid_key (test_processor.LedgerTest.test_observe_rejects_plaintext_even_with_valid_key) ... ok
test_operation_reserved_once_at_source (test_processor.LedgerTest.test_operation_reserved_once_at_source) ... ok
test_origin_comparator_requires_independent_matching_receipt (test_processor.LedgerTest.test_origin_comparator_requires_independent_matching_receipt) ... ok
test_origin_key_wire_format (test_processor.LedgerTest.test_origin_key_wire_format) ... ok
test_same_prefix_different_ledger_uuid (test_processor.LedgerTest.test_same_prefix_different_ledger_uuid) ... ok
test_unavailable_source_and_masking (test_processor.LedgerTest.test_unavailable_source_and_masking) ... ok

----------------------------------------------------------------------
Ran 30 tests in 6.494s

OK
Sun Dec 27 15:03:42 UTC 2026
Exit code 0

```

## bridge-1.log

```text
Revision b74308b154eb8789979682e227c6ad6f6f529b4f
Sun Dec 27 15:02:37 UTC 2026
Command node --test test_transport.cjs
✔ AC-952-BRIDGE protected adapter, SDK boundary, inference and Edge classification (26042.411659ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 26260.295743
Sun Dec 27 15:03:03 UTC 2026
Exit code 0

```

## bridge-2.log

```text
Revision b74308b154eb8789979682e227c6ad6f6f529b4f
Sun Dec 27 15:03:13 UTC 2026
Command node --test test_transport.cjs
✔ AC-952-BRIDGE protected adapter, SDK boundary, inference and Edge classification (18638.975693ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 18785.221731
Sun Dec 27 15:03:32 UTC 2026
Exit code 0

```

## bridge-3.log

```text
Revision b74308b154eb8789979682e227c6ad6f6f529b4f
Sun Dec 27 15:03:42 UTC 2026
Command node --test test_transport.cjs
✔ AC-952-BRIDGE protected adapter, SDK boundary, inference and Edge classification (22011.33588ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 22861.994892
Sun Dec 27 15:04:04 UTC 2026
Exit code 0

```
