const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('./helpers/edge-test-fs.cjs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const { webcrypto } = require('node:crypto');
const { buildDirectEventAwardFlex } = require('../supabase/functions/scheduled-grant-messages/direct-event-award.ts');
const { memberSystemFooter } = require('../supabase/functions/_shared/business-scope.ts');

const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/scheduled-grant-messages/index.ts'), 'utf8');
// The VM fixture strips imports from the Edge entrypoint, so load the actual
// shared bounded-delivery helper into the same VM rather than mocking delivery.
const batchSource = fs.readFileSync(path.join(__dirname, '../supabase/functions/_shared/notification-batches.mjs'), 'utf8');
const joinSource=fs.readFileSync(path.join(__dirname,'../supabase/functions/scheduled-grant-messages/member-join-admin-notices.mjs'),'utf8');
const code = batchSource.replace(/^export\s+/gm, '') + '\n' + joinSource.replace(/^export\s+/gm,'')+'\n'+
  stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm, ''));
const row = { id: '11111111-1111-4111-8111-111111111111', member_id: 'fixture-member', line_user_id: 'fixture-line', request_id: 'FIXED-fixture', schedule_id: 'FIXED-fixture', created_by:'fixed-ticket-automation', message_text: '固定票券', attempt_count: 1 };

function fixture({ url = '', status = 200, acceptedId = '', testMember = false, rows = [row], delivery = {action:'send'}, deliveryError = false, context = null, member = {}, claim = null, joinJobs = [], joinProof = null, joinQueueError = false } = {}) {
  const calls = [];
  const updates = [];
  const modules = [];
  const claims = [];
  const joinCalls=[];
  let handler;
  const db = {
    async rpc(name, form) {
      if (name === 'fixed_ticket_notification_delivery') return { data:delivery, error:deliveryError ? new Error('fixture failure') : null };
      if (name === 'claim_due_grant_messages') { claims.push(JSON.parse(JSON.stringify(form))); return { data: rows, error: null }; }
      if (name.startsWith('platform_')&&name.includes('member_join_admin_notice')) {
        joinCalls.push({name,form});
        if(name==='platform_queue_member_join_admin_notices')return {data:joinJobs.length,error:joinQueueError?Error('fixture'):null};
        if(name==='platform_claim_member_join_admin_notices')return {data:joinJobs,error:null};
        if(name==='platform_read_member_join_admin_notice')return {data:joinProof,error:null};
        if(name==='platform_finish_member_join_admin_notice')return {data:true,error:null};
      }

      if (name === 'get_line_messaging_token') return { data: 'fixture-channel-token', error: null };
      if (name === 'get_line_setting') return { data: url, error: null };
      if (name === 'member_service_minute_totals') return { data: [{ member_id:row.member_id,total_minutes:0 }], error:null };
      throw new Error(name);
    },
    from(table) {
      let value = [];
      if (table === 'members') value = { is_test_account: testMember, ...member };
      if (table === 'event_ticket_claims') value = claim;
      if (table === 'membership_tier_settings') value = [{ tier_key: 'general', tier_label: '一般會員', required_service_minutes: 0 }];
      const query = {
        select() { return query; }, eq() { return query; }, order() { return query; }, maybeSingle() { return query; },
        insert() { return query; },
        update(patch) { updates.push(patch); return query; },
        then(resolve, reject) { return Promise.resolve({ data: value, error: null }).then(resolve, reject); },
      };
      return query;
    },
  };
  vm.runInNewContext(code, {
    Deno: { env: { get: (key) => key === 'GRANT_MESSAGE_DISPATCH_SECRET' ? 'fixture-secret' : 'fixture-config' }, serve: (value) => { handler = value; } },
    createClient: () => db,
    // The non-business delivery unit fixture retains its original transport.
    // business-runtime_test.ts covers the real scoped credential adapter.
    businessContext: () => context, memberSystemFooter: () => memberSystemFooter(context ?? undefined), withBusinessModule: async (feature,run) => { modules.push(feature); return run(); },
    buildLineFlexNotice: () => ({ type: 'flex', contents: { header: { backgroundColor: '#315D50' }, body: { type: 'box', contents: [] }, footer: { type: 'box', contents: [] } } }),
    buildDirectEventAwardFlex,
    replaceCurrentGrantSections: (text) => text,
    buildLatestAvailableOffersSection: async () => '',
    TextEncoder, Request, Response, Headers, AbortSignal, crypto: webcrypto,
    fetch: async (_input, init) => {
      calls.push({ token:new Headers(init.headers).get('Authorization'),retryKey: new Headers(init.headers).get('X-Line-Retry-Key'), body: JSON.parse(init.body), signal: init.signal });
      return new Response('', { status, headers: acceptedId ? { 'x-line-accepted-request-id': acceptedId } : {} });
    },
  });
  const dispatch = () => handler(new Request('https://fixture.test', { method: 'POST', headers: { 'x-dispatch-secret': 'fixture-secret' } }));
  return { calls, updates, modules, claims, joinCalls, dispatch, handler };
}

test('scheduled fixed-ticket dispatch uses the configured LINE URL and completes without a runtime reference error', async () => {
  const { calls, updates, dispatch } = fixture({ url: 'https://liff.line.me/fixture-liff' });
  const response = await dispatch();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).sent, 1);
  assert.equal(calls[0].body.messages[0].contents.footer.contents[0].action.uri, 'https://liff.line.me/fixture-liff');
  assert.equal(calls[0].retryKey, row.id);
  assert.ok(calls[0].signal instanceof AbortSignal);
  assert.equal(updates.at(-1).status, 'sent');
});

test('fixed-ticket send checks disabled, changed, deferred and failed eligibility without pushing LINE', async () => {
  for (const options of [
    {delivery:{action:'cancel',reason:'FIXED_NOTIFICATION_DISABLED'}},
    {delivery:{action:'cancel',reason:'FIXED_MEMBER_INELIGIBLE'}},
    {delivery:{action:'skip',reason:'FIXED_NOTIFICATION_CHANGED'}},
    {delivery:{action:'defer',scheduledFor:'2099-01-01T10:00:00Z'}},
    {deliveryError:true},
  ]) {
    const {calls,updates,dispatch}=fixture(options);
    const body=await (await dispatch()).json();
    assert.equal(calls.length,0);
    assert.equal(body.sent,0);
    if (options.delivery?.action==='cancel') assert.equal(updates.at(-1).status,'cancelled');
    if (options.delivery?.action==='defer') assert.equal(updates.at(-1).scheduled_for,options.delivery.scheduledFor);
    if (options.deliveryError) assert.equal(body.failed,1);
  }
});

test('an empty LINE URL setting keeps the existing LIFF fallback', async () => {
  const { calls, dispatch } = fixture();
  await dispatch();
  assert.equal(calls[0].body.messages[0].contents.footer.contents[0].action.uri, 'https://liff.line.me/2010787602-tuapstY3');
});

test('scheduled retries keep the same job UUID, and LINE 409 acceptance finishes the job', async () => {
  const first = fixture({ status: 503 });
  const second = fixture({ status: 409, acceptedId: 'original-accepted' });
  assert.equal((await (await first.dispatch()).json()).failed, 1);
  assert.equal((await (await second.dispatch()).json()).sent, 1);
  assert.equal(first.calls[0].retryKey, second.calls[0].retryKey);
  assert.equal(second.updates.at(-1).line_request_id, 'original-accepted');
});

test('a plain LINE 409 cannot be reported as delivered', async () => {
  const { updates, dispatch } = fixture({ status: 409 });
  assert.equal((await (await dispatch()).json()).failed, 1);
  assert.equal(updates.at(-1).status, 'pending');
});

test('test accounts never reach LINE, and empty queues return without sending', async () => {
  for (const options of [{ testMember: true }, { rows: [] }]) {
    const { calls, dispatch } = fixture(options);
    assert.equal((await dispatch()).status, 200);
    assert.equal(calls.length, 0);
  }
});

test('scheduled dispatcher rejects a missing dispatch secret before claiming work', async () => {
  const { calls, handler } = fixture();
  const response = await handler(new Request('https://fixture.test', { method: 'POST' }));
  assert.equal(response.status, 401);
  assert.equal(calls.length, 0);
});

test('friend coupon only sends the granted notice through membership and checks the current recipient first', async () => {
  const friend = { ...row, line_user_id: 'U' + 'a'.repeat(32), request_id: 'FRIEND-COUPON-EC-123', schedule_id: 'FRIEND-COUPON-EC-123', created_by:'friend-coupon-automation', message_text:'你已獲得好友券「新好友」。' };
  const member = { line_user_id: friend.line_user_id, status:'active', membership_status:'active' };
  const claim = { claim_id:'EC-123', member_id:friend.member_id, ticket_type:'referral', status:'claimed' };
  const active = { features:{membership:true,points:true,events:true} };
  const defaults = { rows:[friend], context:active, member, claim };
  const eligible = fixture(defaults);
  assert.equal((await (await eligible.dispatch()).json()).sent, 1);
  assert.deepEqual(eligible.modules, ['membership','membership']);
  assert.deepEqual(eligible.claims,[{p_limit:20,p_include_friend_coupon:true,p_include_direct_event_award:true}]);
  assert.equal(eligible.calls[0].body.to, friend.line_user_id);
  assert.equal(eligible.calls[0].retryKey, row.id);
  assert.deepEqual(eligible.calls[0].body.messages,[{type:'text',text:friend.message_text}]);

  const unauthorizedMarker = fixture({...defaults,rows:[{...friend,created_by:friend.line_user_id,schedule_id:'SGM-'+'b'.repeat(32)}]});
  await unauthorizedMarker.dispatch();
  assert.equal(unauthorizedMarker.calls[0].body.messages[0].type,'flex','operator-supplied request ID does not reclassify a conventional grant');
  const attempt = fixture({...defaults,status:503});
  const retry = fixture({...defaults,status:409,acceptedId:'friend-issued-once'});
  assert.equal((await (await attempt.dispatch()).json()).failed,1);
  assert.equal((await (await retry.dispatch()).json()).sent,1);
  assert.equal(attempt.calls[0].retryKey,retry.calls[0].retryKey);
  assert.equal(retry.updates.at(-1).line_request_id,'friend-issued-once');

  for (const overrides of [
    {context:{features:{membership:false,points:true,events:true}}},
    {context:{...active,module_line:{membership:{notifications:{member:{mode:'disabled'}}}}}},
    {member:{...member,line_user_id:'U'+'b'.repeat(32)}},
    {member:{...member,membership_status:'pending'}},
    {claim:null},
    {claim:{...claim,member_id:'another-member'}},
    {testMember:true},
  ]) {
    const item=fixture({...defaults,...overrides});
    assert.equal((await (await item.dispatch()).json()).sent,0);
    assert.equal(item.calls.length,0);
    assert.equal(item.updates.at(-1).status,'cancelled');
  }
});

test('direct event award sends only the queued individual claim on the merchant activity-ticket route', async()=>{
  const claimId='EC-'+'a'.repeat(32),key='DIRECT-EVENT-AWARD-'+claimId;
  const notice={...row,request_id:key,schedule_id:key,line_user_id:'U'+'4'.repeat(32),
    created_by:'direct-event-award-automation',message_text:'你已收到管理員發放的活動票券。'};
  const member={line_user_id:notice.line_user_id,status:'active',membership_status:'active'};
  const claim={claim_id:claimId,member_id:notice.member_id,administrator_issued:true,status:'claimed',
    ticket_title:'合成活動票券',expires_at:'2027-01-01T16:00:00Z'};
  const active={site_title:'合成商家通知抬頭',name:'正式商家登記名',features:{membership:true,events:true},module_line:{
    membership:{notifications:{member:{mode:'disabled'}}},
    events:{notifications:{member:{mode:'custom'}}},
  }};
  const defaults={rows:[notice],context:active,member,claim};
  const accepted=fixture(defaults);
  assert.equal((await (await accepted.dispatch()).json()).sent,1);
  assert.deepEqual(accepted.modules,['events','events']);
  assert.equal(accepted.calls[0].body.to,notice.line_user_id);
  const messages=accepted.calls[0].body.messages;
  assert.equal(messages.length,1);
  assert.equal(messages[0].type,'flex');
  assert.equal(messages[0].altText,'收到活動票券｜合成活動票券｜管理員發放');
  assert.match(JSON.stringify(messages[0]),/有效期限：2027-01-02 00:00/);
  assert.equal(messages[0].contents.footer.contents[0].text,'合成商家通知抬頭 會員系統');
  for (const [title,name,expected] of [
    ['', '另一家商家', '另一家商家 會員系統'],
    ['', '', '會員系統'],
  ]) {
    const fallback=fixture({...defaults,context:{...active,site_title:title,name}});
    assert.equal((await (await fallback.dispatch()).json()).sent,1);
    assert.equal(fallback.calls[0].body.messages[0].contents.footer.contents[0].text,expected);
  }
  const retried=fixture({...defaults,status:409,acceptedId:'accepted-once'});
  assert.equal((await (await retried.dispatch()).json()).sent,1);
  assert.equal(retried.calls[0].retryKey,accepted.calls[0].retryKey);
  for(const override of [
    {context:{features:{membership:true,events:false}}},
    {context:{...active,module_line:{membership:{notifications:{member:{mode:'custom'}}},events:{notifications:{member:{mode:'disabled'}}}}}},
    {claim:{...claim,administrator_issued:false}},
    {claim:{...claim,member_id:'different-member'}},
    {claim:{...claim,status:'used'}},
    {member:{...member,membership_status:'inactive'}},
    {member:{...member,line_user_id:'U'+'5'.repeat(32)}},
    {testMember:true},
    {rows:[{...notice,schedule_id:'different-claim'}]},
  ]){
    const withheld=fixture({...defaults,...override});
    assert.equal((await (await withheld.dispatch()).json()).sent,0);
    assert.equal(withheld.calls.length,0);
    assert.equal(withheld.updates.at(-1).status,'cancelled');
  }
});


test('AC444-007 existing authenticated worker drains join-admin notices even with no customer grant messages',async()=>{
 const context={id:'40000000-0000-4000-8000-000000000004',features:{membership:true,booking:true},module_line:{booking:{notifications:{admin:{mode:'custom',channelId:'2010123456'}}}},notificationCredentials:{admin:'synthetic-admin-only-token'}};
 const job={id:'30000000-0000-4000-8000-000000000003',attempt:1};
 const proof={recipientId:'U'+'9'.repeat(32),channelId:'2010123456',leaseUntil:new Date(Date.now()+90_000).toISOString()};
 const f=fixture({rows:[],context,joinJobs:[job],joinProof:proof});
 const unauthorized=await f.handler(new Request('https://fixture.test',{method:'POST'}));
 assert.equal(unauthorized.status,401);assert.equal(f.joinCalls.length,0);
 const body=await (await f.dispatch()).json();
 assert.equal(body.sent,0,'existing grant queue still reports zero');
 assert.equal(body.memberJoinNotices.sent,1);
 assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].token,'Bearer synthetic-admin-only-token');
 assert.deepEqual(f.calls[0].body,{to:proof.recipientId,messages:[{type:'text',text:'有新會員成功加入，請至會員管理查看。'}]});
 assert.equal(f.calls[0].retryKey,job.id);
 assert.ok(f.joinCalls.every(c=>!Object.hasOwn(c.form,'p_tenant_id')));
 const separate=fixture({context,joinQueueError:true});
 const normal=await (await separate.dispatch()).json();
 assert.equal(normal.sent,1,'join outage must not block the existing grant worker');
 assert.equal(normal.memberJoinNotices.failed,1);
 assert.equal(separate.calls[0].token,'Bearer fixture-channel-token');
});

test('AC449-17 unknown sources and reward notices cannot fall through to the general grant sender',async()=>{
  const reward='MEMBERSHIP-REWARD-'+row.id;
  for(const created_by of ['membership-reward-automation','another-automation','fixed-ticket-automation',
     'friend-coupon-automation','direct-event-award-automation','',null,undefined,'U'+'c'.repeat(32)]){
    const f=fixture({rows:[{...row,created_by,schedule_id:reward,request_id:reward}]});
    const result=await (await f.dispatch()).json();
    assert.equal(result.sent,0);
    assert.equal(f.calls.length,0);
    assert.equal(f.updates.at(-1).status,'cancelled');
    assert.equal(f.updates.at(-1).last_error,'UNSUPPORTED_GRANT_NOTICE_SOURCE');
  }
  const f=fixture({rows:[{...row,created_by:'unknown',schedule_id:'SGM-'+'b'.repeat(32)}]});
  await f.dispatch();assert.equal(f.calls.length,0);
});

test('AC449-18 valid operator grants keep their own route even with a reserved-looking request ID',async()=>{
  const operator={...row,created_by:'U'+'b'.repeat(32),schedule_id:'SGM-'+'a'.repeat(32)};
  for(const key of ['FIXED-','FRIEND-COUPON-','DIRECT-EVENT-AWARD-','MEMBERSHIP-REWARD-']){
    const f=fixture({rows:[{...operator,request_id:key+row.id}],delivery:{action:'cancel'}});
    assert.equal((await (await f.dispatch()).json()).sent,1);
    assert.equal(f.calls[0].body.messages[0].type,'flex');
    assert.equal(f.calls[0].retryKey,row.id);
    assert.deepEqual(f.modules,['membership','membership']);
  }
});
