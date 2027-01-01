'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../supabase/functions/_shared/monthly-tier-benefits.mjs');
const { loadCatalogue, database: catalogueDatabase } = require('./helpers/monthly-catalogue.cjs');

test('Connection AC-001: monthly catalogue reads tiers once without loading private service totals', async () => {
  const api = await loadCatalogue();
  const db = catalogueDatabase({ serviceTotal: 9999 });
  const result = await api.monthlyTierBenefits(db, { id: 'member-a' });
  assert.equal(result.tiers.length, 4);
  assert.deepEqual(db.calls.sort(), ['calendar_items', 'event_tickets', 'membership_tier_settings']);
});

test('Connection AC-002: monthly catalogue preserves labels, styles, privileges and all published offers', async () => {
  const api = await loadCatalogue();
  // This is a catalogue consistency test, not a clock test. Avoid expiring
  // the fixture on the first day of a new calendar month.
  // loadCatalogue() installs a deterministic 2026-11 clock for this fixture.
  const activeMonth = api.currentTaipeiMonth();
  const rows = {
    membership_tier_settings: [
      { tier_key: 'general', tier_label: ' 銅級自訂 ', style_key: 'rose', required_service_minutes: 0,
        show_monthly_privileges: false, point_tickets_per_use: 8, event_tickets_per_day: 9 },
      { tier_key: 'gold', tier_label: '金級自訂', style_key: 'ocean', required_service_minutes: 60,
        point_tickets_per_use: 3, event_tickets_per_day: 4, max_online_booking_days: 20, activity_bonus_percent: 5, activity_bonus_points: 2, friend_booking_bonus_percent: 17 },
    ],
    event_tickets: [{ id: 'ticket-a', title: '通用券', ticket_type: 'coupon', status: 'active', allowed_tier_keys: ['general'] }],
    calendar_items: [{ id: 'activity-a', title: '金級活動', item_type: 'event', status: 'active', starts_on: `${activeMonth}-15`, allowed_tier_keys: ['gold'] }],
  };
  const db = catalogueDatabase({ rows, errorTable: 'member_service_minute_totals' });
  const result = JSON.parse(JSON.stringify(await api.monthlyTierBenefits(db, { id: 'member-a' })));
  assert.equal(result.month, activeMonth);
  assert.equal(result.tiers[0].label, '銅級自訂');
  assert.equal(result.tiers[0].styleKey, 'rose');
  assert.equal(result.tiers[0].privileges, null);
  assert.deepEqual(result.tiers[2].privileges, { pointTicketsPerUse: 3, eventTicketsPerDay: 4, maxOnlineBookingDays: 20, minOnlineBookingDays: null, activityBonusPercent: 5, activityBonusPoints: 2, friendBookingBonusPercent: 17, companionBookingBonusPercent: 0 });
  assert.deepEqual(result.tiers.map(tier => tier.offers.map(offer => offer.title).sort()), [
    ['通用券'], ['通用券'], ['通用券', '金級活動'], ['通用券', '金級活動'],
  ]);
});

test('Connection AC-003: monthly reads remain concurrent, fresh and scoped to each business client', async () => {
  const api = await loadCatalogue();
  const db = catalogueDatabase({ hold: () => true });
  const pending = api.monthlyTierBenefits(db, { id: 'member-a' });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.deepEqual(db.calls.sort(), ['calendar_items', 'event_tickets', 'membership_tier_settings']);
  db.releases.forEach(release => release());
  await pending;
  const rows = { membership_tier_settings: [{ tier_key: 'general', tier_label: '商家A', style_key: 'rose' }] };
  assert.equal((await api.monthlyTierBenefits(catalogueDatabase({ rows }), {})).tiers[0].label, '商家A');
  rows.membership_tier_settings[0].tier_label = '商家A更新';
  assert.equal((await api.monthlyTierBenefits(catalogueDatabase({ rows }), {})).tiers[0].label, '商家A更新');
  const other = { membership_tier_settings: [{ tier_key: 'general', tier_label: '商家B' }] };
  assert.equal((await api.monthlyTierBenefits(catalogueDatabase({ rows: other }), {})).tiers[0].label, '商家B');
});

test('Connection AC-003: failed catalogue dependencies still reject and profile totals remain authoritative', async () => {
  const api = await loadCatalogue();
  for (const errorTable of ['membership_tier_settings', 'event_tickets', 'calendar_items']) {
    await assert.rejects(api.monthlyTierBenefits(catalogueDatabase({ errorTable }), {}), {
      code: errorTable === 'membership_tier_settings' ? 'DATABASE_ERROR' : 'MONTHLY_TIER_OFFERS_UNAVAILABLE',
    });
  }
  const db = catalogueDatabase({ serviceTotal: 70, rows: { membership_tier_settings: [
    { tier_key: 'general', required_service_minutes: 0 }, { tier_key: 'gold', required_service_minutes: 60 },
  ] } });
  const profile = await api.profileFor(db, { id: 'member-a' });
  assert.equal(profile.serviceMinutesTotal, 70);
  assert.equal(profile.tierKey, 'gold');
  assert.ok(db.calls.includes('member_service_minute_totals'));
});

test('AC-001: current month is calculated in Asia/Taipei, not server UTC', async () => {
  const { currentTaipeiMonth } = await load();
  assert.equal(currentTaipeiMonth(new Date('2026-11-30T15:59:59Z')), '2026-11');
  assert.equal(currentTaipeiMonth(new Date('2026-11-30T16:00:00Z')), '2026-12');
});

test('AC-002: all four tiers show their matching active monthly tickets and activities', async () => {
  const { buildMonthlyTierOverview } = await load();
  const result = buildMonthlyTierOverview({
    month: '2026-11',
    tickets: [
      { id: 'a', ticket_type: 'coupon', title: '一般券', status: 'active', starts_on: '2026-10-20', ends_on: '2026-11-15', allowed_tier_keys: ['general'] },
      { id: 'b', ticket_type: 'lottery', title: '白金抽獎券', status: 'active', starts_on: '2026-11-01', ends_on: '2026-12-25', allowed_tier_keys: ['platinum'] },
      { id: 'c', ticket_type: 'coupon', title: '多階級券', status: 'active', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['silver','gold'] },
    ],
    activities: [
      { calendar_item_id: 'd', title: '金級活動', item_type: 'event', status: 'active', audience_type: 'all', starts_on: '2026-11-26', ends_on: '2026-11-26', allowed_tier_keys: ['gold'] },
    ],
  });
  assert.equal(result.month, '2026-11');
  assert.deepEqual(result.tiers.map(tier => tier.key), ['general','silver','gold','platinum']);
  // PR #488: a higher tier inherits every offer granted to a lower tier.
  const namesByTier = result.tiers.map(tier => tier.offers.map(offer => offer.title).sort());
  assert.deepEqual(namesByTier, [
    ['一般券'],
    ['一般券', '多階級券'].sort(),
    ['一般券', '多階級券', '金級活動'].sort(),
    ['一般券', '多階級券', '白金抽獎券', '金級活動'].sort(),
  ]);
  assert.equal(result.tiers[2].offers.filter(offer => offer.kind === 'activity').length, 1);
});

test('AC-003: exclude expired, future, targeted, unpublished and private issuance templates', async () => {
  const { buildMonthlyTierOverview } = await load();
  const tickets = [
    { title: '去年', ticket_type: 'coupon', status: 'active', starts_on: '2025-01-01', ends_on: '2025-12-31', allowed_tier_keys: ['general'] },
    { title: '下個月', ticket_type: 'coupon', status: 'active', starts_on: '2026-12-01', ends_on: '2026-12-31', allowed_tier_keys: ['general'] },
    { title: '停用', ticket_type: 'coupon', status: 'inactive', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['general'] },
    { title: '私人好友券', ticket_type: 'referral', status: 'active', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['general'] },
    { title: '入會券', ticket_type: 'membership_join', status: 'active', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['general'] },
    { title: '固定模板', ticket_type: 'coupon', status: 'active', fixed_ticket_template_id: 'template', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['general'] },
    { title: '已刪除', ticket_type: 'coupon', status: 'active', deleted_at: '2026-11-01', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['general'] },
    { title: '未設定階級', ticket_type: 'coupon', status: 'active', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: [] },
  ];
  const activities = [
    { title: '生日限定', item_type: 'event', status: 'targeted', audience_type: 'birthday_month', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['general'] },
    { title: '票券日曆重複', item_type: 'event', status: 'active', audience_type: 'all', source_event_ticket_id: 'uuid', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['general'] },
    { title: '休假', item_type: 'holiday', status: 'active', starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['general'] },
  ];
  const result = buildMonthlyTierOverview({ month: '2026-11', tickets, activities });
  assert.ok(result.tiers.every(tier => tier.offers.length === 0));
});

test('AC-004: legacy calendar activity with no tier restriction appears in each tier; feature scope can disable collections', async () => {
  const { buildMonthlyTierOverview } = await load();
  const activity = { title:'公開會員活動', item_type:'event', status:'active', starts_on:'2026-11-01', ends_on:'2026-11-30', allowed_tier_keys:[] };
  const ticket = { title:'金級券', ticket_type:'coupon', status:'active', starts_on:'2026-11-01', ends_on:'2026-11-30', allowed_tier_keys:['gold'] };
  const result = buildMonthlyTierOverview({month:'2026-11',tickets:[ticket],activities:[activity],showTickets:false});
  assert.deepEqual(result.tiers.map(tier => tier.offers.map(offer => offer.title)),
    [['公開會員活動'],['公開會員活動'],['公開會員活動'],['公開會員活動']]);
});

test('AC-005: member screen loads an authenticated read-only catalogue but has no claim action', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'member/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'member/app.js'), 'utf8');
  const router = fs.readFileSync(path.join(root, 'member-system.js'), 'utf8');
  const endpoint = fs.readFileSync(path.join(root, 'supabase/functions/member-profile-api/index.ts'), 'utf8');
  assert.match(html, /data-member-monthly-tier-overview/);
  assert.match(html, /monthly-tier-benefits\.js/);
  assert.match(app, /MemberMonthlyTierBenefits/);
  assert.match(router, /user\.member\.monthly-tier-benefits/);
  assert.match(endpoint, /user\.member\.monthly-tier-benefits/);
  assert.match(endpoint, /member\.status !== "active"/);
  assert.doesNotMatch(html, /data-monthly-ticket-claim/);
});

test('AC-006: compact widget only loads on open, coalesces, and protects against stale tenant/identity responses', async () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '..', 'member/monthly-tier-benefits.js'), 'utf8');
  const requests = [];
  const newNode = (tag) => ({
    tag, children: [], dataset: {}, textContent: '', attributes: {},
    classList: { add() {} },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(name, value) { this.attributes[name] = value; },
  });
  const target = newNode('div'), tabs = newNode('div'), status = {textContent:''};
  const teaser = {textContent:''}, month = {textContent:''}, button = {disabled:false};
  const selectors = {
    '[data-member-monthly-tier-overview]': target,
    '[data-member-monthly-tier-tabs]': tabs,
    '[data-member-monthly-tier-status]': status,
    '[data-member-monthly-tier-teaser]': teaser,
    '[data-member-monthly-tier-month]': month,
    '[data-member-monthly-tier-reload]': button,
  };
  const listeners = {};
  const root = {
    hidden: false, open: false,
    querySelector: selector => selectors[selector] || null,
    addEventListener(name, fn) { listeners[name] = fn; },
  };
  const window = {
    BusinessContext: {slug:'shop-a'},
    MemberSystem: {request: (...args) => new Promise((resolve,reject) => requests.push({args,resolve,reject}))},
    BookingSystem: {monthlyTierBenefits: (...args) => new Promise((resolve,reject) => requests.push({args,resolve,reject,booking:true}))},
  };
  vm.runInNewContext(source, {document:{createElement:newNode}, window, Date, Intl, Promise, JSON, Set, WeakMap, String, Number, Error, Object});
  const config = {supabaseUrl:'https://example.supabase.co',business:'shop-a'};
  const member = {lineUserId:'A',tierKey:'silver',status:'active',profileComplete:true,membershipRequired:false};
  await window.MemberMonthlyTierBenefits.bind(root,config,'token1',member,'member');
  assert.equal(requests.length,0,'closed widget must not issue requests');
  root.open = true;
  listeners.toggle();
  assert.equal(requests.length,1,'first expansion requests one catalogue');
  const same = window.MemberMonthlyTierBenefits.bind(root,config,'token1',member,'member');
  assert.equal(requests.length,1,'concurrent refresh coalesces identical requests');
  const second = window.MemberMonthlyTierBenefits.bind(root,config,'token2',{...member,lineUserId:'B'},'member');
  assert.equal(requests.length,2,'switching identity starts a fresh request');
  requests[0].resolve({month:'2026-11',tiers:[{key:'silver',label:'銀級',offers:[{title:'OLD',kind:'ticket'}]}]});
  await Promise.resolve(); await Promise.resolve();
  assert.equal(target.children.length,0,'old member must not render after identity changes');
  requests[1].resolve({month:'2026-11',tiers:[
    {key:'general',label:'一般',privileges:{friendBookingBonusPercent:0},offers:[]},
    {key:'silver',label:'銀級',privileges:{friendBookingBonusPercent:16,companionBookingBonusPercent:5},offers:[{title:'<script>alert(1)</script>',kind:'ticket'}]},
    {key:'gold',label:'金級',privileges:{friendBookingBonusPercent:10},offers:[]},
    {key:'platinum',label:'白金',offers:[]}
  ]});
  await Promise.all([same,second]);
  assert.equal(target.children.length,1,'only selected tier is rendered');
  assert.equal(tabs.children.length,4,'four tier switches are available');
  const renderedGroups = target.children[0].children.filter(node => node.dataset?.monthlyOfferKind);
  assert.deepEqual(Array.from(renderedGroups, node => node.dataset.monthlyOfferKind),['ticket','activity'],'one ticket and one activity section per tier');
  assert.equal(renderedGroups[0].children[1].children[0].children[0].textContent,
    '<script>alert(1)</script>','offer titles remain plain text and must not become executable markup');
  assert.equal(renderedGroups[1].children[1].textContent,'本月尚無會員活動','empty activity section remains explicit');
  assert.equal(button.disabled,false);
  assert.equal(teaser.textContent,'收合內容','expanded panel must advertise how to close it');
  // AC448-BOTH-UI: changing the viewed tier uses only its published rate, rounded down per friend.
  const text = node => node.textContent + node.children.map(text).join('');
  assert.match(text(target), /回饋好友時數\+16%.*60 分鐘.*16%.*9 分鐘/);
  assert.match(text(target), /好友同行加贈時數\+5%/);
  assert.doesNotMatch(text(target), /推薦人|邀請人的階級/);
  tabs.children[2].onclick();
  assert.match(text(target), /回饋好友時數\+10%.*60 分鐘.*10%.*6 分鐘/);
  assert.doesNotMatch(text(target), /16%|好友同行加贈時數/);
  tabs.children[0].onclick();
  assert.equal(target.children[0].dataset.tierKey,'general');
  assert.doesNotMatch(text(target), /回饋好友時數|好友同行加贈時數/);
  assert.equal(requests.length,2,'tier examples do not load or identify friends');
  window.BusinessContext.slug='shop-b';
  const third = window.MemberMonthlyTierBenefits.bind(root,config,'token2',{...member,lineUserId:'B'},'member');
  assert.equal(requests.length,3);
  requests[2].reject(new Error('down'));
  await third;
  assert.match(status.textContent,/載入失敗/);
  assert.equal(target.children.length,0,'failed tenant reload clears old tenant data');
  await window.MemberMonthlyTierBenefits.bind(root,config,'token2',{...member,status:'suspended',lineUserId:'B'},'member');
  assert.equal(root.hidden,true);
  assert.equal(target.children.length,0);
  assert.equal(requests.length,3,'inactive member must never fetch benefits');
});

test('AC-007: inactive membership and unrelated modules cannot leak benefits', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'member/monthly-tier-benefits.js'), 'utf8');
  const api = fs.readFileSync(path.join(__dirname, '..', 'supabase/functions/member-profile-api/index.ts'), 'utf8');
  assert.match(js, /profile\?\.membershipRequired/);
  assert.match(api, /member\.status !== "active" \|\| member\.membership_status !== "active"/);
  assert.match(api, /showTickets = !features \|\| features\.events === true/);
  assert.match(api, /showActivities = !features \|\| features\.calendar === true/);
  assert.match(api, /TERMS_RECONSENT_REQUIRED/);
});

test('AC-008: open-ended active ticket has a matching month; SQL honours nullable starts_on', async () => {
  const { buildMonthlyTierOverview } = await load();
  const benefit = {title:'常態優惠',ticket_type:'coupon',status:'active',starts_on:null,ends_on:null,allowed_tier_keys:['general']};
  const result = buildMonthlyTierOverview({month:'2026-11',tickets:[benefit]});
  assert.deepEqual(result.tiers[0].offers.map(item => item.title), ['常態優惠']);
  const api = fs.readFileSync(path.join(__dirname, '..', 'supabase/functions/member-profile-api/index.ts'), 'utf8');
  assert.match(api, /starts_on\.is\.null,starts_on\.lte/);
  assert.match(api, /ends_on\.is\.null,ends_on\.gte/);
});

test('AC-009: private higher-tier titles obey tier visibility while opt-in previews remain read-only', async () => {
  const { tierVisibility } = await import('../supabase/functions/_shared/tier-visibility.ts');
  assert.equal(tierVisibility(['platinum'], 'general', 'eligible_only').visible, false);
  assert.equal(tierVisibility(['platinum'], 'general', 'higher_preview').visible, true);
  assert.equal(tierVisibility(['platinum'], 'platinum', 'eligible_only').visible, true);
  const api = fs.readFileSync(path.join(__dirname, '..', 'supabase/functions/member-profile-api/index.ts'), 'utf8');
  const monthly = api.slice(api.indexOf('async function monthlyTierBenefits('), api.indexOf("serveBusiness('member-profile-api'"));
  assert.doesNotMatch(monthly, /tierVisibility\(/, 'read-only monthly preview must not erase higher-tier published offers');
  assert.match(monthly, /tickets: ticketRows\.filter\(row => !businessContext\(\)\?\.entitlements\?\.disabledEventTicketTypes\?\.includes\(row\.ticket_type\)\),/);
  assert.match(monthly, /activities: activityRows,/);
  assert.doesNotMatch(monthly, /loadVisibilityPolicy\(supabase\)/, 'monthly preview no longer applies viewer-only visibility');
  assert.match(api, /TEST_SESSION_SURFACE_MISMATCH/);
});

test('AC-010: monthly list does not create or update membership records', () => {
  const api = fs.readFileSync(path.join(__dirname, '..', 'supabase/functions/member-profile-api/index.ts'), 'utf8');
  const existing = api.slice(api.indexOf('async function existingMemberForCatalogue'), api.indexOf('async function tierSettings'));
  assert.match(existing, /\.select\("id,status,membership_status,is_test_account,joined_at,created_at"\)\.eq\("line_user_id", identity\.lineUserId\)\.maybeSingle\(\)/);
  assert.match(existing, /MEMBERSHIP_REQUIRED/);
  assert.doesNotMatch(existing, /\.insert\(|\.update\(|\.delete\(/);
  assert.match(api, /action === "user\.member\.monthly-tier-benefits"[\s\S]*?existingMemberForCatalogue\(supabase, identity\)[\s\S]*?: await ensureMember\(supabase, identity\)/);
});

test('AC-011: activity without end date is one day, while ticket without end date remains open-ended', async () => {
  const { buildMonthlyTierOverview } = await load();
  const activities = [
    {title:'十月單日活動',item_type:'event',status:'active',starts_on:'2026-10-15',ends_on:null,allowed_tier_keys:['general']},
    {title:'十一月單日活動',item_type:'event',status:'active',starts_on:'2026-11-15',ends_on:null,allowed_tier_keys:['general']},
    {title:'跨月活動',item_type:'event',status:'active',starts_on:'2026-10-29',ends_on:'2026-11-03',allowed_tier_keys:['general']},
  ];
  const tickets = [
    {title:'持續有效券',ticket_type:'coupon',status:'active',starts_on:'2026-10-01',ends_on:null,allowed_tier_keys:['general']},
  ];
  const nov = buildMonthlyTierOverview({month:'2026-11',activities,tickets}).tiers[0].offers;
  assert.ok(!nov.some(item=>item.title==='十月單日活動'), 'single-day event must not remain available after October');
  assert.ok(nov.some(item=>item.title==='十一月單日活動'));
  assert.equal(nov.find(item=>item.title==='十一月單日活動')?.endsOn, '2026-11-15', 'single-day display uses start date as end date');
  assert.ok(nov.some(item=>item.title==='跨月活動'));
  assert.ok(nov.some(item=>item.title==='持續有效券'), 'tickets may remain open ended');
  const dec = buildMonthlyTierOverview({month:'2026-12',activities,tickets}).tiers[0].offers;
  assert.deepEqual(dec.map(item=>item.title), ['持續有效券']);
  const api = fs.readFileSync(path.join(__dirname, '..', 'supabase/functions/member-profile-api/index.ts'), 'utf8');
  assert.match(api, /ends_on\.gte\.\$\{start\},and\(ends_on\.is\.null,starts_on\.gte\.\$\{start\}\)/);
});

test('AC-012: four tier cards inherit lower tier tickets and activities exactly as shared eligibility', async () => {
  const { buildMonthlyTierOverview, MONTHLY_TIERS } = await load();
  const { tierEligible } = await import('../supabase/functions/_shared/tier-visibility.ts');
  for (const minimum of MONTHLY_TIERS) {
    const ticket = {title:'券-'+minimum.key,ticket_type:'coupon',status:'active',starts_on:'2026-11-01',ends_on:'2026-11-30',allowed_tier_keys:[minimum.key]};
    const activity = {title:'活動-'+minimum.key,item_type:'event',status:'active',starts_on:'2026-11-15',ends_on:null,allowed_tier_keys:[minimum.key]};
    const result = buildMonthlyTierOverview({month:'2026-11',tickets:[ticket],activities:[activity]});
    for (const tier of result.tiers) {
      const entitled = tierEligible([minimum.key], tier.key);
      assert.equal(tier.offers.some(offer=>offer.title===ticket.title),entitled,`ticket inheritance ${minimum.key} → ${tier.key}`);
      assert.equal(tier.offers.some(offer=>offer.title===activity.title),entitled,`event inheritance ${minimum.key} → ${tier.key}`);
      assert.equal(tier.offers.length,entitled?2:0,`no duplicates for ${minimum.key} → ${tier.key}`);
    }
  }
  const both = buildMonthlyTierOverview({month:'2026-11',tickets:[
    {title:'複數階級券',ticket_type:'coupon',status:'active',starts_on:'2026-11-01',ends_on:null,allowed_tier_keys:['silver','gold']},
  ]});
  assert.deepEqual(both.tiers.map(t => t.offers.length), [0,1,1,1], 'multiple allowed minimums must not duplicate a single offer');
});

test('AC-013: all five member-facing portals embed the same closed compact monthly disclosure', () => {
  const root = path.resolve(__dirname, '..');
  for (const surface of ['member','points','event','calendar','booking']) {
    const html = fs.readFileSync(path.join(root,surface,'index.html'),'utf8');
    const app = fs.readFileSync(path.join(root,surface,'app.js'),'utf8');
    assert.match(html, /<details class="member-monthly-benefits" data-member-monthly-tier-widget/);
    assert.match(html, /data-member-monthly-tier-tabs/);
    assert.match(html, /data-member-monthly-tier-overview/);
    assert.match(html, /monthly-tier-benefits\.css/);
    assert.match(html, /monthly-tier-benefits\.js/);
    assert.match(app, /MemberMonthlyTierBenefits\?\.bind/);
    assert.equal((html.match(/data-member-monthly-tier-widget/g)||[]).length,1,surface+' must not duplicate widget');
    assert.doesNotMatch(html, /<details class="member-monthly-benefits"[^>]*\bopen\b/);
    assert.doesNotMatch(html, /data-monthly-ticket-claim/);
  }
  for (const surface of ['admin','platform','frontdesk']) {
    const html = fs.readFileSync(path.join(root,surface,'index.html'),'utf8');
    assert.doesNotMatch(html, /data-member-monthly-tier-widget/);
  }
});

test('AC-014: catalogue API authorizes only five matching user surfaces; other member APIs remain member-only', () => {
  const root = path.resolve(__dirname, '..');
  const api = fs.readFileSync(path.join(root,'supabase/functions/member-profile-api/index.ts'),'utf8');
  const system = fs.readFileSync(path.join(root,'member-system.js'),'utf8');
  const booking = fs.readFileSync(path.join(root,'booking/common.js'),'utf8');
  assert.match(api,/const catalogueSurfaces = \["member", "points", "event", "calendar", "booking"\]/);
  assert.match(api,/isCatalogue \? !catalogueSurfaces\.includes\(clientType\) : clientType !== "member"/);
  assert.match(api,/isCatalogue && testIdentity\.surface !== clientType/);
  assert.match(api,/existingMemberForCatalogue\(supabase, identity\)/);
  assert.match(system,/\['points', 'event', 'calendar'\]\.includes\(clientType\) && action === 'user\.member\.monthly-tier-benefits'/);
  assert.match(booking,/async function monthlyTierBenefits\(config, idToken\)/);
  assert.match(booking,/action: 'user\.member\.monthly-tier-benefits', clientType: 'booking', idToken/);
  assert.match(booking,/\/functions\/v1\/member-profile-api/);
  assert.doesNotMatch(booking.slice(booking.indexOf('async function monthlyTierBenefits'),booking.indexOf('async function memberProfile')),/\.insert\(|\.update\(|\.delete\(/);
});

test('AC-015: widget uses no automatic bootstrap read while closed and preserves business/identity isolation', () => {
  const source = fs.readFileSync(path.join(__dirname,'..','member/monthly-tier-benefits.js'),'utf8');
  assert.match(source,/root\.addEventListener\('toggle'/);
  assert.match(source,/root\.open && state\.ready/);
  assert.match(source,/config\.supabaseUrl, business, idToken, profile\.lineUserId, profile\.tierKey, clientType, currentMonth/);
  assert.match(source,/request !== state\.generation/);
  assert.match(source,/root\.hidden = !permitted/);
  assert.match(source,/const STALE_MS = 120000/);
  assert.doesNotMatch(source,/user\..*ticket\.(?:claim|redeem)|\.innerHTML\s*=/);
});

test('AC-016: monthly catalogue uses shared semantic light/dark theme tokens and short tab names', () => {
  const root = path.resolve(__dirname,'..');
  const css = fs.readFileSync(path.join(root,'member/monthly-tier-benefits.css'),'utf8');
  const js = fs.readFileSync(path.join(root,'member/monthly-tier-benefits.js'),'utf8');
  assert.match(css,/--monthly-surface: var\(--theme-surface-raised/);
  assert.match(css,/--monthly-text: var\(--theme-text/);
  assert.match(css,/html\[data-theme="dark"\] \.member-monthly-benefits/);
  assert.match(css,/prefers-reduced-motion: reduce/);
  assert.match(css,/grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css,/data-member-monthly-tier-reload/);
  assert.match(js,/fullLabel\.replace\(\/會員\$\/, ''\)/);
  assert.match(js,/member-monthly-tab-count/);
  assert.match(js,/aria-label/);
  for (const surface of ['member','points','event','calendar','booking']) {
    const html=fs.readFileSync(path.join(root,surface,'index.html'),'utf8');
    assert.match(html,/monthly-tier-benefits\.css\?v=20261129-current-tier-heading-1/);
    assert.match(html,/monthly-tier-benefits\.js\?v=20261129-current-tier-heading-1/);
    assert.match(html,/data-member-monthly-tier-teaser>展開查看<\/small>/);
  }
});

test('AC-017: month benefits disclosure has an explicit two-way expand/collapse affordance', () => {
  const root = path.resolve(__dirname,'..');
  const css = fs.readFileSync(path.join(root,'member/monthly-tier-benefits.css'),'utf8');
  const js = fs.readFileSync(path.join(root,'member/monthly-tier-benefits.js'),'utf8');
  assert.match(css,/\.member-monthly-benefits-heading small\s*\{/);
  assert.match(css,/\.member-monthly-benefits-heading::after\s*\{/);
  assert.match(css,/background: var\(--monthly-highlight\)/);
  assert.match(css,/cursor: pointer/);
  assert.match(js,/teaser\.textContent = root\.open \? '收合內容' : '展開查看'/);
  for (const surface of ['member','points','event','calendar','booking']) {
    const html = fs.readFileSync(path.join(root,surface,'index.html'),'utf8');
    assert.match(html,/<summary class="member-monthly-benefits-heading">/);
    assert.match(html,/data-member-monthly-tier-teaser>展開查看<\/small>/);
    assert.equal((html.match(/data-member-monthly-tier-teaser/g)||[]).length,1);
  }
});

test('AC-018: monthly tier names/styles follow tenant membership card settings, not fixed rank colors', async () => {
  const { buildMonthlyTierOverview, MEMBERSHIP_CARD_STYLE_KEYS } = await load();
  const styleKeys = ['forest','midnight','ocean','sunset','lavender','rose','gold','platinum','mint','cherry'];
  assert.deepEqual([...MEMBERSHIP_CARD_STYLE_KEYS], styleKeys);
  const custom = [
    { tier_key:'general',tier_label:'入門卡',style_key:'rose' },
    { tier_key:'silver',tier_label:'進階會員',style_key:'ocean' },
    { tier_key:'gold',tier_label:'尊榮會員',style_key:'cherry' },
    { tier_key:'platinum',tier_label:'最高等級',style_key:'mint' },
  ];
  const result = buildMonthlyTierOverview({month:'2026-11',tierSettings:custom});
  assert.deepEqual(result.tiers.map(t=>t.label),custom.map(t=>t.tier_label));
  assert.deepEqual(result.tiers.map(t=>t.styleKey),custom.map(t=>t.style_key));
  assert.deepEqual(result.tiers.map(t=>t.key),['general','silver','gold','platinum']);
  assert.ok(result.tiers.every(t=>Array.isArray(t.offers)&&t.offers.length===0));
  assert.deepEqual(buildMonthlyTierOverview({month:'2026-11'}).tiers.map(t=>t.styleKey),['forest','forest','forest','forest']);
  const malicious = buildMonthlyTierOverview({month:'2026-11',tierSettings:[
    {tier_key:'silver',tier_label:'',style_key:'some-untrusted-selector'},
    {tier_key:'gold',tier_label:'亂'.repeat(100),style_key:'../../script'},
    {tier_key:'not-a-tier',tier_label:'非法階級',style_key:'rose'},
  ]});
  assert.equal(malicious.tiers[1].label,'銀級會員');
  assert.equal(malicious.tiers[1].styleKey,'forest');
  assert.equal(malicious.tiers[2].label.length,40);
  assert.equal(malicious.tiers[2].styleKey,'forest');
  assert.equal(malicious.tiers.length,4);
  // Exercise the endpoint instead of requiring the former full-profile call:
  // it must retain the same card presentation and query settings only once.
  const api = await loadCatalogue();
  const db = catalogueDatabase({ rows: { membership_tier_settings: custom } });
  const catalogue = await api.monthlyTierBenefits(db, { id: 'member-a' });
  assert.deepEqual(Array.from(catalogue.tiers, tier => tier.label), custom.map(t => t.tier_label));
  assert.deepEqual(Array.from(catalogue.tiers, tier => tier.styleKey), custom.map(t => t.style_key));
  assert.equal(db.calls.filter(name => name === 'membership_tier_settings').length, 1);
});

test('AC-019: all 10 monthly tier palettes are exactly the member-card palettes', () => {
  const root=path.resolve(__dirname,'..');
  const card=fs.readFileSync(path.join(root,'member/styles.css'),'utf8');
  const monthly=fs.readFileSync(path.join(root,'member/monthly-tier-benefits.css'),'utf8');
  const js=fs.readFileSync(path.join(root,'member/monthly-tier-benefits.js'),'utf8');
  const cardRules=[...card.matchAll(/\.member-pass\.tier-style-([a-z]+) \{ --pass-background: (#[0-9a-f]{6}); --pass-accent: (#[0-9a-f]{6}); --pass-soft: (#[0-9a-f]{6}); \}/g)];
  assert.equal(cardRules.length,10);
  for(const [,name,bg,accent,soft] of cardRules) {
    const rule = '.member-monthly-benefits :is(.member-monthly-tab, .member-monthly-tier, .member-monthly-heading-tier)[data-membership-tier-style="' + name + '"] {\n'
      + '  --monthly-card-background: ' + bg + ';\n'
      + '  --monthly-card-accent: ' + accent + ';\n'
      + '  --monthly-card-soft: ' + soft + ';\n}';
    assert.ok(monthly.includes(rule),'monthly tier '+name+' should match existing member card palette');
  }
  assert.match(monthly,/button\[data-membership-tier-style\]/);
  assert.match(monthly,/\.member-monthly-tier\[data-membership-tier-style\]/);
  assert.match(js,/button\.dataset\.membershipTierStyle = cardStyle\(tier\.styleKey\)/);
  assert.match(js,/section\.dataset\.membershipTierStyle = cardStyle\(tier\.styleKey\)/);
  assert.match(js,/CARD_STYLE_KEYS\.has\(key\) \? key : 'forest'/);
});

test('AC-020: monthly tier labels mirror the white frosted pill typography on the member card', () => {
  const card = fs.readFileSync(path.join(__dirname, '..', 'member/member-card-refresh.css'), 'utf8');
  const monthly = fs.readFileSync(path.join(__dirname, '..', 'member/monthly-tier-benefits.css'), 'utf8');
  const memberPill = /#memberView \.tier \{([^}]+)\}/.exec(card)?.[1] || '';
  const tabPill = /\.member-monthly-benefits-tabs button\[data-membership-tier-style\] \.member-monthly-tab-label \{([^}]+)\}/.exec(monthly)?.[1] || '';
  const detailPill = /\.member-monthly-tier\[data-membership-tier-style\] \.member-monthly-tier-heading h4 \{([^}]+)\}/.exec(monthly)?.[1] || '';
  for (const property of ['border-radius: 999px', 'color: #fff', 'background: rgba(255,255,255,.14)', 'font-size: 12px']) {
    assert.ok(memberPill.includes(property), 'member card is the design source: ' + property);
    assert.ok(tabPill.includes(property), 'monthly tabs must match member card: ' + property);
    assert.ok(detailPill.includes(property), 'expanded tier heading must match member card: ' + property);
  }
  for (const pill of [tabPill, detailPill]) assert.match(pill, /font-weight:\s*800/);
  assert.match(monthly, /\.member-monthly-tier\[data-membership-tier-style\] \.member-monthly-tier-heading \{/);
  assert.match(monthly, /background: linear-gradient\(145deg, rgba\(255,255,255,\.075\), transparent 55%\), var\(--monthly-card-background\)/);
  assert.match(monthly, /\.member-monthly-tier\[data-membership-tier-style\] \.member-monthly-current-tag \{/);
});

test('AC-021: monthly catalogue collects every ticket and activity even beyond 1,000 rows or a lower API page cap', async () => {
  const { collectAllMonthlyRows, buildMonthlyTierOverview } = await load();
  const tickets = Array.from({length: 1207}, (_, i) => ({
    id: String(i + 1).padStart(6, '0'),
    title: '票券-' + i, ticket_type: 'coupon', status: 'active',
    starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['general']
  }));
  const activities = Array.from({length: 1103}, (_, i) => ({
    id: String(i + 1).padStart(6, '0'),
    title: '活動-' + i, item_type: 'event', status: 'active', audience_type: 'all',
    starts_on: '2026-11-01', ends_on: '2026-11-30', allowed_tier_keys: ['silver']
  }));
  function paged(rows, maxRows, withCount = true) {
    const cursors = [];
    const read = async (cursor, first) => {
      cursors.push(cursor);
      return { data: rows.filter(row => cursor === null || row.id > cursor).slice(0, maxRows),
        count: first && withCount ? rows.length : null, error: null };
    };
    return { read, cursors };
  }
  const t = paged(tickets, 87), a = paged(activities, 137);
  const [allTickets, allActivities] = await Promise.all([
    collectAllMonthlyRows(t.read), collectAllMonthlyRows(a.read)
  ]);
  assert.deepEqual(allTickets.map(row => row.id), tickets.map(row => row.id));
  assert.deepEqual(allActivities.map(row => row.id), activities.map(row => row.id));
  assert.ok(t.cursors.length > 10 && a.cursors.length > 5, 'must page past the Supabase max-rows ceiling');
  const overview = buildMonthlyTierOverview({month:'2026-11', tickets:allTickets, activities:allActivities});
  assert.deepEqual(overview.tiers.map(tier => tier.offers.length),
    [1207,2310,2310,2310], 'higher tiers inherit the complete lower-tier catalogue without dropping rows');
  assert.equal(overview.tiers[3].offers.filter(offer => offer.kind === 'activity').length, 1103);
  assert.equal(new Set(overview.tiers[3].offers.map(offer => offer.kind + offer.title)).size, 2310);
});

test('AC-022: catalogue pagination fails closed on later-page errors, missing data, bad ordering and incomplete counts', async () => {
  const { collectAllMonthlyRows } = await load();
  const ordered = [
    {id:'0001',title:'a'}, {id:'0002',title:'b'}, {id:'0003',title:'c'},
  ];
  let requests = 0;
  const readWithoutCount = async cursor => {
    requests++;
    return {data: ordered.filter(row => cursor === null || row.id > cursor).slice(0,2), error:null};
  };
  assert.deepEqual(await collectAllMonthlyRows(readWithoutCount),ordered);
  assert.equal(requests,3,'unknown count must fetch until an empty page rather than assume a limit');
  await assert.rejects(
    collectAllMonthlyRows(async cursor => cursor === null
      ? {data:ordered.slice(0,2),count:3,error:null}
      : {data:null,error:new Error('postgrest temporary error')}),
    /postgrest temporary error/
  );
  await assert.rejects(
    collectAllMonthlyRows(async cursor => cursor === null
      ? {data:ordered.slice(0,2),count:3,error:null}
      : {data:[],count:null,error:null}),
    /MONTHLY_CATALOGUE_INCOMPLETE_PAGE/
  );
  await assert.rejects(
    collectAllMonthlyRows(async cursor => cursor === null
      ? {data:ordered.slice(0,2),count:3,error:null}
      : {data:[ordered[1]],count:null,error:null}),
    /MONTHLY_CATALOGUE_INVALID_ORDER/
  );
  await assert.rejects(
    collectAllMonthlyRows(async () => ({data:null,error:null})),
    /MONTHLY_CATALOGUE_INVALID_PAGE/
  );
  assert.deepEqual(await collectAllMonthlyRows(async()=>({data:[],count:0,error:null})),[]);
});

test('AC-023: API pages both collections by stable ID, refuses partial results and preserves business scope', () => {
  const api=fs.readFileSync(path.join(__dirname,'..','supabase/functions/member-profile-api/index.ts'),'utf8');
  const block=api.slice(api.indexOf('async function monthlyTierBenefits('),api.indexOf("serveBusiness('member-profile-api'"));
  assert.match(api,/const MONTHLY_CATALOGUE_PAGE_SIZE = 200/);
  assert.match(api,/MONTHLY_TIER_OFFERS_UNAVAILABLE/);
  assert.match(api,/return await collectAllMonthlyRows\(fetchPage\)/);
  assert.equal((block.match(/monthlyCatalogueRows\(async \(cursor, first\)/g)||[]).length,2);
  assert.equal((block.match(/\.order\("id", \{ ascending: true \}\)\.range\(0, MONTHLY_CATALOGUE_PAGE_SIZE - 1\)/g)||[]).length,2);
  assert.equal((block.match(/\.gt\("id", cursor\)/g)||[]).length,2);
  assert.equal((block.match(/first \? \{ count: "exact" \} : undefined/g)||[]).length,2);
  assert.match(block,/tickets: ticketRows\.filter\(row => !businessContext\(\)\?\.entitlements\?\.disabledEventTicketTypes\?\.includes\(row\.ticket_type\)\),/);
  assert.match(block,/activities: activityRows,/);
  assert.match(block,/showTickets = !features \|\| features\.events === true/);
  assert.match(block,/showActivities = !features \|\| features\.calendar === true/);
  assert.doesNotMatch(block,/\.insert\(|\.update\(|\.delete\(/);
});

test('AC-025: monthly tier view groups all tickets and activities with counts and explicit zero states', () => {
  const source=fs.readFileSync(path.join(__dirname,'..','member/monthly-tier-benefits.js'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','member/monthly-tier-benefits.css'),'utf8');
  assert.match(source,/kind: 'ticket', label: '票卷', empty: '本月尚無票卷'/);
  assert.match(source,/kind: 'activity', label: '會員活動', empty: '本月尚無會員活動'/);
  assert.match(source,/entries = offers\.filter\(offer => offer && offer\.kind === category\.kind\)/);
  assert.match(source,/group\.dataset\.monthlyOfferKind = category\.kind/);
  assert.match(source,/entries\.length \+ ' 項'/);
  assert.match(source,/for \(const offer of entries\)/);
  assert.doesNotMatch(source,/offers\.slice\(|entries\.slice\(|offers\.splice\(/);
  assert.match(css,/\.member-monthly-offer-group-heading \{/);
  assert.match(css,/\.member-monthly-offer-group \+ \.member-monthly-offer-group/);
});


test('AC-026: all five member portals place monthly tier offers directly below membership progress', () => {
  const root = path.resolve(__dirname, '..');
  for (const surface of ['member', 'points', 'event', 'calendar', 'booking']) {
    const html = fs.readFileSync(path.join(root, surface, 'index.html'), 'utf8');
    const start = html.indexOf('<section id="membershipProgress"');
    assert.ok(start >= 0, surface + ': membership progress is present');
    const end = html.indexOf('</section>', start);
    assert.ok(end > start, surface + ': membership progress is closed');
    const widget = html.indexOf('<details class="member-monthly-benefits" data-member-monthly-tier-widget');
    assert.ok(widget > end, surface + ': monthly offers follow membership progress');
    const between = html.slice(end + '</section>'.length, widget);
    if (surface === 'member') {
      assert.match(between, /^\s*<\/div>\s*$/, 'member: only the member-overview wrapper may close between the two blocks');
    } else {
      assert.match(between, /^\s*$/, surface + ': no intervening UI block may separate tier progress and offers');
    }
  }
  const booking = fs.readFileSync(path.join(root, 'booking/index.html'), 'utf8');
  const accountName = booking.indexOf('id="memberName"');
  const snapshotToggle = booking.indexOf('id="bookingAccessibleToggle"');
  const headerClose = booking.indexOf('</header>', accountName);
  assert.ok(
    accountName >= 0 && snapshotToggle > accountName && snapshotToggle < headerClose,
    'booking snapshot mode action is beside the member name in the header'
  );
  assert.ok(
    booking.indexOf('data-member-monthly-tier-widget') < booking.indexOf('id="calendarGrid"'),
    'monthly tier offers remain before the booking calendar'
  );
  assert.match(booking, /id="bookingAccessiblePanel"/, 'accessible snapshot mode remains available');
});


test('AC-031: only the member card shows membership progress; other portals retain monthly tier offers', () => {
  const root = path.resolve(__dirname, '..');
  const memberHtml = fs.readFileSync(path.join(root, 'member/index.html'), 'utf8');
  const memberSection = memberHtml.match(/<section id="membershipProgress"[^>]*>/)?.[0];
  assert.ok(memberSection, 'member card retains membership progress');
  assert.doesNotMatch(memberSection, /\bhidden\b|aria-hidden="true"/, 'member progress stays visible');
  assert.match(memberHtml, /<details class="member-monthly-benefits" data-member-monthly-tier-widget/, 'member offers remain');

  for (const surface of ['points', 'event', 'calendar', 'booking']) {
    const html = fs.readFileSync(path.join(root, surface, 'index.html'), 'utf8');
    const progressTag = html.match(/<section id="membershipProgress"[^>]*>/)?.[0];
    assert.ok(progressTag, surface + ': keep the profile data target for existing client logic');
    assert.match(progressTag, /class="membership-progress hidden"/, surface + ': hide standalone tier card');
    assert.match(progressTag, /\bhidden\b/, surface + ': use native hidden semantics');
    assert.match(progressTag, /aria-hidden="true"/, surface + ': keep progress out of accessibility tree');
    const stylesheet = fs.readFileSync(path.join(root, surface, 'styles.css'), 'utf8');
    assert.match(stylesheet, /\.hidden\s*\{\s*display:\s*none\s*!important/, surface + ': display rule overrides progress grid');
    const widgetAt = html.indexOf('<details class="member-monthly-benefits" data-member-monthly-tier-widget');
    assert.ok(widgetAt > html.indexOf('</section>', html.indexOf('<section id="membershipProgress"')), surface + ': monthly tier offers remain below the hidden progress');
    assert.match(html, /data-member-monthly-tier-status/, surface + ': monthly tier content remains accessible');
  }
  const bookingHtml = fs.readFileSync(path.join(root, 'booking/index.html'), 'utf8');
  assert.match(bookingHtml, /id="memberTier" data-membership-current-tier/, 'booking retains the internal tier data target');
  assert.doesNotMatch(bookingHtml, /正在確認會員身分、會員階級與可預約時間/, 'booking loading copy does not announce a hidden card');
});

test('AC-027: monthly tier catalogue is independent of ticket calendar opt-in and deduplicates legacy calendar mirrors', async () => {
  const { buildMonthlyTierOverview } = await load();
  const ticket = {
    id:'ticket-a', title:'未加入日曆的金級券', ticket_type:'coupon', status:'active',
    starts_on:'2026-11-01', ends_on:'2026-11-30', allowed_tier_keys:['gold'],
  };
  const standaloneActivity = {
    id:'activity-a', title:'不依賴日曆曝光的金級活動', item_type:'event', status:'active',
    audience_type:'all', starts_on:'2026-11-15', ends_on:null,
    allowed_tier_keys:['gold'], calendar_enabled:false,
  };
  const ticketMirror = {
    id:'calendar-mirror', title:ticket.title, item_type:'event', status:'active',
    starts_on:'2026-11-01', ends_on:'2026-11-30', allowed_tier_keys:['gold'],
    link_url:'https://example.com/event/?source=event-ticket-calendar&eventTicketId=ticket-a',
  };
  // Some historical copies retain the managed source marker without its ticket ID.
  // They must not be shown as a second, unrelated membership activity.
  const legacyMirror = {
    ...ticketMirror, id:'legacy-mirror', source_event_ticket_id:null,
    link_url:'https://example.com/event/?source=event-ticket-calendar',
  };
  const get = (calendarItems) => buildMonthlyTierOverview({
    month:'2026-11', tickets:[ticket], activities:calendarItems
  }).tiers.find((tier) => tier.key === 'gold').offers.map(({kind,title}) => ({kind,title}));
  const expected = [
    {kind:'activity',title:standaloneActivity.title},
    {kind:'ticket',title:ticket.title}
  ];
  // Opted out => no mirror. Opted in => mirror. Same entitlement catalogue.
  assert.deepEqual(get([standaloneActivity]).sort((a,b) => a.title.localeCompare(b.title)), expected.sort((a,b) => a.title.localeCompare(b.title)));
  assert.deepEqual(get([standaloneActivity,ticketMirror,legacyMirror]).sort((a,b) => a.title.localeCompare(b.title)),expected);
});

test('AC-028: monthly API and UI use a standalone catalogue, not membership calendar publication', () => {
  const root = path.resolve(__dirname, '..');
  const api = fs.readFileSync(path.join(root, 'supabase/functions/member-profile-api/index.ts'), 'utf8');
  const calendar = fs.readFileSync(path.join(root, 'supabase/functions/member-calendar-api/index.ts'), 'utf8');
  const client = fs.readFileSync(path.join(root, 'member/monthly-tier-benefits.js'), 'utf8');
  const section = api.slice(api.indexOf('async function monthlyTierBenefits('),api.indexOf("serveBusiness('member-profile-api'"));
  assert.match(section, /supabase\.from\("event_tickets"\)/, 'tickets are read from their authoritative records');
  assert.match(section, /supabase\.from\("calendar_items"\)/, 'standalone member activities retain their source records');
  assert.doesNotMatch(section, /member-calendar-api|user\.calendar\.bootstrap|calendar_enabled|eventTicketAddToCalendar/, 'monthly read does not depend on calendar opt-in');
  assert.match(calendar, /Explicit calendar_items are the only source of member-facing calendar entries/, 'calendar publication remains independently scoped');
  assert.match(client, /本月優惠不受加入活動日曆設定影響/, 'member UI explains the independent catalogue');
});


test('AC-029: all five member portals load the calendar-independent monthly widget after deployment', () => {
  const root = path.resolve(__dirname, '..');
  for (const surface of ['member','points','event','calendar','booking']) {
    const html = fs.readFileSync(path.join(root, surface, 'index.html'), 'utf8');
    assert.match(html, /monthly-tier-benefits\.js\?v=20261129-current-tier-heading-1/,
      surface + ': asset version must change so the browser cannot keep a stale widget');
  }
});

test('AC-030: the read-only monthly catalogue groups all published tier offers without viewer-tier prefiltering', async () => {
  // Under eligible_only, the member's actual ticket use remains protected by the separate redemption API.
  // The monthly informational catalogue must not silently omit published offers before building each tier.
  const api=fs.readFileSync(path.join(__dirname,'..','supabase/functions/member-profile-api/index.ts'),'utf8');
  const block=api.slice(api.indexOf('async function monthlyTierBenefits('),api.indexOf("serveBusiness('member-profile-api'"));
  assert.match(block,/tickets: ticketRows\.filter\(row => !businessContext\(\)\?\.entitlements\?\.disabledEventTicketTypes\?\.includes\(row\.ticket_type\)\),/);
  assert.match(block,/activities: activityRows,/);
  assert.doesNotMatch(block,/ticketRows\.filter\(.*visibleToViewer/);
  assert.doesNotMatch(block,/activityRows\.filter\(.*visibleToViewer/);
  const { buildMonthlyTierOverview }=await load();
  const tickets=[
    {id:'1',title:'銅級票券',ticket_type:'coupon',status:'active',starts_on:'2026-11-01',ends_on:'2026-11-30',allowed_tier_keys:['general'],visibility_policy:'eligible_only'},
    {id:'2',title:'銀級票券',ticket_type:'coupon',status:'active',starts_on:'2026-11-01',ends_on:'2026-11-30',allowed_tier_keys:['silver'],visibility_policy:'eligible_only'},
    {id:'3',title:'金級票券',ticket_type:'coupon',status:'active',starts_on:'2026-11-01',ends_on:'2026-11-30',allowed_tier_keys:['gold'],visibility_policy:'eligible_only'},
    {id:'4',title:'白金票券',ticket_type:'coupon',status:'active',starts_on:'2026-11-01',ends_on:'2026-11-30',allowed_tier_keys:['platinum'],visibility_policy:'eligible_only'},
    {id:'5',title:'私人推薦券',ticket_type:'referral',status:'active',starts_on:'2026-11-01',ends_on:'2026-11-30',allowed_tier_keys:['general']}
  ];
  const activities=[
    {id:'6',title:'銀級活動',item_type:'event',status:'active',audience_type:'all',starts_on:'2026-11-02',ends_on:'2026-11-02',allowed_tier_keys:['silver'],visibility_policy:'eligible_only'},
    {id:'7',title:'白金活動',item_type:'event',status:'active',audience_type:'all',starts_on:'2026-11-03',ends_on:'2026-11-03',allowed_tier_keys:['platinum'],visibility_policy:'eligible_only'},
    {id:'8',title:'票券日曆鏡像',item_type:'event',status:'active',audience_type:'all',starts_on:'2026-11-03',ends_on:'2026-11-03',allowed_tier_keys:['platinum'],source_event_ticket_id:'mirror'},
    {id:'9',title:'私人生日活動',item_type:'event',status:'active',audience_type:'birthday_month',starts_on:'2026-11-03',ends_on:'2026-11-03',allowed_tier_keys:['platinum']}
  ];
  const overview=buildMonthlyTierOverview({month:'2026-11',tickets,activities});
  assert.deepEqual(overview.tiers.map(t=>t.offers.filter(o=>o.kind==='ticket').length),[1,2,3,4]);
  assert.deepEqual(overview.tiers.map(t=>t.offers.filter(o=>o.kind==='activity').length),[0,1,1,2]);
  assert.ok(overview.tiers.every(t=>t.offers.every(o=>!['私人推薦券','私人生日活動','票券日曆鏡像'].includes(o.title))));
});

test('AC-023: all four tiers show their own privilege values alongside the existing offer catalogue', async () => {
  const { buildMonthlyTierOverview } = await load();
  const keys=['general','silver','gold','platinum'];
  const result=buildMonthlyTierOverview({month:'2026-11',tierSettings:keys.map((tier_key,index)=>({
    tier_key,show_monthly_privileges:true,point_tickets_per_use:index+1,event_tickets_per_day:index+2,
    max_online_booking_days:index+10,min_online_booking_days:index===0?0:null,activity_bonus_percent:index*5,activity_bonus_points:index*2,friend_booking_bonus_percent:index*3,companion_booking_bonus_percent:index*7
  }))});
  assert.equal(result.tiers.length,4);
  for(let index=0;index<4;index++){
    assert.equal(result.tiers[index].key,keys[index]);
    assert.deepEqual(result.tiers[index].privileges,{
      pointTicketsPerUse:index+1,eventTicketsPerDay:index+2,maxOnlineBookingDays:index+10,minOnlineBookingDays:index===0?0:null,
      activityBonusPercent:index*5,activityBonusPoints:index*2,friendBookingBonusPercent:index*3,companionBookingBonusPercent:index*7
    });
    assert.deepEqual(result.tiers[index].offers,[]);
  }
});

test('AC-024: hidden tier removes privilege values only, preserving all tickets and activities', async () => {
  const { buildMonthlyTierOverview } = await load();
  const result=buildMonthlyTierOverview({month:'2026-11',tierSettings:[
    {tier_key:'general',show_monthly_privileges:false,point_tickets_per_use:20,event_tickets_per_day:21},
    {tier_key:'silver',show_monthly_privileges:true,point_tickets_per_use:3,event_tickets_per_day:4}
  ],tickets:[{title:'通用券',status:'active',ticket_type:'coupon',starts_on:'2026-11-01',allowed_tier_keys:['general']}],
    activities:[{title:'會員活動',item_type:'event',status:'active',starts_on:'2026-11-05',allowed_tier_keys:['general']}]});
  assert.equal(result.tiers[0].privileges,null);
  assert.equal(result.tiers[0].offers.length,2);
  assert.equal(result.tiers[1].privileges.pointTicketsPerUse,3);
  assert.equal(result.tiers[1].offers.length,2);
  assert.deepEqual(result.tiers[2].privileges,{
    pointTicketsPerUse:0,eventTicketsPerDay:0,maxOnlineBookingDays:0,minOnlineBookingDays:null,activityBonusPercent:0,activityBonusPoints:0,friendBookingBonusPercent:0,companionBookingBonusPercent:0
  },'legacy tiers remain visible with inherited limits');
});

test('AC-025: merchant-admin saves per-tier switches and member UI renders without writes or HTML injection', () => {
  const root=path.resolve(__dirname,'..');
  const html=fs.readFileSync(path.join(root,'admin/index.html'),'utf8');
  const admin=fs.readFileSync(path.join(root,'admin/app.js'),'utf8');
  const monthly=fs.readFileSync(path.join(root,'member/monthly-tier-benefits.js'),'utf8');
  const api=fs.readFileSync(path.join(root,'supabase/functions/api/index.ts'),'utf8');
  const profile=fs.readFileSync(path.join(root,'supabase/functions/member-profile-api/index.ts'),'utf8');
  for(const tier of ['general','silver','gold','platinum'])
    assert.match(html,new RegExp('type="checkbox" data-tier-key="'+tier+'" data-tier-perk="showMonthlyPrivileges" checked'));
  assert.match(admin,/visibility\.checked = setting\.showMonthlyPrivileges !== false/);
  assert.match(admin,/showMonthlyPrivileges: els\.tierSettingsForm\.querySelector/);
  assert.match(api,/showMonthlyPrivileges: row\.show_monthly_privileges !== false/);
  assert.match(profile,/show_monthly_privileges: row\.show_monthly_privileges !== false/);
  assert.match(monthly,/member-monthly-privilege-group/);
  assert.doesNotMatch(monthly,/依店家共用上限|無加成|無加點/);
  assert.doesNotMatch(monthly,/\.innerHTML\s*=/);
});

test('AC-026: visibility persists with legacy CAS/audit and future merchant provisioning', () => {
  const root=path.resolve(__dirname,'..');
  const sql=fs.readFileSync(path.join(root,'supabase/migrations/20261129130000_monthly_tier_privilege_visibility.sql'),'utf8');
  assert.match(sql,/show_monthly_privileges boolean NOT NULL DEFAULT true/);
  assert.match(sql,/jsonb_typeof\(item->'showMonthlyPrivileges'\)/);
  assert.match(sql,/PERFORM %1\$I\.save_tier_settings\(p_actor_line_user_id,p_settings\)/);
  assert.match(sql,/ELSE show_monthly_privileges END/);
  assert.match(sql,/platform_private\.business_templates/);
  assert.match(sql,/pg_get_functiondef/);
  assert.match(sql,/REVOKE ALL ON FUNCTION/);
  assert.match(sql,/GRANT EXECUTE ON FUNCTION/);
});

test('AC-032: unset tier privileges are not advertised in the member catalogue', () => {
  const source=fs.readFileSync(path.join(__dirname,'..','member/monthly-tier-benefits.js'),'utf8');
  assert.match(source,/Number\.isInteger\(value\) && \(value > 0 \|\| label === '最少提前預約'\)/);
  assert.match(source,/if \(rows\.length > 0\)/);
  assert.doesNotMatch(source,/依店家共用上限|無加成|無加點/);
});

test('AC-456 narrow monthly disclosure reserves one aligned action arrow instead of wrapping it alone',()=>{
  const css=fs.readFileSync(path.resolve(__dirname,'../member/monthly-tier-benefits.css'),'utf8');
  const mobile=css.slice(css.indexOf('@media (max-width: 420px)'));
  // Real 320px Chromium measured 68px after the badge appeared. Reduce
  // only vertical wrapper spacing, retaining both original touch-height rules.
  assert.match(mobile,/\.member-monthly-benefits-heading\s*\{[^}]*gap:\s*2px 6px;[^}]*padding:\s*4px 10px/);
  assert.match(mobile,/\.member-monthly-benefits-heading small\s*\{[^}]*min-height:\s*26px/);
  assert.match(css,/\.member-monthly-benefits-heading\s*\{[^}]*min-height:\s*46px/);
  assert.match(mobile,/\.member-monthly-benefits-heading::after\s*\{[^}]*display:\s*none/);
  assert.match(mobile,/\.member-monthly-benefits-heading small::after\s*\{[^}]*content:\s*"⌄"/);
});
