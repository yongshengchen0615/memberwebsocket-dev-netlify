## #952 供應端證據核查與隔離接線條件

2026-12-26，核對 `ed15ece673125c364eaf3661734dee03115cad23` 和 [原卡](https://trello.com/c/VvUBp4jq) 20:56–58、Dot 23:33。只查公開規格與隔離分支原始碼。**現有資料不能證明手機曾從該回覆跳到這筆原文。缺證一律待確認。** 以下是可用合成資料驗證的契約，未授權加入群組、讀取真實 webhook、啟用擷取或改變派送方式。

|待證明事項|可核實的資料|限制|
|---|---|---|
|轉傳完成|本版 `MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/phone.mjs` 152–185 驗格式且在送出前核權。回傳 MobileRun 任務 ID，結果結構為 outcome、reference、chat。[任務規格](https://docs.mobilerun.ai/api-reference/tasks.yaml) 說明 output 是按指定結構產生的輸出。|任務成功與畫面氣泡觀測不能提供 LINE 訊息鍵或獨立實送字元。新約 `reply_reference` 是系統另產生的 UUID，保留完整交易鍵，歷史顯示碼不可回推。|
|原生房與發出文字|若已有獨立授權的 LINE 官方帳號在該群組或舊多人房，且原轉傳者是房內 LINE 使用者，[LINE 群組文件](https://developers.line.biz/en/docs/messaging-api/group-chats/#tip-for-using-message-events) 說明可收訊息事件，含 source.type 與 groupId 或 roomId。[官方事件規格](https://github.com/line/line-openapi/blob/main/webhook.yml) 的文字事件含 message.id、text。|[每房最多一個官方帳號，加入功能預設關閉](https://developers.line.biz/en/docs/messaging-api/group-chats/#add-bot-group-room)。未確認現場具備此條件。群組 source.userId 可能缺少，不能用顯示名稱、時間鄰近或群名代替。私人對話不可直接套用。|
|原生引用關係|[LINE 引用事件](https://developers.line.biz/en/docs/messaging-api/receiving-messages/#receive-quote-messages-sent-by-user) 的 message.id 是回覆自身，message.quotedMessageId 才指向原文，同房逐字核對兩個字串鍵。|[原文字僅能在原 webhook 取得](https://developers.line.biz/en/docs/messaging-api/receiving-messages/#getting-content-sent-by-users)。回覆事件不能取回被引文字。quoteToken 用於發送引用，不作原訊息鍵。引用關係只證明訊息之間的關聯，不證明手機點按或讀取回執。|
|手機跳轉與兩圖|[MobileRun UI 狀態](https://docs.mobilerun.ai/api-reference/phones/devices/state.yaml) 提供前景、節點、文字與邊界。[點按](https://docs.mobilerun.ai/api-reference/phones/devices/actions.yaml) 成功回 204 無內容。[截圖](https://docs.mobilerun.ai/api-reference/phones/devices/screenshots.yaml) 支援擷取 PNG。|公開規格未承諾 LINE 房間／訊息鍵或跳轉完成事件。節點 resourceId、點按成功、畫面變化、相同圖、搜尋或模型判斷皆不能單獨讓 independentlyVerified 成立。|

### 最小可驗證範圍

1. 目前 `MemberWebsocket-dev/supabase/functions/_shared/line-webhook.mjs` 43–82 依原始 bytes 驗簽，只保留事件收件欄位與特定追蹤事件使用者。沒有保留群組原訊息、實送碼或引用鍵，既有會員綁定也沒有授權讀取群聊。僅在另有同通道、同房及同商家明示授權時才考慮獨立處理。[先驗原始請求簽章](https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/)，重核通道、目的官方帳號、授權版本、房間型別與 ID、事前綁定的發送者。不得因共用通道優先取第一個商家。
2. 原 webhook 只在授權程序記憶體中逐字比對該次已凍結的完整待送內容，含識別碼及換行。還需一筆唯一且當時有效的派送紀錄，對齊租約、裝置、原路由版本、目的地、工作、預約版本、送出時間窗與同一 provider_task_id 的成功回寫。多筆相同正文、手動重貼無法排除、缺條件或工作結果不明，一律不入選。只留必要索引、實送碼、比對結果、來源版號及時間，不保存全文、原始請求、其他聊天或完整連絡資料。不能以原 webhook 單獨證明由哪個裝置送出。
3. 僅接受同通道同原生房內其他人可信引用，回覆及原訊息 ID 全程用字串。全域查重先於商家篩選，同店多房各自核對；共享房間即使撞碼者已停用也不放行。6–10 碼或完整舊碼都要有當時的送達憑據，沒有就維持待確認，不補發。[重送可能重複或亂序](https://developers.line.biz/en/docs/messaging-api/receiving-messages/#webhook-redelivery)，依通道與 webhookEventId 去重並核事件時間，缺原文事件不猜測。[收回](https://developers.line.biz/en/docs/messaging-api/receiving-messages/#webhook-unsend-message) 任一訊息時立即禁止後續使用及清除相關畫面，保留最小去重紀錄避免遲到事件恢復。
4. `validation/952-dual-shot-prototype.mjs` 57–86 要求同一裝置、房、操作與有效租約，兩圖之間有獨立原生事件綁定來源和目標。即使前述兩個 webhook 都成功，也不能用 webhook 時間充作點按時間。現階段只適合做前置證據的合成配對與拒絕測試，保留既有最終驗證。仍需取得受支援的跳轉完成證據、可驗證的畫面與原生鍵關聯及另行真機授權，否則不變更預約、不通知。
5. 未來若獲授權，直接擷取時不傳 save=true。官方截圖規格指出另存的原圖可能保留七天或跟隨錄影期限，與最小化要求不同。關掉任務錄影也不能證明沒有其他截圖留存。原圖只在可信程序記憶體處理，裁切並遮蔽後才寫私存，獨立取得兩筆回執。按當前總管理員與原房權限每次重驗，只取所選一組。到期、撤權、收回或切店清除，重試不延長期限。現有五分鐘只供合成測試，實際期限與清理回執仍待核定。

## 12/26 23:36 起，隔離版與測試

接續 ed15ece673125c364eaf3661734dee03115cad23，核對已發布 TEST 6c93921590221ef1a6ea30a3ab5fd82acebd6d69。部署入口沒有註冊讀取器。以下結果均在本機隔離環境，以合成身分、訊息、裝置證明及遮蔽影像驗證。尚未取得任何真實群組或裝置授權。

- 來源驗證只接受已核驗簽章、租約、當前授權、唯一派送、收回與重送完整紀錄的合成輸入。需另有獨立裝置送件憑據可排除手動重貼。原文與待送正文逐字核對，拒絕多重候選、跨店、錯房與猜測歷史短碼。即使引用鍵一致仍只傳回待確認，不提供預約確認或通知權限。這一步與原雙圖辨識測試的合成跳轉分離。
- 最小權限分為裁切遮蔽寫入、總管理員選看、專用維護。寫入前及交易結束前都檢查採集範圍，撤權整筆回滾。伺服器逐房授權，讀前、回應前重查同一組房間與授權版本。查閱者不能指定租約、房間或授權。清單最多 20 筆，以房間序號區分，不含圖、原始鍵或人名。只取選中一組，缺圖不保留另一半。切店、重授權、離頁或到期清空畫面。
- 保留期限採合成 5 分鐘，自第一張或第一次失敗開始，重送不延長。建議僅保留當次覆核所需時間，若未核定用途、期限、收回與清除回執，不啟用真實儲存。逾期即拒讀。改由獨立維護程序分批各清最多 100 筆待刪資料，舊授權版本清理要有同店同房同版已撤銷證據。讀取器不執行刪除。正式排程、提供者原始截圖銷毀、收回事件與稽核仍待確認。
- PG17 合成 20 房共 40,020 筆，12 條不同連線同時查清單，當次合計 17.9 ms。單次計畫 0.611 ms，清單 2,370 bytes。每次一個查詢，依各房索引限量讀取，再取全店最近 20 筆，未讀影像。50,067 個新約事件及一個取消事件，含同前綴 64 筆，以既有 UUID 索引與 12 組舊查法比對。文字投影讀 1,138 個區塊，10 碼改查 UUID 閉區間讀 4 個，見第二筆即拒絕，取消及他店碰撞不排除。這些是一次合成測量，不能推估實際服務延遲。

執行環境沿用 [上一段說明](952-dual-shot-handoff.md)。本機 Node 24 共 3,010 項含 7 項原生來源測試，額外 PG17 與對話框 14 項、Chromium 10 項、發布及清冊 101 項、平台型別檢查均通過。PG 與實際對話框額外驗證不以 GitHub 一般 CI 代替。

```sh
node --test MemberWebsocket-dev/tests/relay-native-source.test.js MemberWebsocket-dev/tests/mobilerun_private_frames.test.js
node --test validation/952-delivery-pg.cjs validation/952-private-review-pg.cjs
```

回退可不採本次候選或反向套用本次差異，保留 ed15ece6。無線上遷移及真實資料變更。前版實際權限及送達契約未完整，不能啟用。與 #895 的交叉測試仍應使用 Dot 指定的同版整合基準，不得重播歷史資料。
