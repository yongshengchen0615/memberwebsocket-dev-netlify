# #895 第四輪 01　商家強制傳送設定

以 TEST 6c93921590221ef1a6ea30a3ab5fd82acebd6d69 和同分支 3cbe9b3526ca2fa256e5627fdbc0555c9bc91183 為基準。這一段只儲存偏好並在建立事件時記錄是否適用。尚未改動取消、派送、扣點、關機。**請待 02–04 完整驗證後再整合，勿單獨發布這個介面。**

|情境|應保留及新增行為|證據|
|---|---|---|
|總管理員在各店的 LINE 預約轉傳設定切換|開關獨立儲存，原設定、點數、授權與其他店不變。缺少設定列視為關閉，未確認的回應不可冒充已存。|AC-895-R4-01 至 06、10。平台 API 僅限 TEST，既有用量與偏好合併一次讀取，前版資料庫會保留用量讀取。|
|舊店、新店、過期版本與兩人同時寫入|僅服務角色經現有 root 權限檢查存取。第一次新增與後續更新各有一個成功。舊版、錯店、撤權及超出範圍的寫入失敗。|AC-895-R4-07。拋棄式 PG17 使用兩個實體連線，核對舊工作、路由、額度與授權未被改寫。|
|新約事件與一房例外|記錄新約建立時當店設定及有效房數是否達二。既存事件保持關閉。僅一個有整房授權的目的地仍可保留偏好，但不會套用。取消事件不能自己開啟強制模式。|AC-895-R4-07。此欄位不構成傳送權限。派送前仍須逐房重查原綁定、當前權限、總開關與點數。|
|總管理端手機與桌機|維持原設定對話框、名單草稿與點數，單房提示、跨店重讀，晚回應不能出現在撤權後的畫面。|AC-895-R4-08、09。Chromium 320、390、768、1280。|

以 Node 24 執行下列命令，PG17 使用既有 CI 一次性測試服務，瀏覽器依專案 lockfile。測試不連真手機或 LINE。
```sh
node --test MemberWebsocket-dev/tests/*.test.js
node --test MemberWebsocket-dev/tests/integration/postgres/mobilerun-quota-contention.cjs
node --test --test-name-pattern='AC-REPLY-INHERIT-UI|AC-REPLY-SHARED' MemberWebsocket-dev/tests/integration/mobilerun_booking_relay_sql.cjs
deno check MemberWebsocket-dev/supabase/functions/platform-api/index.ts
cd MemberWebsocket-dev/tests/browser
npx --no-install playwright test mobilerun-legacy-contact.spec.cjs platform-access.spec.cjs --grep 'AC-895|AC-RELAY|AC-952|relay |quota |merchant switch'
```

測試前 2 個瀏覽器案例找不到開關，API 回 404。實作後本機 Node 2984 項、PG17 3 項、既有共用畫面 3 項、Chromium 20 項及平台型別檢查通過。尚未驗證已發布環境，下一步為實際逐房取消順序、剩 1 點的持久配對、結果不明與跨店停機。

回退優先保留前版。若已套遷移，先將應用程式退到前版，保留新表、事件欄位與舊資料，不修改已派送的紀錄或刪除已存偏好。後續若改動派送器，回退前須先核對尚未結束的配對與點數。

## AC-895-R4-11　發布範圍

首次推送 4fe33b8a 的建置 51966408130 在發布計畫檢查攔下新遷移。以該版加入指定檔名的雙環境斷言，重現正式發布清單誤含此檔。已將 20261226150500 限定於 testingOnlyMigrations，維持既有通用排除檢查，未更動遷移內容或執行發布。本機 101 項發布、分支、風險、測試清冊及環境檢查通過。日後新增此系列遷移，需於首次推送前先跑 scripts/supabase-release.test.mjs 與清冊檢查。
