# #456 預約狀態與會員卡樣式

## 2026-12-28　合流後的驗證範圍

基準為 TEST `f22e5a29e97f4b9671f41840fad03136b1d0cbac`。接回 `371bc884..eb2a1a6` 的配色，保留會員教學及活動專屬技師的快取參數。只用本機合成資料。

| 情境 | 修前重現 | 候選行為與對應案例 |
| --- | --- | --- |
| 會員同日有已確認、待確認、未審逾時、已判定爽約 | 320 px 待確認為白底。套入舊配色後，明暗兩種模式的收合控制仍是淺綠底 | 待確認整卡與摘要為黃，爽約為紅，兩者保留文字、邊框、觸控與焦點。其餘狀態照舊。見 `booking-calendar-day-records.spec.cjs` 的 AC456-TONE |
| 鍵盤瀏覽同日四筆 | 第一筆摘要按 Tab 跳回關閉。外層收合、內層展開時反向 Tab 會選到隱藏按鈕 | 六個入口沿用同一個對話框腳本。循環包含原生 summary，只讓收合容器中第一個直接摘要及其可操作內容進入順序。AC456-KEYBOARD 驗正反向 Tab、Enter、Space、Escape 返回日期，`dialog_accessibility.cjs` 另驗巢狀、隱藏、停用及六入口版本 |
| 一般管理端保留取消申請和審核兩個時間戳 | 合成預約已審仍待確認，清單有標籤，月曆漏標 | 只在月曆快照排除已審的取消指標。原始資料、歷史、待審限制和實際狀態不變。`admin-calendar-navigation.spec.cjs` 從原管理端載入比對月與日。並查 BOOKING_CANCELLATION_RETIRED 及總管 AC456-TONE |
| 管理端暗色會員卡預覽 | 標題、名稱及邊框最低對比為 1.00、1.38、1.78 | `tests/browser/validation/456-tier-contrast.cjs` 覆蓋兩角色、四種寬度、十種款式、四個階級及兩種主題，含選擇、儲存、刷新及停用 |

本輪 25 個執行資產原始大小共 1,706,044 → 1,715,738 bytes，逐檔 gzip 等級 9 合計 396,953 → 399,298 bytes。沒有增加請求、狀態寫入、輪詢或訂閱。沿用現有對話框與樣式，無套件或後端調整。需回退時撤回本提交，保留後續他卡的資產版本與清冊指紋。

在 `MemberWebsocket-dev/tests/browser` 執行 `npm test -- --workers=1 -g 'AC456|AC-456|native root uses ordinary confirmed|confirmed no-show and unreviewed|AC-QUEUE-CARD|FRONTDESK_SETTINGS_HISTORY|AC505-064|AC505-083|AC505-.*[Hh]int|tier.*503|retired cancellation application|BOOKING_CANCELLATION_RETIRED'`。另跑上列預覽腳本、Node 回歸與對話框及管理摘要 DOM 案例。以候選實際執行結果、同版 CI 和獨立審查為準。真機、LINE 內建瀏覽器、讀屏與受保護 TEST 的正常身分操作仍待驗證。

### 交叉審查補件　一般櫃檯的拒絕預約彈窗

在 `1c89d40fbfc73e7248d48fbfd9cdcb27d7595e5c` 的一般櫃檯開啟拒絕預約，原預約卡有黃底，卻沒有「待確認」文字。先由 FRONTDESK_REJECTION_MODAL_390 及 AC-456-DESK 兩例重現。現在僅在原判定為待確認的卡內加入文字。拒絕修改預約不套用，取消、確認、送出及授權判定不變。獨立回退本增量可還原到上述版本，不涉及任何資料或歷史操作。

在 `MemberWebsocket-dev/tests/browser` 執行 `npm test -- --workers=1 -g 'AC-456-DESK|FRONTDESK_REJECTION_MODAL_|AC-SHARED-STAFF-004|AC-SHARED-STAFF-006|shared workbench keeps technician tabs|FRONTDESK_390 —|FRONTDESK_1280 —' frontdesk-booking.spec.cjs shared-frontdesk-staff.spec.cjs`。合成 Chromium 11 例通過，涵蓋 320、390、768、1280 px 亮暗文字與邊框對比、Escape 返回拒絕按鈕、改單、衝突登記、共用櫃檯及權限。未用真實會員或傳送通知。一般櫃檯 app.js 與 index.html 由 92,390 增至 92,510 bytes，逐檔 gzip 等級 9 合計從 26,838 到 26,863 bytes，沒有新增請求或計時器。

### 交叉瀏覽器複核　當日紀錄的鍵盤焦點

在 `c1cd0418dbb5b9d4d6c00e18ada8116c7e1e0eff` 以同日四筆合成紀錄執行 AC456-KEYBOARD。Firefox 142 在 320 px 按 Tab 先移至可捲動的紀錄區（可見 582 px，內容 1,270 px），再按 Tab 被彈窗導回關閉按鈕，無法到達第一筆「修改預約」。Chromium 141 原有順序正常，新增屬性檢查後可重現紀錄區缺少明確的 `tabindex`。

只在會員預約頁的 `.booking-day-records` 指定 `tabindex="-1"`。原生捲動、子項目焦點、其他對話框、身分檢查和操作權限不變。兩種瀏覽器的 320 px 暗色和 390 px 亮色案例均檢查紀錄區確實可捲動、正反向 Tab、最後一筆摘要可見、Enter 和空白鍵切換、Escape 返回日期，確認未觸發取消預約。瀏覽器以本機模擬視窗執行，未涵蓋真機、LINE 或讀屏。

使用 Playwright 單一 worker 執行 `booking-calendar-day-records.spec.cjs --grep AC456-KEYBOARD`，分別指定 Chromium 與 Firefox。HTML 從 40,588 到 40,602 bytes，gzip 等級 9 從 9,972 到 9,974 bytes。腳本與連結引用均為 58 個，沒有新增網路請求或計時器。可單獨回退此增量，保留其他彈窗的原有鍵盤導覽。

### AC456-AX-02　單獨辨識同日的預約摘要

基準 `640f7114` 的會員彈窗中，四筆卡片都有正確時間與狀態，但 Chromium 無障礙樹中的四個摘要都叫「展開預約詳細資料」。在原 AC456-KEYBOARD 加入名稱檢查，第一筆即缺少日期及 15:00。整合測例也重現了含星期的日期未納入名稱。

沿用原生摘要，將同張卡已顯示的日期和開始時間接在操作名稱後。畫面原文不變，無須讀取姓名或預約識別碼。若時間缺漏，重繪時移除先前的名稱，回到原文。若兩筆開始時間及日期都相同，無障礙名稱也會相同。

在 `MemberWebsocket-dev/tests/browser` 執行 `npm test -- --workers=1 booking-calendar-day-records.spec.cjs --grep AC456-KEYBOARD`，核對四個時段、展開和收合、鍵盤循環及焦點還原。從 `MemberWebsocket-dev` 執行 `node --test tests/integration/booking_startup.cjs`，另核對含星期日期、時間缺漏及恢復。Chromium 141 的 390 × 844 本機合成頁面修前、修後各 39 次請求，Enter 及空白鍵切換均增加 0 次。此為瀏覽器檢查，未實測真人讀屏。

會員 `booking/member-ui.js` 和 `booking/index.html` 合計由 53,789 增至 54,326 bytes，逐檔 gzip 等級 9 合計由 13,847 增至 14,030 bytes。只有會員入口的 member-ui 快取參數追加版本，管理操作清冊的來源與旅程均未變。沒有新增訂閱、計時器、查詢或資料寫入，授權、取消與通知流程不變。可單獨撤回此增量。

---

## 歷史證據

下列量測及測例數只適用於各段記載的舊版。2026-12-27 追加項目以 TEST 實發 `d48a5b7ab1ecf8bd1fd2916f66069b41695cf3c6` 為基準。限合成資料與本機瀏覽器。先前已交付的跨裝置工作與人工紀錄保持原狀。

## 第一遍　核對可見範圍與重現

會員日期明細、一般管理、總管理原本只有狀態文字或小標籤變色。月曆月檢視缺待確認文字，會員活動紀錄兩筆應分色而實際為零。一般和共用櫃檯整卡仍是表面底色，管理員查櫃檯歷史時已爽約會顯示「其他狀態」。會員卡暗色預覽沿用近白底，標題與名稱對比僅 1.00、1.38。

參考 [Gradient Dashboard Cards](https://codepen.io/azrikahar/pen/zYBGMVq) 的縮圖與文字分區，以及 [Dark Dashboard](https://codepen.io/jhawes/pen/JoXqJN) 的明暗層次。樣式沿用專案色票，沒有引入外部程式、圖檔或樣式。

## 第二遍　確認狀態來源與互動

只將明確的單筆狀態寫入 `data-booking-tone`。顏色跟著每次既有畫面重繪，沿用原資料、授權、鎖、排序和互動。共用主題提供黃色待確認及紅色爽約。獨立櫃檯未載入共用主題，使用相同配色並由瀏覽器測試核對兩端色值。

| 入口 | 檢查範圍 | 保留事項 |
| --- | --- | --- |
| 會員預約及歷史 | 同日多筆、日期明細、收合與展開各自顯示標籤和色塊 | 日期容器不著色。已確認、逾時未審的無法取消維持原意 |
| 會員過往受預約 | 僅辨認服務已提供的「待確認」 | 「未成立」可能有多種原因，不推測爽約 |
| 商家及總管理工作區 | 共享清單、總管狀態篩選與預約明細保留原操作 | 不預取聯絡資料，不增加可見範圍 |
| 管理員月曆與會員紀錄 | 月與日各自標示待確認。會員紀錄採用既有分類，更新後以新狀態呈現 | 月曆維持原篩選，不增加爽約資料。取消申請沿用舊分類 |
| 一般及共用櫃檯 | 新預約、原預約、獨立櫃檯既有連結，以及管理頁的原筆和後續登記資料分開判定 | 待修改、取消待審、歷史動作、紅綠黃工作量分頁與計數不套用單筆配色 |
| 技師 | 已確認預約有無故未到操作時仍是已確認 | 不擴增狀態。工作量、收據審核和風險稽核不代表預約狀態 |
| 同店一般管理及總管 | 四階十種會員卡面、選項切換、儲存重讀、受限階級不可聚焦 | 原本縮圖色和選取值不變。受限控制項另用虛線框 |

## 第三遍　回歸與交接

在 `MemberWebsocket-dev` 下使用專案 Playwright 環境，執行下列項目。DOM 檢查只驗內容，尺寸、字色和操作由實際 Chromium 驗證。

- `node --test tests/*.test.js`，另查管理端旅程清單及快取版本。
- 在 `tests/browser` 跑 `npm test -- -g 'AC456-TONE|AC-456|native root uses ordinary confirmed|confirmed no-show and unreviewed|AC-QUEUE-CARD|FRONTDESK_SETTINGS_HISTORY'`。檢查四個寬度 320、390、768、1280 與亮暗主題。單筆邊框和文字對比門檻分別為 3 和 4.5。
- `node tests/browser/validation/456-tier-contrast.cjs` 另外量測一般管理員及總管理員的卡面，共 640 組。暗色標題及名稱最低 8.52、11.68，亮色 9.22、16.56。選單邊框暗色 5.18、亮色 4.43，鍵盤焦點 9.64、10.02。另以合成權益停用銀、金及白金選項，確認值與縮圖不變。

本次 21 個網頁資產各計一次，原始總量由 1,638,763 增至 1,646,699 bytes，逐檔 gzip 等級 9 後由 379,079 增至 380,893 bytes。各入口只取用自己的檔案。沒有新增 API、資料庫改動、輪詢、重試或訂閱，未測量真機連線速度。

同版 CI 及獨立檢查另見原卡。交 Dot 在實際發布基準整合時，必須保留其他卡的快取參數和旅程，逐一複核 `admin-human-coverage.json` 來源指紋。真機、LINE 內建瀏覽器、原生選單彈出介面和受保護 TEST 尚待獨立驗證。可整筆回退本提交，無資料遷移或歷史資料復原需求。

## 04:53 續作

在已實發 #505 的 TEST 基準重套前次本機成果，保留 #505 活動專屬技師與 #447 每日額度設定。六個入口只在原有引用加上新的配色快取參數。保留既有 226 個管理操作測例編號，另列四種寬度的預約清單。

原管理摘要測例單獨取出渲染函式，缺少 STATUS_LABELS。已重現並載入線上程式同一份常數，驗證一般管理與總管的待確認、爽約和其餘狀態，保留複製、LINE 與轉傳斷言。AC505-077 同時要求原審查參數及新配色參數。

本機 Node 3016/3016、booking_copy 9/9、Chromium 27/27（含 AC505-064、083）及 640 組會員卡預覽通過。390 px 合成清單三筆，前後各兩輪，每輪 40 次收展，初始 18 次請求，收展增加 0 次。前版中位數 1.7–1.8 ms，候選 2.1 ms。只作本機比較，未量實機。若需回退，獨立撤回本次樣式、標籤、資產參數與對應清冊，保留其後其他功能的改動。

## 管理端窄版增量

基準 `58bafaa297a5f0b1b543293e18d034c2f5d2cd6b`，本機 Chromium 141，僅使用合成資料。原候選的同版 CI 與其他端驗證各自保留，增量需重新驗證。

| 驗收條件 | 原版重現 | 修正與回歸 |
| --- | --- | --- |
| AC456-TONE　預約月曆顯示完整待確認 | 10:00、同日會員，320 px 只見「待…」，360、390 px 只見「待確…」。DOM 與無障礙名稱仍完整 | 讓狀態獨立換行，時間與姓名仍為原摘要。亮暗檢查三個字的實際邊界，保留已確認、單日、日期切換及權限測例 |
| AC456-NARROW　會員使用紀錄的預約項目可換行 | 管理端與資料表允許 100 字，服務名稱 TestChain 重複 6 次共 54 字。320 px 頁寬增至 480 px | 只讓標題可斷行。亮暗逐一查 320、360、390、768、1280 寬度，整頁、卡片和標題不可溢出，沒有追加歷程查詢 |

在 `MemberWebsocket-dev/tests/browser` 執行 `npx playwright test admin-calendar-navigation.spec.cjs member-activity-subfilters.spec.cjs --grep AC456`。另核 `node --test ../admin_human_inventory.test.js`。同條件合計管理端 app.js、styles.css 與 index.html 從 585,916 至 586,426 bytes，沒有新增 API、訂閱、計時器或跨店資料讀寫。沿用原按鈕、日期與狀態判定。獨立回退本筆即可，合流後一併核對清冊指紋及資產快取參數。真機、LINE 與受保護 TEST 待 Dot 獨立驗證。

## 同版補驗未審取消

同一基準的 AC456-TONE 另核對總管理員清單與單日。若有取消請求且尚未審核，摘要及整卡都不套用新待確認標示。新待確認與已審後仍為待確認的預約沿用原標示。單日若有版本相符的清單資料，沿用既有資料來源。沒有變更取消、審核、重讀、狀態轉移或聯絡資料權限。

於上述瀏覽器測試目錄執行 `npx playwright test platform-access.spec.cjs admin-human.spec.cjs --grep 'AC456|AC-QUEUE-CARD'`，核對明暗兩態、未審禁操作、已審可操作、狀態按鈕及額外寫入次數。整合後含 booking-panel.js 與 booking-panel-core.js 的五項管理端資產，由 960,166 增至 961,102 bytes。新增快取參數只作用於變更資產，原參數與七組測試保留。可整筆回退本增量，無資料遷移。
