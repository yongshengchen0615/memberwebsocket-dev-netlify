# #442 第一輪回頁重新驗證

[原卡](https://trello.com/c/FLPItg5K) · 基準 `47e06dcc7dd9bcd0959df699f47f819024a7b73c` · 僅供獨立測試

**重現**　合成的預約頁使用新版閒置政策。閒置 15 分鐘後已清除登入並隱藏內容。若瀏覽器保留頁面卻未送出完整離開與返回訊號，點逾時提示仍留在原畫面。若計時器也被暫停，原先第一個操作只會察覺逾時，操作意圖未傳到重新登入流程。這能解釋一條可重現路徑，無法確認回報者 iPhone 當下收到的事件。

| 驗證 | 實作與保護 | 回歸 |
| --- | --- | --- |
| AC442-01 會員與一般管理員 | 僅新版政策在鎖定後等候可信的可見前景操作。傳遞第一個發現逾時的操作，先終止舊狀態，再走原入口的正常驗證。保留舊政策按鈕與總管例外。 | member_surface_idle、client-startup-critical-path 的五種入口、離線、重新開啟、暫時失敗及撤權，以及 merchant_workspace_ui |
| AC442-02 獨立及共用櫃檯 | 沿用原啟動及權限查核，先判斷逾時再記活動。離線已返回後又離開時，不能只因連線恢復就啟動。 | cross_surface_reentry、frontdesk_fresh_login、frontdesk-tab-alert |
| AC442-03 技師 | 保留原時限及授權檢查。兼顧登入時尚無閒置政策，之後伺服器要求重新驗證的畫面。清除等待事件，避免舊監聽持續觸發。 | portal_browser_idle、portal_idle_technician_ui |
| AC442-04 重複事件 | 可信按下、獨立點擊或非長按重複的鍵盤輸入可啟動。支援 PointerEvent 時排除跟隨按下的相容點擊，避免快速失敗後同一觸控又啟動一次。 | 技師與櫃檯連續拒絕。合成即時回應下，初次加重登由 3 次降為 2 次，失敗維持鎖定。 |

### 成本及相依

沒有新增計時器、輪詢、登入端點或後端資料變更。用同一工具逐檔 gzip 前後比較，會員與管理共用檔增加 348 B、獨立與共用櫃檯各增加 197、227 B，技師共用及應用檔各增加 233、236 B。各入口 HTML 增加 4–12 B。沿用原登入的身分、商家與角色查核，沒有為返回另外查詢。技師成功後若同一觸控的後續點擊到達新頁，可能記錄一次新身分的正常活動。未宣稱提速。

### 本機重現

從專案根目錄執行單元與整合測試，瀏覽器測試用既有 Playwright 環境。只用合成 SDK、資料和攔截的網路。

```sh
node --test MemberWebsocket-dev/tests/member_surface_idle.test.js MemberWebsocket-dev/tests/portal_browser_idle.test.js
node --test --test-concurrency=1 MemberWebsocket-dev/tests/integration/{portal_idle_technician_ui,portal_idle_settings_ui,merchant_workspace_ui,cross_surface_reentry,frontdesk_fresh_login}.cjs
cd MemberWebsocket-dev/tests/browser
npx --no-install playwright test client-startup-critical-path.spec.cjs frontdesk-tab-alert.spec.cjs
```

### Dot 複驗與回退

與 #961／#505、#456、#417、#60、#448 合流時保留各入口其他版本參數及清冊，按實際內容重算指紋。由 Dot 核對候選實際版本、撤權、總管、重開、離線和回到不同商家的情境。iPhone LINE 同頁、近期服務恢復、同連結重開以及 Android 與正式使用情境均無實機證據。未呼叫真實 LINE、操作商家資料或部署。回退只撤本次前端、資產版號及對應測試和清冊，保留現行閒置設定與伺服器驗證。
