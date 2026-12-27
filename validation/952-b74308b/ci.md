# GitHub Actions 同版執行

產品版本 `b74308b154eb8789979682e227c6ad6f6f529b4f`。由候選分支 push 觸發，無 PR 或部署。

[Test Netlify build](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713710) 成功。[Test MemberWebsocket Dev](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669) 有 22/22 個作業成功。DOM 1308，Chromium 1502。回歸及治理分別列於同一作業。各數字按作業終端摘要，與本機檢查有重疊。未列通過數的項目可查看各作業步驟。

| 作業 | 結論 | 通過數 |
|---|---|---|
| [Browser JavaScript syntax](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876519) | success | — |
| [Dependency vulnerability audit](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876713) | success | — |
| [PostgreSQL 17 transactions and recovery](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876722) | success | 370 |
| [DOM integration tests (frontdesk-api)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876789) | success | 17 |
| [Supabase Edge Function typecheck](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876800) | success | 119 |
| [DOM integration tests (frontdesk-access)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876805) | success | 16 |
| [DOM integration tests (frontdesk-login)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876813) | success | 28 |
| [Chromium admin, member, receipt and GPS E2E (admin-human, 0)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876827) | success | 227 |
| [Chromium admin, member, receipt and GPS E2E (remaining, 3)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876842) | success | 217 |
| [DOM integration tests (technician-portal)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876955) | success | 35 |
| [Chromium admin, member, receipt and GPS E2E (remaining, 4)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876959) | success | 343 |
| [Chromium admin, member, receipt and GPS E2E (remaining, 6)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876960) | success | 188 |
| [Chromium admin, member, receipt and GPS E2E (remaining, 2)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876968) | success | 169 |
| [DOM integration tests (core)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876970) | success | 840 + 17 |
| [Static wiring and architecture checks](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183876971) | success | — |
| [Regression tests](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183877013) | success | 3123 + 15 |
| [Chromium admin, member, receipt and GPS E2E (remaining, 5)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183877065) | success | 100 |
| [DOM integration tests (frontdesk-ui)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183877069) | success | 47 |
| [DOM integration tests (extended-human)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183877079) | success | 228 |
| [Chromium admin, member, receipt and GPS E2E (remaining, 1)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183877171) | success | 258 |
| [DOM integration tests (extended)](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161183877185) | success | 11 + 15 + 2 + 5 + 1 + 1 + 12 + 33 |
| [Validate MemberWebsocket Dev](https://github.com/yongshengchen0615/memberwebsocket-dev-netlify/actions/runs/52126713669/job/161188939079) | success | — |

上述結果只涵蓋分支 push 的工作流程。此分支不在票券政策工作流程的 push 清單內。本機另以 Node 24、既有鎖定相依項目及系統 Chromium 跑了同一組[瀏覽器 15 項](logs/ticket.log)、三個語法檢查與[單元回歸](logs/regression-summary.log)。[本機設定](ui/952-ticket.cjs)沿用原超時和重試條件。票券 CI 容器使用 Node 22，未在此分支觸發。未進行 PR 檢查、受保護發版或裝置驗收。
