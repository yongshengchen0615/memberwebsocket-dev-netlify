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
"$py" -B -m unittest -v test_line_reply
```

`Reader(pathlib.Path(model_dir))` 載入前核對兩檔雜湊。以 OpenCV 5.1.0.95 DNN 在 CPU 執行 PaddleOCR 官方 [PP-OCRv5_mobile_rec ONNX](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/tree/ed152b8b495f84de93cda5709d768548a9127622)（Apache-2.0）。已比對其 `inference.yml` 的 PostProcess 與 [原模型字典](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec/tree/682f20538d8c086cb2128e5cfac775e6c4904e85) 一致。OpenCV 4.12 解析這份模型的 Reshape 失敗。改用 5.1 後無需安裝其他推論執行器或 Pillow，避開 [GHSA-rr9w-vmjp-9cg9](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9) 所列 Pillow ≤13.0.0。模型、圖檔與第三方套件不放進產品目錄。

## 實際邊界

- 由同一個受保護的 Python 行程快取一個 Reader，每次處理一筆。使用 `with cloud_device(api_key, device_id) as device` 取得指定雲端 Android 的 handle，再執行 `run(permit, device, source, reader)`。同裝置須逐筆取得各自的有效租約授權，不能平行點擊。禁止把網路請求提供的資料或本目錄的測試替身當作 source。
- `cloud_device` 使用 Mobilerun SDK 6.8.2 讀裝置狀態、UI 樹和送出單次 tap，Mobilerun Core 2.0.0 的 AndroidStateProvider 以 `screenshot=False` 解析原生節點。SDK 只用已有裝置，不開關機、不送出 AI 任務、不讀取截圖 API、不在手機上輸入文字、不記錄聊天。未呼叫需要額外驅動的高階 connect。自動重試和重新導向均關閉。
- `TrustedSource` 是必要的**獨立能力**。目前公開 SDK [送件回應](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/types/task_run_response.py#L13-L24)、[UI 節點](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/types/devices/a11_y_node.py#L24-L61)、[取圖](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/resources/devices/screenshots.py#L144-L167) 都無完整證明。此處沒有提供可供真機使用的 source。Core 的 observation_id 僅以本機隨機值隔離兩次讀取，不能證明同幀或 LINE 身分。缺必要能力時不得開啟真機辨識。

| 受保護介面 | 必須由來源保證 |
| --- | --- |
| origin | 正常轉傳當下的獨立回執綁定同一任務、商家、帳號、真實房間、原件、完整原文與事件。回傳匹配本次核發範圍的 Origin。標題僅供再核對。 |
| masked_access、current | 在任何 UI 存取前，離機前即遮蔽非必要的樹節點內容與圖像。每次核對裝置、帳號、已送達、唯一有效十碼、路由、權限、租約、待確認與未通知狀態。來源失效時立即停止。 |
| position | 在已授權的同一房定位本筆原生引用。跨房或上次點擊後需重新取得合法位置。禁止靠盲按返回、捲動猜測、姓名或搜尋識別碼配對。 |
| capture | 獨立驗證此節點對應同一裝置、房間與原生事件上的同幀影像。只交付單筆已遮蔽 RGB24 裁圖，第一張兩行（第一行完整識別碼、第二行回覆），第二張只含原件第一行。不可傳全圖到執行器才裁切。每張最多 160000 像素。 |
| reserve | 核對原生引用確實來自他人且指向本筆，原子保留單次點擊，重讀不得再次保留。 |
| verify_pair | 獨立核對實際點擊與原生跳轉紀錄、原件內容、方向、無矛盾回覆、兩張圖的事件與時間、回覆 ID 和收到的圖片位元組。兩圖同碼與 tap 的 HTTP 204 不足以通過。 |

OpenCV 只在已遮蔽的單行內取字，PaddleOCR 以完整字典 CTC 解碼。平均信心低於 0.98、任一字低於 0.90、原生文字與辨識不完全一致、切字、模糊、非單行中文或影像超出支援範圍，一律拒絕。兩側都需第一行完整「預約識別碼：」與十位小寫十六進位；沒有字型比對、修字或成功片語白名單。即使回覆是「尚未預約成功」，完整觀察仍可回傳給後端判斷語意，不能將 observed 當作成功。失敗只回固定原因。影像和回覆不得進日誌或共享快取。

自動測試以 HTTP 層替身模擬既有裝置，使用真實 SDK、Core、OpenCV 與模型。可重跑同文亂序、重複、裁切、過期、撤權、跨單換圖、換房、錯落點、逾時防重與非成功原文案例。測試替身提供的定位、回執與遮蔽不構成現場證據。
