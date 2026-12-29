const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');

for (const mode of ['direct', 'approval']) {
  test('AC-001/002: member booking UI only supports verified direct cancellation; server mode: ' + mode, async () => {
    const html = fs.readFileSync(path.join(root, 'booking/index.html'), 'utf8');
    const dom = new JSDOM(html, {
      url: 'https://bookings.test/booking/?business=test-shop',
      runScripts: 'outside-only', pretendToBeVisual: true,
    });
    const w = dom.window;
    const tick = () => new Promise(resolve => setTimeout(resolve, 30));
    const cfg = { supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'publishable-test' };
    const bookingId = '30000000-0000-4000-8000-000000000001';
    const serviceId = '20000000-0000-4000-8000-000000000001';
    const booking = { bookingId, status: 'confirmed', updatedAt: '2026-11-24T09:00:00Z',
      bookingDate: '2099-01-02', startTime: '10:00', endTime: '11:00',
      items: [{ serviceId, serviceTitle: '測試服務', quantity: 1 }] };
    const data = { today: '2026-11-24', settings: { minAdvanceDays: 0,
      workStartTime: '09:00', workEndTime: '18:00' },
      services: [{ serviceId, title: '測試服務', durationMinutes: 60,
        priceAmount: 100, isActive: true }], bookings: [booking] };
    let requested = false;
    const calls = [];
    w.MembershipProgress = { render() {} };
    w.confirm = () => true;
    w.matchMedia = () => ({ matches: false });
    w.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      if (body.action === 'user.booking.bootstrap') {
        assert.equal(body.activeHistory,true);
        return new Response(JSON.stringify({ ok: true, data: { ...structuredClone(data), cancellationMode:mode } }));
      }
      if (body.action === 'user.booking.slots') return new Response(JSON.stringify({ ok: true, data: { slots: [] } }));
      if (body.action === 'member.list') return new Response(JSON.stringify({
        ok: true, data: { cancellationMode: mode,
          requests: requested && mode === 'approval' ? [{
            bookingId, cancellationRequestedAt: '2026-11-24T10:00:00Z',
          }] : [] },
      }));
      if (body.action === 'member.request') {
        requested = true;
        if (mode === 'direct') booking.status = 'cancelled';
        return new Response(JSON.stringify({ ok: true, data: {
          directCancelled: mode === 'direct',
          request: { bookingId, cancellationRequestedAt: '2026-11-24T10:00:00Z' },
        } }));
      }
      throw Error('Unexpected endpoint ' + body.action);
    };
    w.eval(fs.readFileSync(path.join(root, 'booking/common.js'), 'utf8'));
    Object.assign(w.BookingSystem, {
      loadConfig: async () => cfg,
      signIn: async () => 'test-token',
      subscribeRealtime: () => () => {},
      memberProfile: async () => ({}),
      addDays: (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10),
      formatDate: x => x,
    });
    try {
      w.eval(fs.readFileSync(path.join(root, 'booking/onsite-edit-policy.js'), 'utf8'));
      w.eval(fs.readFileSync(path.join(root, 'booking/member-ui.js'), 'utf8'));
      w.eval(fs.readFileSync(path.join(root, 'booking/app.js'), 'utf8'));
      await tick(); await tick();
      w.dispatchEvent(new w.CustomEvent('booking:history-date-selected', { detail: { date: booking.bookingDate } }));
      const button = [...w.document.querySelectorAll('.booking-item button')]
        .find(b => b.textContent.trim() === '取消預約');
      assert.ok(button, 'only the direct cancellation button may appear');
      assert.ok(![...w.document.querySelectorAll('.booking-item button')].some(b => b.textContent.includes('申請取消')));
      if (mode === 'approval') {
        assert.equal(button.disabled, true, 'retired approval mode cannot create a new request');
        button.click();
        await tick();
        assert.equal(calls.filter(c => c.action === 'member.request').length, 0);
        assert.equal(booking.status, 'confirmed');
        assert.ok(w.document.querySelector('#bookingList .booking-item'), 'original booking stays until confirmed cancellation');
        return;
      }
      assert.equal(button.disabled, false);
      button.click();
      await tick(); await tick();
      assert.equal(calls.filter(c => c.action === 'member.request').length, 1);
      assert.equal(calls.filter(c => c.action === 'member.list').length, 0, 'bootstrap supplies the mode without loading cancellation records');
      assert.equal(calls.filter(c => c.action === 'user.booking.bootstrap').length, 1, 'acknowledged cancellation does not reload the inactive booking');
      assert.equal(calls.find(c => c.action === 'member.request').bookingId, bookingId);
      assert.equal(w.document.querySelector('#bookingList .booking-item'), null);
      const notice = w.document.getElementById('bookingManagementStatus');
      assert.equal(notice.hidden, false, 'the cancellation outcome remains visible in the open day dialog');
      assert.equal(booking.status, 'cancelled');
      assert.match(notice.textContent, /預約已取消/);
    } finally { w.close(); }
  });
}
