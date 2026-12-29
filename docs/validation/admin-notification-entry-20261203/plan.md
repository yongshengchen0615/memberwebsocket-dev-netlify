# 管理員通知驗證入口修復

基線：`Integrated-Marketing-Platform` / `75706ae78169e540c460f5328fc6fc05877869aa`。目標：開發分支、Supabase `bmwhojszsnxliekkhrka` 與開發 Netlify 分支站；不變更正式設定、LINE Developers 或既有會員資料。

| 項目 | 已確認事實／決策 |
|---|---|
| 目標 | 在商家申請與設定頁開始通知綁定，LINE 回傳後能完成通知身分驗證，再由原管理員完成綁定及測試發送。 |
| 身分 | 申請登入、商家管理登入及通知 LINE ID token 用途分開；通知 token 僅提交既有匿名 proof API，原管理員仍須登入確認。 |
| 權限 | proof 只能驗證五分鐘 challenge 的候選收件者；不能建立管理員、讀取商家資料或自行啟用綁定。 |
| 狀態 | pending → verified → 原管理員 finish → bound；過期、撤權、錯誤 Channel、非好友或失敗均不得啟用。 |
| 資料 | 沿用 challenge、notification login、recipient 與通知交易表；不新增 migration，不改既有 actor 或 owner。 |
| 限制 | LINE LIFF 每個 ID 對應一個 Endpoint。已觀察商家將同一 LIFF 用於管理端及通知驗證，現有 admin 路由未處理 challenge。原始 LINE 回呼參數必須在 liff.init 完成前保持完整。 |
| 待查 | 未登入使用者的實際 LINE Developers Endpoint 不能由資料庫讀得；真人 LINE 授權、好友狀態及實際收件仍需獨立驗證。 |

選擇：在既有 admin 入口依通知 challenge 啟動**互斥**的通知驗證畫面，沿用既有獨立 proof 頁及其 API。正常申請與商家操作保持原登入流程。替代方案是強制新建通知 LIFF 並改 LINE Developers Endpoint；需要額外外部設定，且不能修復既有共用 LIFF 回呼，因此本輪不採用。這不是新增管理權限或兩套 LIFF 同時初始化。

| AC | Given / When / Then | 測試與證據 |
|---|---|---|
| AC-001 | Given 通知驗證 LIFF 回到 `/admin/` 或 `/admin/workspace.html`，When challenge 位於查詢或 liff.state，Then 只執行通知 proof，使用其 LIFF，原參數完整且不啟動申請或管理登入。 | Chromium 真實頁面、LINE transport stub、實際 PGlite SQL；改前 RED，改後 GREEN。 |
| AC-002 | Given proof 成功，When 原管理員確認並傳送測試，Then DB 由 pending → verified → bound，推送對象為獨立驗證收件者，不能由請求指定。 | 真實 handler / SQL / browser；LINE provider 為 stub，不等同真人收到。 |
| AC-003 | Given 過期或失敗的 proof、錯誤 LIFF／缺失欄位，When 開啟驗證入口，Then 不開通綁定、不顯示商家操作且保留可重試錯誤。 | Chromium 負向與既有 API / PG17 收件者測試。 |
| AC-004 | Given 正常申請／商家／總管理員網址沒有通知 challenge，When 登入，Then 使用原 LIFF 與原授權，不載入 proof bundle、不產生通知驗證 API 請求。 | 既有 admin startup / merchant workspace / product platform 瀏覽器與 DOM 全回歸。 |
| AC-005 | Given 使用同一 LIFF 設定通知驗證，When 查看 Endpoint 指引，Then 提示保留管理端原 Endpoint；獨立 LIFF 才使用專用 proof Endpoint。 | 桌機／手機 Chromium 設定 UI。 |

測試基線：本機 Node regression 2395/2395；完整基線由既有 `test-memberwebsocket-dev.yml`、`test-netlify-build.yml`、`test-memberwebsocket-ticket-policy.yml` 在候選及合併 SHA 執行。包含 Node、DOM、API／SQL、PG17 migration／交易、Deno、完整 Chromium、靜態／建置、依賴稽核及部署後 smoke。無新 DB 結構不新增 migration 專屬案例，但既定資料庫基線仍完整執行。

品質／連線：只在 challenge 回呼載入同來源已存在 proof HTML 及 JS；無 challenge 不發生額外 HTML／proof／API 呼叫。以相同瀏覽器、固定合成商家及寬度比較 bootstrap / proof 呼叫與資產 bytes；不以單次耗時宣稱加速。所有載入以 Promise、load/error 與必要 deadline 管理，不新增輪詢或固定 sleep。

回復：revert 本輪前端提交，再依原 CI 及開發發布流程部署；DB、管理員權限及 LINE Developers 設定無變更。回復不刪除已合法建立的收件者綁定。
