# 會員手機簡訊驗證：首批六地區（#898）

適用：會員首次申請、既有會員修改電話（單項與統一修改）。保留未修改電話、已驗證電話及原會員資料。電話以 E.164 保存，未啟用簡訊驗證時，不將聯絡電話限制為手機。

## 開通與限制

2026-12-22 總管理員確認 Bird Verify 的 SMS 開通台灣 +886、中國大陸 +86、香港 +852、澳門 +853、新加坡 +65、馬來西亞 +60（Trello #898 14:18 記錄）。開通不表示實際收碼、費率或當地發送要求已驗證。依 [Bird Verify 發送規格](https://bird.com/docs/api/reference/create-verification)，電話驗證會按目的地設定順序使用通道，可能先走其他通道。驗收前仍須核對地區 SMS 路徑與實際收碼，不能只看 SMS 已開啟；不需要為本功能修改其他驗證通道。依 [Bird Verify 發送指南](https://bird.com/docs/guides/verify/sending-verifications)，建立驗證只要求 SMS 通道及 6 位數，無法藉此開啟未啟用的通道；若沒有可用 SMS，供應商會拒絕。程式仍僅在回傳本次最近通道為 SMS 時呈現發送成功；未確認或其他通道不可假稱簡訊已發送，也不自動重送。

- Bird 的程式預設支援上述六區；舊 Twilio 預設維持台灣。既有伺服器明確設定優先，支援逐區關閉。請核對 TEST 實際生效的 PHONE_VERIFY_PROVIDER、PHONE_VERIFY_REQUIRED 和 PHONE_VERIFY_ALLOWED_COUNTRY_CODES。不得把金鑰、原始環境變數內容或真實電話放在紀錄中。
- 若明確設定 +886，畫面與服務仍只支援台灣；要啟用六區，必須核對設定為 +886,+86,+852,+853,+65,+60。爭議或退回時只縮小國碼設定，不停用必要的驗證流程、不清除歷史驗證結果。
- 用戶頁依服務回傳的地區清單標示「未開放簡訊」，保留原值；不因修改地區而自動發送。支援區碼的手機長度/開頭屬格式預檢，不代表該門號存在、能收 SMS 或屬於使用者。實際驗證結果才有權綁定。
- 首次申請及改號都經原會員身分、條款、驗證碼及原子唯一綁定規則；同會員及同號的節流與等待時間保持，切換地區不能避開等待或沿用舊號驗證碼。既有會員保留未變更的原電話。

## 隔離驗證與放行

1. 使用六區合成號碼、錯誤長度、市話、未開通區及異常設定；驗證負向結果不呼叫供應商。模擬傳送成功、過期、錯誤、重試、改號、舊會員可繼續使用。
2. 用本機與同版 CI 驗證各頁，窄螢幕、桌機、會員統一修改、舊電話單項邏輯、舊入會介面阻擋繞過，保留原會員條款與已驗證綁定。
3. 在受保護 TEST 隔離核對有效地區與必須驗證開關。外部實際收碼僅限另行授權的測試手機。從供應商控制台核對六區最新費率與發送要求，未確認前不可承諾實際收碼或正式上線。不可自行使用正式會員、發真簡訊或購買資源。

## 格式參考

- [ITU 國際編號及各國編號計畫](https://www.itu.int/oth/t0202/en)
- [中國大陸 MIIT 公告（ITU）](https://www.itu.int/dms_pub/itu-t/opb/sp/T-SP-OB.1205-2020-OAS-PDF-C.pdf)
- [香港 OFCA 手機號碼段](https://www.ofca.gov.hk/en/news_info/press_releases/index_id_1615.html?print=1)
- [澳門號碼計畫公告（ITU）](https://www.itu.int/dms_pub/itu-t/opb/sp/T-SP-OB.867-2006-OAS-R1-PDF-E.pdf)
- [新加坡 IMDA 國家編號計畫](https://www.imda.gov.sg/-/media/imda/files/regulation-licensing-and-consultations/frameworks-and-policies/numbering/national-numbering-plan-and-allocation-process/imda-national-numbering-plan.pdf)
- [馬來西亞 MCMC 011、既有手機編號與 0159 寬頻號段](https://mcmc.gov.my/skmmgovmy/media/General/pdf/SKMM_11eng.pdf)
- [libphonenumber Malaysia 編號資料](https://github.com/google/libphonenumber/blob/master/resources/PhoneNumberMetadata.xml#L22148-L22208)：0159 寬頻號段也可能收發簡訊，納入格式預檢；不同設備與供應商實際送達仍需另行驗證。未全面放寬其他 015 號段。
