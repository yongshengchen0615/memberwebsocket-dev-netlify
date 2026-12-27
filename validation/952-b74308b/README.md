# #952　LINE 預約回覆辨識交接給 Dot

**部分完成，仍受真機接入條件阻擋。請維持關閉。** [Trello 原卡](https://trello.com/c/VvUBp4jq)　[產品候選 b74308b154eb8789979682e227c6ad6f6f529b4f](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/tree/b74308b154eb8789979682e227c6ad6f6f529b4f)　[對照差異](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/compare/ab313b1fc15ed9144e4bc1502621e8e4cb457f16...b74308b154eb8789979682e227c6ad6f6f529b4f)　[CI 明細](ci.md)　[接入條件、成本與驗收步驟](decision.md)

此版在 `codex/952-line-integration`，以 Integrated-Marketing-Platform 的 `ab313b1fc15ed9144e4bc1502621e8e4cb457f16` 為基準。[44 檔差異](changes.txt)及[逐檔 SHA-256](sources.sha256)均以該基準計算。產品程式位於候選分支。此 validation 子目錄只放本版證據，切勿部署或合併測試分支。用空白暫存索引從上述基準套用 git diff --binary，重建的 Git tree 與候選均為 `a6bb89e9b06106ea36ebae904c925fab0395d5a2`。可在證據目錄用 `sha256sum -c manifest.sha256` 查核完整性。未合併至開發主線、建立雲端資源、連接遠端資料庫、開機、使用會員帳號或發送 LINE。

## Dot 目前可以判定的範圍

- 正常送件、辨識、排程、確認和管理端均有實作。既有預約和取消優先。每店保有固定間隔，到期成功認領時沿原間隔前進，失聯也記為一次嘗試，避免立即重開。提前暖機不推遲到期。同一開機每個原件最多一次，每房最多 20 筆，先看未查件。
- 觀察程式實際使用 Mobilerun Core 2.0.0、SDK 6.8.2、OpenCV 5.1.0.95 DNN、PaddleOCR 官方 PP-OCRv5_mobile_rec ONNX。先以原生節點核完整十碼，再取引用裁圖，重讀後保留一次點擊，跳轉後重核原件及兩張圖的文字。兩側都需完整「預約識別碼」行。語意由整句規則判斷，支援多種肯定說法。超出支援的語句、字型或結構可能漏接。模糊、否定、條件、碼錯、證據不足或引用歧義均不得自動通知。
- 還缺獨立、不可回填的原送件及原生引用來源、離機前的畫面與 UI 樹遮蔽證明、核准的常駐 Python CPU 執行點。程式內 `TrustedSource` 是介面，沒有可直接上真機的供應者。未配置或授權時不可啟動。外部擁有者無合法讀取租約的裝置保持原控制權，無法滿足任意開機都查核。
- 可證明的通知結果止於隔離資料庫中本人唯一的待送通知。LINE 受理、實收、真機定位、點擊、跨房、耗時與最終電源狀態未驗。Jasper 無須先建立訂單。由 Dot 補齊接入條件、審查、受保護部署 TEST 後，再通知 Jasper 用正常會員帳號做 3 筆真機驗收。正式發布須 Jasper 對確切版本另行批准。

## 同版三筆串接

八個情境各跑三輪，24 次均通過。第 2、3 輪分四組平行執行，各組使用獨立資料庫和行程。各列均採一次性隔離資料庫和合成會員，使用正常 BOOK- 申請、有效會員且 is_test_account 為 false，沒有任何真實會員。數字依 A、B、C 順序表示每位的確認待送筆數。每次均核對隔離資料庫中指定的收件者。房間案例另核對 SDK tap 請求座標與該行相符。

| 覆蓋 | 結果 | 各輪日誌 |
|---|---|---|
| 正常三單排隊，原轉傳、完成提示、回執、同步辨識 | 1、1、1。三次合法送件，三次確認，模擬開關各一次，總管逐筆讀取不同雙圖 | [1](logs/dispatch.log)、[2](logs/dispatch-2.log)、[3](logs/dispatch-3.log) |
| 首輪無可定位回覆，再模擬下個固定到期時間 | 首輪 0、0、0 並停機。下輪預檢、重啟再查為 1、1、1，未重送原件。兩輪各一次模擬停止 | [1](logs/delayed.log)、[2](logs/delayed-2.log)、[3](logs/delayed-3.log) |
| 三份送件回執倒序綁定，穿插同文普通訊息 | 1、1、1。三次重放均拒絕 | [1](logs/three.log)、[2](logs/three-2.log)、[3](logs/three-3.log) |
| 同一可見區有 C、A、B 三張原生引用卡及插話 | 1、1、1。依序比對三件，三次點擊皆命中各自正確的行 | [1](logs/room-CAB.log)、[2](logs/room-CAB-2.log)、[3](logs/room-CAB-3.log) |
| 先 C 後 A，缺 B | 1、0、1。只點 A、C | [1](logs/room-CA.log)、[2](logs/room-CA-2.log)、[3](logs/room-CA-3.log) |
| 僅 B 有原生引用 | 0、1、0。只點 B | [1](logs/room-B.log)、[2](logs/room-B-2.log)、[3](logs/room-B-3.log) |
| C、A、B、B 同文，B 有兩張候選 | 1、0、1。B 保留待確認，不任選一筆 | [1](logs/room-CABB.log)、[2](logs/room-CABB-2.log)、[3](logs/room-CABB-3.log) |
| 否定、第二圖碼錯、交易前取消 | 0、0、0。重放無效，模擬關機一次 | [1](logs/withhold.log)、[2](logs/withhold-2.log)、[3](logs/withhold-3.log) |

[dispatch.cjs](dispatch.cjs) 在 Node 移除 TypeScript 型別後執行該版 Edge index.ts 處理邏輯，載入真實 queue、phone、recognition、語意分類和 SQL。Deno 入口、PostgREST 傳輸和供應商 HTTP 以本機介面代替，RPC 用同名參數送進 PGlite。用既有 webhook wake RPC 注入完成提示，未驗外部 webhook 投遞。執行期間有 Node 實驗性型別移除警示。[three.cjs](three.cjs) 由送件綁定開始逐筆驗證，下游使用真實程式。[local_source.py](local_source.py) 與 [room.py](room.py) 提供測試所需的裝置狀態、帳本、UI 樹與合成裁圖。這些替身只供隔離驗證。不可推論真實 LINE 辨識率或送達率。

## 同版檢查及審查

| 範圍 | 可追查證據 |
|---|---|
| 自動化 | [GitHub Actions](ci.md)、[本機 Node 3,123](logs/regression-summary.log)、[治理與發版檢查 40](logs/final952-gates.log)、[計時器審查](logs/final952-timer.log)、[本機票券相容性 15](logs/ticket.log)。各組有重疊，不加總 |
| 授權、資料庫、排程 | [第一輪](logs/sql-all-1.log)、[第二輪](logs/sql-all-2.log)、[第三輪](logs/sql-all-3.log) 各三專項，及 [Node 34](logs/admin-worker.log)。包括通知觸發失敗回滾、錯店、雙圖複用、角色及完整事件不同、改綁及換回、取消、撤權、固定間隔、失聯、外部擁有權 |
| Python 和跨語言 | [介面審查與逐輪輸出](protocol-verification.md)，[離線執行](logs/run-offline.log)。30 項 Python 和 1 項 Node 跨語言各三輪。實際載入模型。[17 項 wheel 發行與鎖檔核對](logs/dependencies.log)，未撤回，pip check 通過。不等於無風險保證 |
| 管理端 | [交叉審查](ui/REVIEW.md)、[摘要](ui/summary.log)、[Node/DOM 33](ui/node.log)、[契約 17](ui/contracts.log)、[Chromium 核心 12](ui/chromium12.log)、[既有案例 21](ui/chromium21.log)。既有模擬案例出現兩次 LINE 名稱同步不可用警示，未驗證實際名稱同步 |
| 效能 | [CPU 及記憶體](metrics.md)與[逐筆 JSON](metrics.json)，12 個新行程，1、3、5、10 筆各三輪，57 次觀察、171 行實際整合推論。整合單筆 P50／P95 為 221.0／601.9 ms，冷啟 1919.7／2493.1 ms，峰值 RSS 188.2 MiB。[八個前端檔案](assets.md)共增加 23,083 bytes，逐檔 gzip 增加 7,090 bytes。無真機或實站提速結論 |

各項由隔離副本及主工作區重驗。程式交叉審查不等同 Dot 的發布審查。上版資料沒有抵用本版任何通過數。本機測試的版本、命令、時間、退出和各組輸出見日誌，瀏覽器環境與命令另見 [環境](ui/environment.log)及[執行記錄](ui/run.log)。

## 操作、資料及回復邊界

1. **平台總管理員**沿用原商家設定，儲存偏好和真正可執行條件分開。改轉傳路由後同店新回應才可刷新提示。缺資料或異店則清除、提示重讀。混合儲存保留草稿及原修訂檢查。沒有回覆文字勾選。上限 20 筆、最近 7 天的狀態，合法雙圖按需讀取，最長 2 分鐘，撤權、切店、失焦及關閉時移除。失敗無可信成對證據時不展示單張圖。
2. **一般管理員**只在已確認且對應 LINE 回覆辨識通知獲受理的預約明細尾端看到兩個台北時間。人工、待送、失敗和不相符資料不顯示。本店當頁有候選時，後端每批 40 筆補查一次現況，再並行核對稽核和通知，無候選跳過。無新增一般管理端按鈕或送件權。
3. **受保護 TEST worker** 單獨冷啟前核對來源可用性、到期預約、商家及路由、有效會員、權限與冷啟至少 90 秒有效期，暖查 25 秒。單次操作期限 18 秒，Edge 等待最多 16.5 秒。這些是限制，需在實際網路、時鐘及裝置上校準。明確完成後重核全域空閒才停機。遺失回應先阻擋新操作，短期截止後由既有排程重檢，可能不產生失敗紀錄。
4. **收件與保存**。原始申請人、同店會員、會員與稽核的資料列版本在送件後持續核對。送件後改綁再換回也拒絕，一般會員資料變更、資料表重寫可能保守漏接。記錄前已換回且缺乏歷史資料無法回溯。新增表不保存帳號、房間、原件和回執四個明文 ID。不可變帳本必須持續保證這些 ID 與原文、時間的關係。內容比對值核實即清，未核實最長有效 10 分鐘，核實後最長 25 小時且服從更早的授權截止。正常撤權、取消及換路由於同一交易嘗試清除，遇鎖或斷排程時不能保證實體清除時限，失效即拒用。保留必要的防重及停機限制。
5. **已評估最小方案**。沿用原系統開關機與轉傳、確認寫入、會員通知 outbox、總管授權、設定載入及維護排程。無另外的發訊入口。額外 Python 只負責原生觀察與模型推論。回復及權限決策見[交付條件](decision.md)。

## 重跑隔離測試

從產品候選根目錄操作。E 指向本證據目錄的絕對路徑，PYTHON 和 LINE_OCR_MODEL 依[執行說明](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/blob/b74308b154eb8789979682e227c6ad6f6f529b4f/workers/line-reply/README.md)準備。使用整合測試既有 npm 鎖檔。下列指令請在隔離副本執行，不傳入任何外部金鑰。重跑另兩輪時，從產品根目錄執行證據副本的 [verify-runs.sh](verify-runs.sh)，會覆蓋該副本第 2、3 輪日誌。此份測試使用 Node 24.22.3、Python 3.12.14 及 Linux x86-64。本機命令及輔助檔留有當時目錄，移機時可改為相符路徑。

```bash
test "$(git rev-parse HEAD)" = "b74308b154eb8789979682e227c6ad6f6f529b4f"
sha256sum -c "$E/sources.sha256"
export NODE_PATH="$PWD/MemberWebsocket-dev/tests/integration/node_modules"
node --liftoff-only --test "$E/dispatch.cjs"
DELAYED=1 node --liftoff-only --test "$E/dispatch.cjs"
node --liftoff-only --test "$E/three.cjs"
WITHHOLD=1 node --liftoff-only --test "$E/three.cjs"
for room in CAB CA B CABB; do ROOM=$room node --liftoff-only --test "$E/three.cjs" || exit 1; done
node --liftoff-only --test --test-name-pattern='AC-952-CYCLE|AC952-RECOGNITION-DB|AC-952-SCHEDULE' MemberWebsocket-dev/tests/integration/mobilerun_booking_relay_sql.cjs
node --test MemberWebsocket-dev/tests/*.test.js
node scripts/runtime-quality.mjs --base ab313b1fc15ed9144e4bc1502621e8e4cb457f16
```
