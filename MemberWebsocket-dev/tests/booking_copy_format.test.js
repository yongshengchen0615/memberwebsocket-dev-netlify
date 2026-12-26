const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('./helpers/edge-test-fs.cjs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

test('participant-aware booking copy formatter is valid and wired', () => {
  const source = fs.readFileSync(path.join(root, 'booking-copy-format.js'), 'utf8');
  const loader = fs.readFileSync(path.join(root, 'admin/index.html'), 'utf8');

  assert.doesNotThrow(() => new Function(source));
  assert.match(loader, /booking-copy-format\.js/);
  assert.match(source, /booking-group-details-api/);
  const vm = require('node:vm'), context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root,'booking-copy-text.js'),'utf8'),context);
  assert.match(source,/window\.BookingCopyText\.formatClipboard/);
  assert.equal(context.BookingCopyText.format({bookingDate:'2026-10-14',startTime:'10:00',endTime:'11:00',name:'王先生',phone:'0912-345-678',partySize:1,participants:[{items:[{serviceTitle:'肩頸',quantity:2}],technicianName:'甲（主要技師）'}]}),
    '營業日 2026-10-14｜10:00–11:00\n王先生\n電話：0912345678\n預約人數：1 位\n\n第一位預約\n預約項目：肩頸 × 2\n預約技師：甲');
});

test('LINE notification enablement is committed as a migration', () => {
  const migration = fs.readFileSync(
    path.join(root, 'supabase/migrations/20260917151950_enable_booking_line_notifications.sql'),
    'utf8',
  );
  assert.match(migration, /update booking_notifications\.config/);
  assert.match(migration, /set enabled = true/);
});


test('booking notifications use participant details and profile contact fallback', () => {
  const migration = fs.readFileSync(
    path.join(root, 'supabase/migrations/20260918101500_booking_participant_notification_details.sql'),
    'utf8',
  );
  const contactApi = fs.readFileSync(
    path.join(root, 'supabase/functions/booking-contact-api/booking.ts'),
    'utf8',
  );
  const delivery = fs.readFileSync(
    path.join(root, 'supabase/functions/booking-line-notifications/delivery.ts'),
    'utf8',
  );

  assert.match(migration, /booking_participants/);
  assert.match(migration, /booking_participant_items/);
  assert.match(migration, /預約技師：/);
  assert.match(migration, /member_record\.surname/);
  assert.doesNotMatch(migration, /member_record\.display_name/);
  assert.match(contactApi, /members!bookings_member_id_fkey\(surname,salutation,phone\)/);
  assert.match(contactApi, /adminBookingContactClient/);
  const contactProjection=fs.readFileSync(path.join(root,'supabase/functions/_shared/admin-booking-contact.ts'),'utf8');
  assert.match(contactProjection, /source === "member"/);
  assert.match(delivery, /participantsCard/);
  assert.match(delivery, /每位預約明細/);
});

test('clipboard copy shows labeled date, start time and contact without end time', () => {
  const vm = require('node:vm'), context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'booking-copy-text.js'), 'utf8'), context);
  const booking = {
    bookingDate: '2026-10-30', startTime: '11:30', endTime: '12:40',
    name: 'Chen先生', phone: '+886912345678', partySize: 1,
    participants: [{ items: [{ serviceTitle: 'a11', quantity: 1 }], technicianName: '10技師' }],
  };
  assert.equal(context.BookingCopyText.formatClipboard(booking), [
    '日期：2026-10-30',
    '時間：11:30',
    '預約人：Chen先生',
    '電話：0912345678',
    '預約人數：1 位',
    '',
    '第一位預約',
    '性別：未填',
    '預約項目：a11',
    '預約技師：10技師',
  ].join('\n'));
  assert.match(context.BookingCopyText.format(booking), /^營業日 2026-10-30｜11:30–12:40/);
});

test('multi-person clipboard has exact separators and technician projections omit phone', () => {
  const vm = require('node:vm'), context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'booking-copy-text.js'), 'utf8'), context);
  const booking = {
    bookingDate:'2026-12-14',startTime:'10:25',name:'林小姐',phone:'+886 900 000 001',partySize:2,
    participants:[
      {gender:'female',items:[{serviceTitle:'足部30分'}],technicianName:'05'},
      {gender:'male',items:[{serviceTitle:'肩頸45分'}],technicianName:'06'},
    ],
  };
  const expected = '日期：2026-12-14\n時間：10:25\n預約人：林小姐\n電話：0900000001\n預約人數：2 位\n\n第一位預約\n性別：女\n預約項目：足部30分\n預約技師：05\n\n第二位預約\n性別：男\n預約項目：肩頸45分\n預約技師：06';
  assert.equal(context.BookingCopyText.formatClipboard(booking), expected);
  assert.equal(context.BookingCopyText.formatClipboard(booking, {includePhone:false}), expected.replace('電話：0900000001\n',''));
});

test('clipboard and LINE formats keep optional notes attached to the correct participant', () => {
  const vm = require('node:vm'), context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'booking-copy-text.js'), 'utf8'), context);
  const payload = {
    bookingDate: '2026-11-09', startTime:'09:00', endTime:'10:00',
    name:'王先生', phone:'0900123456', partySize:2,
    participants:[
      {items:[{serviceTitle:'肩頸'}],technicianName:'甲',memberNote:'怕冷，請加毯'},
      {items:[{serviceTitle:'腳底'}],technicianName:'乙',memberNote:'力道輕一點'},
    ],
    adminNote:'櫃檯已確認',
  };
  const copy = context.BookingCopyText.formatClipboard(payload);
  const first = copy.indexOf('第一位預約'), second = copy.indexOf('第二位預約');
  assert.ok(first > 0 && second > first);
  assert.ok(copy.indexOf('個別備註：怕冷，請加毯') > first);
  assert.ok(copy.indexOf('個別備註：怕冷，請加毯') < second);
  assert.ok(copy.indexOf('個別備註：力道輕一點') > second);
  assert.ok(copy.endsWith('管理端說明：櫃檯已確認'));
  assert.ok(context.BookingCopyText.format(payload).includes('個別備註：力道輕一點'));
  assert.doesNotMatch(context.BookingCopyText.format({...payload, recordedContactSalutation:'mr', participants:[{gender:'female'}]}), /性別：/);
  const empty = context.BookingCopyText.formatClipboard({ ...payload, participants:payload.participants.map(p=>({...p,memberNote:''})), adminNote:'' });
  assert.doesNotMatch(empty,/個別備註：|管理端說明：/);
});


test('admin gender fallback uses only the verified booking person, not a delegated booker', async () => {
  const { adminBookingPersonGender } = await import('../supabase/functions/_shared/booking-person-gender.mjs');
  assert.deepEqual(adminBookingPersonGender({members:{salutation:' mr '}}), {
    bookingPersonSalutation:'mr', firstParticipantGender:'male',
  });
  assert.deepEqual(adminBookingPersonGender({contact_salutation:'ms',members:{salutation:'mr'}}), {
    bookingPersonSalutation:'ms', firstParticipantGender:'female',
  });
  assert.deepEqual(adminBookingPersonGender({contact_source:'custom',contact_salutation:'ms',members:{salutation:'mr'}}), {
    bookingPersonSalutation:'ms', firstParticipantGender:'',
  });
  assert.deepEqual(adminBookingPersonGender({contact_source:'custom',members:{salutation:'mr'}}), {
    bookingPersonSalutation:'', firstParticipantGender:'',
  });
  const bookedFriend = {service_recipient_member_id:'verified-friend',contact_salutation:'mr',members:{salutation:'mr'}};
  assert.deepEqual(adminBookingPersonGender({...bookedFriend,recipient:{salutation:'ms'}}), {
    bookingPersonSalutation:'ms', firstParticipantGender:'female',
  });
  assert.deepEqual(adminBookingPersonGender(bookedFriend), {
    bookingPersonSalutation:'', firstParticipantGender:'',
  });
  const vm = require('node:vm'), context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root,'booking-copy-text.js'),'utf8'),context);
  const text = context.BookingCopyText;
  assert.equal(text.participantGender({position:1,gender:'male'},0,'female'),'male');
  assert.equal(text.participantGender({position:2},0,'female'),'');
  assert.equal(text.participantGender({position:1},0,'female'),'female');
  assert.equal(text.bookingPersonSalutation({bookingPersonSalutation:'',recordedContactSalutation:'mr'}),'');
});

test('authenticated cancellation-copy link annotates only the matching current booking state', () => {
  const core=fs.readFileSync(path.join(__dirname,'../admin/booking-panel-core.js'),'utf8');
  const start=core.indexOf('  function linkedCancellationCopy(');
  const end=core.indexOf('\n  }',start);
  assert.ok(start>=0&&end>start,'cancellation marker must come from the current booking state');
  const check=vm.runInNewContext(core.slice(start,end+4)+'\nlinkedCancellationCopy');
  const id='known-booking', pending={bookingId:id,status:'confirmed',cancellationRequestedAt:'2026-12-15T03:00:00Z'};
  const cancelled={...pending,status:'cancelled',cancelledAt:'2026-12-15T03:10:00Z',cancellationDecision:'approved'};
  assert.equal(check(pending,new URLSearchParams({bookingId:id,bookingAction:'copy-cancel-requested'})),false);
  assert.equal(check(cancelled,new URLSearchParams({bookingId:id,bookingAction:'copy-cancelled'})),true);
  assert.equal(check(pending,new URLSearchParams({bookingId:id,bookingAction:'copy-cancelled'})),false);
  assert.equal(check(cancelled,new URLSearchParams({bookingId:id,bookingAction:'copy-cancel-requested'})),false);
  assert.equal(check(cancelled,new URLSearchParams({bookingId:'other',bookingAction:'copy-cancelled'})),false);
  assert.equal(check(cancelled,new URLSearchParams({bookingId:id,bookingAction:'copy'})),false);
  const text=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../booking-copy-text.js'),'utf8')+'\nBookingCopyText');
  const ordinary='日期：2026-12-15\n時間：17:30';
  assert.equal(text.withCancellationHeader(ordinary),'------取消預約-----\n'+ordinary);
  const handler=fs.readFileSync(path.join(__dirname,'../booking-copy-format.js'),'utf8');
  assert.match(handler,/bookingCopyCancellation==='true'[\s\S]+?withCancellationHeader\(content\) : content/);
});

test('reservation clipboard keeps original text and appends only a valid scoped frontdesk link', () => {
  const context = {URL, URLSearchParams};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'booking-copy-text.js'), 'utf8'), context);
  const {withFrontdeskLink, withCancellationHeader} = context.BookingCopyText;
  const content = withCancellationHeader('日期：2026-12-16\n時間：10:30');
  const link = 'https://liff.line.me/2010791619-desk?business=shop-a';
  assert.equal(withFrontdeskLink(content, link, 'shop-a'), content+'\n\n'+link);
  assert.equal(withFrontdeskLink(content, link, 'shop-b'), content);
  assert.equal(withFrontdeskLink(content, link+'&bookingId=old-booking', 'shop-a'), content);
  assert.equal(withFrontdeskLink(content, link+'&business=shop-b', 'shop-a'), content);
  assert.equal(withFrontdeskLink(content, 'https://liff.line.me.example.com/2010791619-desk?business=shop-a', 'shop-a'), content);
  assert.equal(withFrontdeskLink(content, 'https://shop.example/frontdesk/?business=shop-a', 'shop-a'), content);
  assert.equal(withFrontdeskLink(content, '', 'shop-a'), content);
  assert.equal(withFrontdeskLink('', link, 'shop-a'), '');
});


test('frontdesk route requires an enabled booking entrance from the intended merchant configuration', () => {
  const context = {URL, URLSearchParams};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'booking-copy-text.js'), 'utf8'), context);
  const {frontdeskRouteForStore} = context.BookingCopyText;
  const verified = {business:'shop-a', frontdesk:{enabled:true, loginChannelId:'2010791619', liffId:'2010791619-desk'}};
  assert.equal(frontdeskRouteForStore(verified, 'shop-a'), 'https://liff.line.me/2010791619-desk?business=shop-a');
  assert.equal(frontdeskRouteForStore(verified, 'shop-b'), '');
  assert.equal(frontdeskRouteForStore({...verified, appendFrontdeskCopyLink:false}, 'shop-a'), '');
  assert.equal(frontdeskRouteForStore({...verified, frontdesk:{...verified.frontdesk, enabled:false}}, 'shop-a'), '');
  assert.equal(frontdeskRouteForStore({...verified, frontdesk:{...verified.frontdesk, liffId:'2010791619-desk?bookingId=1'}}, 'shop-a'), '');
  assert.equal(frontdeskRouteForStore(null, 'shop-a'), '');
});


test('frontdesk preparation never leaks login data or applies a different merchant response', async () => {
  const pending = [];
  const config = {business:'shop-a',supabaseUrl:'https://example.supabase.co',supabasePublishableKey:'publishable',idToken:'private-not-used'};
  const context = {URL, URLSearchParams, AbortSignal, fetch:(endpoint, init) => new Promise(resolve => pending.push({endpoint,init,resolve}))};
  vm.runInNewContext(fs.readFileSync(path.join(root,'booking-copy-text.js'),'utf8'), context);
  const copy = context.BookingCopyText;
  const text = '日期：2026-12-16';
  copy.prepareFrontdesk(config,'shop-a');
  copy.prepareFrontdesk(config,'shop-a');
  copy.prepareFrontdesk(config,'shop-b');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(pending.length,1);
  assert.equal(pending[0].endpoint.href,'https://example.supabase.co/functions/v1/frontdesk-api');
  assert.deepEqual(JSON.parse(pending[0].init.body),{action:'frontdesk.public',business:'shop-a',includeCopyRoute:true});
  assert.equal(copy.prepareClipboard(text,config,'shop-a').text,null);
  pending[0].resolve({ok:true,json:async()=>({ok:true,data:{business:'shop-a',frontdesk:{enabled:true,loginChannelId:'2010791619',liffId:'2010791619-desk'}}})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(copy.prepareClipboard(text,config,'shop-a').text,text+'\n\nhttps://liff.line.me/2010791619-desk?business=shop-a');
  assert.equal(copy.prepareClipboard(text,config,'shop-b').text,text);
  assert.equal(copy.prepareClipboard(text,{...config,supabaseUrl:'https://other.supabase.co'},'shop-a').text,null);
});

test('a first copy after route expiry explicitly waits instead of silently dropping the entrance', async () => {
  let time = 0;
  const reads = [];
  const context = {URL,URLSearchParams,AbortSignal,Date:{now:()=>time},fetch:()=>new Promise(resolve=>reads.push(resolve))};
  vm.runInNewContext(fs.readFileSync(path.join(root,'booking-copy-text.js'),'utf8'),context);
  const copy = context.BookingCopyText;
  const config={business:'shop-a',supabaseUrl:'https://example.supabase.co',supabasePublishableKey:'public'};
  const booking='日期：2026-12-16';
  const route=code=>({ok:true,json:async()=>({ok:true,data:{business:'shop-a',frontdesk:{enabled:true,loginChannelId:'2010791619',liffId:'2010791619-'+code}}})});
  const initial=copy.prepareFrontdesk(config,'shop-a');
  await new Promise(resolve=>setImmediate(resolve));
  reads.shift()(route('old'));
  await initial;
  // A prefetch is not a copy authorization; fresh request binds to the action.
  const checked=copy.prepareClipboard(booking,config,'shop-a');
  assert.equal(checked.text,null);
  await new Promise(resolve=>setImmediate(resolve));reads.shift()(route('old'));await checked.pending;
  assert.match(copy.prepareClipboard(booking,config,'shop-a').text,/2010791619-old/);
  time=60001;
  const expired=copy.prepareClipboard(booking,config,'shop-a');
  assert.equal(expired.text,null,'no outdated or incomplete text is submitted to the clipboard');
  assert.equal(typeof expired.pending?.then,'function');
  await new Promise(resolve=>setImmediate(resolve));
  reads.shift()(route('new'));
  await expired.pending;
  assert.match(copy.prepareClipboard(booking,config,'shop-a').text,/2010791619-new/);
});

test('authoritative copy projection accepts only safe same-merchant local or shared URLs, never falling back to a disabled route',()=>{
  const context={URL,URLSearchParams};
  vm.runInNewContext(fs.readFileSync(path.join(root,'booking-copy-text.js'),'utf8'),context);
  const copy=context.BookingCopyText;
  const local={business:'shop-a',frontdesk:{enabled:true,loginChannelId:'2010791619',liffId:'2010791619-desk'}};
  const shared='https://liff.line.me/2010791619-shared?business=source-shop&targetBusiness=shop-a';
  assert.equal(copy.frontdeskRouteForStore({...local,frontdeskCopyRoute:shared},'shop-a'),shared);
  for(const frontdeskCopyRoute of ['',null,shared.replace('targetBusiness=shop-a','targetBusiness=shop-b'),shared+'&token=private']) {
    assert.equal(copy.frontdeskRouteForStore({...local,frontdeskCopyRoute},'shop-a'),'');
  }
  assert.equal(copy.frontdeskRouteForStore({...local,appendFrontdeskCopyLink:false,frontdeskCopyRoute:shared},'shop-a'),'');
});

test('copy cache invalidation makes a changed preference authoritative and fences an old pending result',async()=>{
  const pending=[];
  const context={URL,URLSearchParams,AbortSignal,fetch:()=>new Promise(resolve=>pending.push(resolve))};
  vm.runInNewContext(fs.readFileSync(path.join(root,'booking-copy-text.js'),'utf8'),context);
  const copy=context.BookingCopyText;
  const config={business:'shop-a',supabaseUrl:'https://example.supabase.co',supabasePublishableKey:'publishable'};
  const text='預約資料';
  const r1=copy.prepareFrontdesk(config,'shop-a');
  await new Promise(resolve=>setImmediate(resolve));assert.equal(pending.length,1);
  const beforeRevision=copy.frontdeskCopyRevision();
  copy.invalidateFrontdesk();
  assert.equal(copy.frontdeskCopyRevision(),beforeRevision+1,'prepared on-demand clipboard actions can fence invalidation');
  const r2=copy.prepareClipboard(text,config,'shop-a');assert.equal(r2.text,null);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(pending.length,2);
  pending[0]({ok:true,json:async()=>({ok:true,data:{business:'shop-a',frontdeskCopyRoute:'https://liff.line.me/2010791619-old?business=shop-a'}})});
  pending[1]({ok:true,json:async()=>({ok:true,data:{business:'shop-a',frontdeskCopyRoute:'',appendFrontdeskCopyLink:false}})});
  await Promise.all([r1,r2.pending]);
  assert.equal(copy.prepareClipboard(text,config,'shop-a').text,text);
});

test('completed copy consumes its entrance proof; a second action must revalidate even before cache expiry',async()=>{
 let now=0;
 const reads=[];
 const context={URL,URLSearchParams,AbortSignal,Date:{now:()=>now},fetch:()=>new Promise(resolve=>reads.push(resolve))};
 vm.runInNewContext(fs.readFileSync(path.join(root,'booking-copy-text.js'),'utf8'),context);
 const copy=context.BookingCopyText,config={business:'shop-a',supabaseUrl:'https://example.supabase.co',supabasePublishableKey:'public'};
 const text='本次預約資料';
 const confirmed=()=>({ok:true,json:async()=>({ok:true,data:{business:'shop-a',frontdeskCopyRoute:'https://liff.line.me/2010791619-desk?business=shop-a',appendFrontdeskCopyLink:true}})});
 const first=copy.prepareClipboard(text,config,'shop-a');assert.equal(first.text,null);
 await new Promise(resolve=>setImmediate(resolve));reads.shift()(confirmed());await first.pending;
 assert.match(copy.prepareClipboard(text,config,'shop-a').text,/liff.line.me/);
 now=1000;
 const second=copy.prepareClipboard(text,config,'shop-a');
 assert.equal(second.text,null,'a later action must not paste the previous permission decision');
 await new Promise(resolve=>setImmediate(resolve));reads.shift()({ok:true,json:async()=>({ok:true,data:{business:'shop-a',frontdeskCopyRoute:'',appendFrontdeskCopyLink:false}})});
 await second.pending;assert.equal(copy.prepareClipboard(text,config,'shop-a').text,text);
});

test('AC505-copy: clipboard and cancellation use names without either display badge and keep notes intact', () => {
  const context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root,'booking-copy-text.js'),'utf8'),context);
  const text = context.BookingCopyText;
  const booking = { participants: [
    {technicianName:'10號（主要技師）'},
    {technicianName:'37號（女）（活動專屬技師）',memberNote:'保留（活動專屬技師）備註'},
  ]};
  const snapshot = structuredClone(booking);
  for (const output of [text.format(booking), text.formatClipboard(booking), text.withCancellationHeader(text.formatClipboard(booking))]) {
    assert.deepEqual(output.split('\n').filter(line=>line.startsWith('預約技師：')),['預約技師：10號','預約技師：37號（女）']);
    assert.match(output,/個別備註：保留（活動專屬技師）備註/);
  }
  assert.deepEqual(booking,snapshot);
});
