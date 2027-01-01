# TEST-only LINE booking relay

## 2026-12-31 · #513 單機轉傳（取代下方歷史辨識與試行規格）

- 僅用既有 TEST 轉傳入口與第一部手機。它只處理已授權商家、目的地及可轉傳的新預約／取消，不讀取確認回覆，不處理櫃檯預約，不發確認成功通知。人工櫃檯搜尋、確認及正常通知維持原權限。
- 保留轉傳排程、回呼、額度、去重及安全停機。移除定時辨識、第二機交接、舊試行與一次性確認入口；即使舊設定或環境變數仍存在也不能開啟。歷史資料保留，不移除裝置。舊版辨識模組僅供隔離回歸，非啟用選項。
- AC-001：新增一筆 TEST 預約，等原聊天室出現含十碼的新單，才取消同筆。原聊天室只收到各一則；新單尚未送出就取消則不補傳。核對兩次事件各自的目的地、時間、回執和停機，不以 API 受理當作實收。
- AC-002：舊開關、過期回呼或訊息「已登記」均不能啟動辨識或第二機。總管只保留轉傳設定，舊版設定請求會被拒絕。
- AC-003：人工櫃檯依既有權限查詢同店完整十碼。未命中、無權、取消、已確認或版本過期均不可寫入；有效待確認單仍須人工操作。
- 發布先確認自動流程已結束；若有在途工作須等其正常收尾，不得強制關機或重放。回退使用受審核的前向修復，保持只轉傳，不恢復停用的權限。

## 歷史設定紀錄（不得據此重啟試行）

Scope: existing TEST member-facing booking and completed cancellation for the 預約測試 merchant only, delivered to 櫃檯通知(測試). Nothing in production runs this relay. Account names and telephone numbers in this TEST message are deliberately synthetic; the appointment date, time, number of guests and per-person service selections are populated from the committed booking. Cancellation uses the same queue as creation, a distinct idempotency key and the same original-booking reference, with a cancellation label. A pending or rejected cancellation review is not a completed cancellation. No real contact data, user notes, or other chat content should be exported during acceptance.

## Activation checklist
1. Verify the TEST release SHA and run full required checks, SQL compatibility and Edge validation. Reject any unreviewed migration or deployment failure. Deploy only the explicit relay Edge Function to test ref `bmwhojszsnxliekkhrka`, with the same SHA and public gateway access solely to allow the in-handler signature verifier.
2. Set the TEST-only Edge configuration using a secret storage mechanism: API key already provisioned, a fresh relay worker secret (same value under Vault name `mobilerun_relay_worker_secret`) and the verified Mobilerun organization ID. Create a signed callback for completed / failed / cancelled tasks, put its signing secret into `MOBILERUN_RELAY_WEBHOOK_SECRET`, and leave workers disabled until the subscription and scope are verified. Do not print secrets or accept chat messages containing them. Separate opt-in `MOBILERUN_RELAY_ENABLED=true` and the DB lane's `enabled` are required. The dedicated test device must be stopped before activation.
3. Install the explicitly scoped TEST scheduler: `select cron.schedule('mobilerun-booking-relay-test','15 seconds','select platform_private.mobilerun_relay_tick_when_needed();');` The DB scheduler makes no external request when the lane is empty and off. Webhook reconciles task completion; the scheduler provides wake/recovery, including tasks missing a callback. Initial outcome remains TEST only with a signing check, actual receipt and observed stopped state.
4. Acceptance: user visits TEST member booking, submits two test appointments and cancels one after its initial notice reaches LINE, closes the browser after booking success and checks the two new-booking messages and the separate cancellation message each appear once in the named chat. Verify corresponding durable `sent` records and phone state stopped, with no queued or running relay entries. Repeat callback delivery without another message, and exercise late arrival after stop containment with synthetic data. Task success is not evidence of LINE recipient receipt; the user confirms receipt.

Rollback: disable the TEST lane and callback, stop the dedicated cloud device only after confirming no task is active, unschedule the TEST recovery job, and disable the Edge opt-in. Preserve review entries for diagnosis. Never retry ambiguous sends automatically.

### 單筆驗收（#889）
- 成功送出取消申請即入列，實際取消審核及時段不變。核准和重試不再產生第二則取消。新預約及取消各有自己的事實快照，順序由佇列管理；完成或轉人工後刪除訊息快照。
- 保持 TEST 專用裝置停止及商家轉傳停用，直到新版部署、核對收件範圍，並由可信管理操作在同一交易開啟驗收期間。只能核准驗收者本人的會員帳戶與其接下來刻意建立的一筆本人預約。先確認單一商家、裝置及聊天室，無正在處理的工作，勿匯入舊工作或自動補發。
- 驗收授權最長 30 分鐘。資料庫鎖定符合會員的一筆新預約；其他會員、代約及其後其他預約不納入。擷取不包括備註，真實姓名和電話不寫入工作快照。驗收授權到期或撤銷即停止提供資料。尚未開啟驗收期間時只允許原有合成姓名與電話的 TEST 流程。
- LINE 收到一般複製格式，取消首行仍為 `------取消預約-----`。送出前後確認精確聊天室及新出現的訊息；舊的相同訊息不是成功證據。提交或送出狀態不明轉人工，不自動重送。
- 驗收結束依序確認待傳清空及裝置停機；再停用商家轉傳，最後清理臨時授權。不要在流量仍開啟時移除授權而回到合成通知模式。
