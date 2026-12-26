# #952 同房引用、截圖與總管查閱

12/27 01:04 的五筆真機觀察由 Dot 提供。本次用自建的識別碼、UI 樹和圖像作合成回歸。沒有重播實際聊天、查詢線上會員、啟動手機、向模型提交圖像或發通知。

## 這版可以驗什麼

以 `f20be947c86e74ee07f1c16e1e867b8d30dc2f49` 為父版。前版只有隔離驗證，手機轉接器沒有雙圖收集方法，平台查圖元件的副檔名也不在靜態建置清單。此次在原轉接器、平台設定和伺服器權限入口接線。保留既有停用措施，不增加排程或開啟自動確認。

1. `mobilerunPhone.collectNativeReply` 只接受後端能力。先核同一租約與授權、待確認版本、唯一原始工作、服務商任務、原生房及獨立送達收據。核對 #895 `4bf15755f10a5f742b31bc862cea13ad12ffbc80` 的五個 submission 欄。服務端要先查**共用房所有商家**的碰撞，再核對所屬店。不可從識別碼重建送達，無紀錄則不讀手機。這裡只實作消費端檢查。
2. 只接受 LINE 前景、唯一房名、沒有輸入鍵盤、完整無重疊的對方原生引用與明確成功回覆。「確認」「已登記」只在此前提下列為候選。核原碼或實際送出的十碼、日期、時段及完整本文 UTF-8 摘要。送出本文和引用文字不完整就不進行。點前重讀，座標或授權改變立即停止。遇頂端截斷停在待確認，不自動滑頁或猜點。
3. 只點一次引用。點後核同房、獨立且唯一的自己發出原文、完整同碼與同一本文。原文若起初已可見，先確認它在引用上方、無重疊，且點後實際位移，單純同畫面或 204 都不夠。五筆與十筆測例使用獨立新畫面。沒有以畫面相鄰、搜尋功能或手打碼定位。
4. 依 [MobileRun 官方裝置截圖規格](https://docs.mobilerun.ai/api-reference/phones/devices/screenshots.yaml) 直讀兩次 PNG，不要求供應商儲存，不經 256 KiB inline 工具。只接受受限大小、格式及裝置尺寸相符的資料流，拒絕相同畫面。可信任的處理器還須完整解碼、做最小範圍裁切與遮蔽，按操作、店、房、授權版、圖別及內容摘要簽收。處理後清除暫存陣列。兩圖操作最長 120 秒，不自動重送。成功時只回傳供查閱的識別鍵。
5. 平台僅在 TEST 伺服器已註冊私有讀取器並授權、原始總管理員可操作該商家時顯示入口。清單及單組都重新驗權。切換、隱藏、撤權和逾期時清除。缺圖不拼接，沒有人工分類勾選。圖像模組改用可建置的 `platform/relay-evidence-review.js`。

## 如何複驗

- 在 `MemberWebsocket-dev` 使用 `node --test tests/mobilerun_native_pair.test.js tests/mobilerun_booking_reply.test.js tests/mobilerun_private_frames.test.js tests/mobilerun_reply_withdrawal.test.js`。含 5／10 筆、18 則普通文字、短回覆、遮蔽收據錯置、重讀、取消、跨房、撤權、過晚回應、雙圖超過 256 KiB 等。圖像皆為記憶體內合成 PNG。
- 在 `MemberWebsocket-dev/tests/browser` 跑 `npm test -- mobilerun-private-pair.spec.cjs mobilerun-legacy-contact.spec.cjs`。模組僅在具權限的商家設定按需載入。主頁相關三檔逐檔 gzip 合計增加 603 bytes，額外模組約 3818 bytes。未註冊、停用及無權限時不讀私有圖。
- 在專案根目錄，以本機隔離 PG17、Chromium 及測試相依套件跑 `node --test --test-concurrency=1 validation/952-private-review-pg.cjs validation/952-confirmation-pg.cjs validation/952-delivery-pg.cjs`。分開執行避免兩套租戶 fixture 同時改拋棄式叢集的 authenticator 設定。資料庫試驗涵蓋逐房權限、到期、重複通知防護和單次待送入列。這些隔離試驗沒有把新收集器打通至真實通知。

## 尚未驗證及回退

目前沒有部署獨立原生送達來源、持久化的授權與排他操作服務、經核准的實圖裁切遮蔽與私有保留服務、辨識服務或線上私有查圖讀取器。裝置畫面標題不能替代房鍵。完整原文可能被 LINE 摘要截斷，此時停止比對。未自動執行多筆翻頁、回跳導航、停機或真會員通知，沒有真機用量及速度結論。缺上述條件時不啟用。請由 Dot 在實際 TEST 基準整合、獨立檢查、依授權驗測。可整筆撤回此提交，不需資料遷移。

### 01:08 歷史資料核對補件

沿用既有 `platform_private.mobilerun_dispatch_events.reply_reference` 作全碼來源，以 created 事件的 tenant_id 和 booking_id 對應派送工作。服務端須另讀同店目前預約的版號及待確認狀態。有效的舊事件不能替代已移除的預約。本次新增 `AC952-HISTORY`，在隔離 PG17 用既有觸發器生成五個不同全碼，皆有同店同房及任務的 sent 工作，兩筆另有成功取消，現行預約為零。即使附上合成收據，最終仍是零筆復活、零消耗、零通知。手機端另驗五個相同條件的全碼及矛盾事件，不發出裝置請求。
