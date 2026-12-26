# #448 預約獎勵與優惠核對

## 範圍

以 TEST `8304d245ec3986d7e4526315e3b004c42bbc04ec` 為基準，接續 `e65b61752245dc2241b1ca8d5f49d3f2f53fe706`。預覽只讀取當次已授權的商家與會員。正式入帳仍由完單及更正交易決定。既有集點、活動券與集點券每日剩餘張數，以及非預約領取流程均需一起回歸。

| 案例 | 操作及預期 | 本機證據 |
| --- | --- | --- |
| AC448-POINT-07 | 用鍵盤改選第二位活動專屬技師，項目與摘要依資格刷新。320px 亮暗均可閱讀，沒有逐項請求或送單 | booking-early-date-preview.spec.cjs |
| AC448-FRIEND-READ-01 至 04 | 只查已驗身分的第一位。遇到失敗或 700 ms 期限，省略獎勵並取消逾時查詢。保留原時段及分批傳輸 | booking-owner-friend-preview.test.js |
| AC448-FRIEND-PREVIEW | 好友依其階級與實得分鐘分組，只列授權姓名。換店及無資格情況不顯示承諾 | booking-activity-exclusive-normal-recipient.cjs |
| AC448-COMPANION-PREVIEW | 依首位本人及有效同行計算。第二位選到專屬技師不能替代首位資格 | 同上及 event-activity-booking-conditions.cjs |
| AC448-005 | 驗證既有商家安裝、後續配置、函式執行權及未授權讀取 | event-activity-booking-conditions.cjs |

## 驗證與限制

* Node 24 全套 `node --test MemberWebsocket-dev/tests/*.test.js`。先重現時段片段缺少讀取函式的 13 項失敗。把讀取函式放到時段測試實際載入的區段，維持原本斷言。快取版本與 320px 舊選單亦先重現，保留舊格式函式和原有快取標記。
* 用 Deno 檢查 booking-api 及 booking-group-slots-api。六份前端資產 gzip 合計由 85,230 增至 89,286 bytes。未量測真實網路。鄰近 DOM 測例的收據與備註模擬環境例外已在原基準重現。
* PostgreSQL 17.12 隔離合成資料。校驗 TEST 遷移清單 495 → 499，早期歷史由既有測試資料模擬。新增四筆同交易，重播時舊紀錄與訂單摘要不變。實際建立多人預約，首位選第二位專屬，同行為有效好友，完單 30＋3 分。更正移除同行後為 30 分，重送更正不再增減。交換兩位資格及移除第二位專屬時不多發。既有兩店跨店讀取沒有預覽資料。
* 新店完整建立仍未通過。相同合成模板在 495 與 499 均於 `platform_provision_business_base_20261021` 拒絕 `UNSCOPED_BUSINESS_FUNCTION: notice_enqueue`，早於本次安裝器。未修改歷史模板或放寬檢查。需由 Dot 對照 TEST 歷史模板並獨立驗證新店，個別安裝器回歸無法取代新店端到端驗證。

## 整合與回退

候選只供獨立測試。#455、#961、#505、#456 合流時逐項核對 booking/common.js、入口版本、共用清冊、原生練習與排序測試。依最新 TEST 查驗遷移順序後再跑同版完整測試。正式資料、LINE 內建瀏覽器與實體裝置均未使用。

未發布前可直接保留原分支。若已套用遷移，先停用新版預覽並還原相容的前端與 Edge。由 Dot 核對受影響的預約、結算與新店配置，透過新的受審遷移復原資格函式，保留已存在的帳務、訂單及遷移歷史，禁止刪除已入帳資料。
