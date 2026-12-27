# #448 預約優惠與獎勵驗證交接

[原卡](https://trello.com/c/Bt8Gp51J) · 2026-12-27 11:30 Dot 追加核對 · [受測 TEST 原始碼 126b61bc](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/tree/126b61bce8c93752013f7692cdc18d6d174ad5b6/MemberWebsocket-dev)

本分支只交付合成案例、原始結果及核對紀錄，請勿合併或部署。產品基準為父提交。11:23 原有測試無重跑。未讀取線上個資、未發送訊息。腳本的代號、姓名、電話格式及登入替身均為隔離測試常數，沒有可用的帳號憑證。

- [雙獎勵細節與重現條件](REPORT.md) · [兩位各 4 分鐘](browser/light-same4.png) · [同行 +15](browser/dark-plus15.png) · [調整後 +6](browser/light-plus6.png) · [一般技師](browser/dark-ordinary.png)
- [實際 PG→Edge 及兩人入帳](edge500r1.log) · [同行完單與更正](settle/run3.log) · [初步對照](friend1.log) · [Chromium](browser/validation.log) · [8 組資料比對](comparison.txt) · [畫面摘要](browser/summary.json)
- [讀取與邀請人腳本](pg-edge-500.cjs) · [同行與更正腳本](settle/companion-957.cjs) · [畫面腳本](friend448-local-evidence.spec.cjs) · [原始檔核對](SHA256SUMS)
- 同版 CI [主流程 21/21](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52047643428) 含 [Node 3060+15](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52047643428/job/160930975589)、[PG17 355](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52047643428/job/160930968211)、[DOM 核心](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52047643428/job/160930968413) 和 Chromium 六組共 1478 項。[第二組](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52047643428/job/160930968361) 含 AC448-POINT-06/07 與 AC448-FRIEND-UI-02。

## 開發待辦逐條核對

依原卡檢查表順序。程式及測試路徑以 MemberWebsocket-dev 為起點。下表列測試與直接閱讀程式的發現，不替代人工作業或真機驗收。

| 項次與範圍 | 目前有的證據 | 未驗或待處理 |
|---|---|---|
| 01 優惠、票券、條件及數量 | booking/booking-benefits.js 的可用項目、剩餘日額、已選數與原生條件說明。AC448-OFFER-CONDITIONS、booking-benefit-review.spec.cjs | 每日可用額不等於個別券的持有量。未證實每券可用庫存與各端實際回傳相符。 |
| 02 全選摘要、部分項目及短例 | supabase/functions/_shared/booking-benefits.ts 169–238 能對平面任一與全部條件彙整。tests/booking_benefits.test.js 148、171、197。DOM 有腳底全選與只選 40 分。 | 群組條件仍逐項串接，資料不全時可能直接顯示識別碼。未證實目錄截斷時的完整性、一般管理端到會員端的實際操作與整體試算短例。活動頁的測試不能代替預約。 |
| 03 窄版、無障礙、舊資格 | booking-early-date-preview.spec.cjs 792 起有 320px、鍵盤、對比和溢出案例。另有本次 320×740 亮暗 6/6，實測獎勵文字列最小對比 5.12／8.52。PG AC448-002/003/013。 | 真機、螢幕閱讀器、LINE 內建字級及焦點路徑未驗。 |
| 04 既有點數及累計來源 | AC448-POINT-01 至 04 核既有服務與卡、同類分鐘先加總再取整，沒有把逐項標示加總當作發獎。 | 未查真實商家設定或歷史帳本，不推論所有既有資料皆一致。 |
| 05 服務及已選項目、獨立摘要 | AC448-POINT-05 至 07 對照選單、已選、獨立摘要與第二位專屬技師。booking/app.js 和 booking/group-booking.js 沿用同一會員端預覽。 | 真正的所有端口、自訂長項目及全量卡組合仍待檢查。 |
| 06 多人、多卡、改選及讀取 | AC448-FRIEND-READ-01 至 04、AC448-POINT-02/05 及 FRIEND-UI-01。合成 12 次時段請求未附好友 ID，試算使用現有時段回應。 | 未完成所有授權、弱網、實際改派及跨裝置三遍回歸。 |
| 07 五種摘要 | POINT-05、FRIEND-UI-01/02、COMPANION-UI-01、ACTIVITY-PREVIEW 核對不同受益者。4+4 分列、A +15→+6 與無加贈畫面、8/8 回應比對。 | 五類同時啟用時的全畫面、長卡名及真人操作沒有完整證據。 |
| 08 原邀請人與同行 | 40 分鐘兩位原邀請人分別 10%／11%，僅完單後各入帳 4。A 10%、B/C 各 30%，只取 A 比例。移除 C 後歷史 +15 和 −9 各一次。異店拒絕、重送不增、普通 A 不借用 B 資格。 | 這次用更正移除 C，未實做所有取消、爽約、改派組合。 |
| 09 金額、資格與舊資料 | AC448-012a/b/d、013 與本次合成已入帳紀錄核對。調整合成比例後仍依原 10% 更正，非預約自動券重讀仍一筆。 | 未動線上設定。生日、邀請、入會等全部非預約類型及後台實際權限逐項待核。 |
| 10 各端文案及三遍檢查 | 下表列出新舊名稱，部分已與預覽一致。 | 仍有舊稱。沒有全端三遍、真人跨裝置、真通知或完整 LIFF 證據。 |
| 11 原卡「12」共同資格 | AC448-001 至 005、012a/b/d、013 覆蓋未設定、普通、第二專屬、憑證與更正。合成商家必選、A 個別例外仍能預約，B 獨立取得 60 分與 2 點。 | 尚缺實際會員 360、一般管理／總管／櫃檯各組權限與改派→取消→更正整體使用紀錄。 |
| 12 同版檢查與 TEST | Dot 已確認 [受保護發布](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52047643345/job/160930969286)、最終別名、6 頁、4 個未登入 401。讀回 TEST 500 筆至 20261227062300。 | 只有這批功能已發布。上述缺口仍在，不宣告整卡可驗收。 |

## 跨端名稱

| 位置 | 實發版可核對結果 |
|---|---|
| 預約摘要 | booking/group-booking.js 2082、2097 為「回饋好友時數」「好友同行加贈時數」。784 無設定提示仍用「好友同行時數加成」。 |
| 會員月優惠 | member/monthly-tier-benefits.js 53、55 仍是舊名稱。獨立 #446 候選 8c926afc 已改兩個名稱及說明，未算入實發。 |
| 一般管理及總管 | admin/index.html 260、271、282、293，platform/app.js 675–676 仍有「好友預約服務時數加成」「好友同行服務時數加成」。對應 platform-access.spec.cjs 523–524 的斷言。 |
| 更正預覽 | admin/booking-panel-core.js 2779–2780 仍用舊名稱。booking_completion_preview_detail.test.js 305、admin-human.spec.cjs 2551 仍核原文案。 |
| 櫃檯、通知 | frontdesk/app.js 710、frontdesk-edit-form.js 73 及 booking-line-notifications/completion-summary.ts 9 已有「活動專屬技師」。代約獎勵另有業務意義。未核真通知顯示。資料庫欄位、歷史備註與對外文字應分開處理。 |
