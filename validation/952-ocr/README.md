# LINE 預約回覆辨識｜10 碼雙圖實驗

[原卡](https://trello.com/c/VvUBp4jq)　·　2026-12-27　·　僅供隔離研究，無產品入口

**供 Dot 複核**　92 次合成判讀中，41 次有效回覆找對 38 次、漏接 3 次。51 次反例全部拒絕，誤配 0 次。3 次漏接都經過影像縮放。獨立保留的 24 組中，12 筆正例與 12 筆反例都判對。不能由此推算實機準確率或認定已能啟用。

實作及盲測凍結版 [62c309e](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/commit/62c309e054d3d0f3d61d8c344ed09b0ac1ae0e06)，從開發分支 f3c712966186ee8587d5646b327b99e2994f2c79 衍生。只採新方法。先前 7cd90811 工作區壓縮包在此環境不可讀，這批圖全新生成。D01–D27 也不能當作上次 27 組或其三筆漏接的重測。工作範圍限本目錄，無模型權重、實際聊天圖或憑證。沒有合併、部署、手機操作、預約異動或通知。回復只需移除研究目錄，無需重播。

## 第一步就缺少的證據

1. 正常個人 LINE 轉傳 [submit](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/blob/09fbc566a6096f8bfa46413445f9b8f50e793923/MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/phone.mjs#L234-L239) 只拿到供應商任務號。[queue](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/blob/09fbc566a6096f8bfa46413445f9b8f50e793923/MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/queue.mjs#L123-L131) 立即記錄任務，[一般 record_task](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/blob/09fbc566a6096f8bfa46413445f9b8f50e793923/MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/index.ts#L81-L85) 保存租約、工作及任務的關係。這時尚無可核對的 LINE 原訊息身分。不要延後原本的任務紀錄、事後補綁或重送。
2. 既有 SDK 的 [任務回傳](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/types/task_run_response.py#L13-L24)、[畫面節點](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/types/devices/a11_y_node.py#L24-L61)、[點擊](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/resources/devices/actions.py#L268-L284) 與[截圖](https://github.com/droidrun/mobilerun-sdk-python/blob/157a1a0c4ce2db6539142f458754c7721a086eef/src/mobilerun_sdk/resources/devices/screenshots.py#L144-L167) 未提供可驗的同件關係，也未承諾畫面樹與截圖同幀、聊天內容離機前遮蔽。模擬亮框與點位只代表測試輸入。
3. 下一步先取得既有介面可提供的無個資欄位範例。須能把該裝置、帳號、確切聊天室、送件方向及任務綁至當次原生原件，並從另一人發出的引用獨立證明同一原件。同碼轉貼或同名房必須可區別。若證明只能晚於送件，須另審非同步關聯，保留原任務追蹤。再核對同次操作的原始像素與離機前最小取圖／遮蔽。無法證明時沿用原轉傳和人工確認，不擴權、不另接公司 OA。

## 讀碼與判斷

- `fixtures.py` 產生每例兩組各兩幀的固定畫面與模擬點位、房間、已送件和待確認集合。完整 UUID 清單先於讀圖建立。答案、樣本名稱、模式與標定框不傳給判讀器。兩次穩態來自同圖複本。只有兩例故意缺第 4 幀，總共 366 張。不能推論裝置已能自動找到引用。
- `reader.py` 核對前後穩定、畫面有變、方向、點位落在引用行及唯一落點。只支援 720 px 寬、3／5／10 筆的合成面板與預先給定的模擬點位。畫面上的兩組框須各自覆蓋同一批已送件，不知道的鄰單、重複碼或畫面不可讀都拒絕。已取消的一筆仍可出現在已送清單，不能被選為待確認候選。
- `glyphs.py` 用 OpenCV 連通元件逐字核對，限定 Noto Sans CJK TC 常規與粗體 28–36 px。先從字形讀出完整小寫十六進位 10 碼，再檢查整行像素和間距完全一致，不靠清單猜字或把 o、l 改成 0、1。合成器和辨識器採同字型與繪製引擎，對縮放、字型、色彩與抗鋸齒有明顯依賴。這是有校準條件的字形試驗。
- 官方 PP-OCRv5_mobile_rec 在 CPU 讀中文欄名和完整回覆。整行平均至少 0.98、每字至少 0.90，回覆另比對完整字形。僅測「預約成功」「已登記」「已幫您保留」「幫您安排好了」。不含更廣泛語意。重複的相同欄名僅在單例中共用結果。輸出限候選或拒絕。
- `gate.cjs` 獨立載入 09fbc566 的 relayHeading、formatRelayBooking、prepareTaskOrigin、prepareNormalQuote、isOaConfirmation。從預建的完整事件清單以原格式查唯一候選，用合成原文及模擬送件／引用證明測提案。38 筆各測 26 項拒絕，共 988 項，涵蓋同碼不同完整 UUID、缺來源、鎖內換件、錯店／錯房、撤權、取消、在途、已通知及已消耗提案。沒有真實來源提供器、資料庫鎖、交易寫入、排程、管理端或會員實收測試。

## 驗證紀錄

| 驗收案例 | 條件與預期 | 判對正例 | 正確拒絕 | 漏接 | 誤配 |
|---|---|---:|---:|---:|---:|
| AC-001 D | 同房三筆打亂、重複／截斷／長短碼、舊 UUID、錯落點、自發、未確認 | 10 | 17 | 0 | 0 |
| AC-002 S | 5／10 筆、缺圖、跨房、過期、疑問或變更條件 | 5 | 12 | 0 | 0 |
| AC-003 M | 同批逐次模擬，只取 5 筆中的 1、5 及 10 筆中的 8、5、2 | 5 | 10 | 0 | 0 |
| AC-004 H | 盲測前鎖定另一批碼、順序、字級與模式，共用合成器 | 12 | 12 | 0 | 0 |
| AC-005 V | 粗體、改底色、影像縮至 91% 再放大 | 6 | 0 | 3 | 0 |

M02 缺圖、M03「收到」、M04 取消。M09–M15 無有效點擊。這是逐筆模擬，沒有測真機同一輪吞吐。V04、V05、V06 有效但失敗，標定框內也無法精確讀字。三例均保留待確認。請保留縮放案例做回歸，不降低門檻。AC-006 為上述 988 項提案負例。

12/27 21:42:31–21:44:58（台灣時間）三遍同版得到相同分類、逐框座標、圖檔雜湊及提案結果。每遍混合 92 例判讀 P50／P95 分別為 447／1061、526／1065、444／696 毫秒。另計模型初始化 1.29／1.19／1.39 秒，程序峰值 594／594／589 MiB。時間含早退，排除造圖、編碼、評分與 Node。測試有本機並行負載，不作加速或成本結論。

本機 Node 24.22.3 開發版回歸 3109、治理 15 通過。轉傳與回覆 150、獨立原件模組 36 各三遍全過。沒有新增產品相依、API 請求或計時器。完整產品 CI、受保護 TEST、來源／隱私及實機驗收均未完成，請勿勾驗收。

## 重跑

限隔離的 Linux x86_64，Python 3.12、Node 24，從此目錄執行。先驗清冊。下列安裝只用獨立環境，若已有核準的 09fbc566 乾淨目錄可直接使用。產生物放在獨立目錄，輸出路徑必須尚未存在。

```sh
sha256sum -c SHA256SUMS
python3.12 -m venv .venv
.venv/bin/python -m pip install --only-binary=:all: --require-hashes --index-url https://pypi.org/simple -r requirements.txt
.venv/bin/python -m pip check
.venv/bin/python get_model.py assets
git clone --depth 1 --single-branch -b codex/952-normal-work https://github.com/yongshengchen0615/memberwebsocket-dev-netlify.git runs/origin
git -C runs/origin rev-parse HEAD
.venv/bin/python run.py assets runs/probe --dump
node gate.cjs runs/origin runs/probe/results.json runs/probe/origins.json > runs/probe/gate.json
.venv/bin/python verify.py runs/probe
```

- 來源分支須精確為 `09fbc566a6096f8bfa46413445f9b8f50e793923`，腳本會檢查版本。若分支已前進，另在獨立乾淨的目錄取用該提交。離線判讀只需最後三條命令。重跑前先看 `recorded/results.json` 和 `recorded/gate.json`。驗證通過表示同樣保留三次漏接。
- `*.raw.json` 是對答案前寫出的判讀，`*.boxes.json` 包含標定框、原件和鄰單、標定裁切及實際框讀值。標定來自合成器，非人工實機標註。成功案例的 328 個框兩種裁切及實際碼一致。過早拒絕的案例沒有完整自動框紀錄。`*.images.json` 是每張 PNG 的 SHA256。只附生成器和數值，使用 --dump 可重建全部合成圖。
- `reader.py` 固定 [PaddleOCR 公開模型](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec/tree/682f20538d8c086cb2128e5cfac775e6c4904e85) 的版本和三份檔案雜湊，Apache-2.0。OpenCV headless 4.12.0.88 與 PaddlePaddle 3.2.2 採 Apache-2.0。17 個 wheel 的 PyPI 版本、授權資訊、來源、雜湊及相容性已核對。Pillow 13.0.0 的 GHSA-rr9w-vmjp-9cg9 涉及 ImageMath，本試驗只產生 RGB 合成圖，不使用 ImageMath 或載入外來圖檔。不可沿用實驗套件至產品。Noto Sans CJK 常規、粗體檔案路徑和 SHA256 見 `fixtures.py`。本次 FreeType 2.14.3、libraqm 0.11.0。字型、套件、模型和測試輸入不得用真實個資替換。

本機相關回歸在開發專案根目錄執行 `node --test MemberWebsocket-dev/tests/*.test.js`、`node --test scripts/governance-workflow.test.mjs scripts/runtime-quality.test.mjs`、`node --test MemberWebsocket-dev/tests/mobilerun*.test.js`。原件分支另執行 `node --test MemberWebsocket-dev/tests/mobilerun_normal_{origin,work}.test.js`。

## AC-007　漏接後的人工處理與重讀

依 [21:43 補充](https://trello.com/c/VvUBp4jq)，漏接維持待確認，保留原管理員權限和人工通知。新增 `manual.cjs`，沿用專案內 AC-ADMIN-CONFIRM 的拋棄式 PGlite 商家環境。判讀版與盲測不變。只有 `gate.cjs` 將測試資料建構函式提供給新腳本共用，重跑 988 項輸出一致。

- V04–V06 各對應一筆獨立合成預約，判讀均拒絕。通知入列前為零。一般會員嘗試確認被拒。管理員透過原 `platform_admin_confirm_booking` 各成功一次，每筆只有 1 筆管理員稽核與 1 筆正確會員的待送通知，重複確認 3 次均被拒。
- 另以取消情境重跑一次，維持取消，沒有確認通知。四例都在人工動作前先取得後續合成合法引用提案。人工動作後，從資料庫重讀狀態及通知，舊提案第二次核對和全新讀取均被拒。三次模擬已送狀態也拒絕。三輪均符合 [紀錄](recorded/manual.json)。
- PGlite 只用來驗證既有管理員交易及通知入列。第二次查核按順序模擬，不代表同時持鎖的實機競態。另有原專案的 AC-REPLY-CONFIRM 合成 SQL 回歸，驗證成功引用一次入列、重讀不重複及 5／10 筆。此回歸與本次影像辨識未在產品接線。無實際發送或會員實收。

在本分支完整 checkout 的 `validation/952-ocr` 執行以下指令。建議使用全新隔離 checkout，npm ci 只在既有測試目錄安裝專案已固定的測試套件。第一條可單獨生成八組合成雙圖查核頁。

```sh
.venv/bin/python review.py runs/probe runs/952-review.html
(cd ../../MemberWebsocket-dev/tests/integration && npm ci --ignore-scripts --no-audit --no-fund)
node --liftoff-only manual.cjs runs/origin runs/probe
(cd ../../MemberWebsocket-dev/tests/integration && node --liftoff-only --test --test-name-pattern='AC-ADMIN-CONFIRM|AC-REPLY-CONFIRM' booking_notification_events.cjs mobilerun_booking_relay_sql.cjs)
```
