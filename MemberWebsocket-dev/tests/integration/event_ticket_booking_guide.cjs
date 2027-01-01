const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '../..');
const read = path => readFileSync(join(root, path), 'utf8');
const html = read('event/index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const waitFor = async (predicate, label) => {
  for (let i = 0; i < 70; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw Error('Timed out: ' + label);
};

function ticket(overrides = {}) {
  return {
    ticket: {
      eventTicketId: 'EVENT-GUIDED', title: '預約限定活動券', ticketType: 'coupon', description: '需先預約服務才可使用',
      startsOn: '2026-11-01', endsOn: '2026-12-31',
      minBookingAmountMode: 'total', minBookingAmount: 300,
      minBookingAmountLabel: '一般預約總金額滿 NT$300',
    },
    claim: { claimId: 'EC-GUIDED', status: 'available', ticketType: 'coupon' },
    eligibleBookings: [],
    canClaim: false, canUse: false, tierEligible: true, availability: 'active',
    ...overrides,
  };
}

async function setup(offer, options = {}) {
  const dom = new JSDOM(html, {
    url: 'https://qa.example/event/?business=shop-a&token=do-not-forward',
    runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  let writes = 0, realtime;
  // Normalize synthetic overrides to the production API's mandatory detail fields.
  offer = { ...offer, ticket: { description: '票券使用規則', ...offer.ticket } };
  w.BusinessContext = { slug: 'shop-a', allows: name => options.bookingDisabled !== true || name !== 'booking' };
  w.MemberSystem = {
    bindDialogKeyboard() {},
    loadConfig: async () => ({}),
    signIn: async () => 'QA synthetic session',
    subscribeRealtime(_config,_surface,callback) { realtime=callback; },
    request: async (_config, _surface, _token, action) => {
      if (action === 'user.event.bootstrap' && options.bootstrap) return options.bootstrap();
      if (action === 'user.event.bootstrap') return {
        profile: { displayName: 'QA 會員' }, usedTickets: [], usedTicketCount: 0,
        bookingSelections: [], offers: [offer],
      };
      writes++;
      throw Error('unexpected mutation: ' + action);
    },
  };
  w.MembershipProgress = { render() {} };
  w.eval(read('ticket-booking-choice.js'));
  w.eval(read('event-ticket-ui.js'));
  w.eval(read('event/app.js'));
  if(options.naturalBoot!==true)w.dispatchEvent(new w.Event('DOMContentLoaded'));
  await waitFor(() => options.expectNoActiveTicket
    ? w.document.getElementById('app').getAttribute('aria-busy') === 'false'
    : w.document.querySelector('#eventList .event-ticket') !== null,
  options.expectNoActiveTicket ? 'ticket list initialized' : 'event cards');
  return { w, dom, writes: () => writes, refresh:()=>realtime(), close: () => dom.window.close() };
}

test('AC-BOOKING-GUIDE-000: automatically issued tickets use the detail modal for booking guidance', async () => {
  const h = await setup(ticket({ claim: { claimId: 'EC-AUTO', status: 'claimed' } }));
  try {
    const card = h.w.document.querySelector('#eventList .event-ticket');
    assert.ok(card, 'issued ticket still visible');
    assert.equal(card.querySelector('[data-ticket-action="booking-guide"]'), null);
    const details = card.querySelector('[data-ticket-action="details"]');
    assert.equal(details?.textContent, '查看預約綁定');
    details.click();
    const guide = h.w.document.querySelector('#ticketModal [data-ticket-booking-guide]');
    assert.ok(guide && !guide.hidden, 'database default claimed status must keep modal booking CTA');
    assert.match(guide.href, /eventTicketId=EVENT-GUIDED/);
    assert.equal(h.writes(), 0, 'guidance must not mutate or issue tickets');
  } finally { h.close(); }
});

test('AC-BOOKING-GUIDE-001: owned ticket exposes one booking link inside details, not on its card', async () => {
  const h = await setup(ticket());
  try {
    const { document: d } = h.w;
    const card = d.querySelector('#eventList .event-ticket');
    assert.ok(card);
    assert.match(card.textContent, /預約限定活動券/);
    assert.match(card.textContent, /已發放/);
    assert.match(card.textContent, /送出前勾選/);
    assert.equal(card.querySelector('[data-ticket-action="booking-guide"]'), null);
    const details = card.querySelector('[data-ticket-action="details"]');
    assert.equal(details?.textContent, '查看預約綁定');
    details.click();
    const link = d.querySelector('#ticketModal [data-ticket-booking-guide]');
    assert.ok(link && !link.hidden);
    assert.equal(link.textContent, '前往預約使用（預約時勾選這張票券）');
    const url = new URL(link.href);
    assert.equal(url.pathname, '/booking/');
    assert.equal(url.searchParams.get('business'), 'shop-a');
    assert.equal(url.searchParams.get('eventTicketId'), 'EVENT-GUIDED');
    assert.equal(url.searchParams.has('token'), false, 'never copy credentials into booking navigation');
    assert.equal(h.w.document.querySelectorAll('[data-ticket-action="claim"]').length, 0);
    assert.equal(h.writes(), 0);
  } finally { h.close(); }
});

test('AC-BOOKING-GUIDE-002: ticket detail has the only guided link rather than a direct redemption', async () => {
  const h = await setup(ticket());
  try {
    const d = h.w.document;
    assert.equal(d.querySelectorAll('#eventList [data-ticket-action="booking-guide"]').length, 0);
    d.querySelector('[data-ticket-action="details"]').click();
    const link = d.querySelector('#ticketModal [data-ticket-booking-guide]');
    assert.ok(link && !link.hidden);
    assert.match(link.textContent, /前往預約使用/);
    assert.match(d.querySelector('#ticketModalStatus').textContent, /送出預約前勾選此券/);
    assert.equal(d.querySelector('#ticketModalAction').classList.contains('hidden'), true);
    assert.equal(h.writes(), 0);
  } finally { h.close(); }
});

test('AC-BOOKING-GUIDE-003: direct-use, reserved, exhausted, unauthorized and transferred tickets have no guide', async () => {
  const variants = [
    ticket({ ticket: { eventTicketId: 'EVENT-GUIDED', title: '直接使用票券' }, canUse: true, eligibleBookings: [{ bookingId: 'no-booking' }] }),
    ticket({ reservedForBooking: true }),
    ticket({ soldOut: true }),
    ticket({ tierEligible: false }),
    ticket({ transferredOut: true, claim: null }),
    ticket({ claim: null }),
    ticket({ availability: 'ended' }),
  ];
  for (const offer of variants) {
    const h = await setup(offer,{expectNoActiveTicket:offer.transferredOut===true});
    try {
      assert.equal(h.w.document.querySelectorAll('[data-ticket-action="booking-guide"]').length, 0,
        'never navigate to booking for an unavailable, direct-use or unissued ticket');
      if (offer.transferredOut) {
        assert.equal(h.w.document.querySelectorAll('#eventList .event-ticket').length,0,
          'a transferred-away ticket cannot appear as an active ticket card');
      }
      assert.equal(h.writes(), 0);
    } finally { h.close(); }
  }
  const disabled = await setup(ticket(), { bookingDisabled: true });
  try {
    assert.equal(disabled.w.document.querySelectorAll('[data-ticket-action="booking-guide"]').length, 0);
  } finally { disabled.close(); }
});

test('AC-BOOKING-GUIDE-004: booking handoff never auto-issues and highlights only a matching owned claim', () => {
  const index = read('booking/index.html');
  const benefits = read('booking/booking-benefits.js');
  assert.match(index, /id="bookingTicketGuide"/);
  assert.match(index, /id="appointmentPanel"[\s\S]*id="bookingBenefits"[^>]+aria-label="優惠選項"/);
  assert.match(benefits, /guidedTicketId/);
  assert.match(benefits, /item\.kind === 'event' && item\.id === guidedTicketId && item\.selectionId/);
  assert.match(benefits, /card\.classList\.add\('is-guided-ticket'\)/);
  assert.doesNotMatch(benefits, /window\.BookingSystem\.claimEventTicket|勾選並領取/);
  assert.match(index, /沒有適用的服務或空閒時段/);
});

// A real selection-claimed event and realtime invalidation are independent
// existing reads. An older allowed ticket view must never repaint after the
// newer authoritative selection result.
test('AC-454-EVENT-001: older realtime ticket response cannot replace newer selection refresh', async () => {
 let phase='initial',release,reads=0;
 const payload=title=>({profile:{displayName:'QA 會員'},usedTickets:[],usedTicketCount:0,bookingSelections:[],offers:[ticket({ticket:{...ticket().ticket,title}})]});
 const h=await setup(ticket(),{naturalBoot:true,bootstrap:()=>{reads++;if(phase==='hold')return new Promise(resolve=>release=()=>resolve(payload('合成舊活動')));return payload(phase==='new'?'合成新活動':'合成初始活動');}});
 try{phase='hold';const old=h.refresh();await waitFor(()=>Boolean(release),'old realtime read');
  phase='new';h.w.dispatchEvent(new h.w.Event('event-ticket:selection-claimed'));
  await waitFor(()=>h.w.document.getElementById('eventList').textContent.includes('合成新活動'),'new selection refresh');
  release();await old;
  assert.ok(h.w.document.getElementById('eventList').textContent.includes('合成新活動'),'old ticket snapshot must not overwrite new conditions');
  assert.equal(reads,3);assert.equal(h.writes(),0);
 }finally{h.close();}
});

test('R2 successful ticket refresh publishes current tutorial capabilities and rejects older snapshots',async()=>{
 let phase='initial',release;
 const payload=gps=>({profile:{displayName:'QA 會員'},usedTickets:[],usedTicketCount:0,bookingSelections:[],offers:[ticket({ticket:{...ticket().ticket,requiresLocation:gps}})]});
 const h=await setup(ticket(),{naturalBoot:true,bootstrap:()=>phase==='old'?new Promise(resolve=>release=()=>resolve(payload(true))):payload(phase==='initial')});
 try {
  const captured=[];h.w.addEventListener('user-tour:capabilities',event=>captured.push(event.detail.practiceCapabilities));
  phase='old';const old=h.refresh();await waitFor(()=>Boolean(release),'old read');
  phase='new';await h.refresh();assert.equal(captured.length,1);assert.equal(captured[0].ticketGps,false);
  release();await old;assert.equal(captured.length,1,'older read cannot restore tutorial flags');
  phase='initial';await h.refresh();assert.equal(captured.at(-1).ticketGps,true);
  assert.equal(h.writes(),0);
 }finally{h.close();}
});
