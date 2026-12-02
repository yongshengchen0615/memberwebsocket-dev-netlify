# 部署相容性補充

本輪接續使用者「直到實作與部署完成」指示，發布目標仍為 Integrated-Marketing-Platform / MemberWebsocket-test (`bmwhojszsnxliekkhrka`)。

## 已確認事實

- #613 已合併為 `39692087d78ffbfc1570cb31011849294003e1e0`，tree 與原已通過全套 CI 的候選相同。
- 發布前讀取實際測試 `platform-api` v240 原始檔，`platform-auth.mjs` 與 `platform-handler.mjs`（忽略檔尾空白）完全等同 #612 head `76c7cdf8ce830d9efc29eac27453691254a999cb`，而該登入修復尚未進入目標分支。
- 線上已有 `lineTokenAudienceHint` 及後端核准商家 Channel 的驗證路由；舊發布來源沒有它們。單靠原 #613 測試成功不能證明部署不會回退此線上能力。
- 已取消發布 run `46849982150`，當時仍在等同 SHA CI；後端發布未執行。沒有回復或覆蓋線上函式。

## 決策與不變條件

整合範圍為已在線上的 #612 登入修復與 #613 優化。保留 #612 的商家 Channel 切換、固定主入口回復、未知寫入結果的恢復 UI、全部 owner／商家／時效與 SQL 權限規則；同時保留 #613 的進行中 LINE verify 共用、registry 上限、逐請求授權、同專案目的地及 redirect 防護。

JWT audience hint 只選擇伺服器已核准的候選 Channel；LINE 官方 verify 與資料庫 owner／資格驗證仍不可省略。它不成為授權證明。所有舊會員、預約、票券、點數、通知與櫃檯基線繼續執行。

唯一合併衝突位於 `admin-human-coverage.json` 的新增審閱文字：保留雙方全部條目及各檔實際 digest，原 142 個管理員 journey 不刪減。

整合後 `admin_line_audience` 原本要求原始碼內必須直接出現 `payload.aud !== channelId`，而 #613 已將等價驗證委派給既有 `isVerifiedLineIdClaim`。先保留其失敗記錄，再將這一項 literal 比對改為執行真正 `verifyMerchantAdminIdToken`：核准 Channel 成功、其他 audience 必須 401 AUTH_INVALID，並檢查送 LINE 的 client_id 恰為伺服器核准值。其餘商家／主入口／可信路由斷言全保留；沒有放寬錯誤 audience 契約。

## 驗收與測試

| AC | Given / When / Then | 測試 |
|---|---|---|
| AC-COMPAT-001 | Given 線上已具備商家 Channel 切換，When 發布連線優化，Then 保留可信商家路由、固定主入口與登入回復 UI | #612 `admin_line_audience`、`business_context_routing`、`business_line_settings` 原案例 |
| AC-COMPAT-002 | Given 相同／不同憑證與 Channel，When 重疊驗證，Then 只共用允許的進行中 provider call，逐請求授權及到期檢查保持 | #613 `product_platform_auth`、`connection_transport_regression` |
| AC-COMPAT-003 | Given 發布來源比線上落後，When 比對來源，Then 停止會覆寫登入修復的舊發布，整合後才通過同 SHA gate 發布 | 發布取消記錄、整合 PR、release ledger、Edge source 及 Netlify exact-SHA smoke |

完整執行原三條 CI：MemberWebsocket Dev、Netlify build、Ticket Policy UI。整合後必須重跑 PostgreSQL 17、全部 DOM/SQL、643 個瀏覽器案例、Edge typecheck／邏輯、依賴稽核、建置與部署後唯讀驗證；實際案例數與最終 SHA 以 CI 為準，不預填通過。

整合候選 `c87d614961ce717c3ee77766a19fcaebab6d40f9` 的送審前實際檢查：應用與 scripts 2,611 pass / 0 fail / 0 skip；重點安全／商家路由 174 pass / 0 fail / 0 skip；商家 LINE DOM 23 pass / 0 fail / 0 skip；notification-settings 與 booking-connection-transport Chromium 共 8 pass / 0 fail。原始瀏覽器執行首次因重啟環境缺少 Chromium 執行檔而受阻，重新安裝相同 Playwright 1.56.1 的 Chromium 後重跑成功，沒有改測試、重試或 timeout。正式測試模式 build exit 0，timer gate 0 新增 timer。最終提交仍以完整 CI 為準。

效能重跑以實際線上來源 #612 `76c7cdf8ce830d9efc29eac27453691254a999cb` 作 baseline，整合候選作 candidate：相同 claims、同一 Node、交替順序各 30 批；concurrency 2 的 provider calls 60→30，concurrency 20 為 600→30。仍只代表重疊驗證的呼叫減少 50%／95%，不代表整站延遲或真實 LINE 速度。原始樣本、時間、候選 verifier SHA256 與限制見 [live-baseline-benchmark.json](live-baseline-benchmark.json)。

#612 的既有 migration `20261202130000_merchant_admin_liff_channel_switch.sql` 為 CREATE OR REPLACE 同名 RPC 與 service-role-only GRANT，沒有批次變更會員或商家資料。沿用發布 ledger / checksum 去重，實際套用項目於發布證據查核；不自行重播整個 SQL 目錄。

真實 LINE 正向登入仍需授權測試帳號；未執行不計為通過。使用者本輪已授權測試部署，將分開交付「已部署」與「真人登入驗收」狀態。

## 回復

若整合後發生問題，以新修正提交或回復該整合變更、跑同 SHA 完整 CI 再發布；保留已存在的商家登入修復與已寫入資料。既有 RPC 變更須以新的相容 migration 前進修復，不能任意刪除既有 ledger 或商家資料。
