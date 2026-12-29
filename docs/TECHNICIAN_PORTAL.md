# 技師 LINE 入口與商家配對

## 測試站設定

1. 在 LINE Developers 建立技師專用的 LINE Login Channel／LIFF。技師的 LINE Login 與技師官方帳號的 Messaging API Channel 應使用同一 Provider，讓伺服器可核對同一位 LINE 使用者。LIFF 勾選 `openid`，Endpoint URL 使用管理端複製的商家專屬技師網址，不共用櫃檯或其他商家的 LIFF。
2. 商家管理端 → LINE 設定 → 技師：設定 LIFF ID、Login Channel、Messaging API Channel 及 Channel access token。首次儲存會比對 LINE 回傳的官方帳號；既有 token 不會回顯。可把頁面提供的 LIFF 入口放在技師官方帳號的圖文選單，或交給技師開啟。系統不會代替管理員修改 LINE Developers 或官方帳號的圖文選單。
3. 技師加入該官方帳號好友，在技師 LINE 入口自行送出申請。管理端 → 技師 → 申請審核：核准人員。核准本身不會新增會員端可選的技師。
4. 仍在管理端 → 技師：新增技師資料，選擇尚未分配的已核准人員，勾選可服務項目，並決定是否啟用。修改技師時可變更配對；如有未完成且仍有效的未來預約須先處理，避免轉交給不同的人。過去的通知不會重送給新帳號。
5. 已配對的技師重新整理 LINE 入口後，可設定自己的每日上班時間和整天休假。跨夜班表可跨到隔日。這些限制與商家營業時間/公休同時適用；既有待審核及已確認預約不會被自動取消。
6. 配對技師有新的已確認預約，才會由技師官方帳號送出該技師自己的時段與狀態。技師通知不包含顧客姓名、電話、備註或其他預約人的資料；顧客的預約確認與原有通知方式不變。

管理端預約日曆和會員預約日期卡片會標示休假的技師，只顯示名冊名稱。技師個人休假不是商家公休。多人預約會檢查每位已選技師在同一開始時間是否能完成各自的服務，送出時由資料庫再次驗證。

上線前用測試商家及兩位自願測試人員分別驗證本人排班、跨商家不可讀寫、換綁及技師官方帳號收件。不要用實際顧客資料測試。LINE 說明：[LIFF scopes](https://developers.line.biz/en/reference/liff/)；[跨 Channel 的使用者 ID](https://developers.line.biz/en/docs/messaging-api/getting-user-ids/)。
