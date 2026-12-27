# #961 third round — original controls, explicitly isolated practice

## 2026-12-27 #455 合併後的共同候選

依 07:00 分工，基準為 #455 合併提交 `47e06dcc7dd9bcd0959df699f47f819024a7b73c`。本版只接續一次 `2981e4028fbd1fdc0353a6c40592267595282ad2` 的 #961 與 #505 共同差異，保留 #895 轉傳與 #455 會員活動讀取。兩版唯一重疊處為 admin-human-coverage.json，逐項比對原 62 份來源，更新八份指紋並保留雙方審閱欄位。舊版通過紀錄不計入本版。

獨立驗測需再核實 #455 已受保護發布。後續 #456 配色及 #448 獎勵仍需在實際合流版驗證，保留入口快取、預約逐項獎勵、歷史額度與教學。未驗真機、LINE 內建、讀屏或跨裝置實際同步。回退時只撤本提交，不改 #455、#895 或任何資料。

## 前一候選的實發基準與範圍

本版基於 TEST `8304d245ec3986d7e4526315e3b004c42bbc04ec`。接入 #961 原生介面 `bc380c2d..24b271e6` 與 #505 補件 `d48a5b7a..d115cc14`。五頁保留原入口與教學快取，另更新改約票券檢查的版本。保留 #895 已發布的轉傳設定。#455 候選獨立，只共用管理清冊，待該版實發後依最新清冊重驗。#505 的前輪報告只作歷史證據，勿重複套用同一改動。

### 核對與回歸

1. 先核對五頁原控制項、啟用條件、隔離練習和正式操作的分界。#505 多人、單人與個別例外測試由原入口操作欄位並檢查合成時段查詢，同行不得重選，退出後無模擬備註流入正式流程。
2. 重現 #447 的額度變更。等待原訂單重讀期間，已選活動票券從 1 變 0 仍顯示模擬完成。另一次有效完成後，額度刷新會再啟用略過優惠。原生練習核對中鎖住兩個送出按鈕，返回時重驗日期資格和已選票券種類與識別碼。若變更則提示重選，仍能選擇不用券。完成後同步不再解鎖。沿用原有查詢、會員與店別範圍，未增加外部呼叫、儲存、計時器、資料遷移或依賴。
3. 06:04–06:12 本機 Node 24 完整回歸 3049/3049，回歸測試另精確檢查真實送出、確認中和已完成三種鎖定。工具 14/14，計時器新增及缺漏均為 0，管理清冊核對 62 個來源。DOM 三組 92/92。Chromium 原生改約、取消及專屬規則 7/7，其他原生練習與跨頁 56/56。另以深色偏好、觸控、減少動畫設定複查 12 例，裝置尺寸依各例設定。30 個變更資產逐檔 gzip 等級 9 加總 445003 → 474304 B，涵蓋五頁及管理端，未量真實單頁網路。採合成資料及模擬服務，未傳簡訊、建立真單或扣券。

經驗是原單驗證通過時，先前的票券選擇仍有可能失效，應把等待期間發生的同步納入測試。遠端同版 CI 另記原卡。真機、LINE 內建、跨裝置壓力、整合審查及 TEST 發布待 Dot 確認。回退本批前端、快取與清冊時須保留獨立已發布的改動。

## Controller and side-effect inventory

| Real page / operation | Native controls/implementation | Explicit boundary before enabling practice |
| --- | --- | --- |
| Calendar month/date | `#previousMonthButton`, `#nextMonthButton`, `#todayButton`, `#calendarGrid [data-calendar-date]`, `#calendarDetailModal`, `#closeCalendarDetailButton`, calendar/app.js | Original month and real modal; restore month on exit, no external link or new write. No activity date means state reason (not fake result). Existing `user.calendar.bootstrap` refresh remains authorised. First slice in PR1011, actual browser RED and pending revised CI. |
| Member read-only | `#memberPass`, `#membershipProgress`, `.profile-details`, `[data-member-monthly-tier-widget] > summary`, actual tier tabs, `#memberReceivedBookingHistory > summary` | Display original real read-only regions. Track genuine expansion/tier selection; preserve original disclosure state. `user.member.monthly-tier-benefits` and `member.received-bookings.list` are existing authorised reads only, never proxy/modify bookings. Other current controls prohibited until native mutation adapters ready. Member read-only section is not whole member tutorial completion. |
| Registration / terms | `#profileForm`, `#profileSurname`, salutation, original birthday modal, `#profilePhone`, `#profilePhoneSendCodeButton`, code, terms, `#saveProfileButton`, `#renewTermsForm` | Isolated draft values and original validation. Explicitly intercept actual `sendPhoneVerificationCode`, `saveProfile`, `acceptRenewedTerms` before write; local fixture OTP only and return at simulated terminal result instead of falling into actual bootstrap/profile change. No `user.member.phone.send`, `user.member.profile.save`, `user.member.terms.accept`, invitation claim, external SMS or card-open event caused by practice. |
| Member personal edit | `#allProfileEditModal`, `#allProfileEditForm`, actual phone/birthday/reason fields, save; profile-unified-edit.js, profile-extension.js, profile-birthday-edit.js | Preserve original draft, entitlement and reason rules. Exercise validation before local simulated result, no service call/real profile event; block alternate legacy edit entry during practice. |
| Member friends | original `#friendAddForm`, `#confirmFriendRequest`, friend modal/list and action controls, member-friends.js | Local synthetic member codes and result rows, exact original lookup/confirm/change flow; no `member.friend.*` changes, share, clipboard or QR media. Preserve real list and previous modal state. |
| Booking normal/group + modify/cancel | booking/app.js actual date cards, `#groupBookingFields`, service picker, selection summary, original time choices and confirm; group-booking.js, calendar-flow.js, contact-details.js | Actual validation and local sample bookings/availability/benefits. Simulate only after mandatory checks; no `user.booking.create/update/cancel`, group create/update, event-ticket claim. Guard direct submit and stale/duplicate async result; do not change real selection draft, capacity, booking history, contact or notifications. |
| Booking snapshot | actual snapshot toggle, camera/file/GPS, receipt list and form in booking-receipt.js / booking-accessible.js | Local fixture photo/GPS only when policy requires, original controls and validation; never physically start camera, GPS, upload, `receipt.prepare/finalize/cancel`. Fail closed when policy unavailable, no fictitious completion. |
| Points | native tabs, point card, original redemption and transfer modal/form, `point-transfer.js`, `pointcard-ticket-overview.js` | Real availability and pending semantics, local synthetic balance/recipient/confirmation; no transfer/create, extension raw fetch redemption, claim, clipboard writes, real deduction or pending key. |
| Events/tickets | actual offer/ticket open, choose booking, claim/use/transfer/cancel and batch forms, event/app.js, batch-redemption.js, today-usable.js | Native mandatory rules, mock receipt/use result only. No `user.event.ticket.*` mutations, extension fetch, GPS, receipt or notification; refresh actual role gates, don't mix mock ticket data. |

## Acceptance boundaries

Native controls have no duplicate fake equivalent. Read-only existing controller action can operate on current authorised page; no additional data source. Native mutation handler must branch after original required validation and before its first real transaction or external capability, not merely mark a button disabled or monkey-patch global fetch. Also enforce fail-closed practice state at the existing central request gateways (`MemberSystem.request`, `BookingSystem.request`) and dedicated raw fetch/upload/GPS/clipboard paths where those controllers bypass gateways; existing real session/presence/security handling remains intact. On mode exit/dismiss/restart/switch/expiry, generation invalidates delayed practice outcomes, restores previously valid draft and visible state, never re-applies previous tenant data. Record actual tests per path (keyboard and direct submit, cross-tenant/role, weak network, duplicate, actual source controls, normal mode regression). Only completed original native workflows may be claimed as complete; read-only slice never substitutes for a transaction exercise.

## PR #1021 第二次修正（#961 與 #505 共同候選）

在 `85043f7628a7433cea25b30094e2a1dddd33140c` 上重現兩項 P2。每次測試使用合成帳戶、攔截的 API 及模擬 LIFF。沒有真實註冊、改約或發送。

- [註冊練習](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/pull/1021#discussion_r5063499856) 原生表單在捕捉階段寫入完成通知旗標。正常退出、撤權後再次送出表單及模擬完成後撤權三案，晚到的會員同步均誤呼叫一次模擬發送器。捕捉時檢查練習狀態與原註冊按鈕是否停用。練習不設旗標、不清除先前正常註冊的待送旗標。修後晚到事件為零發送，隨後正常註冊一次，再同步不重送。
- [改約練習](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/pull/1021#discussion_r5063499859) 暫停原預約讀取，分別清空時段、自動復選同時間、改選或令時段到期，舊版四案均誤報成功。確認畫面保留原編輯對象、日期、時段物件、載入序號及參與者的當次草稿。讀取後重新核對當前練習、畫面、草稿、時段有效期、原預約、提醒及優惠。過期或重載需重選，重開確認後合法時段可完成。退出後捨棄回應。未改正式送單路徑。
- 本機 Node 會員註冊 8、通知流程 1、改約 6。Chromium 可用 `member-join-routing.spec.cjs -g native_practice`（7）與 `booking-early-date-preview.spec.cjs -g 'R3 original booking history|AC961-505'`（15）重現。包含單位、多位及可選技師。跨裝置以晚到事件模擬，真機、真 LINE、TEST 發布後的驗證仍交 Dot。
- 兩支入口保留原快取參數，加上 `tour-review=20261227-1`。相對上述版本，member-growth.js 與 booking/app.js 原始大小各增加 303、2493 bytes，gzip -9n 各增加 138、513 bytes。未增請求、定時器或持久儲存。清冊 62 項原始碼指紋維持不變。
- 回退只撤這次修正與對應資產版號和測試，保留原共同候選。若重現任一問題，停止該候選發布。
