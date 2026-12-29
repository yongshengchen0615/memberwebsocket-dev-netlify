# 程式品質、連線效率與憑證傳輸優化

## 範圍與決策

基線為 `Integrated-Marketing-Platform` 的 `d84aeb098474c46586bfb870a88b05a54fdff9b6`；工作分支為 `perf/connection-security-quality-20261202`，PR 回開發分支。適用環境為 MemberWebsocket-test（`bmwhojszsnxliekkhrka`）。正式設定、資料與部署不在本輪變更範圍。

| 項目 | 已確認事實與不變條件 |
|---|---|
| 目標 | 減少重疊 LINE 身分驗證連線，保護共用資料請求的憑證目的地，既有功能與錯誤契約不退化 |
| 身分 | 保留 LINE 官方 verify endpoint；每位等待者各自檢查 aud、iss、sub、iat、exp，不自行驗簽或保存已完成的登入結果 |
| 權限 | 身分驗證完成後，每一筆 API 請求仍執行原本的資料庫授權、商家歸屬及速率限制；撤權不能被共用驗證繞過 |
| 狀態 | 只共用同一 verifier instance、相同完整憑證與 Channel 的進行中 provider Promise；成功與失敗皆清除；上限 128 筆，超出者正常獨立驗證 |
| 資料 | 無 migration、無資料模型改變；預約、票券、點數、通知收件者、RLS、交易與冪等規則不變 |
| 限制 | 本機沒有 disposable Docker/PostgreSQL 17 服務，該層依既有 GitHub Actions 執行；未取得真實 LINE 測試登入憑證 |

比較「長效身分快取」與「僅共用進行中驗證」後，採後者：不新增失效／撤銷快取協定，每筆已完成之後的新請求仍聯絡 LINE；既有授權 RPC 不參與共用。沿用 `line-id-claims.mjs` 取代重複的 claim 驗證。沒有新增依賴、API 或背景 timer。

前端維持既有官方 Supabase URL 規則，補上 function URL 必須屬於 config 指定同一專案。`MemberSystem` 資料 POST 與 `BookingSystem.postJson` 拒絕 redirect；失敗的寫入仍回傳 `API_RESPONSE_UNCERTAIN`，不自動重送。這個防護針對共用資料傳輸，不宣稱已涵蓋所有舊模組或 sendBeacon。

## 驗收與測試映射

| AC | Given / When / Then | 執行案例 |
|---|---|---|
| AC-001 | Given 相同 Channel 與憑證，When 同一 verifier 收到 20 筆重疊驗證，Then 只有 1 次 LINE verify；結果物件各自獨立，後續新請求重新驗證 | `product_platform_auth.test.js` 的 OPT AC-001 |
| AC-002 | Given 不同憑證、Channel、verifier 或到期時間，When 並行驗證，Then 不跨邊界共用；每個等待者以自己的完成時間檢查到期 | 同檔 OPT AC-002 |
| AC-003 | Given 網路、429、503、無效 claims、timeout 或 129 個不同 token，When 驗證結束，Then 全部等待者取得正確結果，registry 有界且後續可恢復 | 同檔 OPT AC-003；控制時鐘與 AbortController，無固定 sleep |
| AC-004 | Given LINE verify 會攜帶 ID token，When 發出 provider request，Then redirect 模式為 error，既有 15 秒 timeout 保留 | 同檔 OPT AC-004 |
| AC-005 | Given 錯誤專案的 function URL，When 會員或預約資料請求開始，Then CONFIG_ERROR/CONFIG_INVALID 且沒有任何 HTTP 請求或殘留 timer；合法主機名稱大小寫相容 | `connection_transport_regression.test.js` 與 `booking-connection-transport.spec.cjs` 的 OPT AC-005 |
| AC-006 | Given 合法專案回應 HTTP 307，When Chromium 讀取或寫入，Then 不跟隨、不外送憑證；寫入只送一次並保留結果不明語意 | 同上 OPT AC-006；使用真實瀏覽器 fetch 與 redirect 處理 |
| AC-007 | Given 同一 LINE 驗證中的兩筆平台讀取，When 第二筆被撤除權限，Then 仍各執行資料庫授權，結果為 200 / 403，只有一筆取得清單 | `product_platform_auth.test.js` 的 OPT AC-007，使用實際 platform handler 與合成 DB adapter |

## 送審前實際證據

以下為工作樹送審前的執行紀錄；**最終提交的完整 CI、實際 LINE 登入與部署結果必須分別查驗，不能由本表推定。** 基線原有 regression 為 2,359 pass、0 fail、0 skip。新增重現案例在修正前有 10 項依預期失敗，修正後以下檢查通過。

| 層級 | 命令／工具 | 實際結果 |
|---|---|---|
| 專屬單元／API 契約 | `node --test MemberWebsocket-dev/tests/product_platform_auth.test.js MemberWebsocket-dev/tests/connection_transport_regression.test.js` | 157 pass、0 fail、0 skip；含原有 CRUD、scope、撤權與不重送 |
| 全應用 regression | `node --test MemberWebsocket-dev/tests/*.test.js` | 2,376 pass、0 fail、0 skip；修正前先執行基線 |
| 發布／建置工具 | `node --test scripts/*.test.mjs` | 231 pass、0 fail、0 skip；本機沒有啟用 PostgreSQL 服務，該完整層另由 CI 執行 |
| Chromium 指定傳輸流程 | `playwright test booking-connection-transport.spec.cjs`，Node 22.23.5、Playwright 1.56.1 | 6 pass、0 fail、0 skip；含既有 390/1280px、價格快照、429、撤權與新增實際 307 |
| JavaScript 語法 | 對全部 runtime JS 與 scripts 執行 `node --check` | 157 個檔案，0 失敗 |
| Edge 型別檢查 | `deno check --node-modules-dir=manual`，沿用 workflow 的 34 個入口 | exit 0；以同版 npm 套件本地解析，避免此環境 Deno registry 連線受阻 |
| Edge 邏輯與通知故障契約 | `deno test --node-modules-dir=manual MemberWebsocket-dev/supabase/functions/_shared/*_test.ts MemberWebsocket-dev/supabase/functions/booking-line-notifications/delivery_test.ts` | 94 pass、0 fail；LINE delivery 為明確標示的 provider fixture |
| 測試清單與 timer | `node --test scripts/ci-test-inventory.test.mjs scripts/runtime-quality.test.mjs`；`node scripts/runtime-quality.mjs --base d84aeb098474c46586bfb870a88b05a54fdff9b6` | 既有檢查通過，0 新增 timer |
| 套件稽核 | 兩個 tests 套件目錄分別 `npm audit --audit-level=low` | browser 與 integration 均 0 已知漏洞；不等於已排除所有漏洞 |
| 測試模式建置 | `BRANCH=Integrated-Marketing-Platform CONTEXT=branch-deploy node scripts/build-site.mjs` | exit 0，內部測試、SQL 與文件不進公開產物 |

## 效能前後比較

可重跑：`node scripts/benchmark-line-verification.mjs d84aeb098474c46586bfb870a88b05a54fdff9b6 /tmp/line-verification.json`。

原始資料見 [benchmark.json](benchmark.json)，包含基線完整 SHA、候選 runtime SHA256、Node 版本、時間、全部 30 組樣本與量測限制。相同合成 claims、相同 verifier API、相同 concurrency，基準／候選交替順序；provider stub 以事件迴圈完成，不對 LINE 進行負載測試。

| 情境 | 30 批舊版 LINE 呼叫 | 30 批新版 LINE 呼叫 | 減少 |
|---|---:|---:|---:|
| 每批 2 個相同憑證重疊驗證 | 60 | 30 | 50% |
| 每批 20 個相同憑證重疊驗證 | 600 | 30 | 95% |

這是進行中驗證的請求數改善，不是整站流量或真實 LINE 延遲改善。極短的 stub p50/p95 只供重跑參考，不用來聲稱網路提速。不同 isolate、不同 token／Channel、完成後的新請求不在此共用範圍。

## 其餘盤點與解除條件

Supabase 測試專案的 security / performance / health checks 均完成。剩餘提示為 `pg_net` 位於 public（1 個 warning）、8 處外鍵缺少 covering index，以及私有 server-only 表有 RLS 而無 client policy、未使用索引等 info。本輪不直接搬移 extension、開放 RLS policy 或刪除索引：需先查實際依賴與 query plan，避免排程、商家隔離或交易退化。

GitHub Project #5 API 回傳 403，沒有假裝已修改工作卡狀態。真實 LINE 正向登入尚無授權合成測試帳號；所有 provider fixture 均明確標示，未冒充 LINE 真人登入。沒有變更 LINE／LIFF/OA 設定，沒有發送訊息。

擴大 DOM/SQL 回歸第一輪有 897 pass / 4 fail。4 個失敗來自兩份 UI fixture 使用 `https://db.test`，與現有公開建置要求的官方 Supabase project URL 契約不符；以原始基線 common.js 重跑同四例確實通過，已定位為新增目的地檢查使不符合部署契約的合成 fixture 被拒絕。只將 fixture URL 改為 `https://fixture.supabase.co`，保留原本全部取消／現場修改的功能斷言、資料與時限；不得以此移除或放寬端點檢查。修正後在 9f74459 相同 tree 上完整重跑得到 901 pass / 0 fail / 0 skip；另加主機名稱大小寫邊界案例後，最終完整回歸再由新提交實際結果確認。

相容性覆核新增了兩個同專案主機大小寫案例，先證明單純字串大小寫比較會誤拒絕，再正規化大小寫。現有嚴格 HTTPS／Supabase URL 格式檢查仍保留，不能用其他網域、帳密、port、query 或 path 混淆通過。最後工作樹的 application + scripts 共同執行為 2,607 pass / 0 fail / 0 skip（2,376 + 231）；最後提交另由完整 CI 再確認。

## 執行與回復

沿用既有三條完整測試 workflow：`test-memberwebsocket-dev.yml`（含 PostgreSQL 17、Deno、全 Chromium）、`test-netlify-build.yml`、`test-memberwebsocket-ticket-policy.yml`。只在本版必要檢查與相應驗收齊備時合併開發分支。前端／Edge 的發布另遵守既有同 SHA gate；此送審紀錄不等於已發布。

變更無資料庫遷移：以 `git revert <本 PR 的合併提交>` 產生回復 PR，再跑完整 CI。需要回復已發布版本時使用前次已驗證的測試 Netlify deploy 與相容 Edge 來源，不能只回復前端卻忽略驗證器的 Edge 版本。未授權修改正式站。

官方介面參考：[LINE verify ID token](https://developers.line.biz/en/reference/line-login/#verify-id-token)、[Fetch redirect 規範](https://fetch.spec.whatwg.org/#concept-request-redirect-mode)。
