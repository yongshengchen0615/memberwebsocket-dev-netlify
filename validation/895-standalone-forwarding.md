# #895 第四輪獨立轉傳候選

實際 TEST 基準為 `d48a5b7ab1ecf8bd1fd2916f66069b41695cf3c6`。沿用 #895 早期獨立版的設定、轉傳及顯示契約，只增加 `20261226203500_mobilerun_ordered_forwarding.sql` 一筆 TEST 遷移。維持原本停用的回覆辨識，不匯入共同候選八項遷移、人工取圖、額外通知或新排程。既有商家預設關閉，不回填或重送舊事件。

## 三條驗證路徑

1. 總管先通過原身分檢查，再讀取同店設定與點數。原設定讀取與新版各兩次 RPC，開關寫入一次，版本不符或結果不確定時需重讀。儲存不動名單、點數及原轉傳開關。單房保留偏好但不啟用強制行為。Chromium 涵蓋 320、390、768、1280 px、切店、未存草稿與失敗重讀。
2. 新事件鎖定當下有效的強制設定。取消立即生效，已送房依原規則追加一次取消。未送房要有原授權與額度，保留最後一點時限該房兩則共扣一次。原版以剛停留的聊天室優先，PG17 實測會先傳後設定房，重啟後亦可能跳過前房的取消。現只在已選的同店、同筆強制事件及同路線內調整先後，領取前再查授權。普通事件維持原有順序。使用完整事件 UUID 區分預約，十碼只用於顯示，識別碼與日期間隔一個空行。
3. 任務結束和訊息送達分開判定。未確認保留額度與人工查核狀態，不重送。機器、任務、租約及週期都吻合才能隔離已終止的工作，原租約不可直接停機。下一輪核實裝置閒置、所有商家沒有有效工作且有關機權，才允許停止。單房未送便取消可跳過空等。沒有新增定時器、外部請求或真機驗收。

## 重現

使用專案 CI 一次性 PostgreSQL 17 與攔截式合成資料。原版開關和任務保護測試 9 項失敗，跨房顯示 2 項失敗。補逐房配對後，先前停在第二房及重啟測試仍有 4 項失敗。按順序檢查 AC-895-R4-11 的逐次 claim、AC-895-R4-12 至 16 的餘額與停機，另核原 AC-RELAY-MULTI-009。

```sh
node --test MemberWebsocket-dev/tests/*.test.js
node --test MemberWebsocket-dev/tests/integration/postgres/mobilerun-quota-contention.cjs
node --test MemberWebsocket-dev/tests/integration/mobilerun_booking_relay_sql.cjs
node --test scripts/{supabase-release,ci-test-inventory}.test.mjs
(cd MemberWebsocket-dev/tests/browser && npx --no-install playwright test mobilerun-legacy-contact.spec.cjs)
```

## 交付邊界

由 Dot 確認最新實發基準、完整 CI 與帳本。基準 TEST 494 筆，候選 495 筆，正式清單維持 396 筆。若 TEST 已推進，須重做整合驗證。發版順序為資料庫、Edge、設定頁。真機 LINE 實收、手機開關及實際計費仍待另行授權與驗證。

未採用時維持原版。若已套用，先關閉之後新約的強制偏好，保留配對、未明結果、扣點與租約紀錄。由 Dot 核對各房成功和預留額度，在受保護流程前向修復。不得帶未結配對回舊派送器、刪欄、重置帳本或重播訊息。
