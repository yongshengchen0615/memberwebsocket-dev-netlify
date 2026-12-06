const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const platform=read('platform/app.js');
const admin=read('admin/index.html');
const merchant=read('admin/workspace.html');
const business=read('admin/business-workspace.js');
const line=read('admin/business-line-settings.js');
const frontdesk=read('admin/frontdesk-settings.js');

test('AC-FD-NAV-001: approved merchant has a separate frontdesk URL next to manage-business',()=>{
  assert.match(platform,/manage\.textContent='管理商家'/);
  assert.match(platform,/frontdesk\.textContent='櫃檯設定'/);
  assert.match(platform,/frontdesk\.href='\/admin\/frontdesk-settings\/\?business='\+encodeURIComponent\(application\.slug\)/);
  assert.doesNotMatch(platform,/frontdesk\.href='\/admin\/\?business='.*settings=frontdesk/);
  assert.match(platform,/actions\.append\(manage\)/);
  assert.match(platform,/actions\.append\(frontdesk\)/);
  assert.match(platform,/tenant\?\.features\?\.booking===true && tenant\?\.features\?\.frontdesk===true/);
});

test('AC-FD-NAV-002: frontdesk settings is a standalone document, not a workbench tab',()=>{
  const page=read('admin/frontdesk-settings/index.html');
  assert.match(page,/<html[^>]*data-frontdesk-page/);
  assert.match(page,/<main[^>]*id="frontdeskSettingsPage"/);
  assert.match(page,/id="frontdeskSettingsRoot"[^>]*data-frontdesk-settings-root/);
  assert.match(page,/frontdesk-settings-page\.js/);
  assert.match(page,/<a[^>]*id="frontdeskBackToMerchants"[^>]*data-business-switch="true"/);
  assert.doesNotMatch(page,/id="adminView"|id="merchantWorkspace"|管理工作台|productizedAdmin/);
  for(const html of [admin,merchant]){
    assert.doesNotMatch(html,/id="frontdeskSettingsTab"|id="frontdeskSettingsPanel"|id="merchantFrontdeskSettingsTab"|id="merchantFrontdeskSettingsPanel"/);
    assert.doesNotMatch(html,/data-frontdesk-settings-root/);
  }
  assert.doesNotMatch(business,/selectFrontdeskTab\(/);
  assert.doesNotMatch(line,/FrontdeskSettings\?\.mount\(/);
});

test('AC-FD-NAV-003: separate page validates LINE identity and server-side merchant permissions',()=>{
  const script=read('admin/frontdesk-settings/frontdesk-settings-page.js');
  const shared=read('member-system.js');
  assert.match(script,/await window\.MemberSystem\.loadConfig\(\)/);
  assert.match(shared,/await window\.BusinessContext\.configure\(config\)/);
  assert.match(script,/await window\.MemberSystem\.initializeLine\(liffId\)/);
  assert.match(shared,/withTimeout\(window\.liff\.init\(\{ liffId \}\)/);
  assert.match(script,/liff\.getIDToken\(/);
  assert.match(script,/platform\.frontdesk\.access/);
  assert.match(script,/application\?\.status\s*!==\s*'approved'/);
  assert.match(script,/features\?\.booking\s*!==\s*true/);
  assert.match(script,/features\?\.frontdesk\s*!==\s*true/);
  assert.match(script,/FrontdeskSettings\.mount\(/);
  assert.match(script,/FrontdeskSettings\?\.clear\(/);
  assert.match(script,/idToken/);
  assert.doesNotMatch(script,/localStorage\.setItem\([^\n]*[Tt]oken/);
});

test('AC-FD-NAV-004: old deep links redirect to the independent page without opening a tab',()=>{
  assert.match(platform,/settings'\)===\s*'frontdesk'/);
  assert.match(platform,/location\.replace\(/);
  assert.match(platform,/\/admin\/frontdesk-settings\/\?business=/);
  assert.doesNotMatch(business,/get\('settings'\)==='frontdesk'/);
});

test('AC-FD-NAV-005: settings keep their original action while staff permissions use a new atomic batch action',()=>{
  assert.match(frontdesk,/platform\.frontdesk\.settings\.save/);
  assert.match(frontdesk,/platform\.frontdesk\.staff\.batch/);
  assert.match(read('supabase/functions/_shared/frontdesk-admin.mjs'),/staff\.save/,'legacy backend action stays supported');
  assert.match(frontdesk,/platform\.frontdesk\.get/);
  assert.match(frontdesk,/mounted\.delete\(root\)/);
  assert.match(frontdesk,/if\s*\(!alive\(\)\)\s*return/);
});

test('AC-FD-NAV-006: static build explicitly versions standalone entry and keeps old pages',()=>{
  const build=fs.readFileSync(path.join(root,'..','scripts','build-site.mjs'),'utf8');
  assert.match(build,/'admin\/frontdesk-settings\/index\.html'/);
  assert.match(build,/'admin\/index\.html'/);
  assert.match(build,/'admin\/workspace\.html'/);
});

test('AC-FD-UX-001: frontdesk settings omits redundant setup links and onboarding list',()=>{
  for(const label of [
    '開啟 LINE Official Account Manager',
    '開啟 LINE Developers',
    '開啟 LINE Developers 取得登入參數',
    '開啟櫃檯 LINE 入口',
    '開啟櫃檯專屬申請頁',
    '加入櫃檯官方帳號'
  ]) assert.equal(frontdesk.includes(label),false,label);
  assert.doesNotMatch(frontdesk,/frontdesk-setup-guide|frontdesk-quick-links/);
  assert.match(frontdesk,/複製 Endpoint URL/);
  assert.match(frontdesk,/驗證並儲存櫃檯設定/);
  assert.match(frontdesk,/platform\.frontdesk\.staff\.batch/);
});

test('AC-FD-UX-002: empty applicant state explains the remaining request path',()=>{
  assert.doesNotMatch(frontdesk,/請分享上方/);
  assert.match(frontdesk,/目前沒有申請。櫃檯人員請透過商家專屬 frontdesk 頁面提出申請。/);
});

test('AC-FD-NAV-007: an existing external LINE session must not be forcibly logged out on navigation', () => {
  const script=read('admin/frontdesk-settings/frontdesk-settings-page.js');
  assert.doesNotMatch(script,/if\s*\(!window\.liff\.isInClient\(\)\s*&&\s*!returned\)\s*\{\s*beginLogin\(/);
  assert.match(script,/if\s*\(reauthenticate\)\s*\{\s*beginLogin\(\{\s*force:\s*true\s*\}\)/);
  assert.match(script,/if\s*\(force\s*&&\s*window\.liff\.isLoggedIn\(\)\)\s*window\.liff\.logout\(\)/);
});

test('AC-FD-UX-003: standalone page uses readable, concise merchant-specific headings', () => {
  const html=read('admin/frontdesk-settings/index.html');
  const script=read('admin/frontdesk-settings/frontdesk-settings-page.js');
  assert.doesNotMatch(html,/BUSINESS \/ FRONTDESK/);
  assert.match(html,/分頁管理 LINE 設定、櫃檯人員申請與權限及拒絕預約原因/);
  assert.doesNotMatch(script,/data\.tenant\.name\s*\+\s*'｜櫃檯設定'/);
  assert.match(frontdesk,/櫃檯人員申請與權限/);
});

test('AC-FD-HIST-006: server action is tenant-authorized, read-only and migration is least-privilege',()=>{
 const handler=read('supabase/functions/_shared/platform-handler.mjs');
 const admin=read('supabase/functions/_shared/frontdesk-admin.mjs');
 const sql=read('supabase/migrations/20261121180000_frontdesk_review_history.sql');
 const html=read('admin/frontdesk-settings/index.html');
 const css=read('admin/frontdesk-settings/frontdesk-settings-page.css');
 assert.match(frontdesk,/frontdesk-settings-tabs/);
 for(const label of ['LINE 設定','確認預約','拒絕預約'])
  assert.ok(frontdesk.includes(label));
 assert.ok(frontdesk.includes('platform.frontdesk.history.list'));
 assert.ok(handler.includes('platform.frontdesk.history.list'));
 assert.match(admin,/platform_frontdesk_history/);
 assert.match(sql,/require_merchant_access/);
 assert.ok(sql.includes('t.runtime_schema'));
 assert.match(sql,/actor_role='frontdesk'/);
 assert.match(sql,/limit 50/);
 assert.match(sql,/from public, anon, authenticated/);
 assert.match(sql,/to service_role/);
 assert.match(sql,/frontdesk_paired_phone_source/);
 assert.match(css,/frontdesk-history-card/);
 assert.match(css,/frontdesk-settings-body/);
 assert.match(css,/scrollbar-gutter: stable/);
 assert.match(css,/\.frontdesk-settings-body > button/);
 assert.doesNotMatch(css,/\.frontdesk-settings > button/);
 assert.match(frontdesk,/body\.append\(status, syncState, reload, tabs, content, staffPanel, rejectionPanel, historyPanel\)/);
 assert.match(html,/frontdesk-staff-batch-tab-20261126-1/);
});

test('AC-FD-LINE-001: LINE settings follow one ordered track; only provider cards share desktop columns',()=>{
 const css=read('admin/frontdesk-settings/frontdesk-settings-page.css');
 const page=read('admin/frontdesk-settings/index.html');
 assert.match(css,/\.frontdesk-settings-content\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/);
 assert.match(css,/@media \(min-width: 1080px\)\s*\{\s*html\[data-frontdesk-page\] \.frontdesk-config-form\s*\{\s*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
 assert.doesNotMatch(css,/grid-template-columns:\s*minmax\(0, 1\.15fr\) minmax\(0, \.85fr\)/);
 assert.match(css,/\.frontdesk-settings \.frontdesk-preferences-form\s*\{\s*margin:\s*0/);
 assert.match(page,/frontdesk-staff-batch-tab-20261126-1/);
});


test('AC-FD-SYNC-001: background reconciliation does not lock or redraw unchanged settings',()=>{
  const settings=read('admin/frontdesk-settings.js');
  const page=read('admin/frontdesk-settings/frontdesk-settings-page.js');
  assert.match(settings,/async function load\(\{ force = false, background = false \} = \{\}\)/);
  assert.match(settings,/if \(!background\) \{\s*busy = true;\s*lock\(\)/);
  assert.match(settings,/if \(background && \(dirty \|\| focusedEditor\)\)/);
  assert.match(settings,/const changed = force \|\| next !== snapshot/);
  assert.match(settings,/load\(\{ background: true \}\)/);
  assert.match(page,/if \(status\.textContent\.startsWith\('目前無法重新確認權限'\)\)/);
  assert.match(page,/reconcileTimer = window\.setInterval/,'continue checking revocation');
});

test('AC-FD-SYNC-002: history and person filters preserve user context during background updates',()=>{
  const settings=read('admin/frontdesk-settings.js');
  assert.match(settings,/historySnapshots\.get\(statusKey\)/);
  assert.match(settings,/historyPanel\.contains\(document\.activeElement\)/);
  assert.match(settings,/const staffSearch = staffPanel\.querySelector/);
  assert.match(settings,/searchInput\.value = staffSearch/);
  assert.match(settings,/filterSelect\.value = staffFilter/);
  assert.match(settings,/showCategory\(selectedReasonCategory\)/);
  assert.match(settings,/if \(force\) manualRefreshQueued = true/);
  assert.match(settings,/void load\(\{ force: true \}\)/);
});

test('AC-FD-SYNC-003: stale background GETs are fenced across a committed write',()=>{
  const settings=read('admin/frontdesk-settings.js');
  assert.match(settings,/let mutationEpoch = 0/);
  assert.match(settings,/mutationEpoch\+\+/);
  assert.match(settings,/const readMutationEpoch = mutationEpoch/);
  assert.match(settings,/readMutationEpoch !== mutationEpoch/);
  assert.match(settings,/pending = null;\s*dirty = false;\s*mutationEpoch\+\+/);
});

test('AC-FD-SYNC-004: history cache is invalidated on foreground retry and heartbeat never supersedes it',()=>{
  const settings=read('admin/frontdesk-settings.js');
  assert.match(settings,/background && historyForegroundLoads/);
  assert.match(settings,/historySnapshots\.delete\(statusKey\)/);
  assert.match(settings,/delete historyPanel\.dataset\.renderedHistory/);
  assert.match(settings,/historyPanel\.dataset\.renderedHistory === nextHistory/);
  assert.match(settings,/finally \{\s*if \(!background\) historyForegroundLoads--/);
});
