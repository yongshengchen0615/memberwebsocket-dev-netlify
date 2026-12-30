# #511 正式發布與回退檢查

## master 自動發布

站主已將合併後的正式發布改為自動執行。正常發布不再需要 GitHub「Review deployments」、人工留言或逐次確認。只有原專案擁有者觸發、受保護的 master 可以發布。開發分支、PR 預覽及 main 都不能直接寫入正式環境。保留 PR、四項必要檢查、資料和私有收據的復原演練、產品驗收及變更範圍審查。

### 切換規則

1. 先確認舊流程結束、無在途寫入，核對正式帳本、服務、站台與復原點。舊流程在執行時不得改審批條件。不要重跑舊作業。
2. 在原 GitHub production 環境移除 Required reviewers，保留環境 ID 32488234987、禁止管理員略過與唯一的 branch 類型 master 規則。保留現有認證資料及 master 分支保護。確認設定讀回符合預期，再合併新流程。舊程式在無具名審批規則時會停止。
3. 從 master 發起的首次 push 作業核對同 SHA 的主程式、靜態建置、票券 CI。必要時可建立全新的 master 手動作業，會重做三組基準。已取消或超過一小時的作業不能使用。無須對 production 另行審查。
4. 回復人工模式時先停止新發布、核實無在途寫入，恢復原站主為唯一 required reviewer 和既有分支限制，接著以 PR 恢復相容的發布保護程式。舊制人工文字與基準必須配合實際站台更新。不可用回退程式碼的方式自動覆寫正式資料。

### 自動驗證及停止條件

- 由 GitHub 驗證原儲存庫、擁有者 ID、工作流程、分支、環境及最新提交。限首次執行，使用同一個正式發布佇列。任何跨站、跨分支、流程重跑、環境重建或審批規則意外變更都要停止。
- 通過同版 CI 後，讀取上次成功的正式作業，核對本次前版的 `verified-master-<完整 SHA>`、發布時間、部署 ID、站台、來源及狀態。將前版 ID、SHA 和時間與本次作業 ID 和目標 SHA 綁定。沒有可核對的上次成功紀錄、前版被回復或替換、已有目標版、出現其他在途正式部署時，停止寫入並對帳。
- 兩處 Netlify `locked` 都必須存在且一致。任何鎖定、矛盾或缺漏均停止。此站的 CLI 發布曾同時回傳兩個明確 null。這個值本身無法證明未鎖。只有 `build_id` 和 `commit_ref` 也都明確為 null、前版與上次成功作業相符，或新部署與本次 CLI 回條及版本相符時，才接受這種格式。程式不操作鎖。
- 保留 Netlify 原生 master 的 ignore 和 build 兩層阻擋。正式站只由 CI 完成的成品上傳。檢查同站在途正式部署，保留 TEST 分支及預覽專用建置。工作流程不切換全站 Build status，不要求為發布而暫停 TEST。
- SQL 暫存、正式交易、每支 Edge 及網站上傳前均重新核對，按原順序執行。上傳後核對新部署回條、新版本與現行站台，並在 CDN 驗證後再檢查。平台間沒有共同交易，API 查詢和實際寫入之間仍有時間差。不要另行手動覆寫正式版。
- 任何異常先核對暫存、帳本、服務、實際部署及通知受理情形。未知結果不重送。保留新增預約、收據和通知結果，不能整庫倒回。

離線測試使用 `node --test scripts/production-release-guard.test.mjs scripts/release-recovery.test.mjs scripts/supabase-release.test.mjs scripts/netlify-publish-workflow.test.mjs scripts/verify-production-entry.test.mjs scripts/netlify-preview-source.test.mjs`。合成回應只驗流程，正式結果另查 GitHub、資料庫、服務及網站。

## 12 月 30 日 #1081 程式範圍

#1071 正式基準為 447 筆遷移與 31 支服務。下文的 #511 舊演練數量僅供對照。

- 正式清單共 449 筆，依序新增 `20261229150500_friend_ticket_transfer_policy.sql` 和 `20261229163000_booking_activity_exclusive_merchant_correction.sql`。核對既有好友的可見姓名、逐券轉贈限制、商家更正交易授權、跨店拒絕與新商家佈建。既有 447 筆版本、順序與摘要均須一致。
- TEST 清單 530 筆與 32 支服務。新增的八筆 LINE #513／#516 遷移及 `mobilerun-booking-relay` 僅供 TEST。正式站沿用原 31 支服務、登入設定和 LIFF。不可將共用測試站降版。

[環境規則](https://docs.github.com/en/rest/deployments/environments#get-an-environment) · [分支規則](https://docs.github.com/en/rest/deployments/branch-policies#list-deployment-branch-policies) · [審批紀錄](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run) · [Netlify API](https://github.com/netlify/open-api/blob/master/swagger.yml)

## 正式 SQL 傳輸與停損

若正式 SQL 的 JSON 大於 512 KiB，先檢查所有請求大小，再將文字分批送到既有私有 schema 中的 `deployment_private.release_upload_<40字元master-SHA>`。每批各自提交暫存文字，只有最後一筆交易能套用業務 SQL。每個寫入前都重查同一次批准、版本、建置與鎖定條件。暫存表啟用 RLS，撤除公開及應用角色權限，不得存入會員資料或金鑰。

最後一筆交易取得原發布鎖，再鎖暫存表，核對完整版本集合、每筆執行文字的 SHA-256 以及原檔帳本。依現有順序執行、登帳、刪除本版暫存表及通知刷新 schema 後一起提交。帳本讀回相符才可發布服務。小型請求及 TEST 保留既有方式。

任何上傳失敗、逾時或發布條件改變都不得重送。先以唯讀方式核對同版帳本、暫存表是否存在、版本數、函式與站台，勿回填 SQL 原文。最後交易失敗時，已提交的暫存表可能保留。先確認無在途寫入、表名與本次 SHA 完全相符、權限及相依狀態正常，再另行取得批准清理該表。不使用 CASCADE，不改既有帳本，不把殘留批次當作可續傳資料。

## 正式首頁與公開設定

- 確認 checkout 等於完整 GITHUB_SHA 後才建置。保留成品前驗首頁標題、正式服務提示、七個入口順序、版本與測試字樣。兩份公開設定必須逐位元組符合這個提交的正式設定產生結果。將首頁和兩份設定的摘要與完整 SHA 一起綁定。執行線上檢查及上傳前各重核一次。
- 每次 CDN 驗證須在同一輪取得既有點數頁、JS 及版本，以及固定正式網址的 /、/config/config.json 和 /config.json。後三者只接受正確內容型別、HTTP 200、無重新導向且解壓後位元組與已保留的檔案完全相同。不能只看短 SHA 或兩份 JSON 彼此相同。最後再核實際部署 ID。未通過不得再觸發發布。CDN 若改寫內容也會停止，需核實原因。
- 離線測試使用 node --test scripts/verify-production-entry.test.mjs scripts/netlify-publish-workflow.test.mjs 。不觸發實際站台讀回。分支規則仍要求明確的 branch 型別，不以缺失欄位推斷平台能力。

## 自動發布驗收條件

- AC-001　無 required reviewer 仍須核實原始碼、作業與執行人、環境、master 分支及禁止管理者略過。任一身分不符即停止。
- AC-002　同版 CI、前版身分及所有發布檢查通過後，才能執行 SQL、Edge 及網站發布。必須拒絕舊作業、衝突部署、無法比對的前版及錯誤回條。
- AC-003　測試僅走合成回應。部署前需另在隔離環境驗收總管理員與商家登入、權限撤銷、設定儲存讀回、預約、通知與收據，備妥共同截止點及增量復原證據。
- AC-004　從正式舊版升級時保留現有登入、商家、預約、收據與通知受理紀錄。復原包含服務、舊版設定、資料與截止後增量。跨版資料不整庫回寫，結果不明的通知不重送。

## #511 歷史整合驗收及演練紀錄

| 影響 | 前提與動作 | 必須觀察到的結果 |
| --- | --- | --- |
| 登入及權限 | 兩位一般管理員申請同一商家，總管分開授權後停權一人 | 已授權功能能重開，停權者舊登入和待送通知均失效 |
| 正式與測試 | 分別建置兩份程式，檢查首頁、六份內嵌設定及公開設定，初始化新管理端入口 | 各自使用自己的 LIFF，原有商家設定不覆寫，正式簡訊維持舊範圍，明確設定優先 |
| 預約與通知 | 同一筆預約送出與確認後檢查資料庫、收件人和受理紀錄 | 僅授權管理員與該會員收到各自事件，不重複入帳。外部實收須另驗 |
| 升級與回復 | 用隔離資料庫套用已審核的全計畫再核對舊版及回復 | 資料與收據能對帳，舊版與新服務混用不誤發、不重扣，資料缺失即停止 |

本候選的 TEST 清單固定為 520 筆 SQL 與 32 支服務。共用測試站若已有後續版本，不得覆寫或降版。正式候選的預設登入 SQL 用獨立版本，僅新增尚未設定的單一預設值。歷史 SQL 不改寫。排除裝置轉傳與診斷，保留 31 支應用服務。正式計畫相對原測試分支中的正式清單補回 33 個預約、技師、目錄與登入時效相依項目，仍須逐項演練。會員加入管理員通知的佇列、派送與排程改寫必須先在停送狀態驗收。新版預約使用已發放的優惠選項，舊會員的領取與折抵須做跨版確認。

### AC-005　同版 SQL 與合併前檢查

原本僅在隔離演練使用的 13 項現已納入候選。正式清單與演練均為 447 筆、31 支服務。兩者須逐筆比對順序、檔名與摘要。總管完成與更正預約、收據登記與退回、爽約、取消、優惠、給點通知及技師授權均須驗收。裝置轉傳、診斷、受監督回覆與測試登入仍限 TEST。正式上線須另取得對應版本的批准。

1. 升級沿用既有正式資料庫及其歷史結構。**升級前不得清空商家。** 遷移 20261121222000 必須讀取既有商家的預約函式，零商家時會以 `FRONTDESK_BUNDLE_TEMPLATE_SOURCE_MISSING` 中止。不得略過檢查或填入測試商家。合併前在隔離副本驗證完整升級、舊版回復、原登入和新商家佈建。
2. 遷移 20261222084300 會撤回歷史待審取消申請並略過其待送通知，保留原預約。停寫停送後逐店核對影響筆數、在途與受理狀態，保存原始申請與稽核。任何未確認差異均停止。
3. 檢查相依項後，接觸正式後端前先核對完整批准與部署狀態。每次寫入前仍須重查。資料清理、重設指令及總管重建不屬本次部署，正式驗收後另案處理。

離線檢查可執行以下指令。最後一行只列出預計項數，不執行 SQL。

```sh
node --test scripts/production-release-guard.test.mjs scripts/supabase-release.test.mjs scripts/branch-environment.test.mjs
node --input-type=module -e "import {loadIsolatedRehearsal} from './scripts/supabase-release.mjs'; console.log(loadIsolatedRehearsal().migrations.length)"
```
