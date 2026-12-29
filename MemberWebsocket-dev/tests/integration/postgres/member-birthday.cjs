const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const database = require('./database.cjs');
const fixture = require('../business-runtime-fixture.cjs');
const migrationDir = path.join(__dirname, '../../../supabase/migrations');
const migrate = name => db.exec(fs.readFileSync(path.join(migrationDir, name), 'utf8'));
const one = async (sql, args) => (await db.query(sql, args)).rows[0];
const actor = i => 'U' + i.toString(16).padStart(32, '0');
let db, legacy, fresh, beforeMigration;
const line = actor(25);
async function setup(h, i) {
  const {runtime_schema:s} = await h.approve(actor(i), 'birthday-' + i);
  const terms = await one(`insert into ${s}.membership_terms
    (version,title,body,status,required,effective_at,activated_at,created_by,updated_by)
    values ('v1','Terms','Test','active',true,now()-interval '1 day',now(),'QA','QA') returning id`);
  const pending = async user => (await one(`insert into ${s}.members
    (line_user_id,member_code,status,membership_status,is_test_account)
    values ($1,$2,'active','pending',false) returning id`, [user,'MEM-'+crypto.randomUUID()])).id;
  const payload = (user,birthday) => ({lineUserId:user,termsId:terms.id,termsVersion:'v1',
    accepted:true,phone:'+886912345678',surname:'林',salutation:'mr',birthday});
  const join = (user,birthday,patch={}) => one(`select ${s}.accept_membership_terms_api($1::jsonb) joined`,
    [JSON.stringify({...payload(user,birthday), ...patch})]);
  const read = user => one(`select id,birthday::text,membership_status,joined_at,updated_at,profile_confirmed_at,
      phone_verified_e164,surname from ${s}.members where line_user_id=$1`,[user]);
  const edit = (user,ts,fields,reason='更正會員資料') => one(`select ${s}.member_save_confirmed_profile($1,$2,$3::jsonb,$4,false) result`,
    [user, ts, JSON.stringify(fields),reason]);
  const unlock = user => one(`update ${s}.members set joined_at=now()-interval '15 days',
    profile_confirmed_at=null where line_user_id=$1 returning updated_at`,[user]);
  const offer = async kind => (await one(`insert into ${s}.fixed_ticket_templates
    (fixed_ticket_id,title,schedule_type,schedule_day,expiry_mode,status,notify_line,created_by,updated_by)
    values ($1,'Test offer',$2,case when $2='monthly' then 1 end,'month_end','active',false,'qa','qa') returning id`,
    ['QA-'+crypto.randomUUID(),kind])).id;
  const grants = (member,template) => db.query(`select id,cycle_key,status from ${s}.fixed_ticket_grants
    where member_id=$1 and fixed_ticket_template_id=$2 order by cycle_key`, [member,template]).then(r=>r.rows);
  const issue = (member,template,day) => one(`select ${s}.issue_fixed_tickets($1::date,$2,$3) result`,[day,member,template]);
  return {s,pending,payload,join,read,edit,unlock,grants,issue,offer,
    birth:await offer('birthday_month'),monthly:await offer('monthly')};
}

before(async () => {
  const h = await fixture(await database());
  db = h.db;
  await migrate('20261104160600_member_verified_phone_binding.sql');
  await migrate('20261201180500_member_profile_14_day_confirmation.sql');
  legacy = await setup(h, 2);
  const id = await legacy.pending(line);
  await legacy.join(line,'1990-07-13');
  await legacy.issue(id,legacy.birth,'2025-07-13');
  beforeMigration = {member:await legacy.read(line), grants:await legacy.grants(id,legacy.birth)};
  await migrate('20261229152047_optional_member_birthday.sql');
  fresh = await setup(h, 3);
});
after(async () => { await db?.close(); });

test('AC467-001 legacy date, history and annual grant survive upgrade and an unrelated edit', async () => {
  const {member,grants}=beforeMigration;
  assert.deepEqual(await legacy.read(line),member);
  assert.ok(grants.some(g=>g.cycle_key==='birthday:2025'));
  const noop=await legacy.edit(line,member.updated_at,{birthday:'07-13'},'');
  assert.equal(noop.result.birthday,'1990-07-13');
  assert.equal(noop.result.profile_confirmed_at,null);
  const {updated_at}=await legacy.unlock(line);
  const {result}=await legacy.edit(line,updated_at,{surname:'陳',birthday:'07-13'});
  assert.equal(result.birthday,'1990-07-13');
  assert.equal(result.surname,'陳');
  await legacy.issue(member.id,legacy.birth,'2025-07-30');
  assert.deepEqual(await legacy.grants(member.id,legacy.birth),grants);
});

for(const kind of ['upgraded','new']) {
  test(`AC467-002 ${kind} business: blank join, later edit, ordinary rewards and birthday exclusion`, async () => {
    const t=kind==='upgraded'?legacy:fresh;
    const user=actor(30),id=await t.pending(user);
    assert.equal((await t.join(user,'')).joined,true);
    assert.equal((await t.join(user,'02-29')).joined,false);
    const member=await t.read(user);
    assert.equal(member.birthday,null);
    assert.equal(member.membership_status,'active');
    assert.ok((await t.grants(id,t.monthly)).length>0);
    await t.issue(id,t.birth,'2025-02-28');
    assert.deepEqual(await t.grants(id,t.birth),[]);
    await assert.rejects(t.edit(user,member.updated_at,{surname:'張'}),/MEMBER_PROFILE_COOLDOWN/);
    const {updated_at}=await t.unlock(user);
    const {result}=await t.edit(user,updated_at,{surname:'張'});
    assert.equal(result.birthday,null);
    assert.equal(result.membership_status,'active');
    assert.equal(result.surname,'張');
    assert.equal((await one(`select count(*)::int n from ${t.s}.membership_consents where member_id=$1`,[id])).n,1);
  });
}

test('AC467-003 leap day remains month-based on non-leap years, OTP, clear, history and replay', async () => {
  const user=actor(31),id=await fresh.pending(user);
  const p=fresh.payload(user,'02-29');
  const {m}=await one(`select ${fresh.s}.member_commit_verified_phone($1,$2,null,$3::jsonb) m`,
    [user,p.phone,JSON.stringify(p)]);
  assert.equal(m.birthday,'0004-02-29');
  assert.equal(m.phone_verified_e164,p.phone);
  await fresh.issue(id,fresh.birth,'2025-03-01');
  const before=await fresh.grants(id,fresh.birth);
  assert.ok(before.every(g=>g.cycle_key!=='birthday:2025'));
  await fresh.issue(id,fresh.birth,'2025-02-01');
  await fresh.issue(id,fresh.birth,'2025-02-28');
  const granted=await fresh.grants(id,fresh.birth);
  assert.equal(granted.filter(g=>g.cycle_key==='birthday:2025').length,1);
  const {updated_at}=await fresh.unlock(user);
  const {result}=await fresh.edit(user,updated_at,{birthday:''});
  assert.equal(result.birthday,null);
  assert.equal(result.phone_verified_e164,p.phone);
  await fresh.issue(id,fresh.birth,'2024-02-29');
  assert.deepEqual(await fresh.grants(id,fresh.birth),granted);
  assert.equal((await legacy.read(line)).birthday,'1990-07-13');
});

test('AC467-004 invalid dates or incomplete required fields cannot activate or partially update', async () => {
  const user=actor(32);
  await fresh.pending(user);
  const invalid=['02','02-','2-9','00-01','02-30','04-31','11-31','13-01','1900-02-29','0004-02-29','2999-01-01','06-15-extra',true,{}];
  for(const value of invalid) await assert.rejects(fresh.join(user,value),/INVALID_PROFILE/);
  for(const field of ['phone','salutation','surname']) {
    await assert.rejects(fresh.join(user,'',{[field]:null}),/INVALID_PROFILE/);
  }
  assert.equal((await fresh.read(user)).membership_status,'pending');
  await fresh.join(user,undefined);
  const {updated_at}=await fresh.unlock(user);
  for(const value of invalid) await assert.rejects(fresh.edit(user,updated_at,{birthday:value,surname:'蔡'}),/INVALID_PROFILE_FIELDS/);
  assert.equal((await fresh.read(user)).surname,'林');
  assert.equal((await fresh.edit(user,updated_at,{birthday:'04-30'})).result.birthday,'0004-04-30');
  for(const s of ['public',fresh.s,legacy.s]) {
    for(const signature of ['accept_membership_terms_api(jsonb)','accept_membership_terms(text,uuid,text,boolean,date,text,text,text)','member_save_confirmed_profile(text,timestamptz,jsonb,text,boolean)']) {
      const acl=await one("select has_function_privilege('anon',$1,'execute') a,has_function_privilege('authenticated',$1,'execute') b,has_function_privilege('service_role',$1,'execute') c",[s+'.'+signature]);
      assert.deepEqual(acl,{a:false,b:false,c:true});
    }
  }
});

for (const kind of ['upgraded','new']) {
  test(`AC467-005 ${kind} business: reactivation retains ordinary grants, direct activation still requires consent and clearing never catches up`, async()=>{
    const t=kind==='upgraded'?legacy:fresh;
    const user=actor(33), id=await t.pending(user);
    await t.join(user,'');
    const setStatus=status=>db.query(`update ${t.s}.members set status=$1 where id=$2`,[status,id]);
    await setStatus('disabled');
    const monthly=await t.offer('monthly');
    assert.deepEqual(await t.grants(id,monthly),[]);
    await setStatus('active');
    assert.equal((await t.grants(id,monthly)).length,1);
    await setStatus('disabled');
    await setStatus('active');
    assert.equal((await t.grants(id,monthly)).length,1);
    assert.deepEqual(await t.grants(id,t.birth),[]);

    await assert.rejects(one(`insert into ${t.s}.members
      (line_user_id,member_code,status,membership_status,is_test_account)
      values ($1,$2,'active','active',false) returning id`,[actor(34),'MEM-'+crypto.randomUUID()]),/TERMS_CONSENT_REQUIRED/);

    const existing=actor(35), withDate=await t.pending(existing);
    await t.join(existing,'02-29');
    const later=await t.offer('monthly');
    const before=await t.grants(withDate,later);
    assert.deepEqual(before,[]);
    const {updated_at}=await t.unlock(existing);
    await t.edit(existing,updated_at,{birthday:''});
    assert.deepEqual(await t.grants(withDate,later),before);
  });
}
