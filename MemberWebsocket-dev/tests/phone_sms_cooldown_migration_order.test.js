const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migrations = path.join(__dirname, '../supabase/migrations');
const current = '20261130130000_phone_sms_progressive_cooldown.sql';
const older = '20261130115255_phone_sms_progressive_cooldown.sql';

test('AC-SMS-012: SMS cooldown migration follows the committed admin release ledger', () => {
  const names = fs.readdirSync(migrations).filter(name => name.endsWith('.sql'));
  assert.ok(names.includes(current), 'cooldown migration must be tracked at the forward-only release version');
  assert.ok(!names.includes(older), 'the backdated migration would fail the out-of-order deployment gate');
  assert.ok(current.slice(0, 14) > '20261130123000', 'must follow the already-applied admin rejection migration');
  const sql = fs.readFileSync(path.join(migrations, current), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.phone_sms_cooldowns/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.reserve_phone_sms_cooldown/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.reserve_phone_sms_cooldown\(text, text\) TO service_role/);
});
