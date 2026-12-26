# #449 入會及好友活動獎勵初驗

本階段未接上線上功能。初始 TEST 為 `90a72b07`，`codex/449-membership-reward-policy` 首次推送前對齊 #455 合併基準 `6c93921590221ef1a6ea30a3ab5fd82acebd6d69`。合併基準不是發布證據。

## 設定與身份

- `membershipRewardUpdate` 每次只調整入會或好友其一，獎勵為有效集點卡正整數點數或固定分鐘。暫停時可保留舊設定，重新啟用須重新驗證。卡片資料、當天日期、商家及授權必須由伺服器提供。不得直接信任用戶端提交的範圍。
- `membershipRewardOccurrence` 只判斷首次事件。依現有 `member_friend_accept` 將獎勵給提出邀請者。好友以同商家排序後的雙方會員 ID 定位，移除重加或交換邀請方向不能建立第二筆。第一次入會依同店會員 ID 判斷。資料庫須在交易內查明過去是否已有該事件，歷史不明不發。事件識別只供內部帳本使用，不得出現在 LINE 內容。
- 舊版入會券、好友券和預約服務時數加成分屬不同規則，保留原流程。未沿用已退役的 `calendar_items.bonus_points`，沒有排入歷史重算。是否能在預約核銷仍由 #448、#505 的共用規則決定。

## 測試與限制

在根目錄執行 `node --test MemberWebsocket-dev/tests/membership_reward_policy.test.js`。另在既有一次性 PostgreSQL 17 測試服務與整合測試依賴就緒時執行 `node --test validation/449-member-reward-pg.cjs`。後者使用專案商家建置、好友請求、接受、刪除、反向重加的原有 RPC 與點數和時數帳本。兩種獎勵各以三條獨立連線競爭寫入並驗證失敗回滾。合成設定為首次入會 2 點、好友邀請 30 分鐘，僅供測試。測後刪除此獨立測試庫。

初版判斷所需的首入會、歷史好友狀態由測試注入，現已改用下方的同交易驗證。測試中的領取表與寫入器只存在於拋棄式資料庫。尚未接上正式事件、商家設定端點或上線開關。實際接線仍須核對舊會員／已刪好友的歷史來源、逐商家權限、帳本整數範圍、當下卡片與到期日及門檻發券。

## 03–04 入帳後的 LINE Flex 與待發紀錄

接續 `48217071588f2567c9f1e6250f6d43f7dbeee4f8`。實作只組裝通知，未接入派送器。沒有新增請求、計時器或資料遷移。回退可撤下本次組裝函式、測試與說明，既有入帳及通知不受影響。

| 測試 | 合成情境與預期結果 |
| --- | --- |
| AC449-11、12 | 入會或好友接受，各以點數、服務分鐘驗卡片。沿用 `buildLineFlexNotice` 與商家頁尾。標題限制在單行，保留入帳時的卡名和實得值，對方姓名、會員 ID、內部鍵和任意佇列文字都不進入訊息。 |
| AC449-13、14 | 以同店已入帳證據、會員目前狀態及通知綁定重核。跨店、停用、測試帳號、收件者改綁、無有效重試鍵、兩種金額並存或來源不明均不產生卡片。 |
| AC449-10、15 | PostgreSQL 17 以合成一般會員與測試會員分開執行。缺少條款同意時一般會員無法啟用。領取、帳本及 `scheduled_grant_messages` 在同一筆模擬交易內寫入。中途回滾後可重試，三次競爭及反向重加不重複發獎或通知。一般會員兩筆獎勵各一筆待發，測試會員無待發。修改卡名後重讀仍顯示原值。 |
| AC449-16 | 以原三參數 `claim_due_grant_messages` 並行認領。過時任務再領保留原 UUID，供既有傳送程式當作重試鍵。達第三次上限後終止。已換綁會員不再組裝，未模擬成功收件。 |

在根目錄使用 Node 24 執行 `node --test MemberWebsocket-dev/tests/membership_reward_*.test.js MemberWebsocket-dev/tests/scheduled_grant_delivery_behavior.test.js MemberWebsocket-dev/tests/member_join_admin_worker.test.js`。以 `deno check MemberWebsocket-dev/supabase/functions/scheduled-grant-messages/membership-reward.ts` 檢查型別。資料庫測試沿用上一節命令，僅用本機拋棄式資料庫，沒有連線到 LINE。該驗證腳本須另外執行，未納入遠端 PostgreSQL 自動測試清單。

**舊版派送器會把未知類別視為一般通知。**正式接線前，須先讓舊版認領程序排除新類別，再由支援新類別的程序明確選取，並依當下會員模組授權及通知設定派送。不得先寫入線上佇列。真實交易觸發、舊版回退相容、外部送達與人工驗收均未驗證。

## 其他工作範圍

- `event/app.js` 的票券來自 `user.event.bootstrap`，`calendar/app.js` 的活動由 `user.calendar.bootstrap` 及日期明細供應。商家功能分別為 events、calendar。舊連結、切店及重新整理需逐一核對，保留 `member-system.js` 和伺服器既有身分範圍。單一入口不代表兩種憑證可混用。
- 同頁切換參考 [分段選擇](https://codepen.io/craftcodestudio/pen/emzpbXe) 與[縮放後堆疊的頁籤](https://codepen.io/EOTSS-ACCESS/pen/QwyKPJW) 的操作方式。預計兩類皆開啟才提供切換，一類直接顯示。保留原教學、鍵盤焦點與已領紀錄。未複製程式或樣式。
- 仍待原活動比例與相容、可使用日日曆、排休檢核、介面及商家切換驗證。預約優惠選擇委由 #448，須等實際整合後再做跨卡驗證。

## 12/26 23:33 指定續作，來源分流與認領隔離

接續 77ad046f68eb8d7705b375f349cf001c8cc20a94，核對已發布 TEST 6c93921590221ef1a6ea30a3ab5fd82acebd6d69。本段取代前段實驗中把兩筆合成獎勵放進一般待發表的做法。**候選會改動既有派送函式的來源檢查。新增的獎勵佇列僅存在拋棄式測試庫，沒有對外派送、安裝遷移或自動觸發。**

1. 現行人工排程由 grant-automation 產生 SGM 加上 32 位十六進位識別碼，建立者為已驗證的管理員 LINE ID。活動票券直發、好友券、固定券來源各有專屬標記，且排程與請求鍵相同，後續仍由原模組重新確認資格。修正前未知來源能走一般 Flex，人工請求名稱以 FIXED 開頭時被誤送入固定券檢查。AC449-17、18 先重現，再驗未知或錯置的來源取消、不推送，保留原派送的重試鍵、會員模組與固定券資格檢查。原固定券與管理員測試資料調整為實際寫入端產生的來源及排程鍵，保留舊斷言。
2. PG17 原商家一參數認領在舊版實得兩筆新獎勵。改為獨立待發，以同店、領取收據、會員三者共同外鍵限制，與入帳原子寫入。AC449-19 使用商家原一、二、三參數函式均拿不到新獎勵，原三參數仍可取得原人工排程。初領、逾時重領、過期回執、異店、取消及重複完成分開驗。逾時沿用原 UUID，前一輪成功回執不能覆蓋下一輪。表與函式均無用戶端或一般服務角色權限。Flex 額外要求同店、同收據及 1–3 次有效嘗試。
3. 未讀真實排程。若有倉庫以外的歷史寫入來源，嚴格檢查可能將其當作未知，整合前須先由 Dot 確認已知類型、舊待發及 public 認領相容性，不重發或改寫歷史。合成測試僅覆蓋商家資料庫與替身，不代表實際送達。正式事件接線、歷史獎勵依據、兩類功能同頁、日期與 #448 共用資格仍待續作。回退優先不採候選，或反向套用本段，保留舊帳本及待發資料，勿把新事件改寫回舊佇列。

```sh
node --test MemberWebsocket-dev/tests/{scheduled_grant_delivery_behavior,membership_reward_notice,membership_reward_policy,line_notification_dispatch_performance,member360_direct_ticket_operator_permission}.test.js
node --test validation/449-member-reward-pg.cjs
node --test MemberWebsocket-dev/tests/*.test.js
deno check MemberWebsocket-dev/supabase/functions/scheduled-grant-messages/{index,membership-reward}.ts
```

## 03–04 同店首次成功證明

接續 `81c6fb7268d0175910e406bbc1c18fcf6a9850ee`，沿已確認 TEST 基準 `6c93921590221ef1a6ea30a3ab5fd82acebd6d69`。僅限本機一次性 PG17 驗證。沒有產品遷移、外送、加入排程或改寫過往獎勵。

1. 舊好友接受、移除、反向再加可產生兩筆成功稽核。換綁後只依現有 LINE 身分回查會漏掉一筆。新增規則拒絕單憑「先前未接受」及「先前未入會」旗標推定新資格。兩種事件均檢查商家、固定會員或排序後會員配對、收件會員、動作與原成功稽核。僅由後端建立 firstProof。物件本身不能授權寫入。
2. `449-first-events.sql` 在鎖內先記錄觀察前既有會員及關係，保留原紀錄。觀察後由待處理轉為成功才留本交易記號，`449-history.cjs` 透過原 service_role RPC 後同交易連同成功稽核核對，入會另核會員同意與版本。好友首次需至少一方有自建立起可證的首次入會。兩個舊會員的歷史無法證實時保守不發。停用、缺證、舊交易與舊配對不補發。這個判斷不涵蓋刪帳後以全新 UUID 重建的情形。
3. PG17 以同商家、事件鍵、領取對象、稽核及交易編號核准一次寫入。入帳、私有待發與領取一起回滾。AC449-20 至 24 覆蓋兩店相同 UUID、合法不同配對、換綁後反向重加、舊 pending、停用重開、未領、偽造或缺稽核。沿用前段的原獎勵及認領相容測試。此 PG17 測試須另跑，不能只看 GitHub 綠燈。

```sh
node --test --test-concurrency=1 validation/449-member-reward-pg.cjs
node --test MemberWebsocket-dev/tests/membership_reward_policy.test.js
```

整合前仍需核對事件接線、舊商家升級策略、功能及日期設定、跨功能資格與人工驗收。回退可不採本段或撤回新增政策檢查與驗證檔，線上無此測試表。不得以缺少歷史推算新事件或排入補發。
