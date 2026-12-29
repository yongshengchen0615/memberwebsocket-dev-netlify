# #442 第一輪回頁重新驗證

[原卡](https://trello.com/c/FLPItg5K) · 開發基準 `Integrated-Marketing-Platform` 的 `f22e5a29e97f4b9671f41840fad03136b1d0cbac` · 延續 `b42f6a09` 的前景操作補救，再整合 #456 的預約配色及鍵盤操作，保留現有教學與其他功能的資產版本。

## 問題與範圍

預約頁使用商家 15 分鐘閒置政策。隔離 Chromium 在到期時清除工作階段與隱藏私有內容。如果網頁未收到離開訊號，原版在瀏覽器自行回焦時仍顯示閒置提示，第一次點擊亦未能重新登入。兩項均在本輪基準重現。舊候選處理點擊，缺少只收到視窗焦點的回頁驗證。上述測試能證明事件處理差異，回報者 iPhone 在當時傳遞哪些事件仍不明。

1. 以原本的能見度、視窗焦點、頁面還原和輸入事件處理，保留閒置期限與伺服器授權。若 WebView 僅送出返回訊號，可見頁面收到瀏覽器原生視窗焦點或可見狀態變更即可走原登入。表單欄位移焦不算返回。若所有生命週期訊號都遺失，第一次可信操作才作為補救，無法在完全沒有訊號時判斷使用者已返回。
2. 禁止用逾時本身或單獨的網路恢復作為登入觸發。離線返回後再次離開，清除待啟動狀態。舊工作階段不延長或復用。
3. 不增加計時器、輪詢、登入端點或後端資料變更。相比定時刷新，這個方案不需額外網路，也可避免使用者仍閒置時自動重新登入。保持舊版政策與總管例外，確認或同意仍走 LINE 官方流程。

| 驗收項目 | 操作與不變條件 | 隔離證據 |
| --- | --- | --- |
| AC442-01 會員、一般管理員 | 五個會員入口及一般管理員共用閒置機制。會員頁開好友中心、集點頁開票券彈窗、預約、活動、日曆閒置清除後，無需點擊即可回原商家。彈窗不自動重開或送出。 | member_surface_idle、client-startup-critical-path 使用同頁框架切換觸發 Chromium 原生視窗焦點，刻意遮掉往外的 blur。另測實際點擊、暫時失敗、撤權及 merchant_workspace_ui。 |
| AC442-02 獨立與共用櫃檯 | 逾期時先清空原工作台，原身分不可更新。單獨恢復網路、離線返回後又離開不能重登。 | cross_surface_reentry、frontdesk_fresh_login、frontdesk-tab-alert 兩個入口各自檢查新登入、原生回焦、手勢補救、拒絕及未重送。 |
| AC442-03 技師 | 原有閒置時限與權限仍適用。登入時沒有政策、之後伺服器要求重新驗證時，僅在等待重登期間加掛輸入監聽。 | portal_browser_idle、portal_idle_technician_ui 涵蓋前景、離線、隱藏視窗與拒絕。 |
| AC442-04 重複事件 | 首次可信按下、獨立點擊或一般鍵盤輸入在返回事件遺失時可開始。排除重複按鍵及同次按下後的相容點擊。 | 技師及櫃檯即時拒絕、關閉監聽後不再處理、同身分登入只有一次有效重驗。 |

## 離線返回與上一頁快取

獨立複核在 `d0878481` 發現額外的回頁途徑。測試用瀏覽器實際執行頁面，另用合成的 `PageTransitionEvent` 指定快取還原與順序。離線時拒絕要求，以免假設定掩蓋問題。

- AC442-DESK 及 AC-IDLE-FLP-TECH-UI 在兩種櫃檯、技師頁共 14 種情境中，原版本有 11 種會在還沒連線時讀設定。現在頁面暫停即清空原有工作台，等待可見且在線再發起一次驗證。離線返回後離開則撤回，重連後仍需等到再次回頁。
- AC-IDLE-FLP-SHARED-UI 從甲店連結進入，切到乙店後放入快取，經過期限再返回。保留的只有原選擇，仍以新取得的身份與權限決定可開啟商家。乙店撤權後不能讀乙店預約。外部瀏覽器需要 LINE 重新確認時，以相同來源和路徑帶回選定的乙店，保留原回跳驗證，仍須重新讀取權限。獨立櫃檯另驗快取前已清除登入人員姓名。
- AC442-ADMIN 的 15 種商家工作區、櫃檯設定和總管測例在修正前有 14 種提前送請求或重複啟動。設定頁離線直接重新導覽可能進瀏覽器錯誤頁。現在過期由閒置畫面負責一次重登，其他狀態保留原本權限重查，總管不套閒置政策。Chromium 另驗一般管理員離線時無額外設定要求。
- 初次與其他測試並跑，觀察到管理端啟動及慢速 SDK 測例逾時。保留原時限，改為分批重測。櫃檯同步測試的隔離環境補入還原狀態初始值，原有行為及斷言均保留。

## 成本與重現

同一 Node 24 的 gzipSync 對照整合基準 `c439eb47`，會員與管理共用檔增加 866 B，獨立和共用櫃檯各增加 317 B 與 516 B，技師共用及應用檔各增加 246 B 與 346 B。管理、櫃檯設定、平台應用檔各增加 43 B、36 B、173 B。各入口 HTML 增加 7–16 B。兩條預約返回情境各自從停在首次 claim 變為首次加一次按原商家重新登入。沒有額外查詢或效能提速主張。使用合成資料、攔截網路和合成 SDK。

```sh
node --test MemberWebsocket-dev/tests/member_surface_idle.test.js MemberWebsocket-dev/tests/portal_browser_idle.test.js MemberWebsocket-dev/tests/frontdesk_sync_lifecycle.test.js
node --test --test-concurrency=1 MemberWebsocket-dev/tests/integration/{portal_idle_technician_ui,portal_idle_settings_ui,merchant_workspace_ui,cross_surface_reentry,frontdesk_fresh_login,admin_startup}.cjs
cd MemberWebsocket-dev/tests/browser
npx --no-install playwright test client-startup-critical-path.spec.cjs frontdesk-tab-alert.spec.cjs
```

## 交接與回退

與其他卡合流時只更新閒置腳本的版本，保留教學、爽約、配色、預約等現有差異，按最終內容重算清冊。由本卡主責 Codex 依序核對同版完整 CI、審查、受保護 TEST 及實機。iPhone 和 Android 分別測 LINE 原頁、近期服務恢復、同連結重開、離線返回與外部瀏覽器。各端確認原商家與最新角色，確認總管豁免、撤權拒絕、失敗不循環。真機結果須另記，本輪未呼叫真實 LINE、操作商家資料或部署。回退只撤本次前端、資產版號、對應測試及清冊，保留現行閒置設定與伺服器驗證。
