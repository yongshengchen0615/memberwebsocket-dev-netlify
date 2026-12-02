# 通知領取與會員修改通知的審查修正

## 問題、根因與範圍

PR #618 的候選 `c51cdce7f3e1b54612c327580621f0f9e780b267` 全部既定 CI 通過，但 GitHub 拒絕合併：有兩個未解決審查項目。沒有略過規則或將審查直接標成已解決。

1. P1：新 `notification_admin` 工作已由 fanout 排入佇列，但 `claim_booking_notifications` 仍只認租戶 `admins(role='admin',status='active')`，會略過已核准且獨立綁定的通知管理員。舊測試只停在排入佇列與解析收件者，沒有走 claim。
2. P2：`modified_by_member` 的通知有 `coalesce_key` 與原 15 秒延遲；原 fanout 只複製沒有 coalesce key 的工作，因而漏發會員修改預約。

範圍仍為測試環境。必須讓正確收件者收到通知，並保持通知管理員沒有預約寫入權限、商家隔離、撤權、原有合併／延遲／租約與重試語意。新增相容 migration `20261202230000_merchant_notification_claim_coalescing.sql`，不改已在測試資料庫套用的 220000 migration。

## 決策與實作

比較把通知管理員寫入租戶 admins、在 worker 重複複製可變的合併通知，以及沿用原通知交易：第一項會擴張預約權限，第二項需要另維護合併／過期／併發狀態。選擇既有 claim + notice_enqueue，保留原交易及唯一性約束。

- service-only 租戶本地 view 固定自己的 runtime schema，僅投影目前核准、綁定有效且通道相符的 notification_admin；直接查詢現行私有授權，不另存一份可能失效的授權快取。匿名／authenticated 無法讀取。
- claim 對 admin-channel 工作同時接受舊 active admin 與本地通知收件資格，仍沿用原 retry limit、lifecycle suppression、FOR UPDATE SKIP LOCKED 與兩分鐘租約。沒有把通知管理員加到 admins。
- 會員修改在原 notice_enqueue 的 booking transaction 內，將通知管理員加入該合併通知的收件者查詢。沿用相同 partial unique index、event key、15 秒 deadline、最新訊息覆蓋與 lifecycle suppression；不在 worker 複製可變的 owner row。
- 沿用 provisioning 的私有 schema 禁止規則。函式模板只引用 tenant-local view；view 透過控制面 installer 建立，新增 provision wrapper 保留完整既有安裝鏈。既有與未來商家都得到相同修正，重複套用不改佇列 ID 或 row type。
- 沒有新增 JavaScript timer、背景輪詢、HTTP API 往返或 runtime 套件。新增 view 的 SQL 查核是維持即時撤權所需成本，不另外宣稱通知延遲變快。既有 LINE verify 優化的原始資料及適用範圍維持不變。

## 驗收與重現

共享測試案例在 PGlite 與既有 disposable PostgreSQL 17 CI 都執行；不是 provider 真實 LINE 收件測試。

| AC | Given / When / Then | 證據與執行層 |
|---|---|---|
| AC-DELIVERY-001 | Given 核准且綁定通知管理員，When 真實 fanout → claim，Then 能領取；仍不在 admins、預約寫入被拒；停權後舊工作不能再領取 | 實際 SQL queue、claim、拒絕 API 與最後資料 |
| AC-DELIVERY-002 | Given 會員修改同一預約兩次，When 原會員 SQL RPC → notice_enqueue → claim，Then 只有同一 pending 合併工作、內容更新、保持 owner 的 deadline，到期後只領取一次 | 原會員 update_group_booking_request_v2、相同 queue ID、event key、訊息與租約 |
| AC-DELIVERY-003 | Given 待送修改通知，When 預約取消或收件者解除綁定，Then 舊通知不成為可領取工作 | lifecycle suppression、撤銷後 claim 與實際最後狀態 |
| AC-DELIVERY-004 | Given 原商家與櫃檯 claim guard，When 新 migration 套用兩次、再開通新商家，Then queue ID／row type／櫃檯 guard 保留；新商家不能繼承其他商家收件者，client roles 不能讀 view | 真實升級／新 provision、schema／role 查核 |

修正前，透過 fixture 的既有升級階段選項 `beforeRecipientDelivery:true` 執行前三項（完整原 SQL 與真實會員 RPC，不改 assertion），得到 0 pass / 3 fail：管理員被 skipped、修改通知不存在。首次 fixture 編寫過程有欄位／未選技師問題，已依原資料模型與 RPC 契約修正後重現，不將這些設定錯誤當成產品證據。

修正後四項 PGlite 測試皆通過，0 fail / 0 skip；原 PostgreSQL CI 增加相同四案例，原有命令／timeout 保留。最終同 SHA 的全部 CI、實體 PG、部署與真人 LINE 狀態仍須分開查核，先前 c51cdce7 的綠燈不代表新 migration 已驗證。

命令：`node --test MemberWebsocket-dev/tests/integration/merchant_notification_delivery.cjs`；真實 PG 由原 `postgres/merchant-notification-recipients.cjs` 註冊同一組案例，接入 PostgreSQL 17 lane。完整回歸及 CI test inventory 不排除新增案例。

第一次擴充後的全量 DOM/SQL 為 911 pass / 1 fail / 0 skip。唯一失敗在既有收據 lifecycle 測試：原測試捕捉照片後固定 tick 20ms，真實 JSDOM FileReader 在併行負載中尚未讀取完成。依 production `reader.onload` 會同步啟用提交的契約，harness 保留原生 FileReader，只監聽 loadend 作完成事件，再執行原先全部「已可提交／鎖定重拍／完成立即關閉／只上傳一次」斷言；不提高時限、不重試、不改 runtime 或 mock 圖片讀取結果。最終完整基線仍重新執行。

發布前唯讀比對真實 TEST template，發現 `notice_enqueue` 已使用 `left(admin_message,8000)`，舊 fixture 為2200。遷移因此只取代 coalesced branch 的 admins 來源查詢，先確認原 deadline 上下文，再以位置只替換第一次匹配；保留整個 SELECT、訊息長度與後續非合併通知來源。AC-DELIVERY-004 同時以線上8000版本及原櫃檯guard升級，確認既有與未來商家的8000設定不變。無法識別的來源仍以 SOURCE_DRIFT 拒絕，不能靜默覆寫。

## 發布與回復

全量基線與新驗收通過後才處理兩個 review thread、合併及發布。SQL 使用原 checksummed ledger、移轉交易與 explicit Edge 發布，不直接更新正式資料。回復以新相容 migration 前進修復並保留佇列／綁定資料；不能靠刪除授權表或擴大 notification_admin 成為 admin 處理。
