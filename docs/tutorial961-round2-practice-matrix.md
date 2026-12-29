# #961 第二輪：各頁獨立操作教學（雲端故障後重新建構）

原基準 1733067325df855e72339202729f29ce274b0582；已驗舊獨立候選 db92d7dcb01dbe42d05cf72a5d723b69ca5a1563，Node 2834/2834、15 DOM/SQL 139/139、治理17/17；雲端磁碟 20:59 重掛載、原本未發布之本機 Git 物件消失。此版從已獲授權 TEST actual 02c850d81f906adbf56e13a9bddadd7738e5f6bd 重建，非同 SHA，必須重新測試及審查。預估（不含使用者驗收）：盤點30–60分鐘、隔離/介面1–2小時、操作3–5小時、回歸1.5–3小時；已失磁碟之逐小項歷史時間不猜測。

| 本頁/會員狀態 | 實際功能/原控制 | 完整練習順序及條件 | 不執行真實寫入/外部操作 |
|---|---|---|---|
| member 尚未加入 | profileForm、生日 picker 年月日、國碼、手機、SMS、加入條款 | 姓氏稱謂、生日依實際 required、年月日完成/取消、國碼手機、啟用時先發本機碼再填、閱讀及同意示例條款、核對模擬加入/結果 | user.member.phone.send、user.member.profile.save、LINE 通知 |
| member 待續簽 | renewTermsForm、renewTermsAccepted | 展開閱讀、勾選、確認模擬結果 | user.member.terms.accept |
| member 已加入 | memberPass、membershipProgress、editAllProfileButton/allProfileEditForm、原因/驗證、friendAddForm、memberFriendsModal、received history | 會員卡、允許時升等優惠/修改資料/電話驗證依設定、必填原因、確認；好友查找/確認邀請/接受/移除/封鎖/解除；會員編號/已有受預約紀錄 | profile.save、phone.send、member.friend 對應操作、referral、剪貼簿 |
| points | cardTabs、activeCardView、點數轉贈 modal、pointTransferMemberCode、好友名單、確認收件、amount、pointcard-ticket-overview、ticketHistoryDisclosure | 卡片切換及說明，複製示例編號；有資格時會員編號直接輸入或好友一擇一，確認收件、正整數1–6、不超餘額，模擬轉贈結果；另張示例卡選票券/合法已確認預約、確認使用/結果、歷史 | points.transfer.receiver/create、member.friend.list、票券與預約綁定、剪貼簿 |
| event | eventList、ticketModal、票券定位/好友轉贈、usedTicketHistoryDisclosure | 詳情、票券自動發放（無不存在的手動領取）、符合已確認預約、依資格綁定/GPS/抽獎/轉贈、確認使用/結果/歷史 | event.ticket.redeem/transfer、bindEventTicket、GPS |
| calendar | previous/nextMonthButton、todayButton、calendarGrid、日期詳情 | 點月份、點可操作日期、公休不可選、活動詳情/回本月；不跳至其他頁 | 只讀原服務，不在練習呼叫 |
| booking 一般預約 | bookingNotice、bookingDateList/startDayBooking、groupBookingFields、participantCardList、servicePicker、slotGrid、提醒/備註、bookingConfirmModal、bookingBenefitModal | 規則→日期→線上預約→本人性別/技師/項目分類、加入移除、限制女性項目及活動技師、多人成員各必填、時段/適用提醒/備註、核對服務人員總時間金額、優惠選項、模擬待確認結果；限制達上限只教原因/既有預約 | user.booking.create/update、bootstrap/slots、優惠綁定、LINE 通知 |
| booking 我的預約/收據 | bookingDayModal/bookingList、狀態、修改/取消、已確認收入審核、bookingAccessibleToggle/Panel、bookingReceiptModal | 合法已確認示例、允許修改時按原項目及時段、確認與優惠；取消確認；快照可用才模擬相機/GPS/送審/刷新、重拍、撤回、展示票券 | user.booking.cancel/update、receipt.prepare/finalize/cancel、Storage/相機/GPS/LINE |
| 各頁權限生命週期 | verified merchant/member、business:features-changed、member:access-ended、原頁 modal | 原真實 app inert，攔截實際頁嘗試提交/鍵盤/輸入；練習全部局部合成狀態，文字用 textContent，無 URL/form action/寫入；退出或切商家、撤權、閒置失效即清除（過期頁禁止重播/過時 ready）。正常 FLP Session 原有真實活動紀錄維持不變，不送任何練習欄位、不新增 idle 或交易請求 | 既有登入 session 保護不變；練習0功能請求/資料寫入 |

UI 靈感先前已查：https://codepen.io/jon49/pen/QYJYNW 與 https://codepen.io/piyush-608/pen/rNEMOyj；採用明確必需欄位、進度和焦點原理，不複製設計。既有 paired QA 保留無真人讀寫的靜態 spotlight，手動一律本頁獨立練習，舊跨頁狀態清除。原本練習模式仍使真實頁可互動、所有主題先選/跨頁、必要操作可略過；使用者明示要求改為隔離完整操作。先前實測歷史直連自然 rAF 間歇性（原基準交替2/3，舊候選3/3；固定600ms內 frame偶發不執行）；確定性 rAF 前換卡與停 frame RED，已驗過同步合法目標、既有frame只揭露同日期替換卡、關閉/換日失效、同一DOM node不重複滾動、不新增timer、不改原5秒測試。此重建版仍須重新取得該證據。

三遍核對：實際 HTML handler/必要欄位與端點；跨role/scope/無寫入及失效清理；同新SHA完整Node、實際DOM/SQL、治理與remote Chromium/CI；沒有實機結果不聲稱已可驗收。原管理工作旅程不變，資產版本及 reviewed source 僅按實際位元組更新。

新整合版首輪原startup success冷啟動偶發5s逾時，其餘13項皆通過；同一原門檻交替比較前置aa3f862/新19296ef3各3次均通過（前置3.98/4.67/3.36秒、新4.15/3.56/3.47秒）。另確定性關閉document後paired observer仍排程的RED（jsdom錯誤）補上生命週期防護與實際DOM回歸，沒有新增timer或變更原期限。

12/25 恢復修正：核對最新已合併TEST f8f13a1。爽約制度僅在實際頁面顯示時練習，已過日期紀錄可獨立查看並模擬點日期，不冒充會員/管理員操作；進入限制時依真實頁面原因說明爽約或待確認上限，權限/政策改變即清除重開。修改預約與取消為不同能力：使用原 BookingOnsiteEditPolicy 對獨立合成未來預約判斷，不引用真實預約；正式取消仍依既有 direct 狀態。原提醒選單依模擬的有效未來時段練習，非真草稿決定。純源RED兩項→GREEN，實際DOM兩項與原startup success獨立能力通過，無交易或外部操作；待同版全量與審查。

12/25 P2複審：①僅從已可用快照的手動教學發一次既有 receiptScope= snapshot-policy 唯讀，不進真快照、不觸發相機/GPS/上傳，boolean且保留原正式權限；false不教GPS、未知顯示原因不模擬送審、退出/失效使舊回應作廢。②每次實際成功套用票券快照發布能力，既有讀取版本拒絕舊回應；改變能力時清練習，重開採新資料，無新增網路。③教學summary納入共用焦點陷阱既有tabindex選擇器，實際DOM捕獲可Tab前往下一步、原其他彈窗不動。三項RED 0/3→GREEN及真政策/活動刷新測試，完整同版待驗。
