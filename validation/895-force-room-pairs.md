# #895 第四輪 02–04　逐房配對、額度與停機

基準為已發布 TEST 6c93921590221ef1a6ea30a3ab5fd82acebd6d69，接續同分支 b8a6c55dac1aaf841726d02e1f17ead9ddae21df。兩份新遷移皆限定 TEST。此為隔離候選，尚未套用到 TEST，與 #505 共用平台首頁須待實際發布後另行合流及複驗。請勿單獨發布 01。

## 三遍核對

1. 從會員取消稽核到排隊。沿用成功的直接取消，會員狀態先變更。新約事件才決定是否適用強制，之後調整偏好不改既有事件。取消時須仍有兩個有效目的地，僅原路由、原授權可保留。已送達的新約沿用原取消流程與時間。尚待傳送的房間在原工作記錄取消快照，原訊息成功後同交易產生同房取消。傳送前重驗即時狀態和原授權。重複稽核不產生第二份。
2. 從保留到結算。先保護已在傳送的工作及其他預約的保留，已送的房間照舊用可用餘額。未送的房間以儲存的順序分配。**額度不足時的實作解讀**為剩 2 點、兩房均未開始，首房保留 2 點送兩則，後房依零點略過。3 點為首房扣兩點、次房最後一點含兩則。1 點時只有原先保留的首房有資格。第二則以 paired_original_id 指向原成功紀錄，included 必須有該筆已扣款的原件。已保留的兩點分別在成功時扣除，明確失敗釋放未用點數。第一則未明時不產生取消派送，第二則未明時不重試。轉不限再轉回須核對既有保留，不能把免費的同房第二則當成新工作或把保留轉給其他預約。
3. 從工作結果到共用手機。啟動、已開機閒置、成功回執三個入口在原鎖下重查各店。當輪撤回未送新約可略過空等，仍檢查有效租約及裝置管理權。新進入 review/uncertain 的工作在釐清前會持續阻擋關機，可能延長開機時間。原歷史 review 不回填、不重播。不重開 LINE 回覆辨識，不發通知。遇未明時需由有權人員查核供應端結果，不能直接標成成功或自動放行。

## 合成回歸

首次重現時開關關閉、單房正常，雙房待取消合格數為 0，剩 1 點時保留由 1 降至 0。PG17 以同筆兩連線同時取消、重複回執、另一連線暖啟續送及單房授權到期核對。再現切回有限額時漏送，已覆蓋第一則送達前、後切回兩個時間點。停機原測試重現另一店的未明回執使啟動錯進 stopping。相同測試更新後通過。

以 Node 24 及專案既有 CI 一次性 PG17 服務執行，資料庫測試使用合成身分與攔截式網路替身。勿用線上資料庫。

```sh
node --test MemberWebsocket-dev/tests/integration/postgres/mobilerun-quota-contention.cjs
node --test --test-name-pattern='AC-RELAY-(QUOTA|MULTI-00[479]|SWITCH)|AC-REPLY-INHERIT-UI|AC-REPLY-SHARED' MemberWebsocket-dev/tests/integration/mobilerun_booking_relay_sql.cjs
node --test MemberWebsocket-dev/tests/*.test.js
node --test scripts/{development-api-build,supabase-release,release-recovery,netlify-release-marker,booking-transport,frontdesk-broadcast-proof,ci-test-inventory,ci-browser-environment,branch-environment,pr-change-risk}.test.mjs
```

PG17 25 項含 AC-895-R4-12 至 14，舊轉傳及共用畫面 9 項。PG17 重啟以不同資料庫連線持同一有效租約驗證，未操作實體手機。未驗真實 LINE、實際關機、管理員接收及 TEST 頁面與資料。人工驗收、獨立審查、整合及部署交 Dot。

## 回退

未採用時保留既有 TEST。若已套用先關閉後續新約的強制偏好，保留現有配對及未明保留，核對每房成功、扣點及待處理明細。未清完不得刪欄或直接還原舊派送器。由 Dot 在受保護流程以前向修正恢復前版入列、狀態檢查、額度切換與關機函式，先核對 ledger、測試及權限。保留歷史，不重發或回補。
