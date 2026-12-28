# #417 第二輪個人權限設定

本輪將先前的 `d89a5444` 接到 TEST 基準 `f22e5a29e97f4b9671f41840fad03136b1d0cbac`。修改平台端的個人設定、入口版本與回歸測試。後端角色檢查、版本比對、整店開通、技師設定及已儲存資料維持原規則。

## 操作與驗證範圍

總管理員從「一般管理員審核與權限」展開原申請人，直接讀取此人的功能與操作細項。共同管理員保留現有的「更新核准功能」。一般管理員端不掛載這個視窗。整店的「調整已核准功能」與個人設定仍各自獨立。

| 案例 | 合成環境操作 | 預期 |
| --- | --- | --- |
| AC-OP-GRANT-SYNC-003 | 總管理員開啟同一原申請人的兩家店，另一視窗變更第一店，另以一般管理員讀同步資料 | 第一店反映變更，第二店不帶入第一店的設定。一般管理員讀取遭拒 |
| AC-SETTINGS-GRANT-003 | 先改 LINE、網頁抬頭，再保留原申請人的草稿，儲存另一名管理員的功能和操作細項 | 各人獨立。只改 LINE 或抬頭時不寫個人功能，別人儲存後也保留原申請人的草稿 |
| Root edits only the original owner | 先開店，再展開人員、修改操作細項、儲存、還原整店與切店 | 展開前零次個人讀取，展開後一次。須明確儲存才會寫入 |
| AC417-DIRECT-01 | 320px 深色鍵盤操作，依序模擬讀寫失敗、背景更新、儲存衝突及撤權 | 重試或失敗後焦點可見。同人收合保留草稿，衝突停用儲存，確認重讀才放棄草稿。撤權時移除可寫控制 |
| AC417-DIRECT-02 | 延遲 A 店個人權限回應，切到 B 店同一人後編輯，讓 A 店回應返回。再取消篩選、關閉和 Escape | B 店保持原值及未儲存內容。確認放棄後重開顯示伺服器原值。沒有背景寫入 |
| AC417-DIRECT-03 | 首次與手動名單讀取期間編輯個人權限，另一視窗改抬頭 | 展開狀態及功能、LINE 草稿保留，抬頭更新。名單忙碌時明示未儲存，禁止自動補送 |
| AC-637-001..008 | 共同管理員核准、修改與移除 | 只影響該人及該店 |

## 重現與修正

1. 基準的三組入口均多出一次「編輯個人功能權限」。沿用原生人員展開控制與現有功能欄位。前一輪參考 [Role Table](https://codepen.io/alphardex/pen/ZEGwNVr) 的人員與角色分列，未引入外部資產或元件。
2. 舊候選在名單讀取完成或另一人儲存後會重建整個視窗，遺失原申請人的草稿。現在保留同店同人且正在編輯的區塊，沿用原設定欄位的版本比對與合併方式。讀取回來需符合登入、店別、版本及當次請求。切換篩選或離開視窗前先確認未儲存內容。撤權與登出仍優先清除控制。
3. 沿用原同步週期。依 Playwright 時鐘分別核對開啟、更新名單與切店三次前景讀取，再前進五秒核對一次 B 店同步。無新增計時器。用 `gzip -9nc` 量得平台主程式 77,442 → 78,211 bytes，HTML 15,095 → 15,109 bytes。

## 重跑與回退

在 `MemberWebsocket-dev/tests/browser` 用專案鎖定的 Playwright 與 Node 22 執行下列測試。合成瀏覽器使用本機 HTTP、測試用 LINE 及隔離資料庫。

```sh
./node_modules/.bin/playwright test merchant-workspace-v2.spec.cjs product-platform.spec.cjs --workers=1 -g 'AC-OP-GRANT-SYNC-00[123]|AC-SETTINGS-GRANT-003|Root edits only the original owner|AC417-DIRECT-0[123]|AC-637-001'
```

在專案根目錄另執行 `node --test MemberWebsocket-dev/tests/integration/merchant_owner_operation_grants.cjs MemberWebsocket-dev/tests/integration/merchant_workspace_ui.cjs`，搭配完整 CI 與同版獨立審查。實機 LINE、讀屏與受保護 TEST 入口仍須另驗。合流時保留其他卡的版本參數及審閱紀錄，重新計算 platform/app.js 與 platform/index.html 的清冊指紋。回退只撤此次面板、入口版本、清冊、測試與說明的差異，保留已儲存設定。
