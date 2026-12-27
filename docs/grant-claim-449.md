# #449 公用與商家排程的認領參數

[原卡](https://trello.com/c/HxroJ3gO)　TEST 基準 `47e06dcc7dd9bcd0959df699f47f819024a7b73c`。涉及既有通知，按 L3 交 Dot 獨立審查。僅供隔離驗證。

## 影響

`business-runtime.ts` 在公用排程成功後才取有效商家並各自執行。原處理器對公用認領送出兩個參數，但 `20260910_add_grant_notification_schedule_calendar_bonus.sql` 只在 public 定義一參數的認領。20261211055200 和 20261213111500 僅替已登記的商家安裝額外簽名。依此歷史，公用呼叫可能回 CLAIM_FAILED，並阻止這個入口後續處理商家。此為原始碼及隔離 PG 證據，未讀線上公用函式或實際佇列。

同一工作仍先驗證排程授權。沿用原本已讀取的商家範圍，公用只傳 p_limit，商家保留好友券和個別活動券兩個旗標。每次只認領一次。任何認領錯誤保留失敗結果，不重試其他簽名或切換商家。沒有更動 SQL、排程、角色、資格、發送器、重試識別碼、Flex、LINE 或商家設定。

## 驗證

1. AC449-CLAIM 公用及商家各驗空佇列、錯誤。原版兩個新測例失敗，原公用多帶 p_include_friend_coupon。修改後單檔 12/12，包含既有通知及授權，錯誤時沒有發送或回寫。Node 24 全套 3034/3034，治理及測試清單 18/18，Deno 離線型別檢查通過。
2. 從歷史 SQL 擷取原公用表及完整函式，建立合成會員與一筆到期工作。PG17.12 兩參數回 42883，未改動待發狀態。匿名與登入一般角色皆被拒。兩條 service_role 連線同時以一參數認領只一筆成功，嘗試次數 1，再認領為空。商家通知相關同檔 10/10。測試未實際呼叫 PostgREST、排程或外部服務。
3. 另在拋棄式副本套入原 `30d173845d23e79df6ea0ff440e0e203cca21702` 的獎勵驗證與來源檢查，保留兩側測試，Node 28/28、隔離 PG 10/10。這組額外對照沒有納入本分支。原新類別、舊來源過濾及首事件獎勵仍需分開核對，不得因本修補開始發獎或改寫歷史。

```sh
node --test MemberWebsocket-dev/tests/scheduled_grant_delivery_behavior.test.js
node --test --test-concurrency=1 MemberWebsocket-dev/tests/integration/postgres/merchant-notification-recipients.cjs
deno check --cached-only --no-lock MemberWebsocket-dev/supabase/functions/scheduled-grant-messages/index.ts
```

## 停損及回退

若實際 public 的簽名曾另補、缺少資料表，或歷史待發狀態不明，停在發布前。公用流程恢復後可能處理累積工作，並連帶啟動原商家流程。Dot 先依既有授權只核對簽名、來源類別、狀態及數量，不取內容與識別資料。需隔離外送並證實不會處理不應補送的舊訊息，否則不發布。不要用手動觸發認領或真傳訊驗證。

合併前可直接捨棄本候選。若已發布，依核准流程停下異常派送、核對已認領及已受理紀錄，再由 Dot 以先前已驗服務版本回退。保留佇列狀態、嘗試次數、通知鍵及收據。回退無法撤回已送出的通知，也可能恢復舊簽名問題。不得清空或重送佇列。
