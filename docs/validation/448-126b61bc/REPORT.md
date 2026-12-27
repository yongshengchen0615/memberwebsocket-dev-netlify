# #448 好友獎勵與 #957 同行加贈

2026-12-27 11:17–11:23（台北）／實發 [126b61bce8c93752013f7692cdc18d6d174ad5b6](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/commit/126b61bce8c93752013f7692cdc18d6d174ad5b6)／[原卡](https://trello.com/c/Bt8Gp51J)

Dot 11:13 增補案例。僅驗證已發布版本，不變更產品。受保護發布 52047643345 成功，TEST 帳本 500 筆至 20261227062300，清單符合。同版隔離 PG17.12 重放 495→500，核准新合成店並驗資格讀取、訂單、帳本與更正。會員、費率、技師與預約全部合成。無實際 LINE、LIFF、通知、真會員或線上費率操作。

| 案例 | 預覽 | 資料庫結果 |
|---|---|---|
| 受邀人服務 40 分鐘。原邀請人甲 10%、乙 11%，不同階級 | 甲乙各自一列「每人 +4 分鐘」，沒有合併、總計或階級名稱 | 建單重送同筆。完單前 0，完單各 +4，舊版重送拒絕，仍各一筆 |
| A 選第二位活動專屬技師，B 選第一位，C 普通。各 30、60、90 分鐘。A 10%、B 與 C 各 30% | 依 A 顯示 +15 | 建單和設為已確認時 0。完單後 A 30+15、B 60、C 0，點數 1、2、0 |
| 移除 C | 新預覽 +6 | 將合成費率改為 99% 後，更正已完單預約仍按舊 10% 扣回 9，A 同行淨得 6。重送後不變 |
| 商家規則必選、會員 A 例外可用普通技師，B 仍選專屬 | A 無同行加贈，畫面可到確認送出 | 另建新單並完單。A 無基礎與同行加贈，B 獨立 +60 與 +2 點。先前歷史不變，非預約券仍一筆 |

另驗無效商家工作台拒絕、停權與不同會員的預覽不可沿用。瀏覽器切帳號使用合成事件，換店為新店網址重新開啟。兩個主題都沒有沿用舊邀請人姓名。畫面時段含店內 10 分鐘，邀請獎勵僅計服務項目。Chromium 141、320×740，亮暗各 3 項，共 6/6。未送出預約。瀏覽器截圖取自原頁面及本機模擬回應。另以原 Edge 預覽與串流函式接上隔離商店 RPC，比對兩主題四種回應共 8/8 一致。早期批次不帶預覽。測試分段進行，未量測真機網路或直接呼叫已部署端點。資料庫以合成資料設定 confirmed，建單、完單與更正呼叫原資料庫函式。

## 畫面及記錄

- [亮色兩人各 4](browser/light-same4.png) · [暗色兩人各 4](browser/dark-same4.png)
- [加贈 15](browser/dark-plus15.png) · [更動後 6](browser/light-plus6.png) · [普通技師](browser/dark-ordinary.png)
- 瀏覽器 14 張截圖、逐案摘要與 validation.log 在 browser。edge500r1.log 對應 pg-edge-500.cjs。settle/run3.log 對應 settle/companion-957.cjs。friend1.log 為前置專項對照。comparison.txt 與 compare.py 核對瀏覽器、Edge 與 SQL 的輸出，可直接在解壓目錄執行 python3 compare.py。
- 如需獨立重現，限原 SHA 的隔離 checkout，保留專案原 CI 合成資料庫保護。每個資料庫腳本用各自全新、無外送能力的拋棄式 PostgreSQL 17 容器，由儲存庫根目錄用 Node 24 執行，SYNTHETIC_CANDIDATE 設此完整 SHA。tmp-friend-equal-448.cjs 須置於 MemberWebsocket-dev/tests/integration/postgres。friend448-local-evidence.spec.cjs 放在 MemberWebsocket-dev/tests/browser，用 Playwright 跑單檔並將 OUT 指向空的本機輸出目錄。勿套用於實際環境。
- 補充測試無產品檔案差異，無需發布或回退。未代勾驗收。獨立測試、授權範圍與真機驗收仍由 Dot 獨立確認。
