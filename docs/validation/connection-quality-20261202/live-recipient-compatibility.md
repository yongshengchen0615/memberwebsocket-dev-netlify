# 發布前第二次線上相容性核對

## 事實與決策

目標仍為 `Integrated-Marketing-Platform`、MemberWebsocket-test `bmwhojszsnxliekkhrka`，不修改 master 或正式環境。

已合併 #615 為 `4ffc1c67e3731cec16239423ae8d74cc09bf8cb7`。發布等待同 SHA CI 時，再讀取測試 `platform-api` 發現已由 v240 更新為 v242；v242 的 `_shared/platform-auth.mjs` 與 `_shared/platform-handler.mjs` 完整回讀後，分別與 #614 head `aae17ed6a1f3b6fdac13849c88616a42cf420474` 及本次整合工作樹逐字相同（忽略檔尾空白）。此變更及其 migration 已由另一開發工作發布於測試後端，不能用 #615 的舊 handler 覆蓋。

已取消發布 run `46855529875`。回讀 publish job `143370981113`：等待完整 CI 步驟為 cancelled，資料庫及 Edge 發布步驟為 skipped；本輪沒有覆寫 v242。取消不計為發布成功。

比較兩方案：只發布前端會留下來源與後端版本不一致；整合已在線上的 #614 程式與原全部測試，再走完整同 SHA pipeline，可追溯前後端來源，採後者。保留 #614 作者與提交 ancestry，不修改其登入／收件者業務規則。唯一 Git 衝突是審閱清單的來源 digest 與 EOF 說明，保留雙方所有審閱與原旅程，digest 按實際合併檔案核對。

| 項目 | 不變條件與驗收 |
|---|---|
| 身分 | 官方 LINE verify、核准商家 Channel、固定主入口回復；跨 Provider 通知另以指定 Channel token + OA profile 查核 |
| 權限 | owner 可審核；notification_admin 只能綁定自己的收件者；pending、suspended、跨商家與舊憑證拒絕；RPC 只給 service_role |
| 狀態與資料 | 5 分鐘 challenge、一次性 proof、Provider 變更及停權撤銷；不刪除既有會員、預約或收件者資料 |
| 效能與連線 | 保留 #613 相同 token/Channel 的進行中驗證共用、上限 128、逐次授權、不新增 timer、不重送未知結果寫入 |
| 傳輸 | 保留會員及預約同專案 URL、redirect:error、主機大小寫相容與真實 Chromium 307 負向案例 |
| 部署 | 同 SHA 全基線 → 私有 ledger/checksum SQL → 29 個明列 Edge → 原生 Netlify 測試分支 → exact-SHA smoke |

## 實測、修正與證據

合併工作樹的應用及 scripts 2,611 pass / 0 fail / 0 skip；專屬 auth、audience、transport、CI 清單 164 pass / 0 fail / 0 skip；通知設定及傳輸 Chromium 8 pass。以上為提交前執行，不代表最終 CI。

新增收件者 PGlite/handler 用例原有一處預期越權 review 回 404。實際既有 `mine()` 先要求 owner 的一般管理員資格，回 `PLATFORM_QUALIFICATION_REQUIRED` 403；`platform-handler.mjs` 第 21 行早已定義此契約，對該帳號為正確拒絕。保留兩輪失敗記錄後，改為嚴格要求 403、該錯誤碼，並查回資料仍為 suspended / notification_admin。原 pending 綁定的 403 BUSINESS_FORBIDDEN 斷言照舊。沒有修改 runtime 取得通過。修正後三項收件者用例均通過。

補上 `tests/integration/postgres/merchant-notification-recipients.cjs`，接入既有 PostgreSQL 17 CI lane（保留所有原命令與 timeout）：

| AC | Given / When / Then | 實際測試與執行方式 |
|---|---|---|
| AC-COMPAT-004 | Given 私有綁定資料，When 再套 migration 並 dump/restore，Then 資料、RLS 及 service-role-only RPC 不變 | PostgreSQL 17 獨立資料庫、備份／還原、權限查核 |
| AC-COMPAT-005 | Given 已證明的同一 challenge，When 兩條實體連線同時 finish，Then 僅一條成功、另一條拒絕，最後只有一筆綁定與 audit | 真實兩個 pg_backend_pid、Promise.allSettled、最後資料查核 |
| AC-COMPAT-006 | Given 其他商家、到期、停權或 Provider 變更，When 使用原 challenge／憑證，Then 拒絕並保留隔離，重啟授權也不恢復舊憑證 | 控制 DB 到期時間、停權／復權、Provider CAS、最後資料查核 |

本機沒有 disposable PostgreSQL 服務，新增真實 PG 案例必須由最終 GitHub Actions 實際執行，未執行不計通過。

候選 `a65275918ab9562bbbc7629e60e7d81e75cfe490` 的 push CI PostgreSQL job `143376848906` 已實際通過 162 項（包含上列三項，0 fail / 0 skip），Deno 94 項及依賴 audit 均通過；這不取代更新後最終 SHA 的完整 CI。

同候選本機一次全量 DOM/SQL 為 906 pass / 2 fail / 0 skip（其中一項為父測試失敗統計）：唯一失敗旅程 BOOKING_TYPE。在排序寫入後，測試只等合成伺服器順序改變及 save disabled，就再按下移；disabled 同時也表示 `saveTypeOrder` 尚在 `await refreshAll(false)`，`reorderType` 在 busy 時依原契約拒絕。真實 Chromium 會等待遮罩 actionability，JSDOM 沒有幾何遮罩而可過早點擊；原 save disabled 斷言無法證明刷新完成。隔離重現為 2 pass（含父測試），沒有改 runtime 或斷言。本輪只在保留全部原斷言後增加等待既有可見「排序已儲存」訊息，再建立下一份草稿；不加固定 sleep、timeout 或重試。這是測試的完成事件契約修正，仍須在最後 SHA 重新跑完整 DOM 及 Chromium。

下一版 `808e06b1` 的指定 BOOKING_TYPE Chromium 1 pass、PG17 162 pass，完整 DOM/SQL 又發現 BOOKING_RESOURCE_SETTINGS 過早在讀回中的表單輸入（906 pass / 2 fail，含父測試）。此旅程手動按更新後，只等待原先就可能相同的欄位值，沒有等待 `refresh()` 的 finally；較慢的讀回會依既有流程重填技師選項。保留全部權限、hold/release、防重入與最後資料斷言，只在每次手動更新後明確等待既有 refresh 按鈕重新啟用，再修改下一個設定。沒有變更 runtime、提高時限、移除案例或重試；最終全量仍須實際重跑。

驗證器 SHA256 仍為 `2043bfc3b998cdfbe0a19223adf06076c54f934e5db11c4d3e01054aad8415eb`，與先前量測候選逐字相同。既有 `live-baseline-benchmark.json` 的 30 批、2/20 個重疊驗證，呼叫減少 50%／95% 的適用範圍保持；本次同步收件者功能不額外宣稱變快。`runtime-quality` 相對 `4ffc1c67` 為 0 新增／修改 timer。

## 發布與限制

沿用既有發行流程，不手動重播整個 SQL 目錄、不 blanket deploy、不改寫 private ledger。#614 的 `20261202220000_merchant_admin_recipient_binding.sql` 已有測試實例，CREATE TABLE IF NOT EXISTS／CREATE OR REPLACE／權限與索引會由 checksummed publisher 去重或相容套用，不會執行批次會員／預約刪除。以最終 release artifact 查核實際 SQL 與 Edge 版本。

真人 LINE 正向登入、跨 Provider 的本人 OAuth 與 OA 收件需要授權測試帳號及相同 Provider 的通知 LIFF，尚未執行，不能由合成 provider 測試推定。測試部署授權與真人驗收分開記錄。原有 SQL extension / index 提示仍見 README；未直接更改。

回復採新修正提交或相容的 revert PR、同 SHA 全 CI 再發布。保留已在線上的商家登入與通知功能，不退回缺少收件者路由的舊後端；資料庫以新的相容 migration 前進修復，不刪新私有表、綁定或 release ledger。
