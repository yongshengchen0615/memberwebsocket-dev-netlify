const { test } = require('node:test');
const assert = require('node:assert/strict');
const policy = import('../supabase/functions/_shared/tier-ticket-category-limits.mjs');

test('category caps independently use the tighter positive merchant or tier cap', async () => {
  const { effectiveTicketCap } = await policy;
  assert.equal(effectiveTicketCap(4, 2), 2);
  assert.equal(effectiveTicketCap(2, 4), 2);
  assert.equal(effectiveTicketCap(0, 3), 3);
  assert.equal(effectiveTicketCap(4, 0), 4);
  assert.equal(effectiveTicketCap(0, 0), 0);
  assert.equal(effectiveTicketCap(0, null), 0);
});

test('missing or invalid merchant setting retains its default but invalid tier does not override it', async () => {
  const { effectiveTicketCap } = await policy;
  assert.equal(effectiveTicketCap(null, 0), 1);
  assert.equal(effectiveTicketCap(undefined, 8), 1);
  assert.equal(effectiveTicketCap(4, 2.5), 4);
  assert.equal(effectiveTicketCap(4, -1), 4);
  assert.equal(effectiveTicketCap(4, 51), 4);
  assert.equal(effectiveTicketCap(51, 0), 1);
});

test('daily allowance distinguishes exhausted from unlimited', async () => {
  const { remainingTicketCount } = await policy;
  assert.equal(remainingTicketCount(3, 1), 2);
  assert.equal(remainingTicketCount(3, 3), 0);
  assert.equal(remainingTicketCount(3, 4), 0);
  assert.equal(remainingTicketCount(0, 4), null);
});
