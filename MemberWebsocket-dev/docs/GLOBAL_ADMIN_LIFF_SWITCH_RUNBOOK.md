# 共用 /admin/ LIFF 切換與驗收手冊

此手冊僅適用於「未指定商家」的 `/admin/`。不應將總管理端 `/platform/` 的 `platformLiffId` 或個別商家的 `adminLiffId` 當成同一個設定。

## 核心不變條件

- 僅已通過 LINE 身分驗證及後端 root 授權的總管理員可儲存共用管理端 LIFF。
- 共用 LIFF 從測試 Supabase 的 `platform_private.default_admin_login` 讀取；缺失、無效或無法讀取時，未指定商家的 `/admin/` 必須停止登入，不能使用舊 `config.json` 繼續登入。
- 商家專屬 `/admin/?business=<slug>` 仍採該商家的 Login Channel；總管理端 `/platform/` 維持獨立 LIFF。
- 變更以 version CAS 與 requestId 冪等鍵避免重複寫入、過期覆寫；稽核不包含密鑰。
- 新共用管理端 LIFF 不可重用總管理端的 Login Channel，不能因換 LIFF 自動取得商家權限。

## 發布次序（僅測試環境）

1. 先在 GitHub PR 的**最新提交**跑完全部必需 CI：Node、整合測試、真實隔離 PostgreSQL、Chromium、Deno Edge、型別／安全檢查、Netlify build、票券政策測試；必要案例跳過或失敗即停止。
2. CI 完整通過後，才將 PR 合併至 `Integrated-Marketing-Platform`。確認測試 Supabase migration `20261203234500_platform_default_admin_login.sql` 已成功套用，且 Platform／Business Edge Functions 與該提交一致。
3. 確認 Netlify 測試站的 Published deploy 源碼 SHA 與發布版本相符，靜態 `/platform/`、`/admin/` 頁面可載入；尚未部署資料庫前不要放行新登入頁面。
4. 在 LINE Developers 的預定 Login Channel 建立新 LIFF；Endpoint URL 必須為測試站完整 `/admin/` 入口，啟用 `openid` scope。LINE Developers 設定不會因儲存 LIFF ID 而自動變更。
5. 使用總管理端 `/platform/` →「全域管理端登入（未指定商家）」讀取版本，輸入新 `adminLiffId` 並儲存；重新讀取確認 ID 與版本一致。
6. 以 LINE App 與外部瀏覽器測試新 `https://liff.line.me/<new-liff-id>`，查驗一般管理員身分及商家權限。並驗證總管理端、商家專屬 LIFF、管理員通知及會員端不受影響。不可用模擬登入代替真實 LINE 驗收。

## 驗收案例（Given／When／Then）

- AC-GLOBAL-LIFF-001：Given 無 `business`；When 進入 `/admin/`；Then 在 `liff.init` 前讀取目前共用 LIFF。
- AC-GLOBAL-LIFF-002：Given 公開設定讀取失敗；When 進入共用 `/admin/`；Then 停止登入，不退回舊 Channel。
- AC-GLOBAL-LIFF-003：Given root 已儲存新值；When 共用管理員再次登入；Then 後端驗證新 Channel。
- AC-GLOBAL-LIFF-004：Given 專屬商家／總管理端入口；When 共用值更換；Then 兩者各用原有可信設定。
- AC-GLOBAL-LIFF-005：Given 非 root、版本過期、格式錯誤或重複操作；When 呼叫儲存 API；Then 伺服器拒絕未授權或衝突請求，相同請求重送僅產生一次寫入與稽核。
- AC-GLOBAL-LIFF-006：Given LINE Developers 已核准新 Endpoint；When 真人在 LINE 開啟新 LIFF；Then 可完成對應身分登入，且商家功能仍由後端逐項授權。

## 風險與回復

- 修改共用 LIFF 會令舊共用 LIFF 的登入受眾不再被信任；操作前先確認新 Channel 的 Endpoint、scope、官方設定與商家管理員通路。
- 若新 LIFF 無法登入，使用仍獨立有效的 `/platform/` 總管理端，將共用值改回上一個已驗證的 LIFF ID；版本須使用伺服器最新值。
- 如資料庫／Edge 變更失敗，不得只回退前端而留下不同版的登入信任設定；依發布紀錄核對版本並採前向修正。保留稽核紀錄，禁止對正式資料庫做破壞性測試。
- 本手冊僅記錄操作／驗收標準，不代表上述 CI、部署與真實 LINE 測試已執行。
