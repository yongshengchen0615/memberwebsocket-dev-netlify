# #448 預約優惠與好友獎勵用語

以 Integrated-Marketing-Platform 已發布 TEST 的 `f22e5a29e97f4b9671f41840fad03136b1d0cbac` 為基準。依 12/27 12:00 的呈現補件，使用本機合成商家、會員與已發放券。未使用真實會員、帳務、LINE 或正式站。

| 編號 | 觸發條件與預期行為 | 回歸 |
| --- | --- | --- |
| AC-001 | 一組選完整類型、另一組只選同類部分項目時，各組分開摘要，保留組內全部及任一組成立的語意 | AC448-CATALOG-01、05 |
| AC-002 | 目錄截斷、缺名、已刪除或未啟用同類項目時，不漏出識別碼或推定全選。較高階級活動只預覽原公開內容 | AC448-CATALOG-02～04 |
| AC-003 | 已發放且通過本次預約條件的券按有效選項計數，受當日剩餘與上限約束。無法確認剩餘時不承諾張數。原活動僅提供條件參考 | AC448-COUNT-01、02、AC-BOOK-ISSUED-ONLY |
| AC-004 | 管理端新增兩組腳底服務條件並儲存，會員在 320 px 預約確認內以 Enter 展開、空白鍵選券。本次 1 張、當日可選 2 張，勾選後本次還可選 0 張，未送出預約 | AC448-CATALOG-05 |
| AC-005 | 一般與總管理員儲存階級、預覽更正及會員選擇技師時，顯示「回饋好友時數」與「好友同行加贈時數」，原欄位及獎勵歸屬維持原狀 | MEMBER_TIERS、BOOKING_COMPLETED_CORRECTION、booking_group_guidance、platform-access |

## 實作範圍與資料界線

- 基準在組合條件逐一列出服務，找不到名稱時顯示原始識別碼。原後台到會員頁的合成測試先重現「腳底服務＋腳底 90 分 或 腳底服務」。現在沿用既有類型工具與同店目錄，僅在筆數完整、類型全選且有名稱時縮寫。因分頁缺名稱時，最多再批次查 100 個識別碼一次，仍缺資料標示「項目名稱待確認」。所有資格判斷保留原始識別碼。
- `booking-benefits.ts` 沿用既有會員、權限、店家功能與階級判斷。原 `booking_benefit_redemption_wiring.test.js` 與 `integration/booking_benefits.cjs` 要求獨立活動僅供參考，因此只有合資格活動的說明進入既有條件欄，活動沒有可選張數或選取按鈕。
- `booking/booking-benefits.js` 只計算既有可勾選區的不同選項，依券種、優惠和集點卡分開。集點券保留 `chooseBookingPointOffers` 每獎勵僅顯示一個選項的規則。當日額度、可領取、實際持有及活動核銷總名額各有原判斷，逐券數字只代表本次可選。同步、失敗保留、換日及撤權仍走原流程。
- 本輪更名限預約、管理及總管理介面。點數、加成、通知發送、資料寫入、主要技師及好友歸屬、非預約領券、歷史及月階級頁均未改動。沿用原權限與查詢，沒有新增可執行操作、資料表或計時器。

## 驗證與回復

在 `MemberWebsocket-dev` 執行下列合成驗證。瀏覽器使用原管理、預約頁與 Edge 投影，後台儲存由測試用資料層銜接，非遠端 PostgreSQL。先以基準觀察到群組、缺名與用語失敗，另以每日上限 1 但回應剩餘 3 重現本次張數超報，再共用原勾選上限。

```sh
ADMIN_JOURNEY_FILTER='MEMBER_TIERS|BOOKING_COMPLETED_CORRECTION' node --test --test-concurrency=1 tests/booking_benefits.test.js tests/booking_party_benefit_selector.test.js tests/booking_completion_preview_detail.test.js tests/integration/booking_group_guidance.cjs tests/integration/booking_benefits.cjs tests/integration/feature_dependencies.cjs tests/booking_member_service_price_sort.test.js tests/snapshot_group_review.test.js tests/event_ticket_amount_requirement_display.test.js tests/cross_device_entry_inventory.test.js tests/integration/admin_human_journeys.cjs
deno check supabase/functions/_shared/booking-benefits.ts
cd tests/browser
node_modules/.bin/playwright test booking-early-date-preview.spec.cjs --grep 'AC448-CATALOG-05|optional primary benefit review' --workers=1
```

本機 Node 24 交錯執行基準及候選各 400 次，暖機各 75 次。固定 120 項、每類 4 項、兩組條件（第 1 到 4 項或第 98 項），分別有集點券、活動券、參考活動。完整資料的合成讀取均為 21 次，p50/p95 從 0.360/0.902 ms 到 0.383/0.972 ms。模擬回應上限 60 筆時讀取從 21 到 22 次，p50/p95 從 0.296/0.410 ms 到 0.309/0.394 ms。會員端仍是一個優惠請求，優惠腳本 gzip 從 7,861 到 8,195 bytes。僅量本機投影，無網路及資料庫實際延遲量測。

回復時以同一筆提交還原 Edge、前端、資產版本與測試，依 TEST 發布流程核對。無資料遷移，無須重算舊權益。仍須同版完整 CI、獨立審查、受保護 TEST 發布、實際權限及 LINE 內建瀏覽器、讀屏與人工三遍驗收。
