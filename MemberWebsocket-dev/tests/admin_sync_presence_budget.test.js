const test = require('node:test');
const assert = require('node:assert/strict');

const NOW = '2026-11-10T04:02:00+00:00';
const EVENT_HISTORY = [
  { id: 9, created_at: NOW, scope: 'admin', event_type: 'booking.db.bookings.update' },
  { id: 10, created_at: NOW, scope: 'admin', event_type: 'user.booking.presence.offline' },
  { id: 11, created_at: NOW, scope: 'admin', event_type: 'member.presence.changed' },
];

async function revisionFor(history = EVENT_HISTORY, surface = 'admin', authorized = true, businessFeatures) {
  const { syncRevision } = await import('../supabase/functions/_shared/sync-revision.mjs');
  const calls = [];
  const db = {
    businessFeatures,
    from(table) {
      let rows = history;
      return {
        select() { return this; },
        eq() { return this; },
        in(field, values) { rows = rows.filter(row => values.includes(row[field])); return this; },
        not(field, operator, pattern) {
          assert.equal(field, 'event_type');
          assert.equal(operator, 'like');
          assert.equal(pattern, '%.presence.%');
          rows = rows.filter(row => !row.event_type.includes('.presence.'));
          return this;
        },
        order(field, { ascending }) {
          rows = rows.toSorted((a, b) => ascending ? a[field] - b[field] : b[field] - a[field]);
          return this;
        },
        limit(count) { rows = rows.slice(0, count); return this; },
        async maybeSingle() {
          calls.push(table);
          if (table === 'admins') return { data: { role: authorized ? 'admin' : 'member', status: 'active' }, error: null };
          if (table === 'members') return { data: { status: authorized ? 'active' : 'disabled' }, error: null };
          return { data: rows[0] || null, error: null };
        },
      };
    },
  };
  const createError = (status, code, message) => Object.assign(new Error(message), { status, code });
  return { run: () => syncRevision(db, surface, 'synthetic-user', createError), calls };
}

test('AC-429-001: admin presence-only changes do not trigger a full-panel revision', async () => {
  const { run } = await revisionFor();
  assert.equal((await run()).revision, '9:' + NOW);
});

test('AC-429-002: actual booking data changes still trigger an admin revision', async () => {
  const { run } = await revisionFor([
    { id: 12, created_at: NOW, scope: 'admin', event_type: 'booking.benefits.changed' },
    ...EVENT_HISTORY,
  ]);
  assert.equal((await run()).revision, '12:' + NOW);
});

test('AC-429-003: member-facing subscriptions retain their existing revisions', async () => {
  const { run } = await revisionFor([
    { id: 22, created_at: NOW, scope: 'member', event_type: 'user.member.presence.online' },
  ], 'member');
  assert.equal((await run()).revision, '22:' + NOW);
});

test('AC-429-004: unauthorized admins remain blocked before revision reads', async () => {
  const { run, calls } = await revisionFor([], 'admin', false);
  await assert.rejects(run, { code: 'ADMIN_REQUIRED', status: 403 });
  assert.deepEqual(calls, ['admins']);
});

test('AC-429-005: presence-only history has a stable empty admin revision', async () => {
  const { run } = await revisionFor([
    { id: 2, created_at: NOW, scope: 'admin', event_type: 'member.presence.changed' },
  ]);
  assert.equal((await run()).revision, '0');
});

test('AC449-sync-01 dual-feature event revisions include calendar changes in the same lookup until revocation', async () => {
  const grants = { events: true, calendar: true };
  const history = [{ id: 1, created_at: NOW, scope: 'event' }];
  const { run, calls } = await revisionFor(history, 'event', true, grants);
  const read = async () => {
    const { revision } = await run();
    assert.deepEqual(calls.splice(0), ['members', 'realtime_events']);
    return revision;
  };
  const before = await read();
  history.push({ id: 2, created_at: NOW, scope: 'calendar', event_type: 'admin.calendar-items.save' },
    { id: 3, created_at: NOW, scope: 'admin' }, { id: 4, created_at: NOW, scope: 'points' });
  const updated = await read();
  assert.notEqual(updated, before);
  assert.equal(updated.split(':')[0], '2');
  grants.calendar = false;
  const revoked = await read();
  assert.notEqual(revoked, updated);
  history.push({ id: 5, created_at: NOW, scope: 'calendar', event_type: 'admin.calendar-items.delete' });
  assert.equal(await read(), revoked);
  grants.calendar = true;
  assert.equal((await read()).split(':')[0], '5');
  history.push({ id: 6, created_at: NOW, scope: 'event' });
  assert.equal((await read()).split(':')[0], '6');
  history.push({ id: 7, created_at: NOW, scope: 'all' });
  assert.equal((await read()).split(':')[0], '7');
});

test('AC449-sync-02 no legacy or single-feature scope expansion and no reads for disabled members', async () => {
  const history = [{ id: 1, created_at: NOW, scope: 'all' }, { id: 2, created_at: NOW, scope: 'calendar' }];
  for (const grants of [undefined, { events: true }, { calendar: true }, { events: true, calendar: 'true' },
    { events: false, calendar: true }, { events: true, calendar: false }]) {
    const { run } = await revisionFor(history, 'event', true, grants);
    assert.equal((await run()).revision.split(':')[0], '1');
  }
  const grants = { events: true, calendar: true };
  history.push({ id: 3, created_at: NOW, scope: 'event' });
  const calendar = await revisionFor(history, 'calendar', true, grants);
  assert.equal((await calendar.run()).revision.split(':')[0], '2');
  const denied = await revisionFor(history, 'event', false, grants);
  await assert.rejects(denied.run, { code: 'MEMBER_DISABLED' });
  assert.deepEqual(denied.calls, ['members']);
});
