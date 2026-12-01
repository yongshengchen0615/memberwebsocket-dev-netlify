const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const source = file => readFileSync(join(__dirname, '..', file), 'utf8');
const actor = 'U' + 'a'.repeat(32);
const loginChannel = '2012685248', liffId = loginChannel + '-TestEntry';
const messagingChannel = '2012685235';
const accessToken = 'synthetic-' + 'x'.repeat(44);
const encryptionKey = Buffer.alloc(32, 9).toString('base64');

async function save(id, sharedNotificationOnly = undefined, verifiedChannelId = messagingChannel) {
 const { frontdeskAdmin } = await import('../supabase/functions/_shared/frontdesk-admin.mjs');
 const calls = [];
 const db = { rpc: async (name, args) => {
  calls.push({ name, args });
  if (name === 'platform_frontdesk_replay') return { data: null, error: null };
  if (name === 'platform_frontdesk_admin') return { data: { tenantId: id }, error: null };
  throw Error('unexpected RPC ' + name);
 }};
 const fetchImpl = async url => {
  if (url === 'https://api.line.me/v2/oauth/verify')
   return Response.json({ client_id: verifiedChannelId, expires_in: 3600 });
  if (url === 'https://api.line.me/v2/bot/info')
   return Response.json({ basicId: '@testingfrontdesk' });
  throw Error('unexpected LINE endpoint ' + url);
 };
 const body = {
  action: 'platform.frontdesk.settings.save',
  requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  expectedVersion: 4,
  settings: { loginChannelId: loginChannel, liffId, messagingChannelId: messagingChannel,
   enabled: true, ...(sharedNotificationOnly === undefined ? {} : { sharedNotificationOnly }) },
  channelAccessToken: accessToken,
 };
 const data = await frontdeskAdmin({
  db, body, actor, issuedAt: '2026-12-01T00:00:00Z',
  tenant: { id, features: { booking: true, frontdesk: true } },
  encryptionKey: async () => encryptionKey, fetchImpl,
 });
 return { calls, data };
}

test('AC-FD-SHARE-001: two authorized tenants encrypt their notification credentials independently', async () => {
 const firstId = '10000000-0000-4000-8000-000000000001';
 const secondId = '20000000-0000-4000-8000-000000000002';
 const both = await Promise.all([save(firstId, true), save(secondId, true)]);
 const encrypted = [];
 for (const [i, tenantId] of [firstId, secondId].entries()) {
  assert.equal(both[i].data.tenantId, tenantId);
  const call = both[i].calls.find(entry => entry.name === 'platform_frontdesk_admin');
  assert.ok(call, 'only a validated request reaches the write RPC');
  assert.equal(call.args.p_tenant_id, tenantId);
  assert.equal(call.args.p_body.sharedNotificationOnly, true);
  assert.equal(call.args.p_body.messagingChannelId, messagingChannel);
  assert.equal(call.args.p_body.loginChannelId, loginChannel);
  assert.equal(call.args.p_body.envelope.version, 1);
  assert.ok(!JSON.stringify(call.args.p_body.envelope).includes(accessToken));
  encrypted.push(call.args.p_body.envelope);
 }
 assert.notDeepEqual(encrypted[0], encrypted[1], 'each tenant gets an independent sealed envelope');
});

test('AC-FD-SHARE-002: missing opt-in remains exclusive for legacy clients', async () => {
 const result = await save('10000000-0000-4000-8000-000000000001', undefined);
 const call = result.calls.find(entry => entry.name === 'platform_frontdesk_admin');
 assert.equal(call.args.p_body.sharedNotificationOnly, false);
});

test('AC-FD-SHARE-003: malformed opt-in and mismatched LINE Messaging Channel are rejected', async () => {
 const { frontdeskAdmin } = await import('../supabase/functions/_shared/frontdesk-admin.mjs');
 const payload = { action: 'platform.frontdesk.settings.save',
  requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', expectedVersion: 4,
  settings: { loginChannelId: loginChannel, liffId, messagingChannelId: messagingChannel,
   enabled: true, sharedNotificationOnly: 'yes' }, channelAccessToken: accessToken };
 const db = { rpc: async () => assert.fail('invalid input must not reach database') };
 await assert.rejects(frontdeskAdmin({
  db, body: payload, actor, issuedAt: '2026-12-01T00:00:00Z',
  tenant: { id: '10000000-0000-4000-8000-000000000001', features: { booking: true, frontdesk: true } },
  encryptionKey: async () => encryptionKey,
 }), error => error.code === 'PLATFORM_INVALID_INPUT' && error.status === 400);
 await assert.rejects(save('10000000-0000-4000-8000-000000000001', true, '0000000000'),
  error => error.code === 'LINE_NOTIFICATION_INVALID' && error.status === 400);
});

test('AC-FD-SHARE-004: shared notification SQL leaves webhook ownership and staff authorization isolated', () => {
 const migration = source('supabase/migrations/20261201203000_frontdesk_shared_outbound_oa.sql');
 const original = source('supabase/migrations/20261118122150_frontdesk_booking_access.sql');
 const handler = source('supabase/functions/_shared/frontdesk-handler.mjs');
 const ui = source('admin/frontdesk-settings.js');
 assert.match(migration, /p_body \? 'sharedNotificationOnly'/);
 assert.match(migration, /FRONTDESK_CHANNEL_CONFLICT/);
 assert.match(migration, /coalesce\(\(p_body->>'sharedNotificationOnly'\)::boolean,false\) is distinct from true/);
 assert.match(migration, /module_notification_routes\(tenant_id,feature,purpose/);
 assert.match(migration, /ADD COLUMN IF NOT EXISTS outbound_only_shared boolean NOT NULL DEFAULT false/);
 assert.match(migration, /and outbound_only_shared=false/, 'the sync trigger must exclude outbound-only shared frontdesk routes');
 assert.match(migration, /outbound_only_shared=excluded\.outbound_only_shared/, 'saving must update the trusted database route flag');
 assert.match(migration, /CHECK \(NOT outbound_only_shared OR \(feature='booking' AND purpose='frontdesk' AND mode='custom'\)\)/);
 // The existing sync function must still retire only stale ownership rows of
 // the same tenant. Never remove that cleanup merely to make sharing pass.
 assert.match(migration, /delete from platform_private\.line_channel_owners where tenant_id=p_tenant_id and not\(channel_id=any\(coalesce\(channels,array\[\]::text\[\]\)\)\)/);
 assert.doesNotMatch(migration, /drop table platform_private\.line_channel_owners|delete from platform_private\.line_channel_owners\s*;/);
 assert.match(migration, /if not found then raise exception 'LINE_CHANNEL_IN_USE'/);
 assert.match(original, /unique\(tenant_id,login_channel_id,line_user_id\)/);
 assert.match(handler, /platform_frontdesk_request/);
 assert.match(handler, /context\.frontdesk\?\.loginChannelId/);
 assert.match(ui, /sharedNotificationOnly: sharedNotificationOnly\.checked/);
});
