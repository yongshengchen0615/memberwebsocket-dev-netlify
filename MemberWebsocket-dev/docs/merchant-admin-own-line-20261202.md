# 商家管理員自行設定登入與通知

基線：Integrated-Marketing-Platform `c3745dd457e7d366045e2731dcb12f9cf1e35f6e`。目標僅測試環境 `bmwhojszsnxliekkhrka`。

| 項目 | 契約 |
|---|---|
| 目標 | 一般管理員在「我的商家」選擇自己已核准的商家，儲存管理端 LIFF 與管理員通知 |
| 身分 | LINE 伺服器驗證原始 ID token；商家 Channel 只可由可信 DB 設定選取 |
| 權限 | 核准且未停權的 owner 可修改自己的商家；不能更換 owner、讀寫他店、修改功能授權 |
| 狀態 | 停權、到期、撤銷、舊 token 仍拒絕；不同 Provider 的 subject 不自動視為同一人 |
| 資料 | 登入與通知可同筆交易儲存；保持 requestId 冪等、版本衝突、Token 僅寫入及加密 |
| 決策 | 沿用既有集中表單與 service-only SQL；移除總管理員指派後禁止本人編輯的規則；不同身分拒絕頁提供原登入復原入口 |
| 替代方案 | 重建認證與自動跨 Provider 合併會引入新的身分邊界；無充分身分證據，不採用 |

已確認：回報的 User ID 是「測試」商家 owner，資格 approved、tenant active、私有 admins active；API 403 訊息來自 provider-verified subject 與 owner 不符的分支。沒有取得該次原始憑證，不宣稱已確認其不同 subject 的來源。

| AC | Given / When / Then | 驗證 |
|---|---|---|
| AC-001 | 已核准 owner / 選擇自己的商家 / 可編輯 LIFF、通知 Channel 與 Token，重整讀回 | merchant_workspace_ui、line_settings_workspace、Chromium |
| AC-002 | 總管理員先指派登入 / owner 修改 / 不再回傳 PLATFORM_ROOT_LINE_MANAGED，其他商家不變 | 實際隔離 SQL + platform handler |
| AC-003 | 外人、停權、到期、舊 token / 讀寫 / 拒絕且無副作用 | 現有 merchant context、access lifecycle、負向測試 |
| AC-004 | 未儲存草稿 / 切換商家 / 需確認，Token 不外流到另一家 | DOM + Chromium |
| AC-005 | 商家 subject 不符 / 拒絕頁 / 可使用原登入回復設定，不視為已授權 | 登入瀏覽器及 Edge 拒絕案例 |
| AC-006 | 本人改 Login / 原指派摘要 / 與最新 Login 一致，碰撞及失敗整筆回復 | SQL 升級與交易測試 |

完整基線：test-memberwebsocket-dev、test-netlify-build、ticket-policy 及適用治理檢查，以候選最終 SHA 實際結果為準。外部 LINE 真人登入與收件驗收需要真實使用者操作，stub 或 SQL 不能取代。部署前保持必要 CI gate。回復採前一個已驗證 commit，DB 新增 trigger 可 drop trigger/function；不變更現有會員及 owner 資料。
