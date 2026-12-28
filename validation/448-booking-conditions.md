# #448 預約優惠與好友獎勵用語

以 Integrated-Marketing-Platform 已發布 TEST 的 `f22e5a29e97f4b9671f41840fad03136b1d0cbac` 為基準。依 12/27 12:00 的呈現補件，使用本機合成商家、會員與已發放券。未使用真實會員、帳務、LINE 或正式站。

| 編號 | 觸發條件與預期行為 | 回歸 |
| --- | --- | --- |
| AC-001 | 一組選完整類型、另一組只選同類部分項目時，各組分開摘要，保留組內全部及任一組成立的語意 | AC448-CATALOG-01、05 |
| AC-002 | 目錄截斷、缺名、已刪除或未啟用同類項目時，不漏出識別碼或推定全選。較高階級活動只預覽原公開內容 | AC448-CATALOG-02～04 |
| AC-003 | 已發放且通過本次預約條件的券按有效選項計數，受當日剩餘與上限約束。無法確認剩餘時不承諾張數。原活動僅提供條件參考 | AC448-COUNT-01、02、AC-BOOK-ISSUED-ONLY |
| AC-004 | 管理端新增兩組腳底服務條件並儲存，會員在 320 px 預約確認內以 Enter 展開、空白鍵選券。本次 1 張、當日可選 2 張，勾選後本次還可選 0 張，未送出預約 | AC448-CATALOG-05 |
| AC-005 | 一般與總管理員儲存階級、預覽更正及會員選擇技師時，顯示「回饋好友時數」與「好友同行加贈時數」，原欄位及獎勵歸屬維持原狀 | MEMBER_TIERS、BOOKING_COMPLETED_CORRECTION、booking_group_guidance、platform-access |
| AC-006 | 一般與多人預約單筆合計最多 20 張。日額不限或仍有餘額時，兩種券共用這 20 張，修改時可取消再選，快照共用的原清單與日額不變 | AC448-COUNT-03～05 |
| AC-007 | 高階活動保留標題與鎖定提示，隱藏說明和條件明細。原本適用的活動即使沒有階級限制，也保留條件並顯示活動進行中 | AC448-CALENDAR-01、02 |
| AC-008 | 同一預約的優惠重讀失敗時，保留已知條件並標明舊資料，停止用券送出，仍可取消勾選、重試或不用券預約。無法確認身分時清除資料 | AC448-COUNT-07 |

## 實作範圍與資料界線

- 基準在組合條件逐一列出服務，找不到名稱時顯示原始識別碼。原後台到會員頁的合成測試先重現「腳底服務＋腳底 90 分 或 腳底服務」。現在沿用既有類型工具與同店目錄，僅在筆數完整、類型全選且有名稱時縮寫。因分頁缺名稱時，最多再批次查 100 個識別碼一次，仍缺資料標示「項目名稱待確認」。所有資格判斷保留原始識別碼。
- `booking-benefits.ts` 沿用既有會員、權限、店家功能與階級判斷。原 `booking_benefit_redemption_wiring.test.js` 與 `integration/booking_benefits.cjs` 要求獨立活動僅供參考，因此只有合資格活動的說明進入既有條件欄，活動沒有可選張數或選取按鈕。
- `booking/booking-benefits.js` 只計算既有可勾選區的不同選項，依券種、優惠和集點卡分開。集點券保留 `chooseBookingPointOffers` 每獎勵僅顯示一個選項的規則。當日額度、可領取、實際持有及活動核銷總名額各有原判斷，逐券數字只代表本次可選。同步使用原查詢。失敗重試與撤權的處理見下文。
- 本輪更名限預約、管理及總管理介面。點數、加成、通知發送、資料寫入、主要技師及好友歸屬、非預約領券、歷史及月階級頁均未改動。沿用原權限與查詢，沒有新增可執行操作、資料表或計時器。

### 複核修正

在 `1b8fc746` 重現 AC448-COUNT-03、04 及 AC448-CALENDAR-01、02 四項失敗。持有 21 張同活動券時，即使已選 1 張集點券，仍顯示本次可選 21 張。已選 20 張再編輯時仍可多選。`booking-api` 與 `booking-group-api` 既有請求合計最多 20 張。現在只在一般預約的清單、勾選與本次張數共用剩餘空間，已選券維持可取消。AC448-COUNT-05 在 320 px 以鍵盤改選最後一張，攔截測試送出的 20 筆選項。

原高階活動預覽仍帶有項目識別碼、最低金額及人數，未限制階級的可見活動卻被標示需升級。現在由既有資格判斷統一狀態和說明，鎖定活動只保留公開資訊，條件欄位沿用原型別並清空。實際資格、票券及快照判斷不變。

### 同步失敗與重試

在 `d14feb4f` 同一活動有兩張券，選 A 後讓當日額度查詢失敗。當時兩張券仍可勾選，但「指壓 60 分」條件消失，選 B 又清掉警告。另在首次讀取失敗、無券送出結果未明後，重讀成功會使同一筆預約改用新的請求識別碼。

- 會員在原預約頁同步中無法用券送出。相同身分和商家收到網路、逾時或資料庫暫時錯誤時，上次條件標明來源，不顯示尚未確認的可選張數。可取消已選券，不能新增。重新載入成功後按最新回應核對原選項，空清單會撤下舊券。
- 商家或登入範圍沿用 `BookingSystem.requestGuard`。不同會員、撤銷存取、權限拒絕及不明回應清除舊資料。服務、日期及換單沿用原有條件檢查和讀取順序。無券預約仍可送出。純讀取狀態及未改選的功能更新保留原請求識別碼，改選後按原提交內容判斷。
- AC448-COUNT-07 涵蓋原 Edge 投影搭配合成資料層、原預約畫面與 320 px 鍵盤操作，攔截送出並模擬結果未明及查無紀錄。無真實交易。僅回復本次補件時，還原 `booking/booking-benefits.js`、`booking/app.js`、兩個入口版本參數及相應測試，不動 Edge、資料庫與已選票券紀錄。

## 驗證與回復

在 `MemberWebsocket-dev` 執行下列合成驗證。瀏覽器使用原管理、預約頁與 Edge 投影，後台儲存由測試用資料層銜接，非遠端 PostgreSQL。先以基準觀察到群組、缺名與用語失敗，另以每日上限 1 但回應剩餘 3 重現本次張數超報，再共用原勾選上限。

```sh
ADMIN_JOURNEY_FILTER='MEMBER_TIERS|BOOKING_COMPLETED_CORRECTION' node --test --test-concurrency=1 tests/booking_benefits.test.js tests/booking_party_benefit_selector.test.js tests/booking_completion_preview_detail.test.js tests/integration/booking_group_guidance.cjs tests/integration/booking_benefits.cjs tests/integration/feature_dependencies.cjs tests/booking_member_service_price_sort.test.js tests/snapshot_group_review.test.js tests/event_ticket_amount_requirement_display.test.js tests/cross_device_entry_inventory.test.js tests/integration/admin_human_journeys.cjs
deno check supabase/functions/_shared/booking-benefits.ts
cd tests/browser
node_modules/.bin/playwright test booking-benefit-review.spec.cjs booking-ticket-party-size.spec.cjs booking-early-date-preview.spec.cjs --grep 'AC448-COUNT|AC448-CATALOG-05|optional primary benefit review|AC-TYPED-TICKET|AC-DATED-TICKET|AC-REVIEW-002|AC-PUBLIC-OFFER|BOOKING-OFFERS-|AC-COMPACT-TICKETS' --workers=1
```

前版 `1b8fc746` 在本機 Node 24 交錯執行基準及候選各 400 次，暖機各 75 次。固定 120 項、每類 4 項、兩組條件（第 1 到 4 項或第 98 項），分別有集點券、活動券、參考活動。完整資料的合成讀取均為 21 次，p50/p95 從 0.360/0.902 ms 到 0.383/0.972 ms。模擬回應上限 60 筆時讀取從 21 到 22 次，p50/p95 從 0.296/0.410 ms 到 0.309/0.394 ms。會員端仍是一個優惠請求，優惠腳本 gzip 從 7,861 到 8,195 bytes。僅量本機投影，無網路及資料庫實際延遲量測。

複核以 Node 24 及 jsdom 交錯比較 `1b8fc746` 與修正稿，固定 21 張活動券、1 張集點券及 2 項活動，輪流還原空選和已選 1 張集點券，各暖機 60 次再取 200 次。兩版各讀一次清單，重繪 p50/p95 分別為 2.489/10.447 ms 和 2.490/7.491 ms，腳本 gzip 從 8,195 到 8,367 bytes。此為本機量測，未測外網延遲。

本次重試修正以 Node 24.22.3 和 jsdom 比較 `d14feb4f` 及候選。5 張活動券、選 1 張、連續同步相同內容，首次加 60 次暖機及 200 次量測，兩版各讀 261 次。交錯兩輪的 p50/p95 分別為 0.285/1.015 → 0.187/0.583 ms 與 0.338/1.027 → 0.223/0.617 ms。相同回應且沒有操作時沿用已繪製的條件。優惠腳本以 Node zlib gzip 等級 9 壓縮由 8,343 增至 9,072 bytes。僅為本機合成量測，不代表真實網路或手機效能。

回復時按提交反序還原 Edge、前端、資產版本與測試，依 TEST 發布流程核對。無資料遷移，無須重算舊權益。仍須同版完整 CI、獨立審查、受保護 TEST 發布、實際權限及 LINE 內建瀏覽器、讀屏與人工三遍驗收。
