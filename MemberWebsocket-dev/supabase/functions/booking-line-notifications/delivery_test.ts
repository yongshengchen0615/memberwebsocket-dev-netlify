import { frontdeskRouteForStore } from './booking-actions.ts';
import { buildBookingFlexMessage, deliver } from './delivery.ts';
import { adminQuotaDiagnostic, adminRateLimit, retryDelay } from './admin-quota.ts';
import { sharedFrontdeskDeliveryJob, sharedFrontdeskOperationsNotice } from './shared-frontdesk-notice.mjs';
import { deliverTechnicianBookingNotice } from './technician-notice.mjs';
import { scope, memberSystemFooter } from '../_shared/business-scope.ts';


Deno.test('AC-FMR-006: admin and member modification decisions have distinct Flex headings and push previews',()=>{
 const booking_id='22222222-2222-4222-8222-222222222222';
 const base={
   id:'11111111-1111-4111-8111-111111111111',booking_id,
   recipient:'U'+'a'.repeat(32),attempt_count:1,event_key:booking_id+':confirmed:2026-11-25'
 };
 const body=['預約人：測試會員','營業日：2026/11/25',
   '時段：2026/11/25 10:00–2026/11/25 11:00（台北時間）',
   '第一位預約','預約項目：肩頸30','個別時間：30 分鐘','個別金額：NT$1,000','預約技師：甲技師'].join('\n');
 for(const [channel,title] of [
  ['admin','櫃檯確認修改'],['admin','櫃檯拒絕修改'],
  ['member','確認修改預約'],['member','拒絕修改預約']
 ]){
  const message_text='【'+title+'】\n'+body;
  const flex=buildBookingFlexMessage({...base,channel,message_text});
  const header=JSON.stringify(flex.contents.header);
  assert(header.includes(title),channel+' '+title+' header');
  assert(flex.altText.startsWith(title),channel+' '+title+' push preview');
  assert(JSON.stringify(flex.contents.body).includes('肩頸30'),title+' preserves booking details');
 }
 const original=buildBookingFlexMessage({...base,channel:'member',message_text:'【預約確認】\n'+body});
 assert(original.altText.startsWith('預約確認'),'ordinary bookings retain original heading');
});

Deno.test('AC-FMR-007: admin modification rejection preserves special original and individual booking cards',()=>{
 const text=[
  '【櫃檯拒絕修改】','預約人：櫃檯人員','拒絕原因：修改後時段無法安排',
  '【原預約資料】','預約編號：22222222-2222-4222-8222-222222222222',
  '預約日期：2026-11-25','預約時間：10:00','原預約會員：王小姐','電話：0912345678',
  '預約人數：1 位','預約項目：肩頸30','預約技師：甲技師',
  '【個別預約資料】','第1位預約','預約項目：肩頸30',
  '預約技師：甲技師','個別備註：不加熱'
 ].join('\n');
 const flex=buildBookingFlexMessage({
  id:'11111111-1111-4111-8111-111111111111',
  booking_id:'22222222-2222-4222-8222-222222222222',
  event_key:'22222222-2222-4222-8222-222222222222:rejected:2026-11-25',
  recipient:'U'+'a'.repeat(32),channel:'admin',attempt_count:1,message_text:text
 });
 assert(flex.altText.startsWith('櫃檯拒絕修改｜'),'push preview must show modification decision');
 const body=JSON.stringify(flex.contents.body);
 assert(body.includes('不加熱')&&body.includes('甲技師'),'preserve per-person details in rejection');
 assert(body.includes('原預約'),'retain special admin-only original booking section');
});

Deno.test('AC-FMR-007: member modification rejection shows the saved rejection explanation',()=>{
 const text=['【拒絕修改預約】','預約人：王小姐','日期：2026/11/25',
  '時段：10:00–11:00','拒絕原因：修改後時段無法安排',
  '原因說明：請改選時間'].join('\n');
 const job={
  id:'11111111-1111-4111-8111-111111111111',
  booking_id:'22222222-2222-4222-8222-222222222222',
  recipient:'U'+'a'.repeat(32),channel:'member',attempt_count:1,
  event_key:'22222222-2222-4222-8222-222222222222:rejected:2026-11-25',
  message_text:text
 };
 const flex=buildBookingFlexMessage(job);
 assert(flex.altText.startsWith('拒絕修改預約'),'member receives modification rejection title');
 assert(JSON.stringify(flex.contents.body).includes('請改選時間'),'saved reason explanation must remain visible');
});

Deno.test('AC-MOD-003: frontdesk edit event always shows 修改預約, never a new booking', () => {
  const job = {
    id: '11111111-1111-4111-8111-111111111111',
    booking_id: '22222222-2222-4222-8222-222222222222',
    recipient: 'U' + 'a'.repeat(32), channel: 'frontdesk', attempt_count: 1,
    message_text: '【預約】\n預約人：測試會員\n日期：2026/11/25\n時段：10:00–11:00',
  };
  const modified = buildBookingFlexMessage({...job, event_key: job.booking_id + ':modified:42'});
  const created = buildBookingFlexMessage({...job, event_key: job.booking_id + ':created'});
  assert(JSON.stringify(modified.contents.header).includes('修改預約'), 'modified booking header');
  assert(modified.altText.startsWith('修改預約'), 'modified booking push preview');
  assert(!JSON.stringify(created.contents.header).includes('修改預約'), 'new booking must not be mislabelled');
});

Deno.test('frontdesk review opens the merchant queue, while cancellation and permissions stay scoped',()=>{
 const job={id:'11111111-1111-4111-8111-111111111111',recipient:'U'+'a'.repeat(32),message_text:'【預約】\n預約人：測試\n日期：2026/11/18',channel:'frontdesk',attempt_count:1,booking_id:'22222222-2222-4222-8222-222222222222'};
 const base='https://liff.line.me/2010999999-desk?business=shop-a';
 const detail=base+'&bookingId='+job.booking_id;
 const action=(job: Parameters<typeof buildBookingFlexMessage>[0])=>{
   const footer=buildBookingFlexMessage(job).contents.footer as {contents?:{action?:{label:string;uri:string}}[]} | undefined;
   return footer?.contents?.[0]?.action;
 };
 for(const [kind,title] of [['created','預約'],['modified:42','修改預約'],['modified:42','預約']]){
   const pending={...job,event_key:job.booking_id+':'+kind,message_text:job.message_text.replace('【預約】','【'+title+'】'),frontdeskUri:detail};
   const review=action({...pending,frontdeskCanReview:true});
   assert(review?.label==='查看所有預約'&&review?.uri===base,'review must use the real tenant LIFF and must not carry bookingId');
   assert(!action({...pending,frontdeskCanReview:false}),'notify-only must have no management action');
   assert(!action({...pending,frontdeskCanReview:true,frontdeskUri:'https://example.test/?business=shop-a'}),'non-LIFF routes are rejected');
 }
 for(const [kind,title] of [['cancel_requested:42','取消預約申請'],['cancelled:42','取消預約']]){
   const history=action({...job,event_key:job.booking_id+':'+kind,message_text:job.message_text.replace('【預約】','【'+title+'】'),frontdeskUri:detail,frontdeskCanReview:true});
   assert(history?.label==='查看所有預約'&&history?.uri===detail,'specific cancellation records retain their former link');
 }
});

Deno.test('AC-FD-001: frontdesk LINE card uses exactly the requested booking fields and start time', () => {
  const text = [
    '【預約】',
    '預約編號：00000000-0000-4000-8000-000000000001',
    '預約人：陳先生',
    '營業日：2026/11/20',
    '時段：2026/11/20 09:30–2026/11/20 10:30（台北時間）',
    '電話：+886900000000',
    '預約人數：1 位',
    '會員備註：不該出現在櫃檯通知',
    '管理端說明：僅限管理員閱讀',
    '',
    '第一位預約',
    '預約項目：身體60',
    '個別時間：60 分鐘',
    '個別金額：NT$2,500',
    '預約技師：10技師',
  ].join('\n');
  const notice = buildBookingFlexMessage({
    ...sampleJob, channel: 'frontdesk', message_text: text,
  });
  const body = notice.contents.body as Record<string, unknown>;
  const cards = body.contents as Array<Record<string, unknown>>;
  assert(cards.length === 2, 'frontdesk should show one booking summary and one participant card');
  assert(cards.every((card) => card.cornerRadius === '12px'), 'frontdesk should preserve its Flex card design');
  const visible = collectComponents(body).filter((item) => item.type === 'text')
    .map((item) => String(item.text));
  const expected = [
    '預約日期：2026-11-20', '預約時間：09:30',
    '預約人：陳先生', '電話：0900000000', '預約人數：1 位',
    '第一位預約', '預約項目：身體60', '預約技師：10技師',
  ];
  assert(JSON.stringify(visible) === JSON.stringify(expected),
    'frontdesk message content and order must exactly match the requested eight lines');
  assert(notice.altText.includes('預約日期：2026-11-20') && notice.altText.includes('預約時間：09:30'),
    'LINE push preview must use the same normalized date and start time as the frontdesk card');
  assert(!notice.altText.includes('10:30') && !notice.altText.includes('2026/11/20'),
    'LINE push preview must not show the original time range or slash-formatted date');
  const serialized = JSON.stringify(notice);
  for (const prohibited of ['個別時間', '個別金額', 'NT$2,500', '會員備註', '管理端說明', '不該出現', '僅限管理員', '預約編號']) {
    assert(!serialized.includes(prohibited), `frontdesk must not include unrelated private field: ${prohibited}`);
  }
});


Deno.test('AC-LPH-005: LINE Flex cards format Taiwan mobile across admin, member, frontdesk and reminders', () => {
  const mobile = '+886912345678';
  for (const [channel, title] of [
    ['admin', '預約'], ['member', '預約確認'],
    ['frontdesk', '預約'], ['member', '預約提醒'],
    ['member', '拒絕修改預約'], ['admin', '修改預約'],
  ]) {
    const source = [
      '【' + title + '】',
      '預約人：測試會員',
      '日期：2026/11/25',
      '時段：10:00–11:00',
      '電話：' + mobile,
      '預約人數：1 位',
      '第一位預約',
      '預約項目：肩頸30',
      '預約技師：甲技師',
    ].join('\n');
    const job = { ...sampleJob, channel, message_text: source };
    const original = job.message_text;
    const card = buildBookingFlexMessage(job);
    const serialized = JSON.stringify(card);
    if (channel === 'member' && title === '預約確認') {
      // Confirmation intentionally omits phone, do not introduce extra private fields.
      assert(!serialized.includes('0912345678') && !serialized.includes(mobile),
        'member confirmation must retain its privacy-minimal layout');
    } else {
      assert(serialized.includes('0912345678'), 'display local mobile: ' + channel + '/' + title);
      assert(!serialized.includes(mobile), 'never expose country prefix in phone field: ' + channel + '/' + title);
    }
    assert(job.message_text === original, 'formatting must not mutate queued outbox payload');
  }
  const abroad = buildBookingFlexMessage({
    ...sampleJob, channel: 'member', message_text: '【預約提醒】\n電話：+819012345678',
  });
  assert(JSON.stringify(abroad).includes('+819012345678'), 'non-Taiwan numbers stay unchanged');
});

Deno.test('AC-LPH-006: LINE notification sender posts Flex phone as 09 without changing recipient', async () => {
  const booking = { ...sampleJob, channel: 'member',
    message_text: '【預約提醒】\n預約人：測試會員\n電話：+886912345678',
  };
  let pushed = '';
  const sent = await deliver(booking, 'test-token', async (_url, init) => {
    pushed = String(init?.body ?? '');
    return new Response('', { status: 200, headers: { 'x-line-request-id': 'synthetic-ok' } });
  });
  assert(sent.accepted, 'fake LINE sandbox response accepted');
  assert(pushed.includes('0912345678') && !pushed.includes('+886912345678'),
    'actual serialized LINE Flex delivery must use local 09 number');
  const body = JSON.parse(pushed);
  assert(body.to === booking.recipient, 'recipient cannot change');
  assert(body.messages.length === 1 && body.messages[0].type === 'flex', 'existing Flex contract remains');
});

Deno.test('AC-FD-002: multiple frontdesk participants remain ordered and isolated', () => {
  const text = [
    '【預約】', '預約人：王小姐', '日期：2026-11-21',
    '時段：09:30–11:30（台北時間）', '電話：0912345678', '預約人數：2 位',
    '', '第一位預約', '預約項目：身體60', '個別金額：NT$1,000',
    '預約技師：10技師', '', '第二位預約',
    '預約項目：肩頸30、頭部20', '預約技師：現場安排',
  ].join('\n');
  const card = buildBookingFlexMessage({ ...sampleJob, channel: 'frontdesk', message_text: text });
  const body = card.contents.body as Record<string, unknown>;
  const cards = body.contents as Array<Record<string, unknown>>;
  const groups = (cards[1].contents as Array<Record<string, unknown>>).filter((item) => item.type === 'box');
  assert(groups.length === 2, 'each person should have their own frontdesk group');
  const first = collectComponents(groups[0]).filter((c) => c.type === 'text').map((c) => c.text);
  const second = collectComponents(groups[1]).filter((c) => c.type === 'text').map((c) => c.text);
  assert(JSON.stringify(first) === JSON.stringify(['第一位預約', '預約項目：身體60', '預約技師：10技師']),
    'first participant must only include own service and technician');
  assert(JSON.stringify(second) === JSON.stringify(['第二位預約', '預約項目：肩頸30、頭部20', '預約技師：現場安排']),
    'second participant must only include own service and technician');
  const all = JSON.stringify(card.contents);
  assert(all.includes('預約日期：2026-11-21') && all.includes('預約時間：09:30'),
    'ISO dates and time ranges should normalize to booking date and start time');
  assert(!all.includes('NT$1,000'), 'frontdesk must not expose amount');
});

Deno.test('AC-FD-005: overnight appointment uses actual start date, not previous business day', () => {
  const messageText = [
    '【預約】',
    '預約人：陳先生',
    '營業日：2026/11/20',
    '時段：2026/11/21 00:30–2026/11/21 01:30（台北時間）',
    '電話：+886900000000',
    '預約人數：1 位',
    '',
    '第一位預約',
    '預約項目：身體60',
    '預約技師：10技師',
  ].join('\n');
  const message = buildBookingFlexMessage({ ...sampleJob, channel: 'frontdesk', message_text: messageText });
  const summary = JSON.stringify(message.contents.body);
  assert(summary.includes('預約日期：2026-11-21') && summary.includes('預約時間：00:30'),
    'frontdesk must show the real calendar date and start time for overnight appointments');
  assert(!summary.includes('預約日期：2026-11-20'),
    'the previous business day must never overwrite the appointment date');
  assert(message.altText.includes('預約日期：2026-11-21') && message.altText.includes('預約時間：00:30'),
    'LINE push preview must also use the real appointment start date');
  assert(!message.altText.includes('2026-11-20') && !message.altText.includes('01:30'),
    'LINE push preview must not include prior business day or end time');
});

Deno.test('AC-FD-003: frontdesk legacy services and unknown schedules are safely represented', () => {
  const legacy = buildBookingFlexMessage({
    ...sampleJob, channel: 'frontdesk',
    message_text: ['【修改預約】', '日期：2026/11/20', '預約人：王小姐', '電話：0912345678',
      '預約人數：1 位', '預約項目：', '身體60'].join('\n'),
  });
  const text = JSON.stringify(legacy.contents.body);
  assert(text.includes('預約日期：2026-11-20') && text.includes('預約時間：—'),
    'missing time must remain unknown rather than fabricated');
  assert(text.includes('第一位預約') && text.includes('預約項目：身體60') && text.includes('預約技師：現場安排'),
    'legacy aggregate service must remain visible with honest technician fallback');
  const fallback = buildBookingFlexMessage({ ...sampleJob, channel: 'frontdesk', message_text: '預約資料已更新，請查看最新預約。' });
  assert(JSON.stringify(fallback.contents.body).includes('預約資料已更新'),
    'unrecognized legacy messages must still provide a visible fallback');
});

Deno.test('AC-FD-004: member and admin formats do not inherit the compact frontdesk-only card', () => {
  for (const channel of ['member', 'admin']) {
    const notice = buildBookingFlexMessage({
      ...sampleJob, channel,
      message_text: sampleJob.message_text.replace('【預約確認】', '【預約】'),
    });
    const text = JSON.stringify(notice.contents.body);
    assert(text.includes('會員備註') && text.includes('希望加強肩頸') && text.includes('個別金額'),
      `${channel} should retain its established details outside frontdesk`);
    assert(!text.includes('預約日期：2026-09-15'), `${channel} must not use the frontdesk-only date label`);
  }
});

Deno.test('AC-BPN-001: admin, member and frontdesk display only the matching participant notes', () => {
  const raw = [
    '【預約確認】', '預約人：測試會員', '營業日：2026/11/21',
    '時段：2026/11/21 09:30–2026/11/21 11:30（台北時間）',
    '電話：+886900000000', '預約人數：3 位',
    '', '第一位預約', '預約項目：身體60', '預約技師：甲技師',
    '個別備註：第一位需要安靜',
    '', '第二位預約', '預約項目：肩頸30', '預約技師：乙技師',
    '個別備註：第二位力道較輕',
    '', '第三位預約', '預約項目：足底40', '預約技師：現場安排',
  ].join('\n');
  for (const channel of ['admin', 'member', 'frontdesk']) {
    const msg = buildBookingFlexMessage({...sampleJob, channel, message_text: raw});
    const cards = ((msg.contents.body as Record<string, unknown>).contents as Array<Record<string, unknown>>);
    const groups = collectComponents(cards).filter(item =>
      item.type === 'text' && typeof item.text === 'string' && String(item.text).includes('個別備註'));
    assert(groups.length === 2, channel + ': should show only non-empty individual notes');
    const all = JSON.stringify(msg.contents.body);
    for (const note of ['第一位需要安靜', '第二位力道較輕']) {
      assert(all.includes(note), channel + ': note should not be dropped');
    }
    if (channel === 'frontdesk') {
      const sections = cards[1].contents as Array<Record<string, unknown>>;
      const perPerson = sections.filter(section => section.type === 'box');
      assert(perPerson.length === 3, 'frontdesk must retain all participant groups');
      const expected = [
        ['第一位需要安靜', '第二位力道較輕'],
        ['第二位力道較輕', '第一位需要安靜'],
        ['', '第一位需要安靜'],
      ];
      perPerson.forEach((person, index) => {
        const serialized = JSON.stringify(person);
        if (expected[index][0]) assert(serialized.includes(expected[index][0]), 'own note required');
        assert(!serialized.includes(expected[index][1]), 'other participant note must never leak');
        if (index === 2) assert(!serialized.includes('個別備註'), 'empty note must be omitted');
      });
    } else {
      const participant = cards.find(card => JSON.stringify(card).includes('每位預約明細') ||
        JSON.stringify(card).includes('第一位'));
      assert(!!participant, channel + ': person details card must remain visible');
      const sections = (participant!.contents as Array<Record<string, unknown>>).filter(x => x.type === 'box');
      assert(sections.length === 3, channel + ': 3 participant groups required');
      sections.forEach((person, index) => {
        const serialized = JSON.stringify(person);
        assert(index === 0 ? serialized.includes('第一位需要安靜') : !serialized.includes('第一位需要安靜'),
          'first note must stay with first person');
        assert(index === 1 ? serialized.includes('第二位力道較輕') : !serialized.includes('第二位力道較輕'),
          'second note must stay with second person');
        if (index === 2) assert(!serialized.includes('個別備註'), 'third note should be absent');
      });
    }
  }
});

Deno.test('AC-BPN-002: legacy and empty per-person notes must not add placeholders', () => {
  for (const channel of ['admin', 'member', 'frontdesk']) {
    const baseline = buildBookingFlexMessage({ ...sampleJob, channel });
    const content = JSON.stringify(baseline.contents.body);
    assert(!content.includes('個別備註'), 'old job without notes must remain visually identical');
    const empty = buildBookingFlexMessage({
      ...sampleJob, channel,
      message_text: sampleJob.message_text + '\n個別備註：',
    });
    assert(!JSON.stringify(empty.contents.body).includes('個別備註'),
      'blank per-person note must not render');
  }
});

Deno.test('AC-BPN-003: member cancellation request title is 預約取消 in frontdesk only', () => {
  const original = ['【取消預約申請】', '預約人：測試會員', '營業日：2026/11/21',
    '時段：2026/11/21 09:30–2026/11/21 10:30（台北時間）',
    '電話：+886900000000', '預約人數：1 位',
    '', '第一位預約', '預約項目：身體60', '預約技師：甲技師',
    '個別備註：需要安靜'].join('\n');
  const headings = [
    ['frontdesk', '預約取消'], ['admin', '取消預約申請'], ['member', '取消預約申請'],
  ];
  for (const [channel, title] of headings) {
    const card = buildBookingFlexMessage({ ...sampleJob, channel, message_text: original });
    const header = collectComponents(card.contents.header).find(x => x.text === title);
    assert(!!header, channel + ': cancellation heading mismatch');
    assert(channel !== 'frontdesk' || (card.altText.startsWith('預約取消｜')
      && !card.altText.startsWith('取消預約申請')),
      'frontdesk LINE push preview must share the new heading');
    assert(JSON.stringify(card.contents.body).includes('需要安靜'),
      'cancellation request must preserve participant note');
  }
});

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function collectComponents(value: unknown): Array<Record<string, unknown>> {
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  const collected: Array<Record<string, unknown>> = [record];
  for (const child of Object.values(record)) {
    if (Array.isArray(child)) {
      for (const item of child) collected.push(...collectComponents(item));
    } else if (child && typeof child === 'object') {
      collected.push(...collectComponents(child));
    }
  }
  return collected;
}

const sampleJob = {
  id: '11111111-1111-4111-8111-111111111111',
  recipient: `U${'a'.repeat(32)}`,
  message_text: [
    '【預約確認】',
    '預約人：王小姐',
    '日期：2026/09/15',
    '時段：10:00–11:00（台北時間）',
    '電話：0912345678',
    '預約人數：2 位',
    '會員備註：希望加強肩頸',
    '管理端說明：已安排安靜區域',
    '',
    '第一位預約',
    '預約項目：腳底40',
    '預約技師：10',
    '',
    '第二位預約',
    '預約項目：肩頸30、頭部20',
    '預約技師：現場安排',
  ].join('\n'),
  channel: 'member',
  attempt_count: 1,
};


Deno.test('AC-MLN-001: admin-configured multiline pending notice stays one paragraph, not multiple headings', () => {
  const paragraphs = ['🎀預約注意事項', '請準時抵達，感謝配合。', '請注意：如需改期請聯絡店家。'];
  const card = buildBookingFlexMessage({
    ...sampleJob, channel: 'member',
    message_text: [
      '【預約申請】',
      '狀態：等待管理員確認預約',
      '日期：2026/11/25',
      '時段：2026/11/25 09:30–2026/11/25 10:30（台北時間）',
      '預約人：王小姐',
      ...paragraphs.map(line => '提醒事項：' + line),
    ].join('\n'),
  });
  const components = collectComponents(card.contents.body);
  const visibleText = components.filter(c => c.type === 'text').map(c => String(c.text || ''));
  assert(visibleText.filter(t => t === paragraphs.join('\n')).length === 1,
    'all merchant-entered pending notice lines must appear in one wrapping text component');
  assert(!visibleText.includes('提醒事項'), 'merchant notice must not create one label/heading per line');
  assert(visibleText.includes('等待管理員確認預約'), 'pending status must remain visible');
  assert(visibleText.includes('2026/11/25') && card.altText.includes('預約申請'),
    'booking schedule and official message title must remain intact');
});

Deno.test('AC-MLN-002: multiline rejection template renders as prose, never separate field headings', () => {
  const paragraphs = ['很抱歉，本次預約未通過。', '', '請注意：請重新選擇預約時間。', '感謝您的理解與配合。'];
  const card = buildBookingFlexMessage({
    ...sampleJob, channel: 'member',
    message_text: [
      '【預約未通過】',
      '日期：2026/11/25',
      '時段：09:30–10:30（台北時間）',
      '預約人：王小姐',
      '拒絕原因：現場時段衝突',
      ...paragraphs,
    ].join('\n'),
  });
  const components = collectComponents(card.contents.body);
  const visibleText = components.filter(c => c.type === 'text').map(c => String(c.text || ''));
  assert(visibleText.includes(paragraphs.join('\n')),
    'all custom rejection lines, including colon punctuation, must stay in one text paragraph');
  assert(!visibleText.includes('說明') && !visibleText.includes('請注意'),
    'custom text must not be misread as multiple field labels');
  assert(visibleText.includes('現場時段衝突'), 'rejection reason must remain a structured field');
  assert(card.altText.includes('預約未通過'), 'rejection event identity must remain intact');
});


Deno.test('AC-MLN-003: a pending notice without optional details never claims confirmation', () => {
  const card = buildBookingFlexMessage({
    ...sampleJob, channel: 'member', message_text: '【預約申請】',
  });
  const rendered = JSON.stringify(card.contents.body);
  assert(rendered.includes('已收到預約申請，請等待管理員確認。'),
    'pending fallback must preserve the pending lifecycle state');
  assert(!rendered.includes('預約已確認。'),
    'missing optional fields must not convert pending into confirmed');
});

Deno.test('booking notification builds a structured mobile-friendly Flex Message', () => {
  const message = buildBookingFlexMessage({...sampleJob,channel:'admin'});
  assert(message.type === 'flex', 'notification must be a Flex Message');
  assert(message.altText.includes('預約確認'), 'altText must describe the booking event');
  assert(message.altText.includes('2026/09/15'), 'altText must include the booking date');

  const body = message.contents.body as Record<string, unknown>;
  const cards = body.contents as Array<Record<string, unknown>>;
  assert(Array.isArray(cards) && cards.length === 3, 'schedule, details and services should render as separate cards');
  assert(cards.every((item) => item.type === 'box'), 'body sections should render as boxes');
  assert(cards.every((item) => item.cornerRadius === '12px'), 'body cards should use consistent rounded corners');

  const components = collectComponents(message.contents);
  assert(components.some((item) => item.text === '預約時間'), 'Flex body must highlight the booking schedule');
  assert(components.some((item) => item.text === '2026/09/15' && item.size === 'lg'), 'date should receive strong visual emphasis');
  assert(components.some((item) => item.text === '王小姐'), 'Flex body must include the booking contact');
  assert(components.some((item) => item.text === '希望加強肩頸'), 'Flex body must include the member note');
  assert(components.some((item) => item.text === '已安排安靜區域'), 'Flex body must include the admin note');
  assert(components.some((item) => item.text === '10:00–11:00（台北時間）'), 'Flex body must include the booking time');
  assert(components.some((item) => item.text === '第一位預約'), 'Flex body must identify the first participant');
  assert(components.some((item) => item.text === '第二位預約'), 'Flex body must identify the second participant');
  assert(components.some((item) => item.text === '腳底40'), 'Flex body must include the first participant services');
  assert(components.some((item) => item.text === '肩頸30、頭部20'), 'Flex body must keep participant services grouped');
  assert(components.some((item) => item.text === '10'), 'Flex body must include the selected technician');
  assert(components.some((item) => item.text === '現場安排'), 'Flex body must support on-site technician assignment');
  assert(components.some((item) => item.text === '會員系統'), 'Flex footer must use neutral branding outside a verified business scope');
});

Deno.test('confirmed member notification contains the booking summary without a detail button', () => {
  const message = buildBookingFlexMessage({
    ...sampleJob,
    booking_id: '30000000-0000-4000-8000-000000000001',
    benefits: { pointTickets: ['SECRET-OFFER'], eventTickets: [], tierActivities: [], tierLabel: 'SECRET-TIER' },
  });
  const serialized = JSON.stringify(message);
  assert(!serialized.includes('SECRET-OFFER') && !serialized.includes('SECRET-TIER'), 'offers and tier must not be rendered');
  assert(!serialized.includes('查看預約明細'), 'member confirmation must not render a detail button');
  assert(!serialized.includes('2010787602-sgiB0ETj'), 'member confirmation must not render a booking LIFF link');
  const footer = message.contents.footer as Record<string, unknown>;
  const buttons = collectComponents(footer).filter((item) => item.type === 'button');
  assert(buttons.length === 0, 'member confirmation must not have footer action buttons');
  assert(serialized.includes('2026/09/15') && serialized.includes('腳底40'), 'confirmation summary must remain visible');
});

Deno.test('member confirmation shows each participant with its own services and technician', () => {
  const message = buildBookingFlexMessage({
    ...sampleJob,
    booking_id: '30000000-0000-4000-8000-000000000001',
  });
  const body = message.contents.body as Record<string, unknown>;
  const cards = body.contents as Array<Record<string, unknown>>;
  assert(cards.length === 2, 'confirmation must show schedule and a per-participant card');
  const groups = (cards[1].contents as Array<Record<string, unknown>>)
    .filter((component) => component.type === 'box');
  assert(groups.length === 2, 'two people must render as two distinct groups');
  const first = collectComponents(groups[0]);
  const second = collectComponents(groups[1]);
  assert(first.some((component) => component.text === '第一位'), 'first group label must be 第一位');
  assert(first.some((component) => component.text === '預約項目'), 'first group must label the service');
  assert(first.some((component) => component.text === '腳底40'), 'first group must display the first service');
  assert(first.some((component) => component.text === '預約技師'), 'first group must label the technician');
  assert(first.some((component) => component.text === '10'), 'first group must display the assigned technician');
  assert(!first.some((component) => component.text === '肩頸30、頭部20'), 'first group must not leak second person services');
  assert(second.some((component) => component.text === '第二位'), 'second group label must be 第二位');
  assert(second.some((component) => component.text === '肩頸30、頭部20'), 'second group must display its own services');
  assert(second.some((component) => component.text === '現場安排'), 'second group must display its own technician');
  assert(!second.some((component) => component.text === '腳底40'), 'second group must not include first person services');
  const bodyComponents = collectComponents(body);
  assert(!bodyComponents.some((component) => component.text === '個別時間' || component.text === '個別金額'),
    'member confirmation should only contain service and technician per person');
  const footer = message.contents.footer as Record<string, unknown>;
  assert(!collectComponents(footer).some((component) => component.type === 'button'),
    'member confirmation must not restore the removed booking detail button');
});

Deno.test('member confirmation supports single and additional participants', () => {
  const firstOnly = sampleJob.message_text.split('\n\n第二位預約')[0].replace('預約人數：2 位', '預約人數：1 位');
  const threePeople = sampleJob.message_text + '\n\n第三位預約\n預約項目：精油按摩60\n預約技師：小林';
  for (const [messageText, expectedLabels] of [
    [firstOnly, ['第一位']],
    [threePeople, ['第一位', '第二位', '第三位']],
  ] as const) {
    const message = buildBookingFlexMessage({ ...sampleJob, message_text: messageText });
    const body = message.contents.body as Record<string, unknown>;
    const cards = body.contents as Array<Record<string, unknown>>;
    const groups = (cards[1].contents as Array<Record<string, unknown>>).filter((item) => item.type === 'box');
    const labels = groups.map((group) => ((group.contents as Array<Record<string, unknown>>)[0]).text);
    assert(JSON.stringify(labels) === JSON.stringify(expectedLabels),
      'confirmation group count and ordering must match participants');
    if (expectedLabels.length === 3) {
      const third = collectComponents(groups[2]);
      assert(third.some((item) => item.text === '精油按摩60'), 'third participant must have its own service');
      assert(third.some((item) => item.text === '小林'), 'third participant must have its own technician');
    }
  }
});

Deno.test('member legacy confirmation without participant sections retains service details', () => {
  const message = buildBookingFlexMessage({
    ...sampleJob,
    message_text: ['【預約確認】', '日期：2026/09/15', '時段：10:00–11:00', '預約項目：', '腳底40'].join('\n'),
  });
  assert(JSON.stringify(message.contents).includes('腳底40'), 'legacy confirmation must not lose services');
});

Deno.test('admin new booking notification shows only the copy button', () => {
  for (const bookingStatus of ['pending', 'confirmed']) {
    const copyText = '2026/09/15 10:00 王小姐 腳底40';
    const message = buildBookingFlexMessage({
      ...sampleJob,
      channel: 'admin',
      booking_id: '30000000-0000-4000-8000-000000000001',
    event_key: '30000000-0000-4000-8000-000000000001:created',
    adminCopyAllowed: true,
    adminCopyLiffId: '2010791619-local-admin',
    adminCopyBusiness: 'copy-shop',
      message_text: sampleJob.message_text.replace('【預約確認】', '【預約】'),
      copyText,
      adminCopyFrontdeskRoute:'https://liff.line.me/2010791619-desk?business=copy-shop',
      bookingStatus,
    });
    const footer = message.contents.footer as Record<string, unknown>;
    const buttons = collectComponents(footer).filter((item) => item.type === 'button');
    assert(buttons.length === 1, 'admin new booking must have exactly one action regardless of booking status');
    const action = buttons[0].action as Record<string, unknown>;
    assert(action.label === '複製預約資料', 'the sole admin action must be the copy button');
    assert(buttons[0].style === 'primary', 'copy button has the primary button appearance');
    assert(action.type === 'clipboard' && action.clipboardText === copyText+'\n\nhttps://liff.line.me/2010791619-desk?business=copy-shop', 'one action copies the booking and frontdesk entrance');
    assert(!JSON.stringify(message).includes('確認預約'), 'admin message must not offer inline confirmation');
    assert(!JSON.stringify(message).includes('開啟管理端／複製'), 'admin message must not show an extra admin link');
  }
});

Deno.test('admin copy action keeps the existing LIFF fallback for long text', () => {
  const message = buildBookingFlexMessage({
    ...sampleJob,
    channel: 'admin',
    booking_id: '30000000-0000-4000-8000-000000000001',
    event_key: '30000000-0000-4000-8000-000000000001:created',
    adminCopyAllowed: true,
    adminCopyLiffId: '2010791619-local-admin',
    adminCopyBusiness: 'copy-shop',
    message_text: sampleJob.message_text.replace('【預約確認】', '【預約】'),
    copyText: 'a'.repeat(1000),
    adminCopyFrontdeskRoute:'https://liff.line.me/2010791619-desk?business=copy-shop',
  });
  const footer = message.contents.footer as Record<string, unknown>;
  const buttons = collectComponents(footer).filter((item) => item.type === 'button');
  assert(buttons.length === 1, 'long copy text must still show only one button');
  const action = buttons[0].action as Record<string, unknown>;
  assert(action.label === '複製預約資料' && action.type === 'uri', 'long copy text should use the existing authenticated fallback');
  const uri = new URL(String(action.uri));
  assert(uri.hostname === 'liff.line.me' && uri.pathname === '/2010791619-local-admin', 'uses verified merchant admin entrance');
  assert(uri.searchParams.get('business') === 'copy-shop' && uri.searchParams.get('bookingAction') === 'copy', 'fallback is tenant-bound');
  assert(uri.searchParams.get('bookingId') === '30000000-0000-4000-8000-000000000001', 'opens only the intended linked booking');
});

Deno.test('legacy aggregate service notification remains compatible', () => {
  const message = buildBookingFlexMessage({
    ...sampleJob,
    message_text: [
      '【預約】',
      '預約人：王小姐',
      '日期：2026/09/15',
      '時段：10:00–11:00（台北時間）',
      '電話：0912345678',
      '預約項目：',
      '腳底40',
    ].join('\n'),
  });
  assert(JSON.stringify(message.contents).includes('腳底40'), 'legacy queued service details must still render');
});

Deno.test('legacy or unexpected booking text still uses a Flex fallback card', () => {
  const message = buildBookingFlexMessage({
    ...sampleJob,
    message_text: '預約狀態已更新，請查看最新資料。',
  });
  assert(message.type === 'flex', 'fallback notification must remain a Flex Message');
  const body = message.contents.body as Record<string, unknown>;
  const cards = body.contents as Array<Record<string, unknown>>;
  assert(cards.length === 1 && cards[0].cornerRadius === '12px', 'fallback should use the same card presentation');
  assert(JSON.stringify(message.contents).includes('預約狀態已更新'), 'fallback must preserve the original information');
});

Deno.test('delivery preserves LINE retry idempotency while sending Flex', async () => {
  let requestBodyText = '';
  let retryKey = '';

  const send = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    requestBodyText = String(init?.body || '{}');
    retryKey = new Headers(init?.headers).get('X-Line-Retry-Key') || '';
    return new Response('', { status: 200, headers: { 'x-line-request-id': 'req-123' } });
  }) as typeof fetch;

  const result = await deliver(sampleJob, 'test-channel-access-token', send);
  const requestBody = JSON.parse(requestBodyText) as { messages?: Array<Record<string, unknown>> };
  const messages = requestBody.messages;

  assert(result.accepted === true, 'successful LINE response must be accepted');
  assert(result.lineRequestId === 'req-123', 'LINE request id must be retained');
  assert(retryKey === sampleJob.id, 'outbox UUID must remain the LINE retry key');
  assert(Array.isArray(messages) && messages[0]?.type === 'flex', 'push payload must contain a Flex Message');
});


Deno.test('delivery marks 500 and 429 as retryable without changing the LINE retry key', async () => {
  const seenRetryKeys: string[] = [];
  const statuses = [500, 429];
  let call = 0;

  const send = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenRetryKeys.push(new Headers(init?.headers).get('X-Line-Retry-Key') || '');
    const status = statuses[call++] ?? 500;
    return new Response('', { status, headers: { 'x-line-request-id': 'req-' + status } });
  }) as typeof fetch;

  const first = await deliver(sampleJob, 'test-channel-access-token', send);
  const second = await deliver(sampleJob, 'test-channel-access-token', send);

  assert(first.accepted === false && first.retryable === true && first.status === 500,
    'HTTP 500 must remain retryable and unaccepted');
  assert(second.accepted === false && second.retryable === true && second.status === 429,
    'HTTP 429 must remain retryable and unaccepted');
  assert(seenRetryKeys.length === 2 && seenRetryKeys.every((value) => value === sampleJob.id),
    'every retry must reuse the same outbox UUID as X-Line-Retry-Key');
});

Deno.test('delivery can retry the same job after a transient failure and succeed exactly once', async () => {
  const seenRetryKeys: string[] = [];
  let attempt = 0;

  const send = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenRetryKeys.push(new Headers(init?.headers).get('X-Line-Retry-Key') || '');
    attempt += 1;
    return attempt === 1
      ? new Response('', { status: 503, headers: { 'x-line-request-id': 'req-failed' } })
      : new Response('', { status: 200, headers: { 'x-line-request-id': 'req-ok' } });
  }) as typeof fetch;

  const failed = await deliver(sampleJob, 'test-channel-access-token', send);
  const retried = await deliver(sampleJob, 'test-channel-access-token', send);

  assert(failed.accepted === false && failed.retryable === true && failed.status === 503,
    'transient failure must be eligible for retry');
  assert(retried.accepted === true && retried.retryable === false && retried.status === 200,
    'retry must be accepted when LINE recovers');
  assert(retried.lineRequestId === 'req-ok', 'successful retry must retain the final LINE request id');
  assert(seenRetryKeys.length === 2 && seenRetryKeys[0] === sampleJob.id && seenRetryKeys[1] === sampleJob.id,
    'failure and retry must use the identical LINE retry key');
});

Deno.test('LINE duplicate retry acknowledgement 409 is treated as accepted only with accepted request id', async () => {
  const accepted409 = (async () =>
    new Response('', {
      status: 409,
      headers: { 'x-line-accepted-request-id': 'accepted-original' },
    })) as typeof fetch;
  const plain409 = (async () =>
    new Response('', {
      status: 409,
      headers: { 'x-line-request-id': 'duplicate-without-acceptance' },
    })) as typeof fetch;

  const deduplicated = await deliver(sampleJob, 'test-channel-access-token', accepted409);
  const rejectedDuplicate = await deliver(sampleJob, 'test-channel-access-token', plain409);

  assert(deduplicated.accepted === true && deduplicated.retryable === false && deduplicated.status === 409,
    'LINE 409 with accepted-request-id must count as the original push having been accepted');
  assert(deduplicated.lineRequestId === 'accepted-original',
    'deduplicated retry must keep the accepted request id for audit');
  assert(rejectedDuplicate.accepted === false && rejectedDuplicate.retryable === false && rejectedDuplicate.status === 409,
    'plain 409 without accepted-request-id must not be reported as delivered');
});

Deno.test('transport exception stays retryable and never exposes the channel access token', async () => {
  const send = (async () => {
    throw new Error('simulated network failure');
  }) as typeof fetch;

  const result = await deliver(sampleJob, 'test-channel-access-token', send);

  assert(result.accepted === false && result.retryable === true && result.status === null,
    'network failure must be retryable without a fake HTTP status');
  assert(result.lineRequestId === '', 'network failure must not fabricate a LINE request id');
});

Deno.test('AC-004: only admin LINE shows booking IDs, including fallback and alt text', () => {
  const id = '10000000-0000-4000-8000-000000000030';
  const raw = [
    '【預約】', '預約編號：' + id, '原預約編號：' + id,
    '新增預約編號：' + id, '預約人：櫃檯人員',
    '日期：2026/11/21', '時段：2026/11/21 10:00',
  ].join('\n');
  for (const channel of ['member', 'frontdesk']) {
    const message = buildBookingFlexMessage({ ...sampleJob, channel, message_text: raw });
    assert(!JSON.stringify(message).includes(id), channel + ' must hide the booking ID everywhere');
  }
  const admin = buildBookingFlexMessage({ ...sampleJob, channel: 'admin', message_text: raw });
  assert(JSON.stringify(admin).includes(id), 'admin keeps the booking ID for reconciliation');
  const fallback = buildBookingFlexMessage({
    ...sampleJob, channel: 'frontdesk', message_text: '【預約】\n預約編號：' + id,
  });
  assert(!JSON.stringify(fallback).includes(id), 'frontdesk fallback must also hide the ID');
});

Deno.test('AC-001/002: frontdesk rejection is three readable Flex cards, no mixed member details', () => {
  const originalId='10000000-0000-4000-8000-000000000030';
  const addedId='10000000-0000-4000-8000-000000000031';
  const text = [
    '【櫃檯拒絕預約】', '預約人：櫃檯人員',
    '拒絕原因：該時段已被現場人員預約但未登記',
    '', '【原預約資料】', '預約編號：'+originalId,
    '預約日期：2026-11-21', '預約時間：10:00',
    '原預約會員：陳先生', '電話：0900000000', '預約人數：1 位',
    '預約項目：身體60', '預約技師：10技師', '會員備註：不要太大力',
    '', '【櫃檯新增的預約資料】', '新增預約編號：'+addedId,
    '預約日期：2026-11-21', '預約時間：10:30',
    '預約人：櫃檯人員', '預約人數：1 位',
    '預約項目：肩頸30', '預約技師：11技師', '預約狀態：已確認',
  ].join('\n');
  const card = buildBookingFlexMessage({ ...sampleJob, channel: 'admin', message_text: text });
  const groups = (card.contents.body as any).contents as Array<Record<string, any>>;
  assert(groups.length===3,'one summary and two independent sections');
  const textFields = (value: unknown) => collectComponents(value).filter(x=>x.type==='text').map(x=>String(x.text||''));
  const summary=textFields(groups[0]).join('|');
  const before=textFields(groups[1]).join('|');
  const after=textFields(groups[2]).join('|');
  assert(summary.includes('執行人員')&&summary.includes('櫃檯人員')&&summary.includes('補登狀態')&&summary.includes('已確認'),
    'summary must describe who acted and that replacement is confirmed');
  assert(before.includes('原預約資料')&&before.includes('已拒絕')&&before.includes('預約人|陳先生')&&before.includes('0900000000')&&before.includes('身體60')&&before.includes(originalId),
    'original card must retain actual customer and all original service details');
  assert(after.includes('櫃檯新增預約')&&after.includes('10:30')&&after.includes('肩頸30')&&after.includes('11技師')&&after.includes(addedId),
    'replacement card must retain correct new service and start time');
  assert(!after.includes('0900000000')&&!after.includes('陳先生')&&!after.includes('電話')&&!after.includes('預約人'),
    'staff slot replacement has no customer contact or phantom placeholders');
  assert(!before.includes('肩頸30')&&!after.includes('身體60'), 'separate sections must not mix original/replacement');
  assert((before.match(/預約日期/g)||[]).length===0 && (after.match(/預約日期/g)||[]).length===0,
    'show compact date labels only once in each card');
  assert(card.altText.includes('櫃檯拒絕預約'), 'LINE preview title must remain clear');
});

Deno.test('AC-INDIVIDUAL-001: each rejected person has their own services, technician, note and alert identity',()=>{
 const original='10000000-0000-4000-8000-000000000030', replacement='10000000-0000-4000-8000-000000000031';
 const message=[
  '【櫃檯拒絕預約】','預約人：櫃檯人員','拒絕原因：技師休假',
  '【原預約資料】','預約編號：'+original,'預約日期：2026-11-25',
  '預約時間：13:00','原預約會員：王小姐','預約人數：2 位',
  '預約項目：身體60、肩頸30','預約技師：A、B',
  '【個別預約資料】','第1位預約','預約項目：身體60',
  '預約技師：A','個別備註：A要輕力','第2位預約',
  '預約項目：肩頸30','預約技師：B','個別備註：B要安靜',
  '【櫃檯新增的預約資料】','新增預約編號：'+replacement,
  '預約日期：2026-11-25','預約時間：14:00',
  '預約人數：1 位','預約項目：足底40','預約技師：C','預約狀態：已確認',
  '【個別預約資料】','第1位預約','預約項目：足底40','預約技師：C'
 ].join('\n');
 const payload=buildBookingFlexMessage({...sampleJob,channel:'admin',booking_id:original,message_text:message});
 const cards=(payload.contents.body as any).contents as Array<Record<string,unknown>>;
 assert(cards.length===6,'summary, original, original person A/B, replacement, replacement person C');
 const flatten=(v:unknown)=>collectComponents(v).filter(x=>x.type==='text').map(x=>String(x.text||'')).join('|');
 const summary=flatten(cards[1]),a=flatten(cards[2]),b=flatten(cards[3]),replacementSummary=flatten(cards[4]),c=flatten(cards[5]);
 assert(summary.includes('王小姐')&&!summary.includes('身體60、肩頸30'),'booking header must not merge participants');
 assert(a.includes('身體60')&&a.includes('A要輕力')&&a.includes('技師')&&!a.includes('B要安靜')&&!a.includes('肩頸30'),'first person isolated');
 assert(b.includes('肩頸30')&&b.includes('B要安靜')&&!b.includes('A要輕力')&&!b.includes('身體60'),'second person isolated');
 assert(replacementSummary.includes('14:00')&&!replacementSummary.includes('王小姐'),'replacement independent');
 assert(c.includes('足底40')&&c.includes('C')&&!c.includes('身體60'),'replacement person isolated');
 assert(payload.altText.includes('王小姐')&&payload.altText.includes('2026-11-25')&&payload.altText.includes(original.slice(0,8)),
  'LINE preview must identify this exact booking');
 assert(payload.altText.includes('含櫃檯補登資料'),'paired booking indicated');
 const noPair=buildBookingFlexMessage({...sampleJob,channel:'admin',booking_id:original,
  message_text:message.split('【櫃檯新增的預約資料】')[0]});
 assert(!noPair.altText.includes('含櫃檯補登資料'),'individuals must not be confused with paired booking');
});

Deno.test('AC-FR-013: non-paired frontdesk rejection never fabricates a replacement card',()=>{
  const text=['【櫃檯拒絕預約】','預約人：櫃檯人員','拒絕原因：預約中有休假技師',
    '【原預約資料】','預約日期：2026-11-21','預約時間：11:00',
    '原預約會員：陳先生','預約項目：身體60','預約技師：10技師'].join('\n');
  const card=buildBookingFlexMessage({...sampleJob,channel:'admin',message_text:text});
  const parts=(card.contents.body as any).contents as Array<Record<string,unknown>>;
  assert(parts.length===2,'unpaired rejection has summary and original, no replacement');
  const rendered=JSON.stringify(card);
  assert(rendered.includes('預約中有休假技師'), 'frontdesk rejection reason must be retained');
  assert(!rendered.includes('櫃檯新增預約')&&!rendered.includes('補登狀態'),
    'do not imply any replacement or confirmation if none exists');
});

Deno.test('AC-FR-014: rejection LINE hides 到店準備 only in original/replacement services', () => {
  const text = [
    '【櫃檯拒絕預約】', '預約人：櫃檯人員', '拒絕原因：該時段已被現場人員預約但未登記',
    '【原預約資料】', '預約編號：10000000-0000-4000-8000-000000000030',
    '預約日期：2026-11-21', '預約時間：09:00',
    '原預約會員：陳先生', '預約項目：身體60、到店準備、肩頸30', '預約技師：10技師',
    '【櫃檯新增的預約資料】', '新增預約編號：10000000-0000-4000-8000-000000000031',
    '預約日期：2026-11-21', '預約時間：09:30',
    '預約項目：到店準備 × 2、腳底40', '預約技師：11技師', '預約狀態：已確認',
  ].join('\n');
  const message = buildBookingFlexMessage({...sampleJob, channel:'admin', message_text:text});
  const cards = (message.contents.body as any).contents as Array<Record<string,unknown>>;
  assert(cards.length===3, 'original and replacement must be separate cards');
  const original = JSON.stringify(cards[1]);
  const replacement = JSON.stringify(cards[2]);
  assert(!original.includes('到店準備') && !replacement.includes('到店準備'),
    'arrival-preparation item must not be visible in either booking section');
  assert(original.includes('身體60、肩頸30') && original.includes('10技師'),
    'actual original booking services/technician must remain');
  assert(replacement.includes('腳底40') && replacement.includes('11技師') && replacement.includes('已確認'),
    'actual replacement service, technician and confirmed status must remain');
  assert(message.altText.includes('櫃檯拒絕預約') && !message.altText.includes('到店準備'),
    'LINE push preview must keep the title but never show arrival preparation');
});

Deno.test('AC-FR-015: hide exact preparation only; no phantom item when it is the sole service', () => {
  const text = [
    '【櫃檯拒絕預約】', '預約人：櫃檯人員', '拒絕原因：該時段已被現場人員預約但未登記',
    '【原預約資料】', '預約日期：2026-11-21',
    '預約項目：到店準備、到店準備課程', '預約技師：10技師',
    '【櫃檯新增的預約資料】', '預約日期：2026-11-21',
    '預約項目：到店準備 × 3', '預約狀態：已確認',
  ].join('\n');
  const message = buildBookingFlexMessage({...sampleJob, channel:'admin', message_text:text});
  const cards = (message.contents.body as any).contents as Array<Record<string,unknown>>;
  const original = JSON.stringify(cards[1]);
  const replacement = JSON.stringify(cards[2]);
  assert(original.includes('到店準備課程'), 'distinct legitimate service must not be filtered');
  assert(!original.includes('到店準備、'), 'exact preparation item must be removed from mixed service list');
  assert(!replacement.includes('到店準備') && !replacement.includes('"項目"'),
    'preparation-only replacement must omit its empty service field without placeholder');
  assert(!message.altText.includes('到店準備'),
    'LINE preview must not re-introduce the filtered sole service');
  const ordinary = buildBookingFlexMessage({...sampleJob, channel:'admin',
    message_text:'【預約】\n預約項目：身體60、到店準備'});
  assert(JSON.stringify(ordinary).includes('到店準備'),
    'other LINE notification types must retain their original formatting');
});

Deno.test('AC-004: booking LINE footer uses each verified tenant title and never leaks the previous tenant',()=>{
  const job={...sampleJob,channel:'member'};
  const footer=()=>((buildBookingFlexMessage(job).contents.footer as any).contents as Array<Record<string,unknown>>).at(-1)?.text;
  assert(scope.run({slug:'shop-a',site_title:'晨光工作室',name:'登記名稱'},footer)==='晨光工作室 會員系統','custom title must win');
  assert(scope.run({slug:'shop-b',site_title:null,name:'第二家商店'},footer)==='第二家商店 會員系統','second tenant uses its own name');
  assert(footer()==='會員系統','no business context may not inherit the previous title');
  assert(scope.run({slug:'shop-a',site_title:'\n惡意抬頭\r',name:'備用商家'},()=>memberSystemFooter())==='惡意抬頭 會員系統','control characters must not create extra lines');
});


Deno.test('AC-INDIVIDUAL-002: preserve multiline notes per participant in frontdesk LINE rejection',()=>{
 const bookingId='10000000-0000-4000-8000-000000000030';
 const notice=[
  '【櫃檯拒絕預約】','預約人：櫃檯人員','拒絕原因：技師休假',
  '【原預約資料】','預約編號：'+bookingId,'預約日期：2026-11-25',
  '預約時間：13:00','原預約會員：王小姐','預約人數：2 位',
  '【個別預約資料】','第1位預約','預約項目：身體60',
  '預約技師：A','個別備註：第一行需求','第二行重要需求',
  '提醒：第三行含全形冒號','第2位預約','預約項目：肩頸30',
  '預約技師：B','個別備註：B要安靜'
 ].join('\n');
 const payload=buildBookingFlexMessage({...sampleJob,channel:'admin',booking_id:bookingId,message_text:notice});
 const cards=(payload.contents.body as any).contents as Array<Record<string,unknown>>;
 const text=(v:unknown)=>collectComponents(v).filter(x=>x.type==='text').map(x=>String(x.text||'')).join('|');
 const first=text(cards[2]),second=text(cards[3]);
 assert(first.includes('第一行需求')&&first.includes('第二行重要需求')&&first.includes('提醒：第三行含全形冒號'),
  'all individual note lines must be included in the first participant card');
 assert(!second.includes('第二行重要需求')&&!second.includes('提醒：第三行含全形冒號')&&second.includes('B要安靜'),
  'note continuation must not leak into the next participant card');
});


Deno.test('AC-005: direct cancellations are titled 取消預約 for admin/frontdesk, historical pending requests stay pending', () => {
  for (const channel of ['admin', 'frontdesk']) {
    for (const title of ['取消預約', '預約取消']) {
      const notice = buildBookingFlexMessage({
        ...sampleJob, channel, frontdeskDirectCancellation: true,
        event_key: '30000000-0000-4000-8000-000000000001:cancelled:2026-11-24',
        message_text: ['【' + title + '】', '預約人：陳小姐', '日期：2026/11/25',
          '時段：10:00–11:00', '電話：0912345678', '預約人數：1 位'].join('\n'),
      });
      const header = collectComponents(notice.contents.header);
      assert(header.some(c => c.text === '取消預約'), channel + ' actual cancellation heading');
      if (channel === 'frontdesk') assert(notice.altText.startsWith('取消預約｜'), 'push preview title');
    }
    const pending = buildBookingFlexMessage({
      ...sampleJob, channel, frontdeskDirectCancellation: true,
      event_key: '30000000-0000-4000-8000-000000000001:cancellation_requested:2026-11-24',
      message_text: '【取消預約申請】\n預約人：陳小姐',
    });
    const pendingHeader = collectComponents(pending.contents.header);
    assert(pendingHeader.some(c => c.text === '取消申請待審核'),
      channel + ' must not misrepresent an old outstanding request as cancelled');
    assert(!pendingHeader.some(c => c.text === '取消預約'),
      channel + ' pending cancellation must not be presented as completed');
  }
});

Deno.test('administrator new booking copy remains available with or without frontdesk', () => {
  const base = {
    ...sampleJob, channel: 'admin',
    booking_id: '30000000-0000-4000-8000-000000000001',
    event_key: '30000000-0000-4000-8000-000000000001:created',
    adminCopyAllowed: true,
    adminCopyLiffId: '2010791619-local-admin',
    adminCopyBusiness: 'copy-shop',
    message_text: sampleJob.message_text.replace('【預約確認】', '【預約】'),
    copyText: '日期：2026-11-25\n時間：10:00',
  };
  for (const frontdeskDirectCancellation of [true, false, undefined]) {
    const message = buildBookingFlexMessage({ ...base, frontdeskDirectCancellation });
    const buttons = collectComponents(message.contents.footer).filter((x) => x.type === 'button');
    assert(buttons.length === 1, 'exactly one admin copy button in every frontdesk mode');
    const action = buttons[0].action as Record<string, unknown>;
    assert(action.label === '複製預約資料', 'label matches the requested copy action');
    assert(action.type === 'clipboard' && action.clipboardText === base.copyText, 'preserves exact clipboard payload');
  }
  for (const adminCopyAllowed of [false, undefined]) {
    const limited = buildBookingFlexMessage({ ...base, adminCopyAllowed });
    const action = collectComponents(limited.contents.footer).find(x => x.type === 'button')?.action as Record<string, unknown>;
    assert(action?.type === 'uri' && !JSON.stringify(limited).includes(base.copyText), 'notification-only or old worker never exposes clipboard data');
  }
  const invalid = buildBookingFlexMessage({ ...base, adminCopyAllowed: false, adminCopyLiffId: 'example.test/invalid' });
  assert(!collectComponents(invalid.contents.footer).some(x => x.type === 'button'), 'uncertain tenant link fails closed without dropping notice');
  const mismatched = buildBookingFlexMessage({ ...base, event_key: 'another-booking:created' });
  assert(!collectComponents(mismatched.contents.footer).some(x => x.type === 'button'), 'wrong booking event cannot enable copy');
  for (const [channel, title] of [
    ['admin', '修改預約'], ['admin', '取消預約'], ['frontdesk', '預約'], ['member', '預約'], ['technician', '預約'],
  ]) {
    const message = buildBookingFlexMessage({
      ...base, channel, message_text: base.message_text.replace('【預約】', '【' + title + '】'),
      frontdeskDirectCancellation: true,
    });
    assert(!collectComponents(message.contents.footer).some((x) => (x.action as Record<string, unknown> | undefined)?.type === 'clipboard'),
      channel + ' ' + title + ' must not receive the administrator clipboard payload');
  }
});

Deno.test('AC-006: delegated member notifications never disclose friend phones in LINE Flex cards', () => {
  const phone = '+886912345678';
  for (const title of ['預約申請','預約提醒','預約未通過','預約取消','確認修改預約','拒絕修改預約','預約完成']) {
    const message_text = ['【' + title + '】','預約人：朋友','日期：2026/11/30','時段：10:00–11:00',
      '電話：' + phone,'聯絡電話：' + phone,'預約項目：身體60'].join('\n');
    const member = buildBookingFlexMessage({...sampleJob,channel:'member',redactFriendPhone:true,message_text});
    const serialized = JSON.stringify(member);
    assert(!serialized.includes(phone) && !serialized.includes('0912345678'), title + ' must not expose delegated phone');
    assert(member.altText.includes(title),title + ' keeps notice purpose');
    const admin = buildBookingFlexMessage({...sampleJob,channel:'admin',redactFriendPhone:true,message_text});
    assert(JSON.stringify(admin).includes('0912345678'),title + ' admin must retain contact');
  }
});


Deno.test('AC-LINE-GENDER-010: actual LINE Flex shows sex and onsite female technician across recipient channels', () => {
  const base = {
    id: '10000000-0000-4000-8000-000000000001',
    booking_id: '20000000-0000-4000-8000-000000000002',
    recipient: 'U' + 'a'.repeat(32), attempt_count: 1,
  };
  for (const [channel, title] of [
    ['admin','預約'], ['admin','修改預約'], ['member','預約申請'],
    ['member','預約確認'], ['member','預約提醒'], ['frontdesk','預約'],
    ['member','預約未通過'], ['admin','取消預約'],
  ]) {
    const message_text = [
      '【' + title + '】','預約人：王小姐','日期：2026/12/02',
      '時段：2026/12/02 10:00–11:00','預約人數：2 位',
      '第一位預約','性別：男性','預約項目：肩頸30','預約技師：10技師',
      '第二位預約','性別：女性','預約項目：身體60','預約技師：現場安排女技師',
    ].join('\n');
    const notice = buildBookingFlexMessage({...base,channel,message_text});
    const rendered = collectComponents(notice.contents.body)
      .filter(node => node.type === 'text').map(node => String(node.text)).join('|');
    assert(rendered.includes('男性'),channel + ' ' + title + ': male sex label');
    assert(rendered.includes('女性'),channel + ' ' + title + ': female sex label');
    assert(rendered.includes('現場安排女技師'),channel + ' ' + title + ': female onsite assignment');
    assert(rendered.includes('10技師'),channel + ' ' + title + ': specified technician unchanged');
    if (channel === 'frontdesk') {
      assert(rendered.includes('性別：女性'), 'frontdesk compact row includes gender');
      assert(!rendered.includes('個別金額：'), 'frontdesk financial isolation remains');
    }
  }
});

Deno.test('AC-LINE-GENDER-011: LINE push preview includes first participant gender and onsite qualifier', () => {
  const job = {id:'10000000-0000-4000-8000-000000000001',
    booking_id:'20000000-0000-4000-8000-000000000002',
    recipient:'U'+'a'.repeat(32),attempt_count:1,
    message_text:['【預約提醒】','日期：2026/12/02','時段：10:00–11:00',
      '第一位預約','性別：女性','預約項目：保養','預約技師：現場安排女技師'].join('\n')};
  for (const channel of ['member','admin','frontdesk']) {
    const notice = buildBookingFlexMessage({...job,channel});
    assert(notice.altText.includes('性別：女性'),channel + ': push preview gender');
    assert(notice.altText.includes('現場安排女技師'),channel + ': push preview assignment');
  }
  const unchanged = buildBookingFlexMessage({...job,channel:'member',
    message_text:job.message_text.replace('性別：女性','性別：男性')
      .replace('現場安排女技師','10技師')});
  assert(!unchanged.altText.includes('現場安排女技師'),
    'never claim onsite female when the notification specifies an assigned therapist');
});


Deno.test('shared operations notice discards any queued details and links only to the authorized merchant',()=>{
 const job={id:'11111111-1111-4111-8111-111111111111',attempt_count:1,recipient:'untrusted',
   message_text:'PRIVATE CONTACT DETAILS',booking_id:'PRIVATE_BOOKING'};
 const verified={recipientId:'U'+'a'.repeat(32),liffId:'2010123456-shared',business:'shop-a'};
 const notice=sharedFrontdeskOperationsNotice(job,verified);
 assert(notice!==null,'valid trusted delivery context');
 if (!notice) throw Error('missing notice');
 const flex=JSON.stringify(buildBookingFlexMessage(notice));
 assert(flex.includes('開啟共用櫃檯')&&flex.includes('https://liff.line.me/2010123456-shared?business=shop-a'),'generic scoped link');
 assert(!flex.includes('bookingId')&&!flex.includes('PRIVATE')&&!flex.includes('untrusted'),'no queued details passed through');
 assert(notice.recipient===verified.recipientId,'exact provider-proved recipient');
 assert(sharedFrontdeskOperationsNotice(job,{...verified,business:'shop-a&business=shop-b'})===null,'invalid business link rejected');
});

Deno.test('frontdesk booking edit uses the same LINE title in all four channels',async()=>{
 const title='櫃檯修改預約',recipient='U'+'b'.repeat(32);
 const job={id:'30000000-0000-4000-8000-000000000001',recipient,attempt_count:1,event_key:'frontdesk-edit:12',
   message_text:'【'+title+'】\n日期：2099-01-02\n時段：10:00–11:00\n技師或服務項目已更新。'};
 for(const channel of ['admin','member','frontdesk']){
  const message=buildBookingFlexMessage({...job,channel});
  assert(message.altText.includes(title),channel+' preview shows the edit title');
 }
 const basic=sharedFrontdeskDeliveryJob(job,{business:'shop-a',liffId:'2010999999-desk',permissionMode:'review'});
 assert(basic.message_text.includes(title)&&!basic.message_text.includes('2099'), 'shared OA gets only the safe signal');
 const operations=sharedFrontdeskOperationsNotice(job,{business:'shop-a',liffId:'2010999999-desk',recipientId:recipient,bookingBusinessName:'測試店'});
 assert(operations?.message_text.includes(title)&&!operations?.message_text.includes('2099'),'shared operations use the same approved title');
 const reviewedWithLabel=sharedFrontdeskOperationsNotice(job,{
   business:'shop-a',liffId:'2010999999-desk',recipientId:recipient,bookingBusinessName:'顯示分店',
   reviewMessage:'【櫃檯修改預約】\n日期：2099-01-02\n時段：10:00–11:00',
   reviewTargetBusiness:'shop-b',
 });
 assert(reviewedWithLabel!==null,'authorized reviewer card remains valid');
 if(reviewedWithLabel){
  const content=JSON.stringify(buildBookingFlexMessage(reviewedWithLabel));
  assert(content.includes('商家：顯示分店'),'actual LINE Flex keeps the merchant display name');
  assert(content.includes('targetBusiness=shop-b'),'merchant display name does not change the review target');
  assert(content.includes('查看所有預約')&&!content.includes('查看所有待審核預約'),'authorized shared frontdesk uses the same booking CTA');
 }
 let captured='';
 const send:typeof fetch=async(_url,init)=>{
  captured=String(init?.body);
  return new Response(null,{status:200});
 };
 const result=await deliverTechnicianBookingNotice(job.id,{recipientId:recipient,token:'synthetic',
  card:{kind:'frontdesk-edited',startAt:'2099-01-02 10:00',endAt:'2099-01-02 11:00',
   bookingName:'測試會員',changes:[{position:1,change:'removed',items:['原服務']}]}},send);
 assert(result.accepted&&captured.includes(title)&&captured.includes('已取消你的分配')&&captured.includes('原服務'),'affected technician receives its own role and item');
});

Deno.test('FD-EDIT-COMPARE: rich local and shared cards retain old and new details, recipient privacy and correct push time', () => {
 const job = {
  id:'11111111-1111-4111-8111-111111111111',event_key:'frontdesk-edit:14',
  recipient:'U'+'a'.repeat(32),attempt_count:1,
  message_text:[
   '【櫃檯修改預約】','預約人：測試先生','電話：0912345678',
   '【原預約】','日期：2099-01-02','時段：10:00','預約人數：2 位',
   '第1位預約','性別：男性','預約項目：原服務','預約技師：甲',
   '第2位預約','性別：女性','預約項目：被移除的服務','預約技師：乙',
   '【修改後預約】','日期：2099-01-02','時段：11:30','預約人數：1 位',
   '第1位預約','性別：男性','預約項目：新服務 ×2','預約技師：丙',
  ].join('\n'),
 };
 const assertComparison = (message: ReturnType<typeof buildBookingFlexMessage>) => {
  const body=JSON.stringify(message.contents.body);
  assert(body.indexOf('原預約')<body.indexOf('被移除的服務')&&body.indexOf('被移除的服務')<body.indexOf('修改後預約'),'before and after sections are separate');
  assert(body.includes('新服務 ×2')&&body.includes('測試先生')&&body.includes('預約技師：丙'),'new appointment is complete');
  assert(message.altText.includes('11:30')&&!message.altText.includes('10:00'),'preview uses the new appointment time');
  return body;
 };
 for (const channel of ['frontdesk','admin','member']) {
  const body=assertComparison(buildBookingFlexMessage({...job,channel,redactFriendPhone:channel==='member'}));
  assert(body.includes('0912345678')===(channel!=='member'),'delegated recipient phone remains redacted');
  if(channel==='frontdesk'){
   const restricted=buildBookingFlexMessage({...job,channel,message_text:job.message_text.replace('預約技師：丙','預約技師：現場安排女技師')});
   assert(restricted.altText.includes('現場安排女技師')&&JSON.stringify(restricted.contents.body).includes('現場安排女技師'),'required on-site female assignment is retained in the new snapshot and preview');
  }
 }
 const verified={business:'shop-a',liffId:'2010999999-desk',recipientId:job.recipient,bookingBusinessName:'測試店'};
 const shared=sharedFrontdeskOperationsNotice(job,{...verified,reviewMessage:job.message_text,reviewTargetBusiness:'shop-b'});
 assert(shared!==null,'authorized shared reviewer is present');
 assert(assertComparison(buildBookingFlexMessage(shared!)).includes('測試店'),'keeps merchant identity');
 const generic=sharedFrontdeskOperationsNotice(job,verified);
 const body=JSON.stringify(buildBookingFlexMessage(generic!).contents.body);
 assert(!body.includes('原服務')&&!body.includes('新服務')&&!body.includes('測試先生'),'generic shared OA does not acquire rich data');
});

Deno.test('FD-EDIT-COMPARE-TECH: technician sees only own before/after assignment and never phone', async () => {
 let captured='';
 const send:typeof fetch=async(_url,init)=>{captured=String(init?.body);return new Response(null,{status:200});};
 const result=await deliverTechnicianBookingNotice('30000000-0000-4000-8000-000000000001',{
  recipientId:'U'+'b'.repeat(32),token:'synthetic',
  card:{kind:'frontdesk-edited',startAt:'2099-01-02 11:30',endAt:'2099-01-02 12:30',
   bookingName:'測試會員',changes:[{position:1,change:'removed',items:['原服務']}],
   before:[{position:1,startAt:'2099-01-02 10:00',items:['原服務']}],after:[]},
 },send);
 assert(result.accepted&&captured.includes('原預約')&&captured.includes('修改後預約'),'technician comparison shows two labelled sides');
 assert(captured.includes('原服務')&&captured.includes('未分配給你')&&!captured.includes('電話'),'removed technician sees their original assignment, not a replacement or phone');
});

Deno.test('member edits preserve both audited sides for local and approved shared reviewers only',()=>{
 const booking_id='22222222-2222-4222-8222-222222222222',recipient='U'+'8'.repeat(32);
 const message_text=[
  '【修改預約】','【原預約】','日期：2099-01-02','時段：09:00–10:00','預約人數：2 位','會員備註：原備註',
  '第一位預約','預約項目：原服務','預約技師：06','第二位預約','預約項目：刪除服務','預約技師：06',
  '【修改後預約】','日期：2099-01-03','時段：13:30–14:30','預約人數：1 位','會員備註：新備註',
  '第一位預約','預約項目：新服務','預約技師：10','個別備註：新個別備註',
 ].join('\n');
 const job={id:'11111111-1111-4111-8111-111111111111',booking_id,recipient,attempt_count:1,
   channel:'frontdesk',event_key:booking_id+':modified:41',message_text};
 const shared={recipientId:recipient,business:'shop-a',liffId:'2010999999-frontdesk',bookingBusinessName:'示範商家'};
 const reviewed=sharedFrontdeskOperationsNotice(job,{...shared,reviewMessage:message_text,reviewTargetBusiness:'shop-a'});
 assert(reviewed?.memberBookingEditComparison===true,'approved shared reviewer receives exact comparison');
 for(const routed of [{...job,memberBookingEditComparison:true},reviewed!]){
  const card=buildBookingFlexMessage(routed);
  const text=JSON.stringify(card.contents.body);
  assert(text.indexOf('原預約')<text.indexOf('原服務')&&text.indexOf('原服務')<text.indexOf('修改後預約'),'both section labels and fixtures must remain separated');
  for(const value of ['刪除服務','新服務','09:00–10:00','13:30–14:30','會員備註：原備註','會員備註：新備註','新個別備註'])assert(text.includes(value),value);
  assert(!text.includes('電話：')&&!text.includes(booking_id),'no contact data or booking identifiers in frozen detail');
 }
 const generic=sharedFrontdeskOperationsNotice(job,shared);
 assert(generic&&!generic.memberBookingEditComparison&&!generic.message_text.includes('原服務'),'notify-only receives no frozen data');
 const legacy=sharedFrontdeskOperationsNotice(job,{...shared,reviewMessage:'【修改預約】\n這筆改單未保留原預約資料，請到櫃檯查看。'});
 assert(legacy&&!legacy.memberBookingEditComparison,'legacy records cannot produce fabricated comparisons');
});

Deno.test('member edit comparison starts on the recorded date even when both sides end after midnight',()=>{
 const booking_id='22222222-2222-4222-8222-222222222222',recipient='U'+'8'.repeat(32);
 const message_text=[
  '【修改預約】','【原預約】','日期：2099-01-02','時段：23:30–2099-01-03 00:30','預約人數：1 位',
  '第一位預約','預約項目：原服務','預約技師：06',
  '【修改後預約】','日期：2099-02-07','時段：23:15–2099-02-08 00:45','預約人數：1 位',
  '第一位預約','預約項目：新服務','預約技師：10',
 ].join('\n');
 const job={id:'11111111-1111-4111-8111-111111111111',booking_id,recipient,attempt_count:1,
   channel:'frontdesk',event_key:booking_id+':modified:42',message_text};
 const shared=sharedFrontdeskOperationsNotice(job,{recipientId:recipient,business:'shop-a',
   liffId:'2010999999-frontdesk',reviewMessage:message_text});
 assert(shared,'shared review job is authorized in this fixture');
 for(const routed of [{...job,memberBookingEditComparison:true},shared!]){
  const card=buildBookingFlexMessage(routed);
  const body=JSON.stringify(card.contents.body);
  for(const start of ['2099-01-02','2099-02-07'])assert(body.includes('預約日期：'+start),'Card must show snapshot start date '+start);
  for(const end of ['2099-01-03','2099-02-08'])assert(!body.includes('預約日期：'+end),'End date must not override the start date '+end);
  assert(card.altText.includes('預約日期：2099-02-07'),'Push preview must show the new start date');
 }
});

Deno.test('ADMIN-TECH-EDIT: title and per-recipient comparison, no phone, retry key retained', async () => {
 const job='30000000-0000-4000-8000-000000000009', recipient='U'+'b'.repeat(32);
 let captured='', retryKey='';
 const send:typeof fetch=async(_url,init)=>{
  captured=String(init?.body);
  retryKey=new Headers(init?.headers).get('X-Line-Retry-Key')||'';
  return new Response(null,{status:409,headers:{'x-line-accepted-request-id':'already-accepted'}});
 };
 const result=await deliverTechnicianBookingNotice(job,{
  recipientId:recipient,token:'synthetic',
  card:{kind:'admin-edited',startAt:'2099-01-02 11:30',endAt:'2099-01-02 12:30',
   bookingName:'預約人 0912345678',
   changes:[{position:1,change:'changed',items:['新服務']}],
   before:[{position:1,startAt:'2099-01-02 11:30',items:['原服務']}],
   after:[{position:1,startAt:'2099-01-02 11:30',items:['新服務']}]},
 },send);
 assert(result.accepted&&result.lineRequestId==='already-accepted'&&retryKey===job,'the same message is not sent twice');
 const body=JSON.parse(captured);
 assert(body.to===recipient&&body.messages[0].altText.includes('管理端修改預約'),'same verified recipient and admin title');
 assert(captured.includes('原預約')&&captured.includes('修改後預約')&&captured.includes('新服務'),'before and after remain readable');
 assert(!captured.includes('0912345678'),'phone fragments are redacted');
});

Deno.test('verified member cancellation copy uses the same format and one header in both frontdesk modes', () => {
  const bookingId = '30000000-0000-4000-8000-000000000002';
  const base = {
    ...sampleJob, channel:'admin', booking_id:bookingId,
    event_key:bookingId+':cancelled:2026-12-15 03:00:00+00',
    adminMemberCancellationCopy:'cancelled' as 'cancelled'|'requested'|null, adminCopyAllowed:true,
    adminCopyLiffId:'2010791619-local-admin', adminCopyBusiness:'copy-shop',
    message_text:sampleJob.message_text.replace('【預約確認】','【取消預約】'),
    copyText:'日期：2026-12-17\n時間：10:00\n\n第一位預約\n預約技師：06',
  };
  const actionFor = (job:typeof base) => collectComponents(buildBookingFlexMessage(job).contents.footer)
    .find(x=>x.type==='button')?.action as Record<string,unknown> | undefined;
  for (const mode of [true,false]) {
    const clipboard=actionFor({...base,...{frontdeskDirectCancellation:mode}});
    assert(clipboard?.label==='複製預約資料','completed cancellations need one admin copy action');
    assert(clipboard?.type==='clipboard' && clipboard.clipboardText==='------取消預約-----\n'+base.copyText,
      'clipboard must contain the exact cancellation header, then the ordinary booking format');
  }
  const sameStoreRoute='https://liff.line.me/2010791619-desk?business=copy-shop';
  const otherStoreRoute='https://liff.line.me/2010791619-desk?business=other-shop';
  const authorized={...base,adminCopyFrontdeskRoute:sameStoreRoute};
  const mismatched={...base,adminCopyFrontdeskRoute:otherStoreRoute};
  assert(actionFor(authorized)?.clipboardText==='------取消預約-----\n'+base.copyText+'\n\n'+sameStoreRoute,
    'the cancellation marker stays first when copying the scoped frontdesk entrance');
  assert(actionFor(mismatched)?.clipboardText==='------取消預約-----\n'+base.copyText,
    'never append a frontdesk entrance for another store');
  const fallback=actionFor({...base,adminCopyAllowed:false});
  assert(fallback?.type==='uri' && String(fallback.uri).includes('bookingAction=copy-cancelled') &&
    !JSON.stringify(fallback).includes('預約技師'), 'limited recipient only gets the authorized LIFF fallback, no clipboard data');
  const overLimit=actionFor({...base,copyText:'甲'.repeat(1000)});
  assert(overLimit?.type==='uri' && !JSON.stringify(overLimit).includes('甲'),'header counts toward LINE clipboard limit');

  assert(!actionFor({...base,adminMemberCancellationCopy:null}),'unverified cancellation cannot gain the action');
  assert(!actionFor({...base,event_key:bookingId+':cancellation_requested:2026-12-15 03:00:00+00'}),
    'pending requests are not completed cancellations');
  const pending={...base,adminMemberCancellationCopy:'requested' as const,
    event_key:bookingId+':cancellation_requested:2026-12-15 03:00:00+00',
    message_text:base.message_text.replace('【取消預約】','【取消預約申請】')};
  assert(actionFor(pending)?.clipboardText==='------取消預約-----\n'+base.copyText,
    'without an effective cancellation, the verified request can still copy the booking');
  assert(buildBookingFlexMessage(pending).altText.includes('取消預約申請'),'the card remains a cancellation request');
  assert(String(actionFor({...pending,adminCopyAllowed:false})?.uri).includes('bookingAction=copy-cancel-requested'),
    'fallback keeps the pending action separate');

});

Deno.test('admin member cancellation copy proof distinguishes pending and approved state and rejects other recipients or actors', async () => {
  const {loadAdminMemberCancellationCopyMode} = await import('./booking-actions.ts');
  const booking_id='30000000-0000-4000-8000-000000000002', member='U'+'1'.repeat(32);
  const job={channel:'admin',booking_id,event_key:booking_id+':cancellation_requested:2026-12-15 03:00:00+00'};
  const row={status:'confirmed',updated_at:'2026-12-15T03:00:00Z',cancellation_requested_at:'2026-12-15T03:00:00Z',
    cancellation_requested_by:member,cancellation_reviewed_at:null,cancellation_decision:null,
    cancelled_at:null,members:{line_user_id:member}};
  const db=(record:Record<string,unknown>=row)=>({from(table:string){
    assert(table==='bookings','only inspect the scoped booking row');
    return {select(){return {eq(key:string,id:string){
      assert(key==='id'&&id===booking_id,'exact booking id only');
      return {maybeSingle:()=>({data:record,error:null})};
    }};}};
  }});
  assert(await loadAdminMemberCancellationCopyMode(db(),job)==='requested','member request receives its own authenticated copy mode');
  assert(await loadAdminMemberCancellationCopyMode(db({...row,cancellation_requested_by:'U'+'2'.repeat(32)}),job)===null,
    'a manager-origin event cannot certify a member cancellation');
  assert(await loadAdminMemberCancellationCopyMode(db({...row,cancellation_reviewed_at:'2026-12-15T03:10:00Z'}),job)===null,
    'an already reviewed event cannot certify current pending state');
  assert(await loadAdminMemberCancellationCopyMode(db({...row,updated_at:'2026-12-15T03:10:00Z',cancellation_requested_at:'2026-12-15T03:10:00Z'}),job)===null,
    'an older queued request cannot certify a different current request');
  const completed={...row,status:'cancelled',updated_at:'2026-12-15T03:10:00Z',cancellation_reviewed_at:'2026-12-15T03:10:00Z',
    cancellation_decision:'approved',cancelled_at:'2026-12-15T03:10:00Z'};
  const cancelled={...job,event_key:booking_id+':cancelled:2026-12-15 03:10:00+00'};
  assert(await loadAdminMemberCancellationCopyMode(db(completed),cancelled)==='cancelled','member-origin approved cancellation can be copied');
  const direct={...completed,updated_at:'2026-12-15T03:10:00.004381+00:00',
    cancellation_requested_at:'2026-12-15T03:10:00.128860+00:00',
    cancellation_reviewed_at:'2026-12-15T03:10:00.128860+00:00',cancelled_at:'2026-12-15T03:10:00.128860+00:00'};
  const directEvent={...cancelled,event_key:booking_id+':cancelled:2026-12-15 03:10:00.004381+00'};
  assert(await loadAdminMemberCancellationCopyMode(db(direct),directEvent)==='cancelled',
    'normal direct cancel uses a transaction timestamp slightly earlier than the cancellation clock timestamp');
  assert(await loadAdminMemberCancellationCopyMode(db(direct),
    {...directEvent,event_key:booking_id+':cancelled:2026-12-15 03:10:00.004382+00'})===null,
    'a different event version in the same millisecond must fail closed');
  assert(await loadAdminMemberCancellationCopyMode(db(row),cancelled)===null,'one event cannot masquerade as the other');
  const neverRead={from(){throw new Error('unqualified route must not read booking')},};
  assert(await loadAdminMemberCancellationCopyMode(neverRead,{...job,channel:'member'})===null,'no member copy projection');
  assert(await loadAdminMemberCancellationCopyMode(neverRead,{...job,event_key:'other-booking:cancellation_requested:2026-12-15'})===null,
    'no cross-booking event copy projection');
});
Deno.test('ADMIN-TECH-CANCEL: shows administrator, own service and schedule only', async () => {
 const job='30000000-0000-4000-8000-000000000009', recipient='U'+'b'.repeat(32);
 let captured='', retryKey='';
 const send:typeof fetch=async(_url,init)=>{
  captured=String(init?.body);
  retryKey=new Headers(init?.headers).get('X-Line-Retry-Key')||'';
  return new Response(null,{status:200});
 };
 const result=await deliverTechnicianBookingNotice(job,{
  recipientId:recipient,token:'synthetic',
  card:{kind:'admin-cancelled',startAt:'2099-01-02 11:30',endAt:'2099-01-02 12:30',
    bookingName:'測試預約 0912345678',items:['自己的服務'],note:'不應傳出的私人備註',
    coworkers:[{name:'其他技師',items:['其他人的服務'],
      startAt:'2099-01-02 11:30',endAt:'2099-01-02 12:30'}]},
 },send);
 assert(result.accepted&&retryKey===job,'the unchanged outbox ID is the retry key');
 const payload=JSON.parse(captured);
 assert(payload.to===recipient&&payload.messages[0].altText.includes('管理端取消預約'),'administrator action is labeled accurately');
 assert(captured.includes('自己的服務')&&captured.includes('11:30'),'technician can identify the canceled assignment');
 assert(!/0912345678|私人備註|其他技師|其他人的服務|用戶已取消預約/.test(captured),'cancellation does not expose notes or other assignments');
});

Deno.test('copy URL in notification follows the same current merchant projection, no fallback on error',async()=>{
 const route='https://liff.line.me/2010791619-frontdesk?business=source-shop&targetBusiness=shop-a';
 let allowed=true,fail=false,business='shop-a';
 const db={rpc:async(name:string)=>{
  assert(name==='platform_booking_copy_frontdesk','only the scoped resolver is called');
  if(fail)throw Error('isolated fixture failure');
  return {data:{business,appendFrontdeskCopyLink:allowed,frontdeskCopyRoute:route}};
 }};
 assert(await frontdeskRouteForStore(db,'shop-a')===route,'current shared entrance is used');
 allowed=false;assert(await frontdeskRouteForStore(db,'shop-a')==='','disabled preference omits the entrance');
 allowed=true;business='shop-b';assert(await frontdeskRouteForStore(db,'shop-a')==='','other merchant projection cannot append an entrance');
 business='shop-a';fail=true;assert(await frontdeskRouteForStore(db,'shop-a')==='','unavailable projection preserves the notice without a link');
});

Deno.test('AC429-02 proxy booking title, review link and shared notification-only privacy', () => {
  const id='22222222-2222-4222-8222-222222222222';
  const job={id:'11111111-1111-4111-8111-111111111111',booking_id:id,event_key:id+':created',channel:'frontdesk',
    attempt_count:1,recipient:'U'+'a'.repeat(32),message_text:'【登記預約申請】\n預約人：陳會員\n服務：合成服務'};
  const entry={business:'tenant-a',liffId:'2010999999-desk',recipientId:job.recipient,permissionMode:'notify'};
  const base='https://liff.line.me/'+entry.liffId+'?business='+entry.business;
  const card=buildBookingFlexMessage({...job,frontdeskCanReview:true,frontdeskUri:base+'&bookingId='+id});
  assert(card.altText.startsWith('登記預約申請')&&JSON.stringify(card.contents.header).includes('登記預約申請'),'header and push title');
  assert(JSON.stringify(card.contents.footer).includes(base+'"'),'review opens same merchant queue');
  for(const signal of [sharedFrontdeskDeliveryJob(job,entry),sharedFrontdeskOperationsNotice(job,entry)]){
    assert(signal?.message_text.startsWith('【登記預約申請】'),'preserve title on shared route');
    assert(!JSON.stringify(signal).includes('陳會員')&&!JSON.stringify(signal).includes('合成服務'),'redact unapproved details');
  }
});

Deno.test('AC429-02 shared proxy title uses the verified route, preserving source proof and review privacy',()=>{
  const id='22222222-2222-4222-8222-222222222222';
  const entry={business:'tenant-a',liffId:'2010999999-desk',recipientId:'U'+'a'.repeat(32),
    bookingBusinessName:'甲店',proxyBookingCreated:true};
  for(const message_text of ['櫃檯預約通知','merchant-source:2']){
    const job={id:'11111111-1111-4111-8111-111111111111',booking_id:id,event_key:id+':created',
      channel:'shared_frontdesk',attempt_count:1,message_text};
    const generic=sharedFrontdeskOperationsNotice(job,entry);
    assert(generic?.message_text.startsWith('【登記預約申請】\n商家：甲店\n'),'verified shared title');
    assert(!JSON.stringify(generic).includes(id)&&!JSON.stringify(generic).includes('merchant-source:'),'signal only');
    const card=buildBookingFlexMessage(generic!);
    assert(card.altText.startsWith('登記預約申請')&&JSON.stringify(card.contents.header).includes('登記預約申請'),'shared push title');
    const details='\n預約人：陳會員\n服務：合成服務';
    for(const title of ['【預約】','【預約申請】','【登記預約申請】']){
      const reviewed=sharedFrontdeskOperationsNotice(job,{...entry,reviewMessage:title+details});
      assert(reviewed?.message_text==='【登記預約申請】\n商家：甲店'+details,'review title with authorized details');
    }
    assert(!sharedFrontdeskOperationsNotice(job,{...entry,proxyBookingCreated:false})?.message_text.includes('登記預約申請'),'ordinary booking');
    assert(!sharedFrontdeskOperationsNotice({...job,event_key:id+':modified:1'},entry)?.message_text.includes('登記預約申請'),'other event');
    assert(job.message_text===message_text,'unchanged source marker');
  }
});

Deno.test('admin 429 honors a longer Retry-After, without applying it to a different channel',async()=>{
 const send=(async()=>new Response(null,{status:429,headers:{'Retry-After':'900'}})) as typeof fetch;
 const admin=await deliver({...sampleJob,channel:'admin'},'fixture',send);
 assert(admin.retryAfterMs===900000,'preserve delay for the outbox');
 const member=await deliver({...sampleJob,channel:'member'},'fixture',send);
 assert(!Reflect.has(member,'retryAfterMs'),'unchanged member contract');
});

const checkedAt = Date.parse('2026-12-30T09:00:00Z');
const adminClaim = { ...sampleJob, channel: 'admin', attempt_count: 1, first_attempt_at: new Date(checkedAt).toISOString() };
const rejected = { accepted: false, status: 429, retryable: true, lineRequestId: 'request-a' };

Deno.test('AC513-429 monthly cap shares one pair of quota GETs and skips pushes until a fresh check', async () => {
  const urls: string[] = [];
  let usage = 200;
  const send = (async (url, init) => {
    urls.push(String(url));
    assert(init?.method === 'GET' && init.redirect === 'error' && !!init.signal && !init.body, 'quota only');
    assert(new Headers(init.headers).get('Authorization') === 'Bearer fixture', 'only current trusted token');
    return Response.json(String(url).endsWith('/consumption') ? { totalUsage: usage } : { type: 'limited', value: 200 });
  }) as typeof fetch;
  const limit = adminRateLimit('fixture', send, () => checkedAt);
  assert(await limit(adminClaim) === null && !urls.length, 'no query on healthy first send');
  const next = await Promise.all([limit(adminClaim, rejected), limit({...adminClaim,id:'b'}, rejected)]);
  assert(urls.join(' ') === 'https://api.line.me/v2/bot/message/quota https://api.line.me/v2/bot/message/quota/consumption', 'one pair per batch');
  for (const row of next) {
    assert(row?.status === 'pending' && row.accepted_at === null && row.last_error.includes('MONTHLY_QUOTA_EXHAUSTED'), 'no false success');
    assert(Date.parse(row.next_attempt_at) - checkedAt === 3600000 && row.line_request_id === 'request-a', 'avoid rapid retry');
  }
  const deferred = await limit({...adminClaim,id:'c'});
  assert(deferred?.status === 'pending' && !Object.hasOwn(deferred,'line_request_id'), 'do not copy request IDs to another recipient');
  const retry = {...adminClaim, attempt_count: 2, last_error: 'LINE HTTP 429'};
  assert((await adminRateLimit('fixture',send,()=>checkedAt)(retry))?.status === 'pending', 'avoid push on known exhausted retry');
  usage = 5;
  assert(await adminRateLimit('fixture',send,()=>checkedAt)(retry) === null, 'recovered quota permits original UUID');
  assert((await limit({...retry,attempt_count:5}))?.status === 'failed', 'fifth claim is terminal');
  assert((await limit({...retry,first_attempt_at:new Date(checkedAt-11*3600000).toISOString()}))?.status === 'failed', '12h limit is preserved');
});

Deno.test('AC513-429 temporary and unavailable quota responses keep the longer safe backoff without inferring exhaustion', async () => {
  assert(retryDelay('Wed, 30 Dec 2026 09:15:00 GMT',checkedAt) === 900000, 'HTTP date');
  assert(retryDelay('-4') === undefined && retryDelay('not a date') === undefined, 'invalid header');
  for (const response of [() => Response.json({type:'none'}), () => new Response(null,{status:429}),
    () => Response.json({type:'limited',value:-1}), () => Response.json({type:'limited',value:0,totalUsage:'0'}),
    () => new Response('bad json'), () => { throw new Error('unavailable'); }]) {
    const limit=adminRateLimit('fixture',(async()=>response()) as typeof fetch,()=>checkedAt);
    const row=await limit(adminClaim,{...rejected,retryAfterMs:900000});
    assert(row?.last_error === 'LINE HTTP 429' && Date.parse(row.next_attempt_at)===checkedAt+900000, 'respect LINE delay');
    assert((await limit(adminClaim))?.status==='pending','defer later jobs during explicit cooldown');
    const fresh=adminRateLimit('fixture',(async()=>response()) as typeof fetch,()=>checkedAt);
    const short=await fresh(adminClaim,{...rejected,retryAfterMs:5000});
    assert(short?.status==='pending' && Date.parse(short.next_attempt_at)===checkedAt+120000, 'do not reduce existing backoff');
    assert((await fresh(adminClaim,{...rejected,retryAfterMs:retryDelay('99999999999999')}))?.status==='failed','no stale push');
    assert(await fresh(adminClaim,{...rejected,status:409,accepted:true})===null,'retain accepted retry semantics');
  }
});

Deno.test('AC513-429 quota diagnostics reject unscoped, disabled, forged or cross-shop input and return only counters', async () => {
  const request={action:'admin-line-quota', business:'a'};
  const admin={LINE_BOOKING_ADMIN_CHANNEL_ACCESS_TOKEN:'fixture'};
  const calls:string[]=[];
  const send=(async(url,init)=>{
    calls.push(String(url));
    assert(init?.method==='GET','never push from diagnostics');
    return Response.json({type:'limited',value:500,totalUsage:203,debug:'sensitive'});
  }) as typeof fetch;
  for(const slug of [undefined,'','b']) assert(!adminQuotaDiagnostic(request,slug,admin,send),'tenant required');
  assert(!adminQuotaDiagnostic(request,'a',{},send),'missing credentials');
  assert(!adminQuotaDiagnostic(request,'a',{...admin,ADMIN_NOTIFICATIONS_DISABLED:true},send),'route disabled');
  assert(!adminQuotaDiagnostic({...request,recipient:'injected'},'a',admin,send),'no recipient input');
  assert(!adminQuotaDiagnostic({...request,token:'injected'},'a',admin,send),'no credential input');
  assert(!calls.length,'denials never fetch');
  const quota = await adminQuotaDiagnostic(request,'a',admin,send);
  assert(JSON.stringify(quota)===JSON.stringify({state:'available',limit:500,used:203}),'only numeric metadata');
  const unavailable=await adminQuotaDiagnostic(request,'a',admin,(async()=>new Response('sensitive',{status:403})) as typeof fetch);
  assert(JSON.stringify(unavailable)==='{"state":"unknown"}','no raw error details');
});

Deno.test('AC513-429 same notice survives quota recovery, 409 requires a receipt, other channels stay independent', async () => {
  let used=200;
  const pushes:{key:string|null;to:string}[]=[];
  const send=(async(url,init)=>{
    if(init?.method==='GET') return Response.json(String(url).endsWith('/consumption')
      ? {totalUsage:used} : {type:'limited',value:200});
    const key=new Headers(init?.headers).get('x-line-retry-key');
    pushes.push({key,to:JSON.parse(String(init?.body)).to});
    if(pushes.length===1)return new Response(null,{status:429});
    return new Response(null,{status:409,headers:{'x-line-accepted-request-id':'accepted'}});
  }) as typeof fetch;
  const limited=adminRateLimit('fixture',send,()=>checkedAt);
  const first=await limited(adminClaim,await deliver(adminClaim,'fixture',send));
  assert(first?.status==='pending' && !first.accepted_at,'rejected admin push stays on its row');
  const second={...adminClaim,attempt_count:2,last_error:first.last_error};
  const defer=await adminRateLimit('fixture',send,()=>Date.parse(first.next_attempt_at))(second);
  assert(defer?.status==='pending' && pushes.length===1,'only GET while over quota');
  used=0;
  const restored=adminRateLimit('fixture',send,()=>Date.parse(defer.next_attempt_at));
  const third={...second,attempt_count:3};
  assert(await restored(third)===null,'quota recovered');
  const receipt=await deliver(third,'fixture',send);
  assert(receipt.accepted && receipt.lineRequestId==='accepted' && await restored(third,receipt)===null,'finish once with receipt');
  assert(JSON.stringify(pushes)===JSON.stringify([1,2].map(()=>({key:adminClaim.id,to:adminClaim.recipient}))), 'same UUID and same recipient');
  const unverified=await deliver(third,'fixture',(async()=>new Response(null,{status:409})) as typeof fetch);
  assert(!unverified.accepted,'409 alone never counts as delivered');
});
