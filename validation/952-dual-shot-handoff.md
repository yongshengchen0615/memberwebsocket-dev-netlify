# #952 開發 01　雙圖合成驗證

本機初驗。基於 TEST `90a72b078a63adabbcba6f83f83784c94539acd6`，獨立分支
`codex/952-reply-evidence-isolated`。參照 [復工卡](https://trello.com/c/VvUBp4jq)
21:06、21:07、21:13 和未測草稿 `172eec622acdf69e2c0fccc62751b190a3095fae`。
保留原交接分支、撤回版 PR #995 及歷史封存。只引入純函式與離線測試，無產品匯入、裝置操作、外部模型或通知。

## 證據與信任邊界

1. 擷取端先驗商家、房間、租約、操作與時間。兩張分別是他人原生引用及點擊後的原外送訊息。
   `captureVerified(pair)` 在保存前驗證事件、來源、目的及方向。即使短聊天室兩圖像素相同，
   也要有獨立驗證的原生跳轉、兩個擷取 ID，且事件嚴格介於兩次擷取之間。同框、不同圖、搜尋均無法代替。
   暫沿用草稿 120 秒上限，採毫秒時間。實機若取不到可靠跳轉證據，必須保持待確認。
2. `first.sha256` 和 `second.sha256` 均代表**遮蔽後**待私存的圖像摘要。合成案例用固定值模擬。
   每張獨立回執須帶 `id, frameId, operationId, sha256, private, redacted, stored`，末三項皆真。
   `canReleaseDevice` 僅在已受管、有效且同一租約、重查正常轉傳與其他工作皆清空、
   所有待保存組均有雙回執時回傳真。這個條件不等候辨識，也不執行關機。
   缺回執不能視為已保存。失敗後的隔離、清理和租約收尾留待整合。
3. `evaluateBatch` 僅使用合成模型結果中的畫面綁定、原文識別碼行與成功語意證據。
   額外的保守語句檢查會留下未涵蓋的同義說法待確認。每房最多 20 組。
   [SQL](../MemberWebsocket-dev/supabase/migrations/20261224090100_mobilerun_booking_reply_reference.sql)
   在建立事件產生獨立 `reply_reference`，[現行轉傳](../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/queue.mjs)
   使用這個完整 UUID。10 碼取此碼去連字號後的前十碼。沿用草稿 6–10 碼或完整 UUID，
   必須與實際送達碼逐字相同、全域無碰撞、命中同商家同房唯一已送達新約與原生訊息。
   本切片不動 #895 轉傳格式。實際傳送紀錄無碼時不能自行回填。
4. 每組分別核對當前授權版本、預約版本、待確認狀態、改派、取消及已處理紀錄。
   同組重複或同一預約多則矛盾回覆都不入選。未入選僅輸出原因。
   `candidate` 只供隔離檢查。任何後續確認交易仍須原子重查權限、送達、取消、版本與冪等，
   使用既有合法確認及通知流程。這裡只模擬重讀快照，無資料寫入或通知一次性的實證。

上述擷取、保存回執、原生訊息鍵、全域已送達索引和目前狀態都假設來自可信伺服器，
不能讓模型、會員或客戶端自行提供。此切片無實際 LINE 原生跳轉、影像推論、私有儲存服務、
檢視權限介面或資料庫交易。無開機時間及費用節省主張，未做正式或開發環境部署。

## 初驗與回退

同版驗證使用 Node 24，從 repository 根目錄執行以下命令。

```bash
node --test MemberWebsocket-dev/tests/mobilerun_{dual_shot_evidence,booking_relay,booking_reply,relay_webhook,reply_withdrawal}.test.js \
  MemberWebsocket-dev/tests/native_root_relay_sent_rooms.test.js \
  MemberWebsocket-dev/tests/line_reply_member_notice_records.test.js scripts/ci-test-inventory.test.mjs
node scripts/runtime-quality.mjs --base 90a72b07
git diff --check 90a72b07 HEAD
```

| 案例 | 條件與預期 |
| --- | --- |
| AC952-R01-01–04 | 獨立碼、A/B/C 僅 B、反序 C 再 A，5 筆僅 1、5，10 筆僅 8、5、2，重讀 0 |
| 05–07 | 兩房、同房跨商家、A 撤權 B 維持，短房同圖仍需憑據，雙回執後可先判定釋放 |
| 08–12 | 完整或短碼碰撞、混圖、亂碼、普通文字、否定與不明、取消、重複及分房上限 |
| 13–15 | 入庫前驗證、同引用對不同原文、同一原文另一則回覆逾時均須防誤配 |

原基線相鄰測試 100/100。以舊草稿 blob `3a7b68ecd3adcf57fcc89bc541dc242ae23f8df9`
替換合成測試匯入的模組，15 項有 12 項失敗。舊版即使沿用原單房授權格式，
也誤從 booking_id 取碼、未要求保存回執。調整後本機新測試 15/15，
合計相鄰 100 項及測試接線 3 項為 118/118。這不代表完整 CI 或真機驗收。

已評估最小方案。僅驗證合成契約，不改運行中架構、計時器、租約、轉傳與扣點功能。
沒有執行期效能變更，未做實機效能比較。退回本初驗可保留原 TEST 分支不採用此提交，
已有依賴提交時先逆序退回依賴項，再回退此三檔提交。無 SQL、開關或服務需要回復。

## 雙圖遮蔽與保存的隔離試驗

`952-private-frames.mjs` 只處理合成 RGB 像素。輸入假設可信的擷取端已辨認必要區域及敏感位置。先裁出引用回覆或原預約識別碼區塊，再將與敏感區重疊的像素清零，不保留原始圖像或附加資訊。圖像摘要依遮蔽後寬高及 RGB 資料計算。沒有核定的裁切區、要求保留全圖、遮蔽範圍無效、摘要不符或跳轉缺證時，整組不入庫。

`createPrivateFrameFixture` 模擬記憶體內的一次雙圖寫入。讀取及寫入皆重新比對商家、房間及授權版號。管理員查看還需目前有效的總管理員角色。保留長度由測試端注入，從第一張擷取時起算，重送不延長。到期由讀寫時或主動清理移除。沒有決定線上保存天數。這段程式沒有實作身份驗證、原始影像敏感資訊偵測、私有物件儲存、排程清理或實際裝置關機。記憶體回執僅供離線測試，不能代替正式儲存服務回執。

以 Node 24 執行 `node --test MemberWebsocket-dev/tests/mobilerun_private_frames.test.js`。測試涵蓋像素遮蔽、跨店和撤權拒絕、缺圖不留半組、雙回執、重讀和到期清除。合成保存模組須先於相依的雙圖驗證模組回退。

## 離線雙圖檢視

`952-private-pair-view.mjs` 只供測試頁載入。有效的總管理員才會要求取圖，回傳時重新對照商家、房間、授權版本、操作編號和保存時限。缺圖時只顯示待確認原因，沒有外連、下載或確認按鈕。手機上下排列，平板及桌面左右並列，可逐圖放大。到期清除畫布，切換操作或主動清除後不接受舊請求。正式整合時父頁仍須在切換、撤權、背景恢復時清除，並由伺服器逐次驗權，前端判斷不能代替伺服器權限。

在 `MemberWebsocket-dev/tests/browser` 以 Playwright 執行 `mobilerun-private-pair.spec.cjs`。320、768、1280 三種視窗均通過，含兩張遮蔽圖順序、臺北時間、缺圖、跨店、舊版授權、過期清除、延遲回應、非總管零讀取和全程零網路請求。相關 Node 123 項均通過。這些測試只用合成畫素，尚未接正式後台。回退時先撤檢視與中繼資料，再撤保存與驗證。

[MobileRun SDK 截圖說明](https://docs.mobilerun.ai/sdk/helpers#screenshots)與[裝置物件說明](https://docs.mobilerun.ai/guides/sdk-objects)列出截圖與點按介面。單靠這些回傳值無法驗證 LINE 已從指定的引用跳到同一筆原訊息。仍須另驗原生跳轉證據來源、可信時間和回覆識別碼，缺證持續待確認。沒有執行真機、影像辨識、通知或付費呼叫。
