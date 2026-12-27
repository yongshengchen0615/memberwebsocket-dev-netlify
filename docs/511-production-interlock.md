# #511 正式發布與回退停損檢查

候選設計，風險 L3，父版 c1f36244bb2fcedfec9cd1d5c3de907259411f7b。未啟用。維持 [原版範圍](stable-20261227.md)，不匯入 TEST 資料、其他功能、遷移或新通知路徑。此差異只改發布防護、相關測試、風險分類與文件。

## 合併及發布之前

- 先由 Dot 核定實際正式基準、候選完整 SHA、差異清冊與對應測試。核對資料庫和私有收據同點復原、舊版服務包及有效設定的回復證據。保全切換前增量與受理紀錄。缺任一項就停止。Jasper 對該版本的明確同意是合併和發布的前提。另有合併 SHA 時須先確認其精確內容及批准範圍。GitHub 審批只管發布作業。
- 任何平台設定、角色或金鑰異動均須另獲授權。由具有管理權限者核實 master 分支規則與必過檢查、禁止略過、凍結其他寫入者。先撤除舊作業可用的正式發布權限，取消並確認排隊、等待核准及執行中的舊作業完全結束，核實外部服務也沒有在途的寫入。舊 SHA 重跑仍取用舊流程。禁止單靠修改新版 YAML 保護舊作業。正式憑證要限於已審查環境，與預覽分開。
- GitHub 先由管理者建立 production Environment，限定唯一 master 分支、指定獨立個人審批者、禁止自審與管理者略過。核實實際方案支援且無人可在作業期間改規則。未設環境時預檢應失敗。工作流程僅要求 contents 與 actions 讀取權。規則型別、審批紀錄等缺失都要停止。
- Netlify 管理者須先核准並獨立確認自動建置暫停、既有建置排空、沒有其他 CLI、API、Hook 或管理者發布。此限制會影響同站預覽，需協調維護時窗。回退期間鎖定選定版本並保留證據。實際發布只允許經授權者在受控時窗明確解鎖。腳本不解鎖。兩個 API 的 locked 必須均為 false，build_settings.stop_builds 必須為 true，缺值停止。

## 離線驗證與操作順序

1. 執行 node --test scripts/production-release-guard.test.mjs scripts/release-recovery.test.mjs scripts/supabase-release.test.mjs scripts/netlify-publish-workflow.test.mjs 。使用合成回應驗證。維持原 master 推送的同 SHA CI 和手動的三項同版基線。排隊自作業建立起暫限一小時。重跑、逾期、取消或版本變動一律停止，重新評估後才可另起流程。
2. 獨立審批者確認已取得所有外部批准後，於該次 GitHub 環境審批填入完全相符的非機密文字 `release <run_id> <40字元master-SHA> <目前24字元部署ID>`。不接受空白、重複、其他環境、其他作業或觸發者自行批准。
3. 線上檢查、資料庫寫入、逐一發布服務及上傳前均重查。比對目標站、原部署、正式分支與審核。上傳後從 CLI 回條核對新部署 ID、站台、標題與現行部署，CDN 檢查後再核一次。不重試寫入。不認定跨平台原子性。檢查與寫入之間仍有競態，故單一發布者、核實凍結及人工監督不可省略。
4. 任一段失敗或結果不明，停止後續動作，保持停寫與停送，核對資料庫 ledger、已完成或在途的服務和原始設定、站台、受理及實收證據。由 Dot 按實際差異評估回退，核准後才可逐項恢復。保留切換後新預約、收據及受理結果，不整庫倒回，不重發未知結果。隔離驗證每個租戶、通知通道與既有任務後才評估復服。移除本變更會一併移除保護，不能作為線上解鎖方式。

[環境規則](https://docs.github.com/en/rest/deployments/environments#get-an-environment) · [分支規則](https://docs.github.com/en/rest/deployments/branch-policies#list-deployment-branch-policies) · [審批紀錄](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run) · [Netlify API](https://github.com/netlify/open-api/blob/master/swagger.yml)

## 正式首頁與公開設定

- 確認 checkout 等於完整 GITHUB_SHA 後才建置。保留成品前驗首頁標題、正式服務提示、七個入口順序、版本與測試字樣。兩份公開設定必須逐位元組符合這個提交的正式設定產生結果。將首頁和兩份設定的摘要與完整 SHA 一起綁定。執行線上檢查及上傳前各重核一次。
- 每次 CDN 驗證須在同一輪取得既有點數頁、JS 及版本，以及固定正式網址的 /、/config/config.json 和 /config.json。後三者只接受正確內容型別、HTTP 200、無重新導向且解壓後位元組與已保留的檔案完全相同。不能只看短 SHA 或兩份 JSON 彼此相同。最後再核實際部署 ID。未通過不得再觸發發布。CDN 若改寫內容也會停止，需核實原因。
- 離線測試使用 node --test scripts/verify-production-entry.test.mjs scripts/netlify-publish-workflow.test.mjs 。不觸發實際站台讀回。分支規則仍要求明確的 branch 型別，不以缺失欄位推斷平台能力。
