const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const database = require('./database.cjs');
const fixture = require('../business-runtime-fixture.cjs');
const migrations = path.resolve(__dirname, '../../../supabase/migrations');
const migration = fs.readFileSync(path.join(migrations, '20261201180500_member_profile_14_day_confirmation.sql'), 'utf8');
const verifiedPhone = fs.readFileSync(path.join(migrations, '20261104160600_member_verified_phone_binding.sql'), 'utf8');
const owner = 'U' + '8'.repeat(32);

async function createMember(db, schema, line, phone) {
  const t = (await db.query(
    `insert into ${schema}.membership_terms(version,title,body,status,required,effective_at,activated_at,created_by,updated_by)
      values ('profile-14day','QA terms','synthetic','active',true,now()-interval '1 day',now(),'QA','QA') returning id`
  )).rows[0].id;
  const m = (await db.query(
    `insert into ${schema}.members(line_user_id,display_name,member_code,status,membership_status,is_test_account)
      values ($1,'Synthetic Profile QA',$2,'active','pending',false) returning id`,
    [line, 'QA' + crypto.randomUUID().replaceAll('-', '').slice(0, 12)]
  )).rows[0];
  assert.equal((await db.query(`select ${schema}.accept_membership_terms_api($1::jsonb) joined`, [JSON.stringify({
    lineUserId: line, termsId: t, termsVersion: 'profile-14day', accepted: true,
    birthday: '1991-06-15', surname: '林', salutation: 'mr', phone
  })])).rows[0].joined, true);
  return m.id;
}

test('AC-001/002/003/004/005: shared 14-day lock, atomic 4-field save, reason and OTP binding', async () => {
  const h = await fixture({ ...await database() });
  try {
    await h.db.exec(verifiedPhone);
    await h.db.exec(migration);
    const tenant = await h.approve(owner, 'profile-14day-' + crypto.randomUUID().slice(0, 8));
    const schema = tenant.runtime_schema;
    const actor = 'U' + '6'.repeat(32);
    const id = await createMember(h.db, schema, actor, '+886912345678');
    // Compare the stored DATE, not a local midnight converted to the previous day in UTC.
    const get = async () => (await h.db.query(`select *,birthday::text birthday_iso from ${schema}.members where id=$1`, [id])).rows[0];
    const rpc = (timestamp, fields, reason, verified = false) =>
      h.db.query(`select ${schema}.member_save_confirmed_profile($1,$2,$3::jsonb,$4,$5) result`,
        [actor, timestamp, JSON.stringify(fields), reason, verified]);
    let member = await get();
    await assert.rejects(rpc(member.updated_at, { surname: '王' }, '更正測試姓氏'), /MEMBER_PROFILE_COOLDOWN/);
    assert.equal((await get()).surname, '林');

    // The four fields can change together when the previous confirmation is >=14 days ago.
    await h.db.query(`update ${schema}.members set joined_at=clock_timestamp()-interval '15 days' where id=$1`, [id]);
    member = await get();
    await assert.rejects(rpc(member.updated_at, { surname: '王' }, 'abc'), /PROFILE_REASON_REQUIRED/);
    assert.equal((await get()).surname, '林');
    const updated = (await rpc(member.updated_at, {
      surname: '王', salutation: 'ms', birthday: '1992-06-15', phone: '+886923456789'
    }, '同時更正個人四項資料', true)).rows[0].result;
    assert.equal(updated.surname, '王');
    assert.equal(updated.salutation, 'ms');
    assert.equal(updated.birthday, '1992-06-15');
    assert.equal(updated.phone, '+886923456789');
    assert.equal(updated.phone_verified_e164, updated.phone);
    assert.ok(updated.profile_confirmed_at);
    const audit = (await h.db.query(`select detail from ${schema}.audit_logs where target_id=$1 and action='MEMBER_PROFILE_UPDATED'`, [id])).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].detail.reason, '同時更正個人四項資料');
    assert.deepEqual([...audit[0].detail.profileFields].sort(), ['birthday','phone','salutation','surname']);
    await assert.rejects(rpc(updated.updated_at, { birthday: '1993-06-15' }, '再次修改生日原因'), /MEMBER_PROFILE_COOLDOWN/);
    assert.equal((await get()).birthday_iso, '1992-06-15');

    // A no-op neither needs a reason nor moves the clock forward.
    const noop = (await rpc(updated.updated_at, { surname: '王' }, '', false)).rows[0].result;
    assert.equal(noop.profile_confirmed_at, updated.profile_confirmed_at);
    assert.equal((await h.db.query(`select count(*)::int total from ${schema}.audit_logs where target_id=$1 and action='MEMBER_PROFILE_UPDATED'`, [id])).rows[0].total, 1);

    await h.db.query(`update ${schema}.members set profile_confirmed_at=clock_timestamp()-interval '15 days' where id=$1`, [id]);
    member = await get();
    await assert.rejects(rpc(member.updated_at, { is_test_account: true }, '企圖提高權限'), /INVALID_PROFILE_FIELDS/);
    await assert.rejects(rpc(member.updated_at, { phone: 'invalid' }, '錯誤電話測試'), /INVALID_PROFILE_FIELDS/);
    const birthday = (await rpc(member.updated_at, { birthday: '1994-06-15' }, '修改出生年月日原因')).rows[0].result;
    assert.equal(birthday.birthday, '1994-06-15');
    assert.equal(birthday.phone_verified_e164, '+886923456789');

    const permissions = (await h.db.query(
      'select has_function_privilege(\'anon\',$1,\'EXECUTE\') anon,has_function_privilege(\'authenticated\',$1,\'EXECUTE\') authenticated,has_function_privilege(\'service_role\',$1,\'EXECUTE\') service',
      [schema + '.member_save_confirmed_profile(text,timestamptz,jsonb,text,boolean)']
    )).rows[0];
    assert.deepEqual(permissions, { anon: false, authenticated: false, service: true });
  } finally { await h.db.close(); }
});

test('AC-006: prior and future tenants both receive the isolated profile RPC and column', async () => {
  const h = await fixture({ ...await database() });
  try {
    const original = await h.approve(owner, 'older-profile-' + crypto.randomUUID().slice(0, 8));
    await h.db.exec(verifiedPhone);
    await h.db.exec(migration);
    const created = await h.approve('U' + '9'.repeat(32), 'newer-profile-' + crypto.randomUUID().slice(0, 8));
    for (const schema of [original.runtime_schema, created.runtime_schema]) {
      const cols = (await h.db.query('select column_name from information_schema.columns where table_schema=$1 and table_name=\'members\' and column_name=\'profile_confirmed_at\'', [schema])).rows;
      assert.equal(cols.length, 1);
      const exists = (await h.db.query('select to_regprocedure($1) fn', [schema + '.member_save_confirmed_profile(text,timestamptz,jsonb,text,boolean)'])).rows[0].fn;
      assert.ok(exists);
    }
  } finally { await h.db.close(); }
});

test('AC-007: two simultaneous confirmed edits serialize to one commit and one audit', async () => {
  const h = await fixture({ ...await database() });
  try {
    await h.db.exec(verifiedPhone);
    await h.db.exec(migration);
    const tenant = await h.approve(owner, 'concurrent-profile-' + crypto.randomUUID().slice(0, 8));
    const schema = tenant.runtime_schema;
    const actor = 'U' + 'f'.repeat(32);
    const id = await createMember(h.db, schema, actor, '+886912345678');
    await h.db.query(`update ${schema}.members set joined_at=clock_timestamp()-interval '15 days' where id=$1`, [id]);
    const original = (await h.db.query(`select updated_at from ${schema}.members where id=$1`, [id])).rows[0].updated_at;
    const c1 = await h.db.connect(), c2 = await h.db.connect();
    const rpc = `select ${schema}.member_save_confirmed_profile($1,$2,$3::jsonb,$4,$5) result`;
    const results = await Promise.allSettled([
      c1.query(rpc, [actor, original, '{"surname":"王"}', '同時更正姓氏測試原因', false]),
      c2.query(rpc, [actor, original, '{"birthday":"1994-06-15"}', '同時更正生日測試原因', false]),
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1,
      'exactly one simultaneous profile confirmation may commit');
    assert.equal(results.filter(r => r.status === 'rejected'
      && /PROFILE_CONFLICT|MEMBER_PROFILE_COOLDOWN/.test(r.reason.message)).length, 1,
      'the second concurrent operation must fail closed');
    const final = (await h.db.query(`select surname,birthday::text as birthday,profile_confirmed_at from ${schema}.members where id=$1`, [id])).rows[0];
    assert.ok(final.profile_confirmed_at);
    const changes = Number(final.surname === '王') +
      Number(final.birthday === '1994-06-15');
    assert.equal(changes, 1, 'losing concurrent update must not persist');
    const audit = (await h.db.query(
      `select count(*)::int n from ${schema}.audit_logs where action='MEMBER_PROFILE_UPDATED' and target_id=$1`, [id]
    )).rows[0].n;
    assert.equal(audit, 1);
  } finally { await h.db.close(); }
});
