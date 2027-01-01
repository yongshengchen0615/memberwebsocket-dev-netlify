# 技師清單排序與追加順序

[Trello #499](https://trello.com/c/RRHG8b12) 以 Integrated-Marketing-Platform 的 `930426776b0eb85d2e0aabccf5a6fd031f3d9e40` 為基準。只使用本機隔離合成資料，發布目標為 TEST。以下是交叉檢查和重跑步驟，實際版本、量測、CI、部署與人工驗收另留在交付紀錄。

## 第一遍　清單、表單與權限

| 入口 | 改前行為與影響 | 新版核對項目 |
| --- | --- | --- |
| 商家名單、總管進商家 | 逐筆輸入數字，沒有整批操作 | 同一技師清單提供拖曳、點擊上移／下移、↑ ↓、Home 與 End。按 Escape 或取消指標時停止拖曳。把手以外仍能捲頁、編輯與停用 |
| 手動新增及修改、核准 LINE 建立、總管舊設定表單 | 名稱、性別、排序與服務一起送出 | 新增省略序號，在資料庫交易內追加。編輯保留讀取的原序號。班表、休假、服務、帳號與停用保護不變。已停用模組的預存資料仍循原預存流程 |
| 一般管理員、逐項授權管理員 | 同店名單管理和個人資料權限分開 | 整批操作沿用 `booking.roster`，僅取得資料、服務、審核等局部權限不能儲存整批順序。總管須持有效同店管理端工作階段 |
| 公開與停用分頁 | 兩頁依顯示序號分別篩選 | 以全名單為基準，只移動目前分頁佔用的位置。例如 10、停用、37、50 在公開頁移動後為 50、停用、10、37。恢復或拖回原序不顯示兩個操作鍵 |

參考 [可拖曳清單](https://codepen.io/James-Taylor-the-reactor/pen/raLeyqj) 和 [鍵盤提示及排序互動](https://codepen.io/crysis91/pen/yLmGWge) 的操作概念。沿用既有表單、主題與原生指標事件，無外部套件或外部資產。

## 第二遍　整批操作與不變條件

1. 一般管理端經 `booking-group-api`、總管經原生工作台 `platform-api` 送出 `admin.booking.resources.technician.reorder`。前端只送請求 ID 和完整的技師 ID、精確更新時間配對，依陣列位置定序。兩條路徑各自查核身分與有效商家後使用同一資料庫實作。
2. `20270101160002_technician_display_order.sql` 對該店未移除名單加寫入鎖，驗證全體版本、重複、跨店、新增、刪除。只改動有變化的 `sort_order` 和 `updated_at`。任何失敗都回滾。與名單一致時，同請求、同人、同店、同內容可重取回應。名單有新版時拒絕沿用舊回應。
3. 失去連線或回應異常，保留暫存和請求 ID。版本衝突時重讀名單。失去授權、切換商家或名單成員變化時，不帶入舊排序。切分頁不重設暫存。儲存時防止重入，沿用現有請求截止、完成回呼與權限更新事件。
4. 開通中的商家若有舊版最高值 9999，新增時同交易依原始排序鍵壓縮空號，保留同鍵與既有相對順序。只有此情況需要重讀。歷史未設定性別的技師可只更新排序，寫入其他基本資料依然須填有效性別。
5. 會員預約、營業日期名單、櫃檯、收據、會員指定技師、技師排班與總管管理端共用原本的 `booking_technicians.sort_order`。核對活動專屬優先、工作量、篩選、預約資格和班表。當頁活動專屬選項更新順序時保留尚未儲存的勾選。
6. 預約或技師功能未開通時，總管從技師清單或「預存技師班表」修改資料，保留讀取的順序。原名單或草稿已達 9999，後續新增仍回傳 9999，另由資料庫決定草稿的追加位置。只有超過上限的新草稿帶有 `append_rank`，兩個入口依唯讀回傳值 `pendingOrdinal` 排序。預存及重送期間，既有技師資料與版本保持不變。開通交易先處理原有編輯及一般草稿，再依追加位置處理其餘草稿。若任何原有版本已過期，整次開通失敗並保留草稿。

## 第三遍　驗證與回復

| 對應驗收 | 原案例及新增證據 |
| --- | --- |
| AC-001 追加與編輯 | `TECH-ROSTER-001`、`AC-TA-003`、`BOOKING_TECHNICIAN`、`root catalog, snapshot policy and technician scheduling`、`technician_order.test.js`、`TECH-007` |
| AC-001 未開通時預存 | `PG17 AC499-01/05` 分別以 9998、9999 為原上限，連續新增三名、改名、重送、退回過期版本，再開通核對順序。`closed native technician roster` 覆蓋只有預存序號達限的撤回情境。`AC-ROOT-SNAPSHOT-001` 的 `closed-technicians` 與 `prepare-technicians` 核對兩個編輯入口 |
| AC-002 操作與版面 | `AC499-02/03`、`AC499-02 touch reorder`、`AC499-04` 測試滑鼠、實際瀏覽器觸控事件、取消、單點、鍵盤與 320 px |
| AC-003 恢復、儲存與重載 | `AC499-03`、`AC-ROOT-SNAPSHOT-001` 的 `technician-order`、`PG17 AC499-01/05` |
| AC-004 失敗與隔離 | `AC499-03/04` 對應重送和撤權，`PG17 AC499-01/05` 在兩個商家驗證完整性、版本、實際中斷回滾、重播、跨店、權限、主要技師與讀取順序 |

在儲存庫根目錄執行。PostgreSQL 指令限 CI 測試服務或已設定的隔離測試環境。

```sh
node scripts/runtime-quality.mjs --base 93042677
node --test scripts/ci-test-inventory.test.mjs scripts/supabase-release.test.mjs
node --test MemberWebsocket-dev/tests/*.test.js
node --test --test-name-pattern='PG17 AC499' MemberWebsocket-dev/tests/integration/postgres/provisioning-contract.cjs
cd MemberWebsocket-dev/tests/browser
npm test -- --workers=1 -g 'AC499|technician-order|TECH-ROSTER-001|AC-TA-003|BOOKING_TECHNICIAN|root catalog, snapshot policy and technician scheduling|closed-technicians|prepare-technicians|closed native technician roster|native booking settings retain'
```

發布依原受保護 TEST 流程先資料庫、再 Edge、最後管理端靜態入口，使用 `technician-order=20270101-1`（總管腳本、管理端預約載入器與 `booking-resources.js` 為 `20270101-2`）。需回復時先撤回前端排序入口，再還原兩個 Edge 入口，保留已儲存順序、預存追加位置、請求與稽核紀錄。舊版明確序號仍可用。資料庫若需修正，另以向前遷移處理，不回放舊名單或修改已套用的遷移檔案。
