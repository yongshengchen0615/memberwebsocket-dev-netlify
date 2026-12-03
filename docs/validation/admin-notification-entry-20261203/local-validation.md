# 候選版本的本機驗證證據

基線 `75706ae78169e540c460f5328fc6fc05877869aa`；本輪工作分支 `fix/admin-notification-proof-entry-20261203`。本文件記錄提交前已實際完成的檢查，合併 SHA、完整 CI、Netlify 及部署後 smoke 另外由 PR／發布 workflow 記錄，不能以本機結果代替。

## 根因與最小修復

資料庫唯讀診斷確認回報商家尚無 active 收件者，且存在未驗證的通知 challenge；通知驗證與商家管理端填入同一 LIFF ID。程式碼確認 `/admin/`、`/admin/workspace.html` 原先不處理通知 challenge，因此會啟動申請／商家管理登入，而非 `platform.notification-recipient.prove`。這證明一條可重現的驗證中斷路徑；實際 LINE Developers Endpoint 與真人授權並未透過資料庫證明。

新增小型入口判斷，於任何管理登入前互斥載入既有 proof 頁與 proof script；維持原 URL／liff.state，讓既有 LINE SDK 執行兩階段初始化。沒有通知 challenge 時，仍沿用原申請與商家操作。若沿用管理端 LIFF，設定頁不再提供替換 Endpoint 的複製按鈕；另建專用 LIFF 才顯示通知 Endpoint。

未新增 DB、RPC、權限、Channel、依賴、輪詢或 timer；沒有自動授權收件者。匿名 proof 只能提出候選，原管理員仍須通過既有授權及 finish，測試目標由伺服器選取已綁定收件者。

參考官方契約：[LIFF 開啟與回傳](https://developers.line.biz/en/docs/liff/opening-liff-app/)、[liff.init 完成前保留 URL](https://developers.line.biz/en/tips/2026/07/16/liff-url-additional-info/)。

## RED → GREEN

- 改前：`node node_modules/playwright/cli.js test notification-settings.spec.cjs --grep 'AC-PROOF.*admin/ primary'`，1 fail，exit 1；真正 Chromium 執行後找不到 `#recipientLinkStatus`，通知 proof 未被啟動。瀏覽器安裝／本機 full Chrome 的 AF_UNIX 限制不是此 RED 證據；改以正常 Playwright headless shell 執行才取得此失敗。
- 修復後：`/admin/`、`/admin/workspace.html` 以及原專用 proof 頁，各以直接 query 與 primary `liff.state` 重跑成功；fixture 先由真實 API 將商家管理端改成不同於申請端的 Channel，再設定相同 LIFF 作為通知驗證入口。實際 SQL 證明 pending → verified → 原管理員確認 → bound，LINE transport stub 的推送目標為獨立收件者；重放 finish 拒絕。

| 檢查 | 實際命令／範圍 | 結果 |
|---|---|---|
| Node 回歸 | `node --test MemberWebsocket-dev/tests/*.test.js` | 2395 pass，0 fail／skip，exit 0 |
| 發布及治理腳本 | `node --test scripts/*.test.mjs` | 231 pass，0 fail／skip，exit 0 |
| API／SQL／DOM | `node --test MemberWebsocket-dev/tests/integration/{merchant_notification_recipients,merchant_notification_delivery,admin_startup,merchant_workspace_ui}.cjs` | 51 pass，0 fail／skip，exit 0 |
| 相鄰登入／申請／通知 Chromium | `playwright test notification-settings.spec.cjs merchant-recipient-simple-binding.spec.cjs merchant-notification-self-simple.spec.cjs product-platform.spec.cjs merchant-workspace-v2.spec.cjs` | 66 pass，0 fail／skip，exit 0；之後僅擴充通知測試資料及增加 2 個專用頁案例 |
| 最終通知 Chromium | `playwright test notification-settings.spec.cjs merchant-recipient-simple-binding.spec.cjs merchant-notification-self-simple.spec.cjs` | 23 pass，0 fail／skip，exit 0；涵蓋六種入口、過期、非好友、缺 LIFF、無效 challenge、載入失敗、普通申請與 Endpoint 指引 |
| 建置 | `node scripts/build-site.mjs` | exit 0，輸出 dist |
| 接線／timer／差異 | `node --test scripts/ci-test-inventory.test.mjs`、`node scripts/runtime-quality.mjs --base 75706ae78169e540c460f5328fc6fc05877869aa`、`git diff --check` | 接線 3 pass，0 fail／skip；新增／修改 timer 0；exit 0 |

原 62 個 admin-human journeys 全數保留，只更新實際審查的來源 checksum 與本輪 review。完整同 SHA CI 仍須在合併前完成，包含全 Chromium、PG17、Deno、依賴稽核與建置。

## 同條件連線與效能比較

同一容器／Playwright Chromium 141 headless shell、390×850、每樣本全新 context、相同合成資格狀態／LINE transport stub，以 baseline SHA 的實際靜態檔與候選檔各跑三次普通 `/admin/` 申請頁。原始量測保存在本輪驗證報告；此比較不代表真人網路或 LINE 服務延遲。

| 指標 | 基線 | 候選 | 判定 |
|---|---|---|---|
| 同來源資源請求／次 | 72 / 72 / 72 | 73 / 73 / 73 | 增加一個小型入口 script |
| 同來源 resource encoded bytes／次 | 1,704,380 | 1,709,489 | +5,109 bytes（約 0.30%），未壓縮本機測量 |
| 資格 API／次 | 1 | 1 | 無額外 API／重複登入 |
| LIFF 初始化／次 | 1，原申請 LIFF | 1，同一原申請 LIFF | 身分流程不變 |
| proof HTML／JS／API | 0 | 0 | 只在通知 challenge 載入 |
| 合成頁完成時間 | 三次原始樣本由報告保留 | 181 / 168 / 171 ms | 樣本小且受快取／編譯影響，不宣稱加速 |

## 剩餘驗收與回復

真人 LINE 收件尚未執行；不能把 stub 的 HTTP 200 寫成真人收到。部署開發站後，原管理員應重新產生五分鐘綁定連結，在 LINE 完成通知身分驗證，返回原頁確認綁定，再「傳送測試給我」。若仍失敗，以該次頁面／API 錯誤及後端狀態續查，不猜測 ID 或跳過綁定。

回復為 revert 本輪前端提交並跑既有 CI／開發發布；沒有 DB migration、資料清理或 LINE Developers 變更需要回復。既有已驗證收件者不刪除。
