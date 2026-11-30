const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const database = require('./database.cjs');

const migration = fs.readFileSync(path.resolve(__dirname, '../../../supabase/migrations/20261130115255_phone_sms_progressive_cooldown.sql'), 'utf8');
const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);

test('AC-SMS-009: migration is idempotent, private to service_role, and escalating cooldown survives requests', async () => {
  const h = await database();
  try {
    await h.db.exec(migration);
    await h.db.exec(migration);
    const access = (await h.db.query(`select
      has_function_privilege('anon','public.reserve_phone_sms_cooldown(text,text)','EXECUTE') anon,
      has_function_privilege('authenticated','public.reserve_phone_sms_cooldown(text,text)','EXECUTE') authenticated,
      has_function_privilege('service_role','public.reserve_phone_sms_cooldown(text,text)','EXECUTE') service`)).rows[0];
    assert.deepEqual(access, { anon: false, authenticated: false, service: true });

    const reserve = async (member, phone) => (await h.db.query(
      'select public.reserve_phone_sms_cooldown($1,$2) result', [member, phone]
    )).rows[0].result;
    assert.deepEqual(await reserve(a,b), { allowed: true, retryAfterSeconds: 120 });
    const denial = await reserve(a,b);
    assert.equal(denial.allowed, false);
    assert.ok(denial.retryAfterSeconds > 0 && denial.retryAfterSeconds <= 120);
    assert.equal((await reserve(c,b)).allowed, false, 'same destination cannot be spammed by another LINE member');
    assert.equal((await reserve(a,c)).allowed, false, 'same LINE member cannot send to many destinations to evade limits');
    const expected = [240, 480, 960, 1800, 1800];
    for (const duration of expected) {
      await h.db.query('update public.phone_sms_cooldowns set next_allowed_at=clock_timestamp()-interval \'1 second\' where principal_hash in ($1,$2)', [a,b]);
      assert.deepEqual(await reserve(a,b), { allowed: true, retryAfterSeconds: duration });
    }
    const cap = await reserve(a,b);
    assert.equal(cap.allowed, false);
    assert.ok(cap.retryAfterSeconds > 3600, 'daily limit must outlast 30-minute exponential cooldown');
    assert.equal((await h.db.query('select count(*)::int n from public.phone_sms_cooldowns where principal_hash in ($1,$2)',[a,b])).rows[0].n,2);
    await assert.rejects(h.db.query("select public.reserve_phone_sms_cooldown('bad','bad')"), /INVALID_SMS_COOLDOWN_PRINCIPALS/);
  } finally { await h.db.close(); }
});

test('AC-SMS-010: two physical DB sessions reserve only one SMS send for the same destination', async () => {
  const h = await database();
  try {
    await h.db.exec(migration);
    const first = await h.db.connect(), second = await h.db.connect();
    const query='select public.reserve_phone_sms_cooldown($1,$2) result';
    const [x,y] = await Promise.all([first.query(query,[a,b]),second.query(query,[c,b])]);
    assert.deepEqual([x.rows[0].result.allowed,y.rows[0].result.allowed].sort(), [false,true]);
    assert.equal((await h.db.query('select count(*)::int n from public.phone_sms_cooldowns where principal_hash=$1',[b])).rows[0].n,1);
    assert.equal((await h.db.query('select send_count from public.phone_sms_cooldowns where principal_hash=$1',[b])).rows[0].send_count,1);
  } finally { await h.db.close(); }
});
