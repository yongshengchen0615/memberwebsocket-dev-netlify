# LINE 原生引用觀察與本機文字辨識

此目錄的辨識器只回報觀察結果。只有後端交易能確認預約和安排會員通知。未提供獨立的送件證明、原生引用關係或離機前遮蔽時，維持待確認。

## 在隔離環境重跑

使用 Linux x86-64、CPython 3.12、17 個 PyPI wheel 的固定版本與 SHA-256。測試機另使用 ImageMagick 7 的 `magick` 與 Noto Sans CJK TC Regular 產生合成文字。正式判讀不啟動外部程式、不需要本機字型。模型與虛擬環境均放在版本庫之外。以下僅下載公開套件和模型，不需憑證。

```bash
cd workers/line-reply
work="$(mktemp -d)"
python3.12 -m venv "$work/env"
py="$work/env/bin/python"
"$py" -m pip install --only-binary=:all: --require-hashes -r requirements.lock
"$py" -m pip check
export LINE_OCR_MODEL="$work/weights"
mkdir "$LINE_OCR_MODEL"
curl --fail --location --proto '=https' --proto-redir '=https' \
  'https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/ed152b8b495f84de93cda5709d768548a9127622/inference.onnx' \
  -o "$LINE_OCR_MODEL/inference.onnx"
curl --fail --location --proto '=https' --proto-redir '=https' \
  'https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec/resolve/682f20538d8c086cb2128e5cfac775e6c4904e85/config.json' \
  -o "$LINE_OCR_MODEL/config.json"
"$py" -B -m unittest -v
```

`Reader(pathlib.Path(model_dir))` 載入前核對兩檔雜湊。以 OpenCV 5.1.0.95 DNN 在 CPU 執行 PaddleOCR 官方 [PP-OCRv5_mobile_rec ONNX](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/tree/ed152b8b495f84de93cda5709d768548a9127622)（Apache-2.0）。已比對其 `inference.yml` 的 PostProcess 與 [原模型字典](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec/tree/682f20538d8c086cb2128e5cfac775e6c4904e85) 一致。OpenCV 4.12 解析這份模型的 Reshape 失敗。改用 5.1 後無需安裝其他推論執行器或 Pillow，避開 [GHSA-rr9w-vmjp-9cg9](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9) 所列 Pillow ≤13.0.0。模型、圖檔與第三方套件不放進產品目錄。

## 實際邊界

- 由同一個受保護的 Python 行程快取一個 Reader，每次處理一筆。使用 `with cloud_device(api_key, device_id) as device` 取得指定雲端 Android 的 handle，再執行 `run(permit, device, source, reader)`。同裝置須逐筆取得各自的有效租約授權，不能平行點擊。禁止把網路請求提供的資料或本目錄的測試替身當作 source。
- `cloud_device` 使用 Mobilerun SDK 6.8.2 讀裝置狀態、UI 樹和送出單次 tap，Mobilerun Core 2.0.0 的 AndroidStateProvider 以 `screenshot=False` 解析原生節點。SDK 只用已有裝置，不開關機、不送出 AI 任務、不讀取截圖 API、不在手機上輸入文字、不記錄聊天。未呼叫需要額外驅動的高階 connect。自動重試和重新導向均關閉。
- `TrustedSource` 是必要的**獨立能力**。目前公開 SDK [送件回應](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/types/task_run_response.py#L13-L24)、[UI 節點](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/types/devices/a11_y_node.py#L24-L61)、[取圖](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/resources/devices/screenshots.py#L144-L167) 都無完整證明。此處沒有提供可供真機使用的 source。Core 的 observation_id 僅以本機隨機值隔離兩次讀取，不能證明同幀或 LINE 身分。缺必要能力時不得開啟真機辨識。

| 受保護介面 | 必須由來源保證 |
| --- | --- |
| available | 不觸碰裝置或商家資料，確認指定裝置的可信帳本、遮蔽與原生事件核對能力都已就緒。 |
| lookup | 只用任務號從獨立的送件帳本取得不可變回執。核對送件時的完整事件 UUID、路由與帳號等原件資訊。 |
| begin | 以從帳本復原的本次許可原子保留操作，同一裝置不能同時執行兩筆，重複操作須拒絕。 |
| origin | 正常轉傳當下的獨立回執綁定同一任務、商家、帳號、真實房間、原件、完整原文與事件。回傳匹配本次核發範圍的 Origin。標題僅供再核對。 |
| masked_access、current | 在任何 UI 存取前，離機前即遮蔽非必要的樹節點內容與圖像。每次核對裝置、帳號、已送達、唯一有效十碼、路由、權限、租約、待確認與未通知狀態。來源失效時立即停止。 |
| position | 在已授權的同一房定位本筆原生引用。跨房或上次點擊後需重新取得合法位置。禁止靠盲按返回、捲動猜測、姓名或搜尋識別碼配對。 |
| capture | 獨立驗證此節點對應同一裝置、房間與原生事件上的同幀影像。只交付單筆已遮蔽 RGB24 裁圖，第一張兩行（第一行完整識別碼、第二行回覆），第二張只含原件第一行。不可傳全圖到執行器才裁切。每張最多 160000 像素。 |
| reserve | 核對原生引用確實來自他人且指向本筆，原子保留單次點擊，重讀不得再次保留。 |
| verify_pair | 獨立核對實際點擊與原生跳轉紀錄、原件內容、方向、無矛盾回覆、兩張圖的事件與時間、回覆 ID 和收到的圖片位元組。從獨立紀錄回傳 quoteProof、originalProof，兩者各含 operationId、完整 replyReference、replyId、role、frameId 和 RGB 原始位元組的 sha256。Python、Edge、SQL 逐層核對，角色、畫面或位元相同一律拒絕。兩圖同碼與 tap 的 HTTP 204 不足以通過。 |

OpenCV 只在已遮蔽的單行內取字，PaddleOCR 以完整字典 CTC 解碼。平均信心低於 0.98、任一字低於 0.90、原生文字與辨識不完全一致、切字、模糊、非單行中文或影像超出支援範圍，一律拒絕。兩側都需第一行完整「預約識別碼：」與十位小寫十六進位；沒有字型比對、修字或成功片語白名單。即使回覆是「尚未預約成功」，完整觀察仍可回傳給後端判斷語意，不能將 observed 當作成功。失敗只回固定原因。影像和回覆不得進日誌或共享快取。

自動測試以 HTTP 層替身模擬既有裝置，使用真實 SDK、Core、OpenCV 與模型。可重跑同文亂序、重複、裁切、過期、撤權、跨單換圖、換房、錯落點、逾時防重與非成功原文案例。測試替身提供的定位、回執與遮蔽不構成現場證據。

## 新版語意分類（Jasper 2026-12-27 23:49–53 核定）

可信原生引用、原始送件、雙圖及 OCR 的要求完全不變。只有 Edge 已驗證的有效、最小化／遮蔽回覆文字才可進入可選 GPT API 分類。模型僅回傳 `confirmed` / `not_confirmed` / `waiting` / `uncertain` 的結構化單欄位；不提供圖片、完整預約、會員或路由識別、工具或通知權限。原 `oa-confirmation.mjs` 保留舊試驗流程，不作為新版的備援確認。模型未配置、逾時、拒答、未完成、格式錯誤均保留待確認，SQL 維持原交易核對和一次確認通知。

本候選只加入可選 OpenAI Responses API 介面與隔離測試，不建立 API 金鑰、不選定實際模型、不啟用外送、不發通知。僅在 Jasper 另行核准模型、必要外送範圍、私有來源可保證遮蔽及成本後，於隔離 TEST 設定專用 `MOBILERUN_TEST_LLM_ENABLED`、`MOBILERUN_TEST_LLM_MODEL`、`MOBILERUN_TEST_LLM_API_KEY`。不共用正式／其他用途憑證。請求不儲存對話（不等同供應商零保留）、不重試、不使用工具；在既有有效操作截止時間內執行，缺時間就不確認。尚待真模型代表性測試、實際時間與費用、可信來源真機及會員實收；不能把模擬模型回傳當真實分類準確率。

## 送件回執與觀察請求

`ready` 只收 `deviceId`。`receipt` 的範圍固定為 tenantId、jobId、taskId、deviceId、destinationId、routeEpoch、replyReference 和 reference。完整的 `replyReference` 是送件事件 UUID，`reference` 只用於比對畫面上的十碼。

`observe` 請求僅在這八個欄位上增加 operationId、expiresAt、originKey。禁止夾帶 accountId、roomId、nativeId 或 receiptId。來源摘要按下列順序，以單一 LF 連接六段 UTF-8 文字，最後不加換行。SHA-256 的輸出編為 64 個小寫十六進位字元。

```python
originKey = hashlib.sha256("\n".join((
    "normal-line-origin/v1", replyReference, accountId, roomId, nativeId, receiptId
)).encode("utf-8")).hexdigest()
```

Python 每次以 `source.lookup(taskId)` 重新取出可信回執，核對八個欄位、送件方向、時間與摘要。缺回執、識別欄位變動或來源摘要不一致，均在保留操作和接觸裝置之前拒絕。驗證通過後才移除 originKey，從帳本取回四個識別欄位建立內部許可，交給 `source.begin` 和 `run`。摘要僅供比對，不能取代送件帳本或原生事件證明。

`receipt` 和 `observed` 回應只在受保護的當次交換中傳送四個識別欄位，供 Edge 與 SQL 重新核對。回應不含 originKey。新增的辨識資料表不保存這四個欄位的明文。請求、回應、識別欄位與摘要不得寫入日誌。

## TEST 接線及撤回

`processor.application` 為可掛到既有受保護 Python 程序的 WSGI handler。此分支沒有建立服務、主機、金鑰、排程、公開網址或外部帳號。沒有找到現有獲准的執行點或可信資料來源，所以預設未接通。請勿先啟用、開機或請會員下單。

1. 現有 TEST 轉傳 worker 依原排程讀取 `mobilerun_relay_next_work`。預約與取消優先。只有在商家設定、平台短期授權、當前有效授權房和執行點都具備時，才會為新增預約保留核對值。原文不進入新資料表。先用任務號獨立查核正式送件時的不可變回執，核對送件時間、內容摘要、路由和真實原件。一般轉傳的任務結果沒有這些欄位，舊資料不回填。
2. 每次因辨識單獨冷開機之前，`source.available(device_id)` 須於不觸碰裝置、不取用商家資料的條件下證明服務、可信帳本與遮蔽能力就緒。預檢失敗會撤銷平台時段，保留原轉傳。

   `source.lookup(task_id)` 必須從**原始送件當下**的受信來源讀得 tenantId、jobId、taskId、deviceId、destinationId、routeEpoch、replyReference（完整 v4 UUID）、reference（展示十碼）、accountId、roomId、nativeId、receiptId、direction、sentAt 與完整原文 messageSha256。來源不得從待確認畫面推回送件證明。每筆操作須由 `source.begin` 以 operationId 原子去重，確認未過期且同一裝置無其他操作。重讀時經 `current` 重核，點擊前再經 `reserve`。資料格式與請求參見 processor.py。任何一項缺漏均不核准。每個聊天室的每個已送達原件任務、每次開機至多嘗試一次，每房一輪最多 20 筆，未檢查優先。
3. 只允許預先核准的私有 HTTPS 位址 `MOBILERUN_TEST_READER_URL`，固定路徑 `/internal/line-reply`。禁止公開暴露、重導、記錄 request/response body、跨環境共用資料或將 Supabase 金鑰交給 reader。服務須具備既有 TEST 裝置 SDK 權限與私有、限定用途的 32-byte reader key。由原 worker secret 作為 HMAC-SHA256 的 key，UTF-8 的 `bmwhojszsnxliekkhrka/952/v1` 作為訊息，僅將所得二進位值提供給受保護的 handler。此處未取得或寫入任何金鑰。
4. SQL `recognition_until` 預設空白，無瀏覽器啟用權。Dot 先審查 TEST 執行點、來源、隔離、費用和同版完整測試，再依既有授權程序決定是否開放有期限的實測。任何必要的新資源或授權須另核准。資料處理僅限 TEST 同店有效路由，不使用原試行流程的提交憑證或身分。授權內保留未核實的內容核對值最長 10 分鐘，核實即清除。已核實的來源摘要有效期上限為 25 小時，以容納最長 1440 分鐘間隔，受執行窗口及既有授權期限限制。確認後立即清除來源比對欄位。一般取消稽核、停用、撤權及路由失效會在同一交易嘗試清除。遇到鎖競爭或排程中斷時，依即時權限拒絕讀取或確認，等結束檢查或下一次成功維護時清理。失效時間與資料列實際清除時間可能不同，未保證備份或 WAL 同步清除。保留最小去重摘要與當輪狀態至期限。雙圖僅原始總管理員可按需檢視，2 分鐘失效，純狀態紀錄最近 7 天最多 20 筆。清理由原有排程觸發。一般管理端只顯示已確認且 LINE 已受理通知的兩個時間。受理不表示已讀。
5. 撤回先停用私有平台執行窗口和商家辨識，待既有操作到期或結束，查核轉傳與手機狀態。再撤回 reader 路由及 Edge／前端版本，保留既有確認、通知與稽核。SQL 如需撤回，由 Dot 用前向遷移還原排程鉤子及設定投影，停用新 RPC，切勿重放通知或重送歷史訂單。無正式發布授權。

### 會員收件身分

只處理會員本人建立、有效、非測試旗標的預約。送件記錄時核對最早成功的會員預約稽核與同店會員 LINE 身分，保留本次工作的比對值。認領及提交時重新查核，提交在同一交易鎖定預約、會員與原始稽核，沿用原確認與會員通知佇列。比對含會員及稽核的 `xmin`、`ctid`，僅比較當前資料列是否仍相同。期間改綁後換回也會拒絕，一般資料更新或資料表重寫也可能保守拒絕。若送件記錄前已改綁再換回，現有資料未必能證明完整歷史。不能從受理推論會員已實收。

### 電源及權限邊界

早於固定檢查時間的轉傳／取消開機可以先檢查，不挪動商家的固定間隔。錯過多個間隔時只處理當下工作。到期工作在成功認領時沿原商家間隔移至下個固定邊界。失聯或拒絕也算一次嘗試，避免短時間重複開機。同輪其餘合格原件仍可逐筆查核。每次檢查先確認原授權、期限、預約、裝置及剩餘處理時間。正常系統持有的手機在全部事件完成、全域佇列與裝置空閒重核後立即預約關機。若簽驗結果遺失，裝置可能仍在執行操作，會等短期操作截止後由既有排程安全重檢，不重點或重送。已收到簽驗的明確終止回應時，即使遇到取消而無法提交，也可釋放該次操作並重核停機。

外部擁有者已開機的裝置仍依原有權限處理轉傳。已開機或普通轉傳授權並不授予取圖權，此版本缺少可獨立驗證的外部讀取與點擊租約，因而不讀取、不接管關機。若無正當授權，請保持原擁有者控制。

## 同版驗證

在上述虛擬環境建立後，從此目錄執行。跨語言測試以本機管線傳送真實簽驗交換，無開放網路監聽。度量為 12 個獨立程序，1、3、5、10 筆各三輪，模擬 SDK HTTP 傳輸，分開記錄合成圖準備時間。資料庫、Edge 網路、真機延遲及外部成本不在度量內。

```bash
PYTHON="$py" node --test test_transport.cjs
"$py" -B measure.py --revision "$(git rev-parse HEAD)" --output "$work/metrics.json"
```

專案內 AC-952-NORMAL 驗證正常送件與拒絕條件，AC-952-CYCLE 透過真實 SQL、排程、裝置租約和確認交易驗證一次入列。AC-952-SCHEDULE 驗證跨店到期、改綁、失聯與外部擁有權。AC952-RECOGNITION-DB 測授權、撤權、圖片壽命、錯誤回滾及重送。AC952-UI 和 AC952-LINE-DELIVERY 測兩種管理端。最終仍由 Dot 保護部署並通知 Jasper 使用正常會員帳號驗三筆。三筆需分別追查引用、原件、待確認版本、確認稽核、單一收件人及 accepted 時間和最後停機。請另驗亂序同文、插話、重複引用、取消及不確定案例，任一錯配立即停用。
