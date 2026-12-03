# 一商家多管理員 Implementation Plan

> Goal: 各商家有獨立登入／通知、開啟商家 LIFF 即自動送審、總管理員逐人勾選後台功能。
> Architecture: 新增獨立 backend grants，沿用現有 LINE verification、私有 tenant schema、RPC、稽核及通知 recipient proof，不假扮 owner。
> Tech Stack: 原生 HTML／JS、Supabase Edge、PostgreSQL 17、Node／PGlite／Deno／Playwright。

Spec: docs/superpowers/specs/2026-12-03-multi-merchant-admin-review-design.md。使用者已指示持續實作，包含初始設定資格於第一位管理員核准後結束。基線 Integrated-Marketing-Platform / 5c040c279150720fed1c061c37ba075e81298fcc；僅 test Supabase bmwhojszsnxliekkhrka、testing config、開發 Netlify。使用獨立 clone＋feature/multi-merchant-admin-review-20261203。

## 第一性原理摘要

| 項目 | 驗收規則 |
|---|---|
| 目標 | 同商家多位管理員；跨商家分開申請、核准及通知 |
| 身分 | 伺服器選可信商家 Channel，完成 LINE Verify 才自動送審 |
| 權限 | 商家有效功能與個人勾選交集，登入／通道設定與本人通知另外授權 |
| 狀態 | pending → approved／rejected，approved → suspended；拒絕明確重送，停權僅 root 復權 |
| 資料 | tenant＋可信 Channel＋verified User ID 唯一；版本鎖及實際操作者稽核 |
| 限制 | 不修改 master／production，不覆寫其他工作，不把 stub 通過當真人 LINE 已驗收 |
| 失敗 | 跨商家、舊 token、任意 Channel、自行升權、並發重送、回應遺失皆 fail closed |

## Global Constraints

- 一商家多管理員；每個商家 Login LIFF／通知設定獨立。
- 開啟商家 LIFF 只在真實 LINE 驗證後自動建立 pending，不從 URL／unverified JWT 授權。
- 總管理員逐人勾選功能；一般商家或普通平台操作員不可升權。
- 有效權限是商家 active 有效功能與個人 grants 交集；line_settings 及 notifications 分權。
- 保留通知限定角色，不能因 notification_admin／recipient 已綁定而升權。
- 不更換 owner、不以 owner 身分呼叫 RPC；所有稽核保留真實 actor。
- 待審／拒絕／停權不可存取管理資料；重開不復權、不重複申請。
- Channel 更換使原授權失效，即使 User ID 字串相同也需重新申請及審核。
- A 只在首次 backend grant 核准前可準備初始通道；後續修改必須具有明確設定授權。
- 只有由既有核准商家＋資格＋active 私有 admins 記錄能證明的舊管理員可保留舊範圍。
- 所有受保護 API、資料庫交易守衛、Storage／外部發送及通知資格都要同步支援真實 actor。
- RED 在前、GREEN 在後，不刪有效測試、不弱化權限／重試掩蓋失敗；新測試接入 CI。
- 僅開發範圍，完整 CI 與新審查完成後才合併開發分支／發布。

### Task 1: 後端多管理員授權與整合

實作範圍：MemberWebsocket-dev/supabase/migrations 的新增 migration、functions/_shared 授權／runtime／platform handler、適用 Edge entrypoint；新增 Node／PGlite／Deno／PG17 測試及正確 CI 接線。不要修改 admin／platform UI。

從現有 owner-only 及 notification-only 合約建立可重現 RED，再新增管理員申請／授權 table（建議 backend_admin_grants），唯一 tenant＋Login Channel＋verified UID；pending／approved／rejected／suspended、permissions、version、origin、reviewer、review reason、revoked_before、audit／replay。service-only security-invoker/RLS，必要既有安全 definer 保留 actor guard。

對前端提供下列 API（用這些 action 名稱）：

- `platform.backend-admin.request`：商家 LINE 可信 Channel 驗證後自動 idempotent upsert；`business` required；不接受 body user／permissions 作授權。回 `data={id,tenantId,loginChannelId,lineUserId,displayName,status,permissions,version,requestedAt,reviewedAt,reviewReason}`；`resubmit:true` 只有 rejected 可改 pending；suspended 不復權。
- `platform.backend-admin.list`：platform LINE 驗證後只有 root 可查；回 `data={admins:[上述紀錄加 business,businessName,availableFeatures,currentChannel],permissions:{key:中文標籤}}`。
- `platform.backend-admin.review`：root-only，body `grantId,expectedVersion,decision,permissions,reason,requestId`；decision approved／rejected／suspended；逐人、版本鎖、合法轉移、replay綁內容、拒絕原因。不得授予商家未開通功能、Platform 身分或 owner 歸屬。
- `platform.application.bootstrap` 在選定商家時可供核准非 owner 管理員載入自己的設定／通知 workspace（不變更 unscoped 申請入口）。回傳 `backendPermissions`（可用旗標）及 `backendBootstrap`（初始 owner 設定資格）。未核准不得取得私有資料。

permissions 包含既有 FEATURES membership/points/events/calendar/integrations/booking/frontdesk/testing/usage，另加 `line_settings`（登入／Messaging 通道設定）及 `notifications`（綁定／測試本人的通知）。通知不能猜用登入 UID。後端只使用伺服器固定 action map。細分設定 RPC 可保守要求 line_settings，frontdesk 的管理操作要求 frontdesk，憑證還需 line_settings。一般功能不得取得全店通道編輯權。

business-runtime 必須在 LINE Verify 後授權 actual actor，既有私有 admins/session RPC 支援已核准 actor；每個 PostgREST transaction 守衛核對有效 current grant、Channel、issuedAt／撤權、required permission，沒有前端 UI 可繞過。bootstrap scrub、跨功能連動及相鄰功能守恆沿用既有檢查。原 runtime qualification tests 仍保留，新增模式可用明確 `backend_admin_version`／欄位 marker，不無條件降權重寫舊 fixture。

需同步處理 owner-only 控制面設定 RPC、platform_admin_reject_walkin/vacation、前端可呼叫的 frontdesk helper、notification_admin_allowed 及 fanout；記錄實際 actor。根據保存的受信任 Channel，Channel 更換不可套用原 grants。權限撤銷後舊 token／replay、外部 LINE／Storage 新請求立即拒絕。

相容／bootstrap：migration 只在 snapshot 時為 provable 合法舊 owner 建立授權；不對日後新建商家延續 owner 自動 active。可用 tenant 永久 `backend_admin_started_at` 終止 bootstrap，避免刪／停所有 grants 後重新開洞。既有 atomic Login＋通知設定在同一 transaction 改 Channel 後第二步仍須原子成功或全回復；不得繞過撤權。

測試：AC-001..009 規格適用的 SQL／API／runtime 負向；至少新商家 owner 無 backend 權、初始設定終點、可信 verified Channel、pending唯一、root-only逐項、兩位不同權限、跨商家、token停權／降權、Channel更換／同UID、拒絕明確重送、notification-only不升權、RLS、全部設定與操作owner lookup。PG17 真實並發 request／review競爭與撤權寫入順序，新建與升級／backup restore。每項 RED／GREEN 命令與數量寫報告。適用回歸 merchant_context、notification_recipients、runtime、frontdesk，CI inventory。

小步 git commits（不要推送共享／目標分支），每個 checkpoint 發訊息給 controller 以便保存。不要自行呼叫 subagents；review 由 controller 執行。完整報告放 ledger 的 task-1-report.md。明確列仍受阻測試，不能把未執行當 pass。

### Task 2: 商家管理登入／送審與總管理員逐項審核 UI

依 Task 1 完成的契約，在現有 admin broker 真實 signIn 後自動發 request，一個 in-flight promise，未核准只顯示 pending／rejected reason／suspended，不載入管理資料、不持續輪詢；拒絕明確重送，核准才 refreshData。unscoped /admin 保留商家申請；B／C 管理入口連結明確分開，缺 LIFF 顯示前置條件，不誤用 A LIFF。申請商家成功卡片提供「管理員申請」開啟該商家 LIFF。

總管理端新增獨立「商家管理員審核」區，顯示各商家各人狀態／登入Channel／版本，逐項勾選核准（不預設全選）、拒絕原因、停權／復權、取消過時Channel核准，限制可用功能，不混淆舊 notification-only、資格、商家審核。使用既有 request／視覺／安全 DOM。setting controls 依後端 backendPermissions，個人 notification bind／test 與全店通道編輯分開；不可僅隱藏作授權。真實 actor UI、多管理員獨立設定。

先 DOM／Chromium RED 再 GREEN，覆蓋桌機／手機、重入／重整、pending 不讀私有 API、拒絕／停權、root逐項核准、核准後功能可用、跨商家／scope、callback 與原申請流程回歸。更新既有 human coverage reviewedSources 合理 checksum，CI 接線。不要宣稱 LINE stub＝實際收訊。

### Task 3: 整體驗證、審查與開發交付

全分支 fresh review（規格＋品質＋安全／相容），處理阻擋。於同一最終 SHA 跑全部 Node／integration六lane／PG17／Deno／Chromium全部shards／build／wiring／dependency audits／ticket policy。新 migration 必須全新及升級環境可用；效能同條件 request數／等待與品質檢查，不能宣稱無實測的加速。

依 .github/PULL_REQUEST_TEMPLATE.md 建 L3 PR 回 Integrated-Marketing-Platform；完整通過後開發合併及原 SQL→Edge→Netlify→smoke 發布核對來源。master／production 不動。真人 LINE 驗收不冒充完成，列實際帳號所需操作與剩餘限制。報告含 AC 測試對照、命令、exit、pass/fail/skip、CI source SHA、deployment ID／回復點。
