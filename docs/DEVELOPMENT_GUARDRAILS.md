# Integrated Marketing Platform｜第一性原理開發、相容性與回歸驗收規範

**適用範圍：** `memberwebsocket-dev-netlify`、GitHub [Project #5](https://github.com/users/yongshengchen0615/projects/5) 工作卡、由該 repository 交付的 Platform / Admin / Member / Booking / LINE / Points / Tickets / Storage / Supabase / Netlify。  
**原則：** 保護既有行為 > 最小修改 > 擴展功能；嚴禁為通過測試而放寬安全或移除有效驗收。本文件不取代現有業務需求，遇到衝突先用既有契約、實際程式及使用者確認的規則釐清。

## 1. 一次改動必須交付什麼

| 第一性原理項目 | 問題 | 強制產物 |
|---|---|---|
| 目標 | 哪個角色要完成什麼行為？ | 可觀察的完成條件、明確排除範圍 |
| 身分 | LINE/session/憑證如何辨識使用者？ | 身分來源、登入／登出／撤銷路徑 |
| 權限與歸屬 | 哪位管理員／會員對哪個商家／資源有權限？ | 伺服器端授權矩陣與拒絕案例 |
| 狀態 | 申請、核准、停權、預約、票券等如何轉移？ | 合法／非法狀態轉移及撤銷條件 |
| 資料 | 哪些交易、唯一性、冪等性必須守恆？ | 不變條件、遷移相容與回復方案 |
| 限制 | 現有程式與外部系統有哪些不可改的契約？ | 實際讀取的程式路徑、依賴、環境差異 |
| 驗收 | 怎麼證明原流程依然正確？ | AC-001 起的 Given/When/Then、測試映射 |
| 失敗 | 越權、重複請求、併發、逾時、重連會發生什麼？ | 負向測試和可觀察的資料結果 |

大幅重構需比較「最小修復」與「架構替換」的可驗證性、風險、回復成本、相容性；先證明替換必要才採用。尚無充分證據時，不得把猜測寫成根因或已修復。

## 2. 工作開始的必備盤點

- 讀取指定工作卡、相依 Issues、實際運作的 HTML/CSS/JS、Edge Functions、SQL migrations、相關 tests、workflow、Netlify 設定與既有 PR；不依主觀印象推定現有功能。
- 記錄 `base branch`、`target branch`、基線 SHA、變更檔案清單、既有失敗與環境限制。整合工作以 `Integrated-Marketing-Platform` 的當下 HEAD 為準，不假設 `main`／`develop` 同步。
- 修缺陷先以測試固定「改前會失敗」的情境（RED）；若舊版已失敗，明確列為既存缺陷，不把它歸咎於本次改動，也不以此免除回歸責任。
- 對跨模組變更建立 contract map：入口頁面 → 前端事件 → Edge/RPC → transaction/outbox → RLS → 通知／同步。單純畫面正常不能當後端正確。

## 2.1 開發環境優先與正式授權

**預設規則：除非使用者針對本任務明確指示修改正式環境，所有開發都從開發分支與開發環境開始。** 本節適用新功能、缺陷、重構、設定、migration、Edge、部署及外部服務；優先於歷史文件中未區分環境的操作指引。

| 用途 | 分支／PR 目標 | Supabase 專案／ref | 設定／站台 |
|---|---|---|---|
| 預設開發與驗收 | 最新 `Integrated-Marketing-Platform` → 獨立工作分支 → PR 回 `Integrated-Marketing-Platform` | MemberWebsocket-test／`bmwhojszsnxliekkhrka` | `MemberWebsocket-dev/config/testing/config.json`；`https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/` |
| 明確授權後的正式作業 | `master`；正式 PR／發布須依本任務授權 | MemberWebsocket-main／`dbuquirnaskrwcamdxki` | `MemberWebsocket-dev/config/production/config.json`；Netlify production context |

- 開工及每次寫入前，核對 source/target branch、完整 SHA、實際 URL／project ref、服務帳號連線與資料範圍。repository default branch、目錄名稱或舊沙盒描述不能代替核對；目標不明先停該寫入，繼續可獨立完成的開發工作。
- 正式變更包括推送／合併 `master`、部署／回復正式前後端、修改正式設定檔（即使該檔在工作分支）、正式資料庫結構／資料／Edge／Secrets，以及正式 Netlify、LINE／LIFF、Bird 設定。正式唯讀診斷可以協助定位，但不能延伸為寫入或使用正式會員進行破壞性測試。
- 「繼續」「修好」「實作完成」「部署完成」未明確指定正式環境時，僅授權開發範圍。開發驗收成功、可用憑證、既有自動部署或其他任務的歷史正式授權，均不自動授權本任務改正式。本任務已明確核可的正式範圍持續有效，無須逐步重複詢問。
- 先完成可審查的開發候選、適用完整測試、變更影響與回復方案，再就尚未授權的正式操作取得指示。明確要求合併 `master` 時，須告知會觸發既有正式 SQL → Edge → 前端流程；不得為了「兩邊同步」自動開啟或執行正式合併／發布。
- 開發資料、設定、憑證與外部服務須核對所屬環境；不能因共用供應商帳號而覆寫正式用途。緊急程度不能取代正式授權、安全、備份及測試 Gate。本規則為工作約定，本輪不新增機器阻擋或修改發布 workflow。

### 環境與授權驗收案例

| AC | Given／When／Then | 證據 |
|---|---|---|
| AC-ENV-001 | Given 新任務未指定正式環境，When 開始實作，Then 從最新開發分支建立工作分支、PR 回開發分支，使用 test ref 與 testing config | branch／SHA、PR base、URL／ref |
| AC-ENV-002 | Given 只有「繼續」或「部署完成」，When 決定操作範圍，Then 不推送／合併 master、不寫正式服務或 production config | 任務授權與實際操作清單 |
| AC-ENV-003 | Given 開發候選已驗收且正式操作尚未授權，When 準備正式發布，Then 先提供候選 SHA、測試、影響與回復，再取得明確正式指示 | 開發證據、正式指示及發布清單 |
| AC-ENV-004 | Given 正式授權已明確存在於本任務，When 繼續該範圍工作，Then 不重複詢問，仍完成原有測試與發布 Gate | 原授權、範圍核對與同版證據 |
| AC-ENV-005 | Given 分支、ref 或外部服務用途無法確認，When 即將寫入，Then 停止不明目標寫入且繼續獨立開發；正式唯讀查詢不擴張為寫入 | 寫入前核對及阻礙紀錄 |

## 3. 既有功能保護矩陣（最低驗收，不得縮減已存在案例）

| 領域 | 不變條件／檢查重點 | 優先對應既有測試或工作卡 |
|---|---|---|
| 三端啟用、功能授權 | 一般管理員申請後只能等核准；總管理員開通模組即解鎖獲准功能；一般管理員不可誤進平台，會員看不到他店資料 | #34、#41、#49；`product_platform.cjs`、`product-platform.spec.cjs` |
| 停權／權限／工作階段 | 後端拒絕未登入、跨商家、降權舊憑證；角色改變不可由客戶端自改 | #34、#41；Edge/SQL 權限整合與負向測試 |
| 預約／通知路由 | 會員預約 → 管理端 LINE；管理端確認、修改 → 會員 LINE；多參與者、改期、取消與重送冪等 | #31、#36、#43、#52；`notification_routes.cjs`、`booking_notification_events.cjs`、`delivery_test.ts` |
| 點數、票券、活動 | 0 可用點數禁止轉贈，預約點數與可用點數區分；同票券足額多預約／預留釋放／核銷守恆；商家間隔離 | #42、#50、#51；`tests/*.test.js`、`ticket-selection.spec.cjs` |
| 日期、會員階級、活動 | 有效期、時間、階級、GPS、優惠券／日曆仍按既有條件判定 | #50、#45；相關 Event/Calendar/Browser tests |
| 快照／收據／安全上傳 | 已簽署上傳路徑與資料歸屬正確；跨商家拒絕；失敗、重整、歷史資料可恢復 | #37；`receipt_refresh_state.cjs`、receipt/browser 測試 |
| DB / Tenant / 同步 | schema 遷移保留舊資料；唯一性、交易與 RLS 無退化；離線／重連／同步不造成越權或重複 | #35、#44、#48、#53；PostgreSQL 17／SQL fixture |
| 版本與部署 | 客戶端、Supabase Function、DB migration 與 Netlify 同一候選版本相容；Preview 與 Production 分開驗證 | #33、#40、#47；build、publish gate、Smoke |

這些測試名稱是**既有查核入口的例子**；實作前應再查其內容、路徑及實際覆蓋，不能假設該檔名已完整驗證某項不變條件。

## 4. 依修改類型擴展的測試影響矩陣

- **HTML/CSS/JS**：影響頁面 + 相鄰頁面 DOM/鍵盤/手機 Chrome 回歸，相關登入、未授權與瀏覽器核心旅程；修改共享元件時覆蓋所有消費端。
- **Edge/API/授權**：身分驗證、同角色／跨角色、跨商家 A/B、過期／撤權憑證、回應資料不洩漏、CORS、防重放、錯誤回應與重試；再跑受影響端到端流程。
- **SQL/Schema/RPC/RLS**：空 DB、既有資料升級、交易 rollback、唯一性／併發／跨商家、migration 完整性和可逆回復演練；使用隔離 PostgreSQL/測試 Supabase，不對正式會員資料做破壞性測試。
- **LINE/通知/排程**：管理員與會員收件者分流、事件只觸發預期通知、outbox 冪等、錯誤重試與服務故障；Stub 測試不等於真人 Provider 沙盒驗收。
- **Netlify/部署/設定**：建置輸出、路由與資產、commit SHA 對應、未登入 401、跨角色 403、精確 allowlist、預覽 Smoke；沒有受權不得調整正式環境。
- **文件或 PR 模板**：檢查規範與路徑實際一致，跑文件影響檢查；變更 CI／workflow 規則必須以 PR 驗證實際 workflow，維持全部必要工作不被弱化。此類變更不等於原功能已重新通過。

## 4.1 每次開發必做：程式碼品質與效能

此規則適用新功能、缺陷修復、效能調整、重構、前端／Edge／SQL／設定變更，沿用現有模組而不強制全專案重寫。**每次必須評估、在修改範圍內優先做安全的改善；不能要求每個 PR 都憑空增加速度。**

| 品質檢查 | 最低證據 | 不可接受 |
|---|---|---|
| 可維護性 | 指出本次修改觸及的重複邏輯、錯誤處理、模組耦合、無效查詢等；記錄已做的局部改善或沒有合理改善空間的依據 | 無關大重構、改弱檢查或改變既有業務 |
| 功能與相容性 | 變更檔 → 既有功能回歸案例、相鄰模組、安全負向、交易結果 | 只測新頁面就宣稱所有舊功能正常 |
| 效能前後比較 | 記錄基準 SHA、候選 SHA、測量工具與同一量測條件，附原始數據、差異、重複樣本／噪音及結論 | 單次測試、不同資料量／硬體直接比較、沒有數據宣稱提速 |
| 無 runtime 影響 | 具體說明為何不適用前端／API／SQL benchmark，提供文件、CI 或設定的對應驗證 | 虛構 p95、把未量測填成通過 |

**同一量測條件**至少固定執行環境、資料量、並行度與測試步驟，依模組選指標：前端首屏／互動及 JS/CSS bytes，API 呼叫數與 p50/p95，SQL query plan／執行時間，Realtime 重複刷新／流量。比較時需區分量測噪音；沒有實測不得宣稱效能提升。性能改善若造成可重現的顯著退化、安全或功能回歸，即阻擋合併與發布，先以可重現測試排除根因。

**永久不變條件**：會員與商家隔離、權限撤銷、預約狀態、點數／票券守恆、LINE 收件者與冪等、Storage 歸屬及重新登入流程不能因效能優化被改壞。測試採用既有完整 CI + 變更專屬 AC；每次最終 SHA 重跑，不能引用舊版綠燈代替。本要求配合 PR 風險／證據檢查器，治理欄位文字只能做初步篩選，必須以真實測試與人工 Review 判定正確性。

## 4.2 避免過度設計（YAGNI）

核心規則：**先選最小可驗證方案，只有現有需求與實際證據足以支持時才引入新複雜度。** 追求「足以滿足驗收、安全且容易修改」，不追求功能數量、抽象層級或架構新穎度。

| 決策點 | 優先採用 | 需要額外證據才可採用 |
|---|---|---|
| 功能開發 | 先修改現有模組、只完成本輪 AC；保留原 API/資料契約 | 不為假想需求加框架、共用平台、擴充點或跨模組設定 |
| 共用邏輯 | 重複邏輯確實存在、抽取可降低實際維護成本時才抽象化 | 只出現一次的流程就增加工廠、基底類別、泛型配置或多層包裝 |
| 效能 | 先以同條件量測確定瓶頸，優化請求量、SQL 或渲染的直接原因 | 未量測就引入快取、排程、佇列、新服務或複雜同步狀態 |
| 新依賴／資料結構 | 現有成熟組件、資料約束與工具足以解決時繼續沿用 | 無明確必要性即新增套件、資料表、欄位或遷移 |
| 架構替換 | 以小批次可回復變更為預設，沿用原測試基線 | 大重寫／拆 Repo／微服務／換框架必須證明現有做法無法滿足驗收 |

**設計決策紀錄**：一般小改只要在 PR「程式碼品質與效能」欄簡述「已評估最小方案」和採用理由；跨模組或重大架構變更須比較最小方案與替代方案，記錄當下必要性、可驗證性、維護成本、安全性、相容性及回復方式。不要新增平行設計系統或強制每張小卡撰寫長篇 ADR。

**不為假想需求新增抽象**不代表犧牲必要保護：後端授權、RLS、LINE 驗證、商家資料隔離、資料完整性、冪等、錯誤處理及足量測試仍為不可刪減的必要複雜度。

## 4.3 每次開發的品質、架構、效能與回歸閉環

每次程式、設定與治理變更都必須在 PR「架構審查」留下簡短且具體的判斷；一般修改不要求長篇 ADR，不因這條規則另做不必要重構。

| 審查項目 | 本輪必要紀錄 | 放行依據 |
|---|---|---|
| 程式碼品質 | 重複邏輯、驗證、錯誤處理、可讀性與資源釋放；指出實際局部改善或保留現況的理由 | 正常、錯誤、邊界案例及審查證據 |
| 程式架構 | 模組職責與依賴方向、API／資料契約、所有受影響呼叫端、錯誤與資源生命週期 | 契約測試與相鄰流程回歸；重大調整才比較替代方案 |
| 效能 | 實際瓶頸、同條件基準與候選量測；無 runtime 影響時具體說明 | 不以單次數據或減少行數宣稱提速；保留權限與交易不變條件 |
| 舊功能 | 變更檔 → 既有及相鄰功能 → AC → CI lane → 同 SHA 結果 | 新增案例與完整基線均實際執行，必要跳過／失敗／漏跑阻擋交付 |

Code Review finding 需包含嚴重度、檔案位置、觸發方式、可觀察影響及最小修復；區分已重現缺陷、待查事項與建議。大型模組僅代表維護風險訊號，先建立契約與回歸，再在實際接觸的流程漸進抽取，不用行數作為唯一缺陷或效能指標。

**CI 測試清單防漏跑**：`node --test scripts/ci-test-inventory.test.mjs` 檢查 `scripts/*.test.mjs`、整合目錄與 PostgreSQL 目錄的 `.cjs` 是否出現在測試 workflow 的實際 Node run 命令；具名 helper 排除必須附用途且不得包含測試宣告。新增／搬移測試須同步接入對應 lane。這是既有 workflow 寫法的靜態接線檢查，不解析任意 shell，也不證明測試已執行；它與完整 CI、案例統計及人工 Review 一起使用。

**發布程式風險下限**：`supabase-release`、`booking-transport`、release marker／recovery、來源及版本驗證等現有發布工具與其測試均屬 L3；單檔變更與重新命名仍須發布／資料庫相容性證據。文字證據完整不代表已通過安全或真實環境驗收。

## 5. 可測試驗收條件範本

- **AC-001** Given 原會員流程與合成帳號，When 新版上線前重跑回歸，Then 原有進入、資料讀取、修改與登出結果不變，沒有未授權資料。
- **AC-002** Given 一般管理員待審核，When 進入 admin，Then 僅顯示待審狀態且不能使用未授權模組。
- **AC-003** Given 一般管理員僅獲授權模組 A，When 呼叫模組 B API，Then 後端拒絕、無資料副作用。
- **AC-004** Given 會員建立預約，When 事件送達 outbox，Then 僅指定管理端收預約通知；確認/修改由管理端觸發時僅通知對應會員；重試不重複入列。
- **AC-005** Given 可用點數 0 但存在預約點數，When 嘗試轉贈，Then 前端不可點，且後端拒絕、餘額不變。
- **AC-006** Given 點數／票券被兩請求同時消耗，When 併發送出，Then 不超額、不重複扣帳，最終帳本及預留一致。
- **AC-007** Given 會員 A 與商家 B，When 嘗試讀寫商家 A 的收據／設定／票券，Then 由伺服器拒絕且不洩漏資料。
- **AC-008** Given migration 前既有合成資料，When 執行升級、故障回復，Then 原交易資料及授權不變，不能改寫已部署遷移。
- **AC-009** Given 必要 CI 任一失敗、取消、逾時、跳過或未執行，When 評估 Release Candidate，Then 停留未完成狀態，不得部署或宣稱已通過。
- **AC-010** Given 相同 commit SHA 的所有必要檢查全通過且獲發布核准，When 發布到指定環境，Then 發布 ID、實際資產版本、受保護 API Smoke 及回復點可查證。


- **AC-011** Given 任意程式或設定改動，When 進入 Code Review，Then 留下此次觸及程式的品質檢查、可驗證局部改善或具體不適用理由，不引入無關重構。
- **AC-012** Given 修改可能影響執行效能，When 進入 QA，Then 具有基準 SHA、候選 SHA、同一量測條件、前後數據及差異解釋；沒有實測不得宣稱提升。
- **AC-013** Given 新功能已通過但任何舊功能或既有全套基線失敗／跳過／取消／未執行，When 評估發布，Then 擋下合併與部署，補測同一最終 SHA。
- **AC-014** Given 文件或治理變更無產品執行期影響，When 評估效能要求，Then 說明不適用原因且執行相應文件、治理及 workflow 測試，不能虛構 API p95。
- **AC-015** Given 任一開發 PR，When Code Review 評估設計，Then 已說明最小可驗證方案；若引入新抽象、依賴、資料表、快取或重大重構，必須有目前需求或量測證據、較小替代方案及回復方式，且既有安全和測試不得縮減。

以上 AC 為**專案共用最低契約**；每張工作卡需另寫該次變更專屬 AC，並以實際測試一一對照，不能因預設 AC 列在文件就宣稱已執行。

## 6. 執行命令與現有 CI

以下為目前已有的測試入口（於 repository 根目錄）：

```sh
# Node 行為與回歸
node --test MemberWebsocket-dev/tests/*.test.js

# 靜態站點建置／部署契約
node --test scripts/deploy.test.mjs scripts/netlify-publish-workflow.test.mjs
node scripts/build-site.mjs

# DOM / PostgreSQL / Browser 測試套件依賴
npm ci --ignore-scripts --prefix MemberWebsocket-dev/tests/integration
npm ci --ignore-scripts --prefix MemberWebsocket-dev/tests/browser

# Chromium E2E（先依既有 workflow 安裝 Playwright browser 與系統依賴）
npm test --prefix MemberWebsocket-dev/tests/browser

# Edge Function：依 CI 列出的入口執行 deno check，及以下測試
deno test MemberWebsocket-dev/supabase/functions/_shared/*_test.ts MemberWebsocket-dev/supabase/functions/booking-line-notifications/delivery_test.ts
```

- **完整基線的權威來源**：`.github/workflows/test-memberwebsocket-dev.yml` 的 regression、integration、browser-e2e、browser-syntax、postgres-integration、edge-functions、wiring、dependency-audit、validate 全部成功，且 `.github/workflows/test-netlify-build.yml` 與適用的 ticket-policy CI 成功。
- 此外若該卡涉及真實外部服務、DB migration、LIVE 授權測試、發布，還須取得相應沙盒或線上**非破壞性**驗收；單元測試不得代替。
- 某項環境無法提供時標記 **Blocked/未執行**，保留理由、待補證據與負責人；不得將 0 tests、skip 或 only mocks 記為 pass。
- 每個失敗案例先分析原因、最小修復並重測該案例；最終修改完成後**重新跑本版全部必要測試**。

**歷史 CI 失敗紀錄（非目前狀態）：** [#40](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/issues/40) 於 2026-10-21 記錄 Chromium `PLATFORM_APPLY` 導覽逾時；2026-10-22 的 PR #84 合併版本已留下分片 Chromium、全套 CI 與 Preview 成功證據。不可將任何舊失敗或舊成功直接套用至新的提交；任何測試異常必須保留實際證據，不能藉增加 retry、略過案例或降低發布門檻掩飾。

### 6.1 API 單一路由與退役驗收

1. `MemberWebsocket-dev/config.json` 的開發專案為應用程式 API 來源；會員、管理端、多人預約、收據與 presence 均使用對應正式函式。功能旗標只控制功能，不決定 API 環境；不得重新加入 `previewApiFunctionUrl` 或 `bookingPreviewApis` 路由。
2. 所有建置身分（local、feature、develop、Integrated、production）清除已退役的 API 覆寫值。部署產物檢查與實際傳輸測試覆蓋舊設定，確認不存在通往測試／preview 的入口。
3. 隔離測試與故障 stub 繼續保留；不得因撤下線上 QA API 而削減既有完整 CI。真實 LINE 驗收仍需合成帳號及授權環境，不能把 fixture 通過當作外部登入已驗證。
4. 歷史 QA 原始碼僅作回歸輸入；部署前按 `supabase/retirement/retired-endpoints.json` 排除，禁止 blanket deploy 使其復活。退役 handler 不得解析身分、讀寫資料庫、發送通知或呼叫外部服務。
5. 先確認正式函式具備相容契約、發布同 SHA 且通過完整 CI 的消費端，再依線上呼叫盤點退役 preview。驗收至少包含來源版本、函式版本、HTTP 方法／狀態／錯誤碼、無資料副作用、發布與回復記錄；未部署、未驗證或仍有消費端者列為待完成。
6. 本機與一般 CI 執行實際退役 handler 的 `GET`、`OPTIONS`、`POST` 契約，且應可離線通過。正式退役探查由獲授權的 `master` 發布流程在 SQL／Edge／前端變更前執行，核對目標專案及 HTTP 410、`no-store` 和錯誤碼。退役 handler、清單、探查與建置測試均依 L3 審查。

## 7. PR 合併與上線閘門

### 7.0 開工前品質、效能與連線速度檢查（2026-11-18）

每次實作前固定來源／目標分支、基準 SHA、環境及原功能，先跑受影響既有測試並重現問題。盤點重複邏輯、錯誤處理、請求 waterfall、重複請求、未回收連線與固定等待；對本輪實際路徑建立可重現量測，避免用單次外網延遲或不同環境宣稱提升。

1. 先用事件、Promise、狀態轉移與單一進行中請求；相同讀取可合併，但 endpoint、publishable key、身分、商家、feature 與參數不同必須隔離。僅合併進行中讀取，不新增隱含長期快取，不合併或自動重送寫入。
2. 固定 sleep 不得充當操作完成條件；收到有效回應才變更狀態。刷新期間收到新變更訊號，保留一次最後刷新；舊身分／舊商家的回應不得覆蓋目前畫面。
3. 必要的 deadline、debounce、heartbeat、recovery、animation 才可使用 timer。新增／修改具名呼叫前一行必須有 `timer-policy` 類別、reason、cleanup 及 test；實際測試取消、失敗、併發、停止、離線／隱藏／回復與資源釋放。裝飾動畫不得阻擋已完成的業務結果。
4. 開工及提交前執行 `node scripts/runtime-quality.mjs --base <基準SHA>`。CI regression 對 PR base／push before 執行相同檢查；無法取得基準須失敗，不可把空清單當通過。此為保守詞法檢查，只辨識具名 timer API 與所在行；跨行參數、動態呼叫及語意仍由 diff 審查與行為測試把關，不得繞過。它不替代 GitHub Required Checks 的實際設定。
5. PR「連線與非同步設計」必填替代方案、實測指標、前後 SHA／條件、請求數與適用時間分位數、負向／清理測試及證據。先證明最小方案；可重現的請求數或延遲退化未說明及解除前不可合併。純文件／治理仍需具體不適用原因及合約測試。

量測須區分「減少多少請求」「去除多少人為等待」與「實際外網速度」。三者不可互相冒充；必要重整增加一次請求以維持一致性時須清楚記錄。原完整 CI、後端授權／RLS、交易、通知與跨商家隔離繼續適用。

1. 每個 PR 都必須填寫 [PR 範本](../.github/PULL_REQUEST_TEMPLATE.md)：連結 Issue、改前/改後、差異清單、受影響原功能、AC、測試矩陣、實際結果、未執行項與回復方式。
2. Reviewer 必須看 diff 與 API／SQL／授權後果；高風險修改應由熟悉模組及資料界線者審核。禁止直接以改弱測試、略過必要 job、降低 lint 門檻來換綠燈。
3. 合併前確認同一 HEAD SHA 的完整既有 CI 及驗收結果；新提交後舊測試證據作廢。取消、逾時、失敗、未觸發都不是 success。
4. GitHub Branch Protection / Ruleset 應對 `Integrated-Marketing-Platform`、正式發布分支 `master` 設定必需 PR、審查及必要的驗證 Checks。管理員須另行啟用並驗證實際設定，文件與範本本身無法阻止直接推送。
5. 進 Preview 前核對指定 SHA 全綠；進 Production 前再檢查權限、安全、資料備份、migration 相容與授權，保留 Netlify deploy ID / Edge 版本 / DB migration 記錄；部署後驗證真實路由與關鍵 API。
6. 發布失敗先停止後續步驟。TEST 或預覽依既有流程回到最後一個已驗證版本，正式環境依第 7.1 節先對帳再按授權回復。資料庫採事先評估的恢復路徑，不直接反向重跑不安全 SQL 或刪除資料。

### 7.1 正式部署規則

2026-12-28 依 [Trello #511](https://trello.com/c/rSxhcMf9) 補明穩定版進入正式環境的順序。沿用 [#56](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/issues/56) 與第 2.1 節的授權界線。**正式部署只取合併後的 `master`。** 下列要求適用正式發布卡，日常開發仍交付至 TEST。

| 階段 | 執行與放行條件 | 發布卡保留的證據 |
|---|---|---|
| 1. 選定穩定版 | 對照現行正式部署及最新 `master`，保留正式歷史與設定。以獨立 PR 只納入已驗證且相容的變更，排除 TEST 專用內容、未完成功能及未核准變更。 | 正式基準及候選完整 SHA、PR、差異與排除清單、原部署 ID |
| 2. 驗證候選 | 完成同版完整 CI、獨立審查、受保護 TEST 的實際入口與既有功能回歸。確認環境、權限、資料隔離、SQL 與服務混版相容。核實分支保護及正式環境審批規則、單一發布者和自動部署狀態。 | CI 與審查連結、TEST 部署與實測結果、保護設定查驗紀錄 |
| 3. 證明可回復 | 核對資料庫備份及私有收據原檔在同一截止點的隔離還原結果，確認舊服務、有效設定與前端可回復。保留截止點後的新交易、附件及通知受理紀錄。 | 備份與還原報告代號、回復點、增量對帳方式與停止條件，不貼機密或個資 |
| 4. 取得批准 | 前三步全部通過才向 Jasper 提報精確版本、測試、範圍與排除項、影響和回復方案。說明合併可能自動啟動正式發布，取得涵蓋本次合併與部署的明確同意。 | 核准人、時間、批准紀錄及適用的基準與候選 SHA |
| 5. 合併及發布 | 重核基準及候選後，經 PR 正常合併到 `master`。確認合併提交的來源、內容與批准範圍相符，等該 SHA 的必要 CI、正式環境獨立審批與發布前檢查通過。依受保護流程逐段核對 SQL → Edge → 前端。 | 合併後完整 SHA、CI、審批、發布 run、SQL 帳本、各服務版本、Netlify deploy ID |
| 6. 線上核對 | 從正式網址及固定部署讀回版本、設定與受影響入口，核對後端、必要唯讀檢查、觀察結果及回復點。全部符合才將正式發布卡移至「待驗收」，保留 Jasper 本人驗收。 | 讀回時間、實際版本與結果、觀察紀錄及驗收入口 |

**停止與回復**　缺證據、檢查未通過或狀態不明就停在該階段。基準、候選、範圍或實際合併內容超出批准時，重新驗證並取得批准。禁止直接推送、強推、從 TEST、PR 預覽或本機成品直發正式站，亦不得繞過失敗流程。部分發布時先阻止後續覆寫，核對在途作業與已生效變更，依授權只回復受影響部分。不得整庫覆蓋新資料或重送受理狀態未明的通知。

| 驗收案例 | 預期結果 |
|---|---|
| AC-REL-001　PR 全綠，僅有預覽或缺隔離還原證據 | 保留候選，補齊證據後才請 Jasper 批准，期間不合併 `master`。 |
| AC-REL-002　已批准後基準或候選改變 | 暫停合併，更新差異、同版驗證與批准紀錄。 |
| AC-REL-003　合併產生新 SHA，內容符合原批准 | 另核合併後 SHA 的 CI 和審批，只發布該 SHA。不得沿用 PR 測試結果代替。 |
| AC-REL-004　部分服務更新失敗，或線上版本不符 | 停止後續步驟，逐項對帳與回復。正式發布卡留在原階段。 |
| AC-REL-005　正式各段及線上核對全數通過 | 附齊證據移至「待驗收」，不代勾本人驗收或標記 Done。 |

## 8. Project #5 Status 的證據規則

`待規劃 → 規範確認 → 準備開始 → 開發中 → 程式碼審查 → QA / E2E → 等待部署 → 觀察中 → 已完成`；`已阻塞` 為未完成工作可進入的獨立狀態。這些是 Project #5 實際 Status 選項，不能把英文舊名稱當成可寫入的欄位值。詳細進出條件依 [#39](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/issues/39)。PR 合併不等於 QA；Preview deployed 不等於 Production deployed；沒有實測就不標已完成。

先讀卡片的目前 Status、Priority、關聯 PR 和驗收證據，再判定下一步。依實際進度補空白欄位，同時保留原需求、AC 編號、核取紀錄和歷史證據。Priority 沿用 [#56 工作約定](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/issues/56) 的判定。每張工作卡維護一份目前摘要，寫明成果、證據連結、待驗 AC、下一個動作及執行角色。

| 狀態 | 進入時要能查到的證據 |
|---|---|
| 準備開始 | 六項 DoR 已齊備，包含可執行的測試與回復方案 |
| 程式碼審查 | 候選 PR、目標分支與 SHA 可查，並列出已知失敗和缺少的證據 |
| QA / E2E | 有可驗收的候選版本，列出仍可執行的案例、目標環境及真人或外部驗收缺口 |
| 等待部署 | 指定發布版本的審查、完整 CI 和部署前 AC 通過，具備目標環境授權與回復點 |
| 觀察中 | 已在本卡要求的環境部署，版本對帳及部署後 smoke 已完成，並有觀察項目與結束條件 |
| 已完成 | 本卡全部適用 AC、必要 CI 和交付環境的驗收證據齊備，且解除所有結案阻礙 |
| 已阻塞 | 下一個必要關卡缺外部條件或有已知阻擋，記錄受影響 AC、解除條件、執行角色及解除後回到的階段 |

PR 的 CI 證據記錄事件、PR head SHA 及實際測試 SHA。若 runner 測試暫時合併提交，保留該 SHA。發布證據核對目標分支的提交與 Netlify deploy ID、context 和來源 SHA，適用時再記錄 Supabase project ref、Edge／migration 版本及資料終態。若 Netlify `commit_ref` 為空，使用實際發布產物或來源標記對帳，找不到即記為來源待確認。LINE 測試證據須寫明使用的測試角色、入口、實際收件者及結果，並區分模擬、供應商接受和真人收件。

用 [Project 5 Status 工作流程](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/workflows/project-v2-status.yml) 先預覽再寫入。完成後從 GraphQL 與看板讀回同一張卡的值，並保存執行連結。結果未定時先讀回，再決定後續動作。Issue 本文、標籤和 Project 欄位各自核對。

**固定交付報告**：本輪結果（已驗證完成／驗證失敗／部分完成且受阻） → 第一性原理摘要 → 變更檔案與影響 → AC 對照 → 測試報告（命令、環境、SHA、時間、pass/fail/skip、CI/log URL） → 已知問題 → 執行／回復 → 下一步。只填實際取得的證據。

## V2 與 R01–R10 的關係（2026-10-26）

`AGENTS.md` 是 AI/開發者的十條操作摘要；本文件維持商家隔離、安全、完整 CI、回復與驗收的技術細則。PR #131 的 L0–L3 分類只有**路徑風險下限**，人工可以上調風險，不得下調；正式系統前後端部署、資料庫與 LINE 皆須依既有 #33/#34/#35/#36/#40/#47 的獨立驗收 Gate。規則文本不能取代實際執行結果。

## 9. 敏捷迭代配套（Scrumban）

Backlog Refinement、Sprint Planning、Daily async、Sprint Review、Retrospective、Definition of Ready（DoR）、Definition of Done（DoD）、WIP 與 P0 插單，統一由 [AGILE_DEVELOPMENT.md](AGILE_DEVELOPMENT.md) 說明。依本人最新規則，每位 Codex 獨立最多 2 張開發與 2 張修正；正常 CI、審查與部署等待仍算進行中。每卡唯一主責，僅無相依且不重疊範圍可並行，共享 TEST 合併／部署保持單一時段。需要外部解除的阻礙須記錄原因、負責人、恢復條件與回查時間，再接不相依的下一張；只有功能開發卡需要分開開發待辦與本人驗收，且不代勾；規範與參考卡只記版本、說明與證據。敏捷只調整交付節奏；本文的安全授權、完整 CI、原功能回歸、QA 及正式發布 Gate 不得因 Sprint 或 Velocity 被減弱。

## 10. 規範確認與每次開發的必要關卡

Project #5 原欄位已新增「規範確認」，main 同步由 PR #161 合併並驗證 label→Status 寫後讀回；原九項及所有卡片保留，共十項。每張新開發卡在此完成六項 DoR，再進準備開始。GitHub 分支保護/Required Checks 的強制效果須以 #56 的實際設定及拒絕證據核實，不能由選項或文字推定。

### 六項開工 DoR

1. 一個可獨立驗收成果、目標角色、不做範圍、編號 Given/When/Then AC。
2. 來源/目標分支、基準 SHA、現有程式/測試、已知基線失敗、已授權環境。
3. 修改檔案→受影響舊功能/相鄰模組→不變條件→回歸測試矩陣。
4. 身分/角色、商家/會員歸屬、後端授權/RLS、憑證與敏感資料、交易/通知邊界。
5. AC 對應詳細測試、測試資料、所需外部資源與證據取得方式。
6. 執行者、必要依賴、最小方案及可行回復；migration 須包含新舊版相容與資料恢復界線。

PR #131 的風險/說明 CLI 對程式、設定及治理變更要求需求與驗收條件、基線與目標環境、資安與資料邊界、操作權限影響、測試與驗收、回退方案、既有功能回歸、程式碼品質與效能、連線與非同步設計及架構審查。空白/範本值、註解、fenced 範例及歧義重複標題不能滿足欄位。它只驗內容具備，不能判定資料或安全正確；機器檢查失敗只有在 Required Checks 真正啟用後才可強制阻止合併。

「操作權限影響」記錄每個受影響操作、可操作或授權的角色、商家／資料範圍、前後端檢查點與既有角色相容。有效權限變動要驗同店差異、未授權、跨店、撤權及原可用流程；純顯示或治理變更可說明無影響的理由和相鄰回歸。這是 PR 文字與人工審查門檻，不能取代相應的單元、整合、瀏覽器或交易測試。

### 新功能詳細測試矩陣

| 類別 | 最低驗收範圍 |
|---|---|
| 正常/狀態 | 首次、成功、合法轉移、重開後真實資料讀回 |
| 輸入/邊界 | 空值、格式、上下限、過期、重複操作；拒絕且無非法副作用 |
| 失敗/恢復 | 網路/API/DB/LINE 失敗、中途失敗、重連與安全重試 |
| 資安負向 | 未登入、停權、降權、舊憑證、跨會員/商家、偽造前端參數；後端/RLS 拒絕，日誌無 secret |
| 交易/併發（適用） | 同時扣點/核銷/註冊、重送/webhook、唯一性、守恆與冪等 |
| 整合/相容 | UI→API→Edge/RPC→DB、舊會員/歷史權益、部署與 migration 相容/回復 |
| 瀏覽器（有 UI） | 手機/桌機、載入/空資料/錯誤、核心完整旅程與未捕捉錯誤 |
| 既有功能 | 受影響及相鄰登入、會員、預約、點數/票券、好友、LINE、Storage、同步 |
| 真實外部（適用） | 實際 LINE 登入/通知、沙盒授權及指定環境部署；stub 不代替真人 |

每項以 AC→案例/層級→命令/job→最終 SHA/環境/時間→結果/退出碼→證據連結追溯；不適用須具體解釋，不能只驗 HTTP 200。開發先相關測試，穩定候選與合併後版本按原規則跑完整基線；同 SHA 無新變更/失敗/疑慮不重跑既有成功證據。

本次引入舊功能失效、越權/外洩/憑證洩漏/資料破壞等資安阻擋，或必要測試失敗/未執行，均不得進等待部署或已完成。Bug 回開發中；外部缺件標相應阻塞，可獨立工作繼續。Review 核實 diff、授權/資料後果及證據；部署按精確版本對帳，觀察通過原 AC 才結案，不因 PR 合併/迭代截止結案。

**必要檢查可達性：** 完整產品與 Ticket Policy workflow 對所有 pull_request 均觸發，不設 PR 路徑過濾，避免純文件/治理 PR 的 required check 永遠 pending。保留既有 push 分支/路徑限制、測試內容及發布條件；失敗、跳過與未執行仍不得算通過。
