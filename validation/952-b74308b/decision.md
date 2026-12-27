# 給 Dot 的接入條件與替代方案

本頁對應 `b74308b154eb8789979682e227c6ad6f6f529b4f`。目前 **無法安全啟用**。只查閱公開契約與專案程式，未要求新權限，未建立或操作任何訂閱、雲端手機、帳號、執行服務或 TEST 資料。

## 需要查明的三件事

| 待協查 | 可接受的既有能力 | 現有證據與判斷 |
|---|---|---|
| 由哪個獨立來源證明原送件及原生引用 | 同一個人 LINE 帳號向同一公司 OA 發送該筆原文時，即有不可回填的紀錄，能從任務獨立對到完整事件、原件、房間、方向、帳號及原文。對方回覆具獨立回覆 ID 及實際引用關係，並能證實一次跳轉與兩個不同畫面 | Mobilerun [送件回應](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/types/task_run_response.py#L13-L24) 只有任務層資訊。[UI 節點](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/types/devices/a11_y_node.py#L24-L61) 和[任務 UI 歷程](https://docs.mobilerun.ai/api-reference/tasks/ui-states.yaml) 未提供所需的 LINE 原生事件關係。畫面同碼、文字相同、AI 判斷、HTTP 204 和內部簽驗皆不足以成立 |
| 能否在離開裝置前限制資料 | 在來源端先限制到同一授權房內單筆所需的 UI 節點與 RGB 裁圖，並於轉換前後獨立核實畫面角色、位元組及事件。狀態失效立即拒絕 | [UI state](https://docs.mobilerun.ai/api-reference/phones/devices/state.yaml) 的 filter 只描述互動節點，[screenshots](https://docs.mobilerun.ai/api-reference/phones/devices/screenshots.yaml) 的 hideOverlay 只描述浮層。即使未要求保存，仍會傳回 PNG。當前 SDK 讀樹必須先有經驗證的來源端遮蔽，無法以回傳後刪除取代。未開通時連樹也不取 |
| 能否在已核准環境內執行 | 已存在的受保護 Linux x86-64 單一預熱行程，CPython 3.12、私有 TLS、UTC、無原文或圖像日誌、既有裝置及限用途金鑰隔離。只掛 internal/line-reply，對外不開放 | [Supabase Edge](https://supabase.com/docs/guides/functions/limits) 的 Deno、每 worker 256 MB 與 CPU 2 秒無法直接承載這份 Python 原生套件。[Netlify](https://docs.netlify.com/build/server/) 可建置專案，未證明目前 TEST 靜態站有此常駐服務。沒有已核准位置時不配置端點、不開啟 SQL 執行窗口 |

請只提供既有能力名稱、權限範圍、移除識別資料的欄位契約和執行環境限制。不要在卡片放金鑰、可操作識別資料、聊天或截圖。

## 已查替代方案

- [LINE Messaging API 送件回應](https://developers.line.biz/en/docs/messaging-api/get-quote-tokens/) 支援 OA 送出的訊息識別。[引用來訊事件](https://developers.line.biz/en/docs/messaging-api/receiving-messages/) 支援使用者向 OA 引用回覆。此案為個人 LINE 送出預約，櫃檯以公司 OA 引用回覆。不能直接把反方向事件當成證明。未改既有流程，也未另接公司帳號。
- 具備上述來源和執行點時，優先提供受保護的 TrustedSource 實作。來源須自行定位本筆、為同一裝置做原子保留及撤回、確認原件、檢查其他矛盾回覆，並獨立記錄兩張最小裁圖。官方 Core 產生的 observation_id 只用以區分本機讀取。僅傳入遮蔽布林或回傳與請求一致的欄位不能證明這些能力。此版沒有可用於真機的來源實作。
- [Mobilerun Serverless Functions](https://docs.mobilerun.ai/routines/functions) 及[使用指引](https://docs.mobilerun.ai/agents/functions) 提供獨立 Python 執行環境。每版本原始碼 1 MiB，直接執行有 900 秒每日、30 次每小時、每次至少 10 秒計算和每組織同時一次的限制。未證實該環境可用本案固定原生套件、模型及同幀遮蔽，部署亦會建立新資源。因此僅保留評估，不上傳或試用。
- 若無現成能力，維持原正常轉傳與管理員人工處理。請由 Dot 彙整供應商可證明的最小授權與實際報價，再向 Jasper 取得明確批准。無送件時證明的歷史任務不可補造。

## 資源和預算

[離線量測](metrics.md)及[原始數據](metrics.json)只量 CPU 程式和替身。17 個固定 wheel 的隔離環境約 265 MiB 磁碟，模型及字典 16.10 MiB。1 個 CPU 核心、512 MiB 應用記憶體可作評估起點，主機系統另計，尚未核實實際最低需求。無新增帳單項目。按 [Mobilerun 計量方式](https://docs.mobilerun.ai/credits) Cloud Android 按分鐘方案每運行分鐘 1 Phone Credit，月租裝置另依方案。原轉傳、儲存、運算或額外服務分開計算。現有訂閱、外部網路及真機耗時未測，不能用模型時間推算帳單。

## 合法 TEST 前的驗收順序

1. 確認上述三項有可驗文件，Dot 獨立審核來源實作及更新後的完整同版測試。確認正常權限不變、可撤回、裝置原始狀態、授權房間、資料保留及費用。另驗手動開機的合法讀取租約，現況無法替外部擁有者讀取或關機。
2. 僅由 Dot 依既有受保護 TEST 管道部署。逐件核對 SQL 145000 與 145100、平台、預約與轉傳 Edge、靜態資產版本、預熱行程與權重。核實 UTC 與延遲，過期及服務不可用應不啟動、撤權應立即拒絕。記錄實際部署 ID、SHA、各 Edge 版本及回復點。
3. Dot 再通知 Jasper 用自己的正常會員帳號新增 3 筆。驗證原轉傳順序、其他聊天穿插、同文亂序引用、重複回覆、引用跳轉前後完整十碼及相符的原生證明。另核實原預約本人、確認稽核、唯一會員 outbox、LINE accepted 及 Jasper 實收、管理端顯示和最終 stopped。保留去識別結果，三者分開記錄。否定、錯碼、取消、撞碼、撤權、失聯不得通知。
4. 若有異常，撤回辨識窗口及商家啟用偏好，確認在途授權截止和手機狀態，保留正常轉傳與稽核。由 Dot 回復靜態資產及 Edge，按需以新遷移前向修復，不重播通知。正式發布須 Jasper 對實際版本另行明確同意。
