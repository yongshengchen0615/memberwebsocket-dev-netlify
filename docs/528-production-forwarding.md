# LINE 預約轉傳正式版發布核對

[發布卡 #528](https://trello.com/c/UuoDf6jr) · [#511](https://trello.com/c/rSxhcMf9) · [正式發布與回退檢查](511-production-interlock.md)

## 版本與範圍

以 master `19da3dc57c7cd9acd1139f99dc8e8c3ecfa91c07` 為底，對照 TEST `f9f1a181da8b4800614f48d917d35c5f9692525e` 的 #1100、#1108 和 #895。只移植已授權商家的第一部裝置、新預約及取消、逐房回執、扣點和佇列排空。保留櫃檯人工查詢、確認及原有通知。不讀取聊天室回覆，不擷取畫面，不自動確認或補發舊預約。

| 項目 | 發布後預期 | 啟用前另行核對 |
|---|---|---|
| SQL | 467 筆正式帳本原封保留，追加 20270102031000。私有表啟用 RLS，轉傳 RPC 僅服務角色可執行。初始無商家、收件房、排程或預約觸發器 | 商家資料庫結構、授權、點數、目的房與順序。只在明確儲存啟用時掛接商家事件 |
| Edge | 31 支既有服務加上 line-booking-forwarder。平台和轉傳端點共用正式設定檢查，預設關閉 | 正式裝置、擁有者、金鑰、回呼和排程。未交接時拒絕原 TEST 裝置。指定交接時只准 Phone 1 |
| 網站 | 總管在已審核商家的設定頁管理，依伺服器資料顯示正式環境。首次新增聊天室不預勾啟用 | 登入、停權、跨店隔離、逐房紀錄及台灣時間。一般商家只沿用授權範圍內的額度摘要 |

正式使用獨立私有表及端點，沿用既有服務 RPC 參數。測試專用 worker、查驗、定時開機、第二機、TEST 房名及憑證均不搬移。正式版要求專用房及明確開關，不接受舊共用設定或分開啟用的請求。新約顯示十碼，取消以取消標題辨識，共用原單關聯。內部任務參照採 LINE 前綴。只採計指定裝置回傳的任務結果和完全相符的房名及參照，沒有可確認的送達結果就隔離待查。Mobilerun 的任務 creditsUsed、裝置時間及商家轉傳點數分列。此路徑沒有 Codex 呼叫。

## 發布前與啟用順序

1. 鎖定本 PR 的 head、實測合併版本及雙站實發 SHA。核對同版 CI、獨立審查、TEST 雙房實收與計時、功能及效能差異、正式 DB 與私有收據共同截止點的還原及後寫對帳。合成還原僅涵蓋資料庫。前述證據和指定版本核准齊備前保留草稿。
2. 依 #511 合併 master。該動作會自動依序執行正式 SQL、Edge、Netlify。核對上版服務和設定回復點、合併版 CI、帳本摘要、各服務版號和部署 ID，再比對固定網址與正式網址。維持全域開關關閉。
3. 經另行核准後，確認專用 Android 裝置、LINE 登入、接收姓名和電話的授權及每個房名唯一。將 LINE_FORWARD_DEVICE_ID、LINE_FORWARD_OWNER_ID、LINE_FORWARD_PROVIDER_KEY、LINE_FORWARD_WORKER_SECRET、LINE_FORWARD_WEBHOOK_SECRET 分別在正式環境安全配置。兩個 secret 長度 32 至 256，彼此及供應商金鑰須不同。Vault 的 line_forward_worker_secret 需和工作端一致。禁止把實值放入版控、卡片或日誌。
4. 校驗回呼目標為正式專案的 /functions/v1/line-booking-forwarder，使用供應商簽章、時間及擁有者校驗，裝置事件與任務回呼只作喚醒。確認 pg_net、Vault、pg_cron 就緒，排除重複排程後，受控建立唯一工作 line-booking-forwarder-production，每 15 秒執行 `select platform_private.line_forward_relay_tick_when_needed()`。無工作不呼叫裝置。此 PR 不建立排程。
5. 確認已部署兩端版本，才將 LINE_FORWARD_ENABLED 設為 true。只由總管對核准店家設定逐房清單、額度及開關。強制傳送預設關閉，需至少兩個有效房才適用，沿用新約建立時的選項。僅在獲准後以一組新約與取消核對實收、十碼、逐房時間、點數、無自動確認、原通知及排空關機。禁止於正式大量試發。

## Phone 1 從 TEST 移交正式站

1. 先確認 TEST 無已領取、傳送中、待送或停機中的工作。核對供應商任務為空及 Phone 1 停機。保留待人工查核紀錄，關閉 TEST 商家轉傳、路由及專用排程，重讀確認。停用 TEST 工作端的 MOBILERUN_RELAY_ENABLED 和對應的供應商回呼。正式使用期間不得復用 TEST 裝置綁定。
2. 維持正式轉傳關閉，由管理者在正式 Edge 設定 LINE_FORWARD_DEVICE_HANDOVER 為 `phone-1`，LINE_FORWARD_DEVICE_ID 需同時符合已移交的裝置。移交設定只接受這一支，其他裝置和未識別的值都會停止轉傳。不設移交欄位時維持原有正式專用裝置規則，原 Phone 1 不可用。兩個專案分別管理金鑰和簽章，禁止沿用 TEST 的工作端或回呼密鑰。
3. 在完成前節的正式設定、排程、LINE 登入及收件房核驗後，才開放正式工作端及商家。需另在正式站由總管儲存核准的商家與聊天室，不搬移 TEST 授權、佇列或歷史預約。不得啟動第二支裝置。
4. 需要回復時先停止正式新工作並核對在途任務，確認裝置停機後再撤回設定。回復程式不會自動啟用 TEST，反向移交需另確認。

## 停用與回復

錯房、重送、重扣、漏送或版本不符時立即停止擴大。逐店停用並核對在途租約、任務、回執和點數。必要時暫停正式排程、停用全域開關及回呼，另查裝置是否仍運作。在途請求可能已送出，未能判定時保留紀錄並人工核對，不重播。全域關閉只會阻止執行和操作，未移除的商家觸發器仍可入列，恢復前先核對積壓及授權。

依 #511 經核准回復相容服務、網站及原有設定，停用新增端點。保留追加的資料表、帳本與交易。舊網站和服務不依賴新增物件。逐筆對帳新寫入、收據及通知，不整庫覆蓋。若回復版本缺少已啟用店家的管理入口，先在目前版本停用該店並確認狀態。

## 可重現驗證

- 使用 Node 24 執行 `node --test MemberWebsocket-dev/tests/*.test.js scripts/*.test.mjs` 與 `node scripts/runtime-quality.mjs --base origin/master`。Deno check 覆蓋 platform-api 與 line-booking-forwarder 的 index.ts。
- 使用 CI 專用 PostgreSQL 17 跑 provisioning-contract.cjs 的 AC511 和 mobilerun-quota-contention.cjs 的 T528。檢查升級重跑保留既有店家、合成備份還原、空白安裝、最後一點、單房、撤權、併發取消、途中加單、租約切換及回執去重。
- Chromium 跑 mobilerun-legacy-contact.spec.cjs 與 platform-access.spec.cjs 的相關旅程。實機首次搜尋、同房核對、耗時及實際扣費另記錄，不能從指令或模擬推論。
