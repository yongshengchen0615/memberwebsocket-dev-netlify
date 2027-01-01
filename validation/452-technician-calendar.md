# 同一日曆上的預約、排休與個人預約設定

[Trello #452](https://trello.com/c/i8vH3iJa) 的開發起點是 Integrated-Marketing-Platform 的 `930426776b0eb85d2e0aabccf5a6fd031f3d9e40`。以下是測試規格與交付檢查方法。實際發布版本、測試執行及外部環境結果另記於 PR 與卡片。

## 第一次核對　資料、權限與舊行為

* 技師本人的資料來自 `platform_technician_request`。原本的 `booking.month` 和 `booking.day` 只列授權可見的預約。不能新增休假的日期由同一個月查詢回傳。待處理的一般預約可能佔用日期，但日曆不會多取得會員名稱、聯絡資料或該預約的詳細內容。跨午夜的服務在實際佔用的兩天都擋假，結束時間剛好是午夜則只擋前一天。
* 原本最遠月份以今天加月份計算且受 730 天截斷。啟用月份限制後，1 代表最遠到下個月最後一天，24 也包含該月最後一天。未設定以往的月份限制時保留原技術上限，已建立且超出縮短後期限的假仍可依原權限移除。
* 原本可自行增刪技師自行排定的假，管理端及歷史匯入的假不能自行刪除。維持每位技師的正常權利。管理員按「開放臨時改假」後，一次成功編輯可包含移除管理員設定的假。來源不確定的歷史資料維持保護。開放綁定同店、指定技師、本次核准與修訂版。不提供次數設定。
* 上下班時間及排休沿用班表權限。「編輯技師預約參數」須在原申請人或共同管理員上明列授權。即使原先有班表或整個預約模組，也不直接授予新的編輯權。僅有參數權時不能建立班表、改上下班時間或讀取休假資料。技師本人仍依現有權限改自己的參數。三個數值沿用現有個人班表欄位與時間計算，0 分保持關閉語意。
* 個人緩衝未設定的技師繼承全店設定。管理端保留勾選時，只更新其他參數，下一次讀取仍會反映全店的新值。取消勾選儲存為個人值，縱使與當下店家值相同，也會更新版本，拒絕舊畫面覆寫。同一技師帳號改綁到另一位技師時，就算兩份班表及休假完全相同，舊畫面上的參數和排休草稿也不能落到新名單。技師端只取得不透明的版本值。
* 開發開始時唯讀檢查 TEST，一筆政策，零筆舊時段人數限制。遷移不改寫現有休假或原政策。其他環境若有逐日資料，舊限制保留，新增規則以同店仍生效的實際班別為準。已不存在的班別可沿用原值或移除，不能當新班別選用。

* 管理員儲存或清除排休時段後，資料庫會對同店私有頻道送出空白的更新提示。技師入口僅在核准、已連結、可見且上線時訂閱。Edge 從已驗證的登入來源決定商家，訂閱完成與收到提示時再次檢查閒置及本人資格，僅送出版本號。瀏覽器發現版本有變才重新讀取，讀取失敗時保留提示，避免沿用舊設定送出。背景連線不續期。連線中斷時有限退避，手動更新及回前景重讀仍可用。

## 第二次核對　交易與相鄰流程

| 驗證 | 情境與判定 | 規格檔 |
| --- | --- | --- |
| AC452-01、02 | 同月顯示班表、預約與休假。只查詢某日不改假。月份資料失敗可重讀，預約占用日不能增加休假。跨年與閏年均依台灣日期。 | technician-portal.spec.cjs、technician_calendar_parameters.test.js、provisioning-contract.cjs |
| AC452-03 | 已有預約、已取消預約、新預約和休假同時送出。相同技師和日期不能同時成功，取消後釋放。 | provisioning-contract.cjs 的 AC429-01/02 共用實際訂單與 AC452 |
| AC452-04、05 | 技師只看已保存的排休視窗。總管原生工作台、一般管理與總管商家設定保留原有效設定，未儲存的修改與失敗狀態可區分。 | booking-technician-workspace.spec.cjs、merchant_workspace_ui.cjs、technician-portal.spec.cjs |
| AC452-06 | 同店啟用技師的班別以開始及結束時間完全相符為準。重疊或跨夜的不同班分開計算。兩人同班搶最後一個名額只能成功一次，換班亦不可令已排休者超額。同筆改班時先撤銷指定的假，再檢查保留的日期及新增日期，任一步失敗均回復原班和原假。 | provisioning-contract.cjs、booking-technician-workspace.spec.cjs |
| AC452-07 | 同一份授權不累積。無有效變更、違規、舊版及重送不能多扣。成功一批後以同一交易記錄使用、遞增版本並關閉。重新開放後舊請求不能繼續使用。 | provisioning-contract.cjs、admin-technician-roster-grants.spec.cjs |
| AC452-08、09 | 分驗原申請人、共同管理員、技師、總管與撤權。提前可約 0–180、緩衝 0–120、延長 0–180。驗證舊表單不能寫這些參數、0 值、過期版本、未設班表及兩端重讀。 | technician_portal_policy.test.js、merchant_workspace_ui.cjs、admin-technician-roster-grants.spec.cjs、provisioning-contract.cjs |

保留同技師的交易鎖及跨技師共用的商家假額鎖。實際預約仍由既有服務時間、多人、技師資格及衝突檢查決定。既有預約不會因參數變更而被取消。參考 [時間選擇器](https://codepen.io/Isiler93/pen/oNLgGPj) 及 [多日選取](https://codepen.io/dsilvas/pen/wregzW) 的互動概念（2027-01-01 查閱），本版沿用現有月曆、表單與樣式，無外部程式碼或套件依賴。

## 第三次核對　版本、驗證與回復

於儲存庫根目錄及已配置的隔離 PostgreSQL 17 測試服務執行。原流程的完整測試和受保護發布另依 GitHub Actions 同版結果核對。

```sh
node scripts/runtime-quality.mjs --base 93042677
node --test scripts/ci-test-inventory.test.mjs
node --test MemberWebsocket-dev/tests/frontdesk_alert*.test.js MemberWebsocket-dev/tests/*technician*.test.js MemberWebsocket-dev/tests/*operator*.test.js
node --test --test-name-pattern='AC452|AC429-01' MemberWebsocket-dev/tests/integration/postgres/provisioning-contract.cjs
node --test --test-name-pattern='AC452' MemberWebsocket-dev/tests/integration/{merchant_workspace_ui,portal_idle_technician_ui}.cjs
cd MemberWebsocket-dev/tests/browser
npm test -- --workers=1 --grep 'AC452|AC-LEAVE-POLICY'
```

只向 TEST 發布。依序驗證資料庫、Edge、前端與兩個 TEST 網址的實際內容。瀏覽器合成測試不代表 LINE 實機或本人驗收。需要回復時先收起新增的管理入口與技師改假操作，恢復相容的前端和 Edge。已生效的政策、版本、核准及稽核資料留存，保留衝突防護並以後續相容遷移修正，禁止重寫既有遷移或還原整庫。
