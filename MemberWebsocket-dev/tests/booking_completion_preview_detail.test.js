const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'admin/booking-panel-core.js'), 'utf8');
const start = source.indexOf('  function completionPreviewData(booking, group) {');
const end = source.indexOf('\n  function openCompletionPreview(', start);
assert.ok(start >= 0 && end > start, 'extract actual browser preview calculation');
const actualCalculation = source.slice(start, end).trim();

function calculate({ booking, group, services = [], types = [], primaryTechnicianId = 'main-tech' }) {
  const context = {
    STORE_SERVICE_ID: '00000000-0000-4000-8000-000000000010',
    state: {
      booking: { primaryTechnicianId },
      catalog: { services, serviceTypes: types },
    },
    bookingVisibleItems: (value) => (value.items || [])
      .filter((item) => item.serviceId !== '00000000-0000-4000-8000-000000000010'),
    participantLabel: (index) => '第 ' + (index + 1) + ' 位',
  };
  return vm.runInNewContext('(' + actualCalculation + ')', context)(booking, group);
}

const booking = {
  items: [
    { serviceId: 'a', serviceTitle: '腳40', unitDurationMinutes: 30, unitPriceAmount: 300, quantity: 2, serviceType: '腳底', countsTowardMembership: true },
    { serviceId: 'b', serviceTitle: '手部服務', unitDurationMinutes: 40, unitPriceAmount: 400, quantity: 1, serviceType: '手部', countsTowardMembership: true },
    { serviceId: '00000000-0000-4000-8000-000000000010', unitDurationMinutes: 10, quantity: 1 },
  ],
  totalDurationMinutes: 70,
};

test('primary-tech-only settlement: two portions use stored 30-minute unit snapshot, not title or current catalog', () => {
  const preview = calculate({
    booking,
    group: {
      totalDurationMinutes: 70,
      participants: [
        { technicianId: 'main-tech', technicianName: '主要技師', isPrimaryTechnician: true, storeServiceMinutes: 10, items: [
          { serviceId: 'a', serviceTitle: '腳40', unitDurationMinutes: 30, unitPriceAmount: 300, quantity: 2 },
        ] },
        { technicianId: 'second-tech', technicianName: '其他技師', isPrimaryTechnician: false, storeServiceMinutes: 10, items: [
          { serviceId: 'b', serviceTitle: '手部服務', unitDurationMinutes: 40, unitPriceAmount: 400, quantity: 1 },
        ] },
      ],
    },
    services: [
      { serviceId: 'a', durationMinutes: 40, serviceType: '腳底' },
      { serviceId: 'b', durationMinutes: 40, serviceType: '手部' },
    ],
    types: [{ name: '腳底', rewardMinutesPerPoint: 30, rewardPointCardId: 'reward-card', rewardPointCardTitle: '足部點卡' }],
  });
  assert.equal(preview.serviceMinutes, 60, 'only primary technician receives membership minutes');
  assert.equal(preview.allServiceMinutes, 100, 'all participants still appear in service totals');
  assert.equal(preview.totalAmount, 1000, 'all participants are included in gross service amount');
  assert.equal(preview.scheduleMinutes, 70, 'schedule is not confused with aggregate member time');
  assert.equal(preview.totalRewardPoints, 2);
  assert.equal(preview.people.length, 2);
  assert.equal(preview.people[0].items[0].unitMinutes, 30);
  assert.equal(preview.people[0].items[0].quantity, 2);
  assert.equal(preview.people[0].items[0].subtotalAmount, 600);
  assert.equal(preview.people[1].eligibleMinutes, 0);
  assert.equal(preview.people[1].items[0].isEligible, false);
  assert.equal(preview.hasDurationDifference, true, 'catalog edits must not silently change historical item minutes');
});

test('catalog-only item does not inflate minutes or points, and store minutes are excluded', () => {
  const preview = calculate({
    booking: { items: booking.items.slice(0, 1) },
    group: { participants: [{
      technicianId: 'second-tech', items: [{ serviceId: 'a', unitDurationMinutes: 30, unitPriceAmount: 300, quantity: 2 }], storeServiceMinutes: 10,
    }] },
    services: [{ serviceId: 'a', durationMinutes: 40, serviceType: '腳底' }],
  });
  assert.equal(preview.serviceMinutes, 0);
  assert.equal(preview.totalRewardPoints, 0);
  assert.equal(preview.allServiceMinutes, 60);
});

test('zero-minute snapshots do not fall back to current catalog service minutes', () => {
  const preview = calculate({
    booking: { items: [] },
    group: { participants: [{
      technicianId: 'main-tech', isPrimaryTechnician: true,
      items: [{ serviceId: 'a', unitDurationMinutes: 0, unitPriceAmount: 0, quantity: 1 }],
    }] },
    services: [{ serviceId: 'a', durationMinutes: 40, priceAmount: 500 }],
  });
  assert.equal(preview.serviceMinutes, 0);
  assert.equal(preview.totalAmount, 0);
});

test('missing participant details are recognized as unsafe for settlement confirmation', () => {
  const preview = calculate({ booking, group: { participants: [] } });
  assert.equal(preview.hasParticipantDetails, false);
  assert.equal(preview.serviceMinutes, 0);
  assert.match(source, /preview\.hasParticipantDetails \? '' : 'disabled'/);
  assert.match(source, /if \(!preview\.hasParticipantDetails\) return;/);
});

test('completion preview keeps only booking details, booked items, and ticket usage', () => {
  assert.match(source, /id="bookingCompletionInfoTitle"[^>]*>.*預約資料/);
  assert.match(source, /id="bookingCompletionItemsTitle"[^>]*>.*預約項目/);
  assert.match(source, /id="bookingCompletionTicketsTitle"[^>]*>.*票券使用資料/);
  assert.match(source, /item\.unitMinutes.*分鐘／份.*item\.quantity.*item\.subtotalMinutes/);
  assert.match(source, /formatMoney\(item\.unitPrice\)/);
  assert.match(source, /formatMoney\(item\.subtotalAmount\)/);
  assert.match(source, /booking\.memberNote/);
  assert.match(source, /person\.memberNote/);
  assert.match(source, /bookingContactName\(booking\)/);
  assert.match(source, /data-business-requires="booking points\|events"/);
  assert.doesNotMatch(source.slice(source.indexOf('  function openCompletionPreview('), source.indexOf('  async function bookingRiskRequest(')), /將計入會員時間（主要技師）|預估自動集點|Point rewards/);
  assert.match(source, /if \(!preview\.hasParticipantDetails\) return;/);
  assert.match(source, /expectedUpdatedAt: booking\.updatedAt/);
  assert.match(source, /operationsRequest\('admin\.booking\.status\.complete'/);
});

test('completion review styles target the body-mounted modal and preserve responsive layout', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'admin/booking-panel.css'), 'utf8');
  assert.match(source, /document\.body\.appendChild\(modal\)/);
  assert.match(css, /#bookingAdminCrudModal \.booking-completion-preview-section/);
  assert.match(css, /#bookingAdminCrudModal \.booking-completion-preview-person/);
  assert.match(css, /#bookingAdminCrudModal \.booking-completion-preview-benefit-row/);
  assert.match(css, /@media\(max-width:640px\)/);
  assert.match(css, /var\(--theme-surface-raised/);
  assert.doesNotMatch(css, /^#bookingPanel \.booking-completion-preview/m);
});


function render({ booking: value, group, services = [], types = [], primaryTechnicianId = 'main-tech', adminNote = '管理端補充' }) {
  const start = source.indexOf('  function openCompletionPreview(');
  const end = source.indexOf('\n  async function bookingRiskRequest(', start);
  assert.ok(start >= 0 && end > start);
  const documentBody = {
    innerHTML: '',
    querySelector() { return { querySelector() { return { addEventListener() {} }; }, addEventListener() {} }; },
  };
  const element = { bookingAdminCrudModalTitle: { textContent: '' }, bookingAdminCrudModalBody: documentBody };
  const escapeHtml = (input) => String(input ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  const context = {
    els: element,
    window: {},
    state: { booking: { groups: { [value.bookingId]: group } } },
    completionPreviewData: () => calculate({ booking: value, group, services, types, primaryTechnicianId }),
    escapeHtml,
    bookingContactName: () => '陳先生',
    formatMoney: (number) => 'NT$' + Number(number),
    bookingBenefitDisplayTitle: (benefit) => benefit.title,
    bookingBenefitKindLabel: (benefit) => benefit.kind,
    closeModal() {},
    showModal() {},
  };
  vm.runInNewContext('(' + source.slice(start, end).trim() + ')', context)(value, adminNote);
  return { html: documentBody.innerHTML, title: element.bookingAdminCrudModalTitle.textContent };
}

test('real settlement renderer shows three readable sections, per-person totals, contact and escaped notes', () => {
  const result = render({
    booking: {
      ...booking, bookingId: 'test-booking', memberDisplayName: '小胖', memberCode: 'M001',
      bookingDate: '2026-11-09', startTime: '13:00', endTime: '14:10',
      memberNote: '<私人備註>', contactPhone: '09xx-xxx-xxx',
    },
    group: { participants: [
      { technicianId: 'main-tech', technicianName: 'A 技師', memberNote: '<第一位個別備註>', isPrimaryTechnician: true, items: [
        { serviceId: 'a', serviceTitle: '腳40', unitDurationMinutes: 30, unitPriceAmount: 300, quantity: 2 },
      ] },
      { technicianId: 'secondary', technicianName: 'B 技師', memberNote: '<第二位個別備註>', items: [
        { serviceId: 'b', serviceTitle: '手部服務', unitDurationMinutes: 40, unitPriceAmount: 400, quantity: 1 },
      ] },
    ] },
    services: [{ serviceId: 'a', durationMinutes: 40 }, { serviceId: 'b', durationMinutes: 40 }],
    adminNote: '<管理備註>',
  });
  assert.match(result.title, /完成結算預覽/);
  assert.match(result.html, /30 分鐘／份 × 2 份 = <strong>60 分鐘<\/strong>/);
  assert.match(result.html, /NT\$300 × 2/);
  assert.match(result.html, /NT\$600/);
  assert.match(result.html, /NT\$400/);
  assert.match(result.html, /B 技師/);
  assert.match(result.html, /預約資料/);
  assert.match(result.html, /預約項目/);
  assert.match(result.html, /票券使用資料/);
  assert.match(result.html, /小計/);
  assert.match(result.html, /服務總金額（未扣優惠）/);
  assert.doesNotMatch(result.html, /預估自動集點|將計入會員時間/);
  assert.match(result.html, /60 分鐘/);
  assert.match(result.html, /NT\$1000/);
  assert.match(result.html, /&lt;私人備註&gt;/);
  assert.match(result.html, /&lt;管理備註&gt;/);
  assert.match(result.html, /&lt;第一位個別備註&gt;/);
  assert.match(result.html, /&lt;第二位個別備註&gt;/);
  assert.doesNotMatch(result.html, /<私人備註>|<管理備註>/);
  assert.match(result.html, /快照分鐘數不同於目前項目設定/);
  assert.doesNotMatch(result.html, /type="submit" disabled/);
});

test('renderer blocks confirmation when one participant is missing item details', () => {
  const result = render({
    booking: { ...booking, bookingId: 'test-missing' },
    group: { participants: [
      { technicianId: 'main-tech', isPrimaryTechnician: true, items: [
        { serviceId: 'a', unitDurationMinutes: 30, unitPriceAmount: 300, quantity: 2 },
      ] },
      { technicianId: 'other', items: [] },
    ] },
  });
  assert.match(result.html, /請關閉畫面並重新同步預約資料後再結算/);
  assert.match(result.html, /type="submit" disabled/);
});


test('booking bootstrap exposes immutable classification and eligible flag from booking_items', () => {
  const api = fs.readFileSync(path.join(__dirname, '..', 'supabase/functions/booking-api/index.ts'), 'utf8');
  assert.match(api, /serviceType: String\(row\.service_type \|\| ""\)/);
  assert.match(api, /countsTowardMembership: Boolean\(row\.counts_toward_membership\)/);
  assert.match(api, /select\("booking_id,service_id,service_title,service_type,counts_toward_membership,unit_duration_minutes,unit_price_amount,quantity"\)/);
});

test('legacy service classifications remain authoritative after catalog type and eligibility changes', () => {
  const preview = calculate({
    booking: { items: [{
      serviceId: 'a', serviceTitle: '舊服務', serviceType: '原類型',
      countsTowardMembership: false, unitDurationMinutes: 30, unitPriceAmount: 300, quantity: 2,
    }] },
    group: { participants: [{
      technicianId: 'main-tech', isPrimaryTechnician: true,
      items: [{ serviceId: 'a', unitDurationMinutes: 30, unitPriceAmount: 300, quantity: 2 }],
    }] },
    services: [{ serviceId: 'a', durationMinutes: 40, serviceType: '新類型', countsTowardMembership: true }],
    types: [{ name: '新類型', rewardMinutesPerPoint: 30, rewardPointCardId: 'new-reward' }],
  });
  assert.equal(preview.allServiceMinutes, 60);
  assert.equal(preview.serviceMinutes, 0, 'a historical ineligible item must not be newly eligible');
  assert.equal(preview.totalRewardPoints, 0, 'catalog edits must not grant retroactive points');
  assert.equal(preview.people[0].items[0].serviceType, '原類型');
  assert.equal(preview.people[0].items[0].countsTowardMembership, false);
});


test('saved occupied slot does not change when current store reserved minutes change', () => {
  const preview = calculate({
    booking: { totalDurationMinutes: 70, items: [
      { serviceId: 'a', unitDurationMinutes: 60, quantity: 1, serviceType: '腳底', countsTowardMembership: true },
    ] },
    group: {
      totalDurationMinutes: 80, // group-details recomputes from *current* store reserve 20
      participants: [{
        technicianId: 'main-tech', isPrimaryTechnician: true, storeServiceMinutes: 20,
        items: [{ serviceId: 'a', unitDurationMinutes: 60, quantity: 1, unitPriceAmount: 600 }],
      }],
    },
  });
  assert.equal(preview.allServiceMinutes, 60);
  assert.equal(preview.serviceMinutes, 60);
  assert.equal(preview.scheduleMinutes, 70, 'persisted booking duration wins over mutable group reconstruction');
  assert.equal(preview.hasStoreReserveDifference, true);
  assert.match(source, /預約占用時間依建立預約時保存的分鐘及原時段/);
});

test('linked primary friend is the normal award recipient; unavailable friend cannot silently give owner normal rewards',()=>{
  const group={normalRewardFriend:{position:2,name:'合成同行好友',eligible:true},participants:[
    {technicianId:'other',items:[{serviceId:'b',unitDurationMinutes:40,unitPriceAmount:400,quantity:1}]},
    {technicianId:'main-tech',friendName:'合成同行好友',items:[{serviceId:'a',unitDurationMinutes:30,unitPriceAmount:300,quantity:2}]}
  ]};
  const types=[{name:'腳底',rewardMinutesPerPoint:30,rewardPointCardId:'reward',rewardPointCardTitle:'測試卡'}];
  const eligible=calculate({booking,group,types});
  assert.equal(eligible.serviceMinutes,60);assert.equal(eligible.totalRewardPoints,2);
  assert.equal(eligible.people[0].eligibleMinutes,0);assert.equal(eligible.people[1].eligibleMinutes,60);
  const markup=render({booking:{...booking,bookingId:'test-booking',memberDisplayName:'預約本人'},group,types}).html;
  assert.match(markup,/正常獎勵會員<\/dt><dd>合成同行好友/);
  assert.match(markup,/預約本人不取得該服務的獎勵或同行加成/);
  const disabled={...group,normalRewardFriend:{...group.normalRewardFriend,eligible:false}};
  const zero=calculate({booking,group:disabled,types});
  assert.equal(zero.serviceMinutes,0);assert.equal(zero.totalRewardPoints,0);
});

function correctionText(quote) {
  const begin=source.indexOf('  function completedCorrectionPreview(');
  const end=source.indexOf('\n  function openCompletedBookingModal(',begin);
  assert.ok(begin>=0&&end>begin,'use the same correction preview as the merchant and native root editor');
  return vm.runInNewContext('('+source.slice(begin,end).trim()+')',{
    clientError:(code,message)=>Object.assign(new Error(message),{code})
  })(quote,'owner');
}

test('AC505-CORRECTION-01 frozen companion times and points stay together when the preview order changes',()=>{
  const a={memberId:'hiddenB',participantId:'person2',serviceMinutes:60};
  const b={memberId:'hiddenC',participantId:'person3',serviceMinutes:0};
  const quote={before:{serviceMinutes:30,additionalNormalRewards:[a,b]},
    after:{serviceMinutes:30,additionalNormalRewards:[{...b,serviceMinutes:45},{...a,serviceMinutes:0}]},
    serviceMinutesDelta:0,companionBookingBonusMinutesDelta:-6,
    pointDeltas:[{memberId:b.memberId,cardTitle:'另一張',delta:1},{memberId:a.memberId,cardTitle:'合成卡',delta:-2}]};
  const original=JSON.stringify(quote),text=correctionText(quote);
  assert.ok(text.includes('服務對象的會員服務時間：30 → 30 分鐘（差額 +0）'));
  assert.ok(text.includes('同行會員 1 的會員服務時間：60 → 0 分鐘（差額 -60）'));
  assert.ok(text.includes('同行會員 2 的會員服務時間：0 → 45 分鐘（差額 +45）'));
  assert.ok(text.includes('同行會員 1 · 合成卡：-2 點'));
  assert.ok(text.includes('同行會員 2 · 另一張：+1 點'));
  assert.ok(text.includes('好友同行服務時數加成：-6 分鐘'));
  assert.doesNotMatch(text,/hiddenB|hiddenC|person2|person3|owner/);
  assert.equal(JSON.stringify(quote),original,'do not alter the quote submitted for verification');
});

test('AC505-CORRECTION-02 incomplete, duplicate or mismatched companion rows cannot be confirmed',()=>{
  const row={memberId:'hiddenB',participantId:'person2',serviceMinutes:60};
  for(const rows of [null,undefined,{},[],[null],[{...row,memberId:'different'}],[{...row,participantId:'person4'}],
    [{...row,serviceMinutes:-1}],[{...row,serviceMinutes:'60'}],[row,row],[row,{...row,memberId:'other'}]]){
    const before=rows?.length===2?[row,{...row,memberId:'other',participantId:'other-person'}]:[row];
    assert.throws(()=>correctionText({before:{serviceMinutes:30,additionalNormalRewards:before},
      after:{serviceMinutes:30,additionalNormalRewards:rows},serviceMinutesDelta:0}),{code:'API_RESPONSE_ERROR'});
  }
});

test('AC505-CORRECTION-03 older single-recipient adjustments keep the original booking and friend attribution',()=>{
  const text=correctionText({before:{serviceMinutes:60,friendRewardMinutes:6},after:{serviceMinutes:30,friendRewardMinutes:3},
    serviceMinutesDelta:-30,friendBookingBonusMinutesDelta:-3,pointDeltas:[{memberId:'owner',cardTitle:'卡片',delta:-1}]});
  assert.equal(text,'服務對象的會員服務時間：60 → 30 分鐘（差額 -30）\n代預約會員的獎勵時間：6 → 3 分鐘\n預約會員 · 卡片：-1 點\n好友預約服務時數加成：-3 分鐘');
});
