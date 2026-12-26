# #448｜完成服務前後調整專屬技師名單

**確認後從名單移除實際技師，即使店裡仍有另一位專屬技師，30 分鐘服務也會結算成 0 分鐘。** 若完成前把原技師加回第二順位，基本分鐘、本人點數及邀請人加贈均正確。

基線 `7d63d0287d17db5d81b97f5d3f8cef48dd879490`。使用 Node 24、拋棄式 PostgreSQL 17.12 及原測試的合成商家與受邀會員。保留 dot 的 AC448-006、007 與四個既有 #505 子測試。追加的兩例載入分支現有的 `20261226042000_booking_exclusive_required_offer_scope.sql`，使用原預約與總管完成流程。未修改產品 SQL 或既有商家資料。

## 兩個新增案例

受邀會員 B 預約技師 X，服務 30 分鐘，每 30 分鐘 1 點。好友 A 是邀請人，回饋比例 10%。兩單均於確認後將名單由 X、Y 改為只有 Y。完成前後均從第一位參與人的服務明細確認實際服務仍為 X 的 30 分鐘。

| 測例 | 完成時名單 | 本人分鐘／點數 | 邀請人分鐘 | 完成後反轉名單重送 |
|---|---|---|---|---|
| `AC448-ROSTER-REMOVED` | Y | **0／0**，分鐘預期 30，未新增時數帳 | 0 | 加回 X，帳與更正依據不變 |
| `AC448-ROSTER-RESTORED` | Y、X | **30／1**，入帳一次 | 3 | 移除 X，帳與更正依據不變 |

重送使用原版本，兩次皆回 `BOOKING_CONFLICT`。已核對受益會員、服務時數與點數明細、點數餘額、雙方累積分鐘、好友加贈歸屬與原結算內容。未模擬同時提交或完成後新增更正。原 AC448-006、007 的空名單亦為 0 分，#505 四例均通過。Node 報 9 項，5 通過、4 失敗，含 3 個實際失敗子案例及父測試彙總。

## 結算鏈與修正時的注意事項

- `20261220153500_root_native_booking_completion.sql:169` 呼叫 `complete_booking_with_benefits_request`，再經 `20261109215000_booking_completion_calendar_bonus.sql:38` 進入 `complete_booking_with_rewards_base`。
- `20261226040400_booking_activity_exclusive_normal_recipient.sql:15–33,47–68` 取得結算採用的專屬技師。既有 `tests/integration/fixtures/business-runtime-schema.json` 內該基礎函式的分鐘與集點皆按相符技師篩選，因此實際 X 不符 Y 時，基本分鐘也會歸零。
- `20261205164556_friend_booking_time_settlement.sql:45–56` 以結算分鐘乘回饋比例並向下取整。第一例目前有 1 筆加贈歸屬紀錄，值為 0，邀請人時數帳沒有入帳。若只恢復基本分鐘，須另外防止無資格者誤贈 3 分鐘。本測試分別核對邀請人入帳及總分鐘，不限定日後是否保留 0 分歸屬列。

## 重現

在本分支根目錄執行。將 POSTGRES_TEST_CONTAINER 指向已啟動且只綁定本機連接埠的拋棄式 PostgreSQL 17 測試容器。測試框架為每次執行建立獨立臨時資料庫，完成後清理該庫。此基線預期退出碼為 1。從標準輸入執行以沿用原相對路徑，無需覆蓋常規測試檔。

```bash
npm ci --prefix MemberWebsocket-dev/tests/integration --ignore-scripts --no-audit --no-fund
cd MemberWebsocket-dev/tests/integration/postgres
container="${POSTGRES_TEST_CONTAINER:?請指定本機拋棄式 PostgreSQL 17 測試容器}"
port=$(docker port "$container" 5432/tcp | sed -n 's/^127\.0\.0\.1://p')
CI=true POSTGRES_TEST_PORT="$port" POSTGRES_TEST_CONTAINER="$container" node - < ../../../../validation/448-normal-reward-red.cjs
```

## 隔離修正試驗

基於 `019de06`，選用 `validation/448-owner-minutes-trial.sql`。試驗只在框架新建的 `ci_booking_` 臨時資料庫執行。預設仍重現上面的失敗基線。欲啟用試驗，在上段重現命令的 `node -` 執行前設定 `export AC448_MINUTES_TRIAL=1`。可在子 shell 中執行以免影響後續比對。

| 情境 | 本人服務分鐘 | 集點 | 邀請人回饋分鐘 |
|---|---:|---:|---:|
| AC448-006 空名單 | 30 | 0 | 0 |
| AC448-007 受邀會員、空名單 | 30 | 0 | 0 |
| 確認後移除實際技師 | 30 | 0 | 0 |
| 送出完成前恢復為第二順位 | 30 | 1 | 3 |

啟用試驗後，本機 PG17 的 8 個子測試均通過，含父測試為 9／9。另將隔離輸入的資格 SQL 換成 `58bcf204` 分支在 `validation/448-owner-merge/` 下的同名檔案，確認保留獨立核銷的資格變更和這組結算案例相容。這組測試只驗證預約完成交易，沒有另做獨立核銷。

- 既有結算鎖及受益人判定完成後，會員本人預約若不適用專屬優惠，僅依第一位的合格項目計入基本服務分鐘。沿用現有帳本及請求識別，原集點規則無法把此筆計入專屬集點。
- 原始結算即寫入僅計基本服務的標記，好友、同行與階級加贈各自略過。更正沿用此判定，不會因日後技師名單改變而追補或追回已結算獎勵。
- 既有四項 #505 關聯案例及兩項重送均保留。另核對後續安裝階級判定未改前三筆結算與分錄。原技師重新取得資格後，將原 30 分鐘改為 60 分鐘，預覽零寫入，實際套用與重送合計只增加 30 分鐘，沒有補發點數或邀請人回饋。

**限制**　僅供隔離實驗，沒有變更正式遷移、商家開通流程或執行環境。使用既有測試框架的階段式遷移與函式文字定位，實際整合前仍需核對 dot 最終版本的函式及執行順序。未測完整部署、收據、電話代登、並發或所有多人更正情境。
