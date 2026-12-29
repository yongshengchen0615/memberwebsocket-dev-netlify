const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('./helpers/edge-test-fs.cjs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const member = fs.readFileSync(path.join(root, 'member-system.js'), 'utf8');
const booking = fs.readFileSync(path.join(root, 'booking/common.js'), 'utf8');
const api = fs.readFileSync(path.join(root, 'supabase/functions/api/index.ts'), 'utf8');
const auth = fs.readFileSync(path.join(root, 'supabase/functions/_shared/auth-contract.ts'), 'utf8');
const config = {
  supabaseUrl: 'https://fixture.supabase.co',
  supabaseFunctionUrl: 'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey: 'public-key',
  realtimeEnabled: true,
  memberLiffId: 'member-fixture', adminLiffId: 'admin-fixture',
  pointsLiffId: 'points-fixture', eventLiffId: 'event-fixture',
  calendarLiffId: 'calendar-fixture', bookingLiffId: 'booking-fixture'
};

function harness(server, local = new Map(), options = {}) {
  const calls = [];
  const listeners = {};
  let onRealtime;
  const window = {
    crypto: webcrypto, setTimeout: () => 1, clearTimeout: () => {},
    alert: message => calls.push(['alert', message]),
    confirm: () => options.approve === true,
    close: () => calls.push(['close']),
    closed: true,
    location: { replace: () => calls.push(['replace']) },
    localStorage: {
      getItem: key => local.get(key) || null,
      setItem: (key, value) => local.set(key, value),
      removeItem: key => local.delete(key)
    },
    addEventListener: (event, cb) => { listeners[event] = cb; },
    liff: {
      init: async () => {},
      isInClient: () => true,
      isLoggedIn: () => true,
      getIDToken: () => options.token || 'id-token',
      logout: () => calls.push(['logout']),
      closeWindow: () => calls.push(['liff.closeWindow'])
    },
    supabase: {
      createClient: () => ({
        channel: () => ({
          on(_type, _match, cb) { onRealtime = cb; return this; },
          subscribe: () => ({})
        }),
        removeChannel: async () => {}
      })
    }
  };
  const document = {
    visibilityState: 'visible',
    title: 'Member',
    querySelectorAll: () => [],
    addEventListener: (event, cb) => { listeners[event] = cb; }
  };
  const fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(['request', body.action, body.mode]);
    const result = await server(body);
    return { ok: result.ok !== false, status: result.ok === false ? 401 : 200,
      text: async () => JSON.stringify(result.ok === false
        ? { ok: false, status: 401, error: { code: result.code || 'SESSION_REPLACED', message: '已被其他裝置登入取代。' } }
        : { ok: true, status: 200, data: result.data || {} }) };
  };
  if(options.withIdle){window.document=document;document.hidden=false;const nodes=new Map(),make=()=>({setAttribute(){},removeAttribute(){},append(...children){this.children=(this.children||[]).concat(children);},querySelector(){return this.children?.find(n=>n.tag==='button')||null},remove(){nodes.delete(this.id);}});document.getElementById=id=>nodes.get(id)||null;document.createElement=tag=>({...make(),tag});document.body={...make(),append(node){nodes.set(node.id,node);}};window.removeEventListener=()=>{};vm.runInNewContext(fs.readFileSync(path.join(root,'member-surface-idle.js'),'utf8'),{window});}
  vm.runInNewContext(member, { window, document, fetch, URL, AbortController });
  return { window, calls, local, emit: event => onRealtime?.({ new: { scope: 'all', event_type: event } }) };
}

test('single-login takeover: old identity is revalidated immediately after a successful new-device claim', async () => {
  let owner = '';
  const accepted = new Set();
  const server = request => {
    if (request.action.endsWith('.session.claim')) {
      const key = request.browserKey;
      if (owner && owner !== key && request.mode !== 'login') return { ok:false };
      if (owner !== key) accepted.clear();
      owner = key;
      accepted.add(request.idToken);
      return { data:{ state:'claimed' } };
    }
    if (request.action.endsWith('.session.status')) {
      return accepted.has(request.idToken) ? { data:{ state:'active' } } : { ok:false };
    }
    return { data:{} };
  };
  const first = harness(server, new Map(), { token:'device-A' });
  await first.window.MemberSystem.signIn(config, 'member');
  first.window.MemberSystem.subscribeRealtime(config, 'member', () => {});
  const second = harness(server, new Map(), { token:'device-B' });
  await second.window.MemberSystem.signIn(config, 'member');
  first.emit('member.login.replaced');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(first.calls.some(x => x[1] === 'user.member.session.status'));
  assert.equal(first.calls.some(x => x[0] === 'liff.closeWindow'), true);
  assert.equal(first.local.get('member-login-registered-v1'), 'replaced');
  assert.equal(second.calls.some(x => x[0] === 'liff.closeWindow'), false);
});

test('new LIFF login silently replaces an old browser without user-facing takeover confirmation', async () => {
  const local = new Map([['member-login-registered-v1','replaced']]);
  const server = request => ({ data: { state: request.mode === 'login' ? 'replaced' : 'resumed' } });
  const next = harness(server, local, { token:'fresh-new-token', approve:false });
  await next.window.MemberSystem.signIn(config,'member');
  assert.ok(next.calls.some(x => x[1] === 'user.member.session.claim' && x[2] === 'login'));
  assert.equal(next.calls.some(x => x[0] === 'confirm'), false);
  assert.equal(local.get('member-login-registered-v1'), '1');
});

test('a previously registered browser makes a fresh server-verified login claim instead of a denied resume', async () => {
  const local = new Map([['member-login-registered-v1','1']]);
  const next = harness(() => ({data:{ state:'replaced' }}), local, { token:'other-device-new-token' });
  await next.window.MemberSystem.signIn(config,'points');
  assert.ok(next.calls.some(x => x[1] === 'user.points.session.claim' && x[2] === 'login'));
});

test('concurrent realtime takeover notification is not lost during a pending status check', async () => {
  let finishFirstCheck;
  let checks = 0;
  const server = body => {
    if (body.action === 'user.member.session.status') {
      checks++;
      if (checks === 1) return new Promise(resolve => { finishFirstCheck = resolve; });
      return { ok:false, code:'SESSION_REPLACED' };
    }
    return { data:{ state:'claimed' } };
  };
  const previous = harness(server, new Map(), { token:'claimed-token' });
  await previous.window.MemberSystem.signIn(config,'member');
  previous.window.MemberSystem.subscribeRealtime(config,'member', () => {});
  previous.emit('member.login.replaced');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 1, 'first check must be pending');
  previous.emit('member.login.replaced');
  finishFirstCheck({ data:{ state:'active' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 2, 'queued invalidation must trigger a second status check');
  assert.ok(previous.calls.some(x => x[0] === 'liff.closeWindow'));
});

test('session status remains server-authenticated and never opens an admin bypass', () => {
  assert.ok(api.includes('claim|logout|status'), 'member session.status actions must route through authenticated member identity');
  assert.match(api, /return \{ state:"active" \}/);
  assert.match(auth, /if \(!allowLoginClaim && !canBypassUserRestrictions\)/);
  assert.match(auth, /member_login_token_grants/);
  assert.match(booking, /user\.booking\.session\.status/);
  assert.match(booking, /targetScope !== 'admin'/);
  // A live takeover hint also verifies revocation while merely hidden;
  // pagehide/offline remain hard lifecycle boundaries in the behavior tests.
  assert.match(member, /member\.login\.replaced'\) verifyCurrentLogin\(true, true\)/);
  assert.doesNotMatch(member, /window\.confirm\(/);
  assert.match(member, /const mode = 'login'/);
});

test('AC-IDLE-FLP-ADMIN-001: configured ordinary admin claims its own marker; blank policy and verified native root remain unchanged',async()=>{
 const rows=[],server=body=>{rows.push(body);return{data:{state:'active'}};};
 const h=harness(server,new Map(),{withIdle:true});const cfg={...config,business:'shop-a',portalIdlePolicyVersion:2,portalIdleMinutes:3};
 await h.window.MemberSystem.signIn(cfg,'admin');await h.window.MemberSystem.request(cfg,'admin','id-token','admin.summary');
 assert.equal(rows[0].action,'admin.session.claim');assert.equal(rows[0].portalIdle.operation,'begin');assert.equal(rows[1].portalIdle.operation,'check');assert.equal(rows[1].portalIdle.key,rows[0].portalIdle.key);
 const blank=harness(server,new Map(),{withIdle:true});const before=rows.length;await blank.window.MemberSystem.signIn({...cfg,portalIdleMinutes:null},'admin');assert.equal(rows.length,before);
 const root=harness(server,new Map(),{withIdle:true});root.window.NativeAdminWorkbench={getSession:()=>null};await root.window.MemberSystem.signIn(cfg,'admin');assert.equal(rows.length,before);
});

test('AC-IDLE-FLP-IDENTITY-001: verified different account receives one new marker, same account across member pages keeps it',async()=>{
 const local=new Map(),rows=[],owners=new Map();
 const verified={'A-token':'A','A-new-token':'A','B-token':'B','B-other-token':'B'};
 const server=body=>{
  if(!body.action.endsWith('.session.claim'))return{data:{state:'active'}};
  rows.push(body);
  const actor=verified[body.idToken];
  if(!actor)return{ok:false,code:'AUTH_INVALID'};
  const old=owners.get(body.portalIdle.key);
  if(old&&old!==actor)return{ok:false,code:'IDLE_IDENTITY_CHANGED'};
  owners.set(body.portalIdle.key,actor);return{data:{state:'claimed'}};
 };
 const cfg={...config,business:'shop-a',portalIdlePolicyVersion:2,portalIdleMinutes:3};
 const sign=async(token,surface)=>harness(server,local,{withIdle:true,token}).window.MemberSystem.signIn(cfg,surface,{deferPresence:true});
 await sign('A-token','member');await sign('A-new-token','points');
 assert.equal(rows.length,2);assert.equal(rows[0].portalIdle.key,rows[1].portalIdle.key);
 await sign('B-token','event');
 assert.equal(rows.length,4,'one verified mismatch then one fresh claim');assert.equal(rows[2].portalIdle.key,rows[0].portalIdle.key);assert.notEqual(rows[3].portalIdle.key,rows[0].portalIdle.key);
 await sign('B-other-token','calendar');assert.equal(rows[4].portalIdle.key,rows[3].portalIdle.key);
 assert.equal(owners.size,2);
});

test('AC-IDLE-FLP-IDENTITY-003: ordinary admin rotates on verified mismatch only, failed retry never overwrites a live previous marker',async()=>{
 const local=new Map(),rows=[],owners=new Map();let deny=false;
 const server=body=>{
  if(body.action!=='admin.session.claim')return{data:{state:'active'}};
  rows.push(body);const old=owners.get(body.portalIdle.key);
  if(old&&old!==body.idToken)return{ok:false,code:'IDLE_IDENTITY_CHANGED'};
  if(deny)return{ok:false,code:'AUTH_INVALID'};
  owners.set(body.portalIdle.key,body.idToken);return{data:{state:'claimed'}};
 };
 const cfg={...config,business:'shop-a',portalIdlePolicyVersion:2,portalIdleMinutes:3};
 const sign=token=>harness(server,local,{withIdle:true,token}).window.MemberSystem.signIn(cfg,'admin');
 await sign('A');const original=rows[0].portalIdle.key,storageKey=[...local.keys()].find(k=>k.startsWith('member-surface-idle-v1:'));const originalState=local.get(storageKey);
 deny=true;await assert.rejects(sign('B'),e=>e.code==='AUTH_INVALID');
 assert.equal(rows.length,3);assert.equal(rows[1].portalIdle.key,original);assert.notEqual(rows[2].portalIdle.key,original);assert.equal(local.get(storageKey),originalState);
 deny=false;await sign('B');assert.equal(rows.length,5);assert.equal(rows[3].portalIdle.key,original);assert.notEqual(rows[4].portalIdle.key,original);assert.notEqual(local.get(storageKey),originalState);
 await sign('B');assert.equal(rows[5].portalIdle.key,rows[4].portalIdle.key);
 const unchanged=local.get(storageKey);
 const denied=harness(body=>({ok:false,code:'IDLE_IDENTITY_CHANGED'}),local,{withIdle:true,token:'C'});
 await assert.rejects(denied.window.MemberSystem.signIn(cfg,'admin'),e=>e.code==='IDLE_IDENTITY_CHANGED');
 assert.equal(denied.calls.filter(c=>c[1]==='admin.session.claim').length,2,'exactly one retry even when server repeats conflict');
 assert.equal(local.get(storageKey),unchanged);
});
