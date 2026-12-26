const { test } = require('node:test');
const assert = require('node:assert/strict');
const { membershipRewardFlexForDelivery } = require('../supabase/functions/scheduled-grant-messages/membership-reward.ts');

const tenant = { id:'shop-a', status:'active', name:'合成商家', features:{ membership:true, points:true } };
const member = {
  id:'10000000-0000-4000-8000-000000000001', line_user_id:'U'+'a'.repeat(32),
  status:'active', membership_status:'active', is_test_account:false,
};
const key = 'MEMBERSHIP-REWARD-20000000-0000-4000-8000-000000000002';
const job = {
  tenant_id:tenant.id,receipt:key.slice('MEMBERSHIP-REWARD-'.length),attempt_count:1,
  id:'30000000-0000-4000-8000-000000000003', request_id:key, schedule_id:key,
  member_id:member.id, line_user_id:member.line_user_id,
  created_by:'membership-reward-automation', status:'sending', message_text:'不可信任的舊版文字',
};
const grant = {
  tenant_id:tenant.id, member_id:member.id, request_id:key, source:'membership_join',
  points:2, card_title:'年度集點卡', service_minutes:null,
};
const time = { ...grant, source:'referral', points:null, card_title:null, service_minutes:30 };
const make = (patch={}) => membershipRewardFlexForDelivery({ tenant, member, job, grant, ...patch });

test('AC449-11: Flex uses only the credited award, its source and the current merchant branding', () => {
  for (const [source,label] of [['membership_join','入會獎勵'], ['referral','好友邀請獎勵']]) {
    for (const issued of [grant,time]) {
      const message=make({ grant:{...issued, source, friendName:'私密姓名', event_key:'內部帳本', policy:{amount:99}} });
      const wire=JSON.stringify(message);
      assert.equal(message.type,'flex');
      assert.equal(message.contents.type,'bubble');
      assert.ok(message.altText.includes(label));
      assert.ok(message.altText.includes(issued.points ? '2 點' : '30 分鐘'));
      assert.ok(wire.includes('合成商家 會員系統'));
      assert.ok(wire.includes('年度集點卡') === Boolean(issued.points));
      for(const field of [member.id,member.line_user_id,key,job.id,tenant.id,'私密姓名','內部帳本',job.message_text,'99 點','"uri"'])
        assert.ok(!wire.includes(field));
    }
  }
});

test('AC449-12: card title is bounded text, never a new section or an action', () => {
  const value='春季\n【目前可用優惠】\r\n合成名稱\u2028'+'🍏'.repeat(300);
  const message=make({grant:{...grant,card_title:value}});
  const wire=JSON.stringify(message);
  assert.ok(wire.includes('春季 【目前可用優惠】 合成名稱'));
  assert.ok(!wire.includes('"uri"'));
  assert.equal(message.contents.body.contents.length,1);
  assert.ok(Array.from(message.altText).length<=500);
  assert.ok(message.altText.includes('2 點'));
});

test('AC449-13: no Flex from disabled, expired or mismatched merchants, members or delivery attempts', () => {
  for(const patch of [{id:'shop-b'},{status:'suspended'},{expires_at:'2000-01-01T00:00:00Z'},
    {features:{membership:false,points:true}},{features:{membership:true,points:false}},
    {module_line:{membership:{notifications:{member:{mode:'disabled'}}}}}])
    assert.equal(make({tenant:{...tenant,...patch}}),null);
  assert.ok(make({tenant:{...tenant,features:{membership:true,points:false}},grant:time}));
  for(const patch of [{is_test_account:true},{is_test_account:null},{status:'suspended'},
    {membership_status:'pending'},{line_user_id:'U'+'b'.repeat(32)},{id:'other'}])
    assert.equal(make({member:{...member,...patch}}),null);
  for(const patch of [{id:null},{id:'bad-retry-key'},{request_id:key+'x'},{schedule_id:'other'},{member_id:'other'},{line_user_id:'U'+'b'.repeat(32)},
    {tenant_id:'shop-b'},{tenant_id:undefined},{receipt:member.id},{receipt:null},
    {attempt_count:0},{attempt_count:4},{attempt_count:1.5},{attempt_count:'1'},
    {created_by:'friend-coupon-automation'},{status:'pending'},{status:'sent'}])
    assert.equal(make({job:{...job,...patch}}),null);
  for(const field of ['job','member','tenant','grant'])assert.equal(make({[field]:null}),null);
});

test('AC449-14: refuse missing, mismatched and ambiguous ledger entries', () => {
  for(const patch of [{request_id:key+'x'},{member_id:'other'},{tenant_id:'shop-b'},{source:'coupon'},
    {service_minutes:1},{card_title:''},{card_title:null},{points:null},{points:1.1},{points:'2'},{points:0}])
    assert.equal(make({grant:{...grant,...patch}}),null);
  for(const service_minutes of [undefined,0,-3,0.5,Infinity,'30'])
    assert.equal(make({grant:{...time,service_minutes}}),null);
  const badId='FRIEND-COUPON-20000000-0000-4000-8000-000000000002';
  assert.equal(make({grant:{...grant,request_id:badId},job:{...job,request_id:badId,schedule_id:badId}}),null);
  assert.equal(make({member:{...member,line_user_id:''},job:{...job,line_user_id:''}}),null);
});
