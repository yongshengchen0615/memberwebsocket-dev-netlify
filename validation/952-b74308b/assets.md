## 前端異動檔案大小

基準 `ab313b1fc15ed9144e4bc1502621e8e4cb457f16`，候選 `b74308b154eb8789979682e227c6ad6f6f529b4f`。取 git 原始內容，逐檔以 gzip 等級 9 壓縮後相加，單位 bytes。僅比較有變動的檔案，與實際瀏覽器快取或 HTTP 傳輸量不同。

| 路徑 | 原始 | 候選 | 原始 gzip | 候選 gzip |
|---|---:|---:|---:|---:|
| admin/booking-panel-core.js | 360658 | 364019 | 83338 | 84567 |
| admin/booking-panel.js | 13142 | 13210 | 3411 | 3418 |
| admin/index.html | 115233 | 115262 | 23715 | 23724 |
| platform/app.js | 355671 | 355879 | 77567 | 77609 |
| platform/index.html | 74437 | 74524 | 15120 | 15133 |
| platform/mobilerun-settings.js | 23178 | 33354 | 6700 | 9158 |
| platform/platform.css | 37390 | 38492 | 7733 | 7938 |
| platform/relay-evidence-review.js | 0 | 8052 | 0 | 3127 |
| 合計 | 979709 | 1002792 | 217584 | 224674 |

八個檔案合計增量為 23,083 bytes，逐檔 gzip 增量為 7,090 bytes。
