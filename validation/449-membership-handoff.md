# #449 入會及好友活動獎勵初驗

本階段未接上線上功能。初始 TEST 為 `90a72b07`，`codex/449-membership-reward-policy` 首次推送前對齊 #455 合併基準 `6c93921590221ef1a6ea30a3ab5fd82acebd6d69`。合併基準不是發布證據。

## 設定與身份

- `membershipRewardUpdate` 每次只調整入會或好友其一，獎勵為有效集點卡正整數點數或固定分鐘。暫停時可保留舊設定，重新啟用須重新驗證。卡片資料、當天日期、商家及授權必須由伺服器提供。不得直接信任用戶端提交的範圍。
- `membershipRewardOccurrence` 只判斷首次事件。依現有 `member_friend_accept` 將獎勵給提出邀請者。好友以同商家排序後的雙方會員 ID 定位，移除重加或交換邀請方向不能建立第二筆。第一次入會依同店會員 ID 判斷。資料庫須在交易內查明過去是否已有該事件，歷史不明不發。事件識別只供內部帳本使用，不得出現在 LINE 內容。
- 舊版入會券、好友券和預約服務時數加成分屬不同規則，保留原流程。未沿用已退役的 `calendar_items.bonus_points`，沒有排入歷史重算。是否能在預約核銷仍由 #448、#505 的共用規則決定。

## 測試與限制

在根目錄執行 `node --test MemberWebsocket-dev/tests/membership_reward_policy.test.js`。另在既有一次性 PostgreSQL 17 測試服務與整合測試依賴就緒時執行 `node --test validation/449-member-reward-pg.cjs`。後者使用專案商家建置、好友請求、接受、刪除、反向重加的原有 RPC 與點數和時數帳本。兩條各以三連線寫入並驗證失敗回滾。合成設定為首次入會 2 點、好友邀請 30 分鐘，僅供測試。測後刪除此獨立測試庫。

判斷所需的首入會、歷史好友狀態由測試注入。測試中的領取表與寫入器只存在於拋棄式資料庫。沒有正式資料表或觸發器、商家設定端點、Flex 發送或上線開關。正式接線仍須核對舊會員／已刪好友的歷史來源、逐商家權限、帳本整數範圍、當下卡片與到期日、門檻發券及通知同交易防重。尚未驗收，回退時撤下本階段程式及測試即可，無資料遷移。

## 其他工作範圍

- `event/app.js` 的票券來自 `user.event.bootstrap`，`calendar/app.js` 的活動由 `user.calendar.bootstrap` 及日期明細供應。商家功能分別為 events、calendar。舊連結、切店及重新整理需逐一核對，保留 `member-system.js` 和伺服器既有身分範圍。單一入口不代表兩種憑證可混用。
- 同頁切換參考 [分段選擇](https://codepen.io/craftcodestudio/pen/emzpbXe) 與[縮放後堆疊的頁籤](https://codepen.io/EOTSS-ACCESS/pen/QwyKPJW) 的操作方式。預計兩類皆開啟才提供切換，一類直接顯示。保留原教學、鍵盤焦點與已領紀錄。未複製程式或樣式。
- 仍待原活動比例與相容、可使用日日曆、排休檢核、介面及商家切換驗證。預約優惠選擇委由 #448，須等實際整合後再做跨卡驗證。
