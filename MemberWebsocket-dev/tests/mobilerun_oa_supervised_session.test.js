// Synthetic per-stage decisions. The two keys exist only for this test and
// are generated independently for each case. No network or credentials.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign, randomUUID } = require('node:crypto');

async function fixture(fault = '') {
  const { supervisedSession } = await import('../../validation/952-supervised-session.mjs');
  const authority = generateKeyPairSync('ed25519');
  const operator = generateKeyPairSync('ed25519');
  const scope = {
    actor: 'U'+'1'.repeat(32), tenantId: randomUUID(), destination: randomUUID(),
    epoch: randomUUID(), deviceId: randomUUID(), recipient: 'U'+'2'.repeat(32),
    oa: '@synthetic', requestId: 'BOOK-'+randomUUID(),
  };
  const sealed = {...scope};
  const decisions=[], queries=[], posts=[], challenges=new Set();
  let current, previous, approved, active=true;
  const client = { async query(text, values) {
    const kind = text.match(/^\/\* ([-a-z]+) \*\//)?.[1];
    queries.push(kind);
    if (kind === 'authority') {
      assert.equal(values[0], sealed.actor);
      return {rows:[{ok:active}]};
    }
    if (kind === 'baseline') return {rows:[{ok:fault!=='wrong-ledger'}]};
    if (kind === 'prepare') {
      assert.equal(values[5], sealed.recipient);
      return {rows:[{handle:randomUUID()}]};
    }
    if (kind === 'valid') return {rows:[{armed:new Date().toISOString()}]};
    if (kind === 'observe' || kind === 'confirm') return {rows:[{handle:randomUUID()}]};
    if (kind === 'audit') return {rows:[{pending:posts.length===1,confirmed:posts.length===2,accepted:false}]};
    if (['disarm','closed','revoke'].includes(kind)) return {rows:[{ok:true}]};
    throw Error('unexpected query');
  }};
  const attest = async bytes => {
    const row=JSON.parse(bytes);
    assert.equal(row.purpose,'host');
    assert.equal(row.project,'bmwhojszsnxliekkhrka');
    assert.equal(row.ledger,508);
    assert.equal(row.relayVersion,35);
    assert.ok(!row.scope && !Object.values(scope).some(s=>bytes.includes(s)));
    assert.ok(!challenges.has(row.challengeId));
    challenges.add(row.challengeId);
    current=row;
    if (fault==='constant-host') return true;
    if (fault==='switch') return sign(null,bytes,operator.privateKey);
    if (fault==='foreign') return sign(null,Buffer.from(JSON.stringify({...row,ledger:509})),authority.privateKey);
    return sign(null,bytes,authority.privateKey);
  };
  const decide = async bytes => {
    const row=JSON.parse(bytes);
    assert.equal(row.purpose,'operator');
    assert.deepEqual(row.scope,sealed);
    assert.equal(row.stage,current.stage);
    assert.equal(row.challengeId,current.challengeId);
    assert.equal(row.scopeBinding,current.scopeBinding);
    assert.equal(row.sessionId,current.sessionId);
    assert.ok(row.requirements.length);
    decisions.push(row.stage);
    if (fault==='constant') return true;
    if (fault==='withdrawn') active=false;
    if (fault==='refused-'+row.stage) return null;
    if (fault==='bad-scope') row.scope.recipient='U'+'3'.repeat(32);
    if (fault==='bad-stage') row.stage='confirm';
    if (fault==='mutate') bytes.fill(0);
    if (fault==='leak') throw Error(sealed.requestId);
    if (fault==='replay' && previous) return previous;
    if (fault==='expired') Date.now=()=>row.expiresAt;
    const payload = fault==='mutate' ? bytes : Buffer.from(JSON.stringify(row));
    previous=sign(null,payload,operator.privateKey);
    approved=row.stage;
    return previous;
  };
  const post = async (url, options) => {
    assert.equal(approved,posts.length?'confirm':'observe');
    assert.equal(options.redirect,'error');
    assert.deepEqual(Object.keys(options.headers),['x-oa-trial-permit']);
    posts.push(approved);
    return Response.json({matched:1,confirmed:posts.length-1});
  };
  const options={scope,client,post,attest,decide,operatorKey:operator.publicKey,hostKey:authority.publicKey};
  const session=supervisedSession(options);
  return {session,scope,queries,decisions,posts,options,supervisedSession};
}

test('AC-952-SESSION-01 two independent pins, no implicit approval or private status details',async()=>{
  const {options,supervisedSession}=await fixture();
  for (const override of [{operatorKey:options.hostKey},{hostKey:null},{decide:null},{attest:null},
    {operatorKey:generateKeyPairSync('ed25519').privateKey},{client:{}},{post:null}]) {
    assert.throws(()=>supervisedSession({...options,...override}),/TRIAL_UNAVAILABLE/);
  }
  const now=Date.now;
  try {
    for (const fault of ['constant-host','switch','foreign','constant','withdrawn','bad-scope',
      'bad-stage','mutate','refused-prepare','leak','wrong-ledger','expired']) {
      const {session,queries,posts}=await fixture(fault);
      assert.deepEqual(await session.prepare(),{state:'stopped'},fault);
      assert.deepEqual(await session.prepare(),{state:'stopped'});
      assert.ok(!queries.includes('prepare'),fault);
      if (['constant-host','switch','foreign'].includes(fault)) assert.deepEqual(queries,[]);
      assert.deepEqual(posts,[]);
    }
  } finally { Date.now=now; }
});

test('AC-952-SESSION-02 no recycled approval, no confirmation after withdrawal',async()=>{
  for (const fault of ['replay','refused-observe','refused-confirm']) {
    const {session,queries,posts}=await fixture(fault);
    assert.deepEqual(await session.prepare(),{state:'prepared'});
    await session.check();
    await session.observe();
    assert.deepEqual(await session.confirm(),{state:'stopped'});
    assert.ok(!queries.includes('confirm'));
    assert.deepEqual(posts,fault==='refused-confirm'?['observe']:[]);
    if (fault!=='replay') assert.deepEqual(await session.close(),{state:'closed'});
  }
});

test('AC-952-SESSION-03 one immutable scope, one release per stage including reconcile and close',async()=>{
  const {session,scope,decisions,posts}=await fixture();
  scope.recipient='U'+'3'.repeat(32);
  assert.deepEqual(await session.confirm(),{state:'stopped'});
  assert.deepEqual(await session.prepare(),{state:'prepared'});
  assert.deepEqual(await session.check(),{state:'ready-to-submit'});
  assert.deepEqual(await Promise.all([session.observe(),session.observe()]),[{state:'observed'},{state:'stopped'}]);
  assert.deepEqual(await session.confirm(),{state:'confirmed'});
  assert.deepEqual(await session.confirm(),{state:'stopped'});
  assert.deepEqual(await session.reconcile(),{state:'confirmed',accepted:false});
  assert.deepEqual(await session.close(),{state:'closed'});
  assert.deepEqual(posts,['observe','confirm']);
  assert.deepEqual(decisions,['prepare','check','observe','confirm','reconcile','close']);
});

test('AC-952-SESSION-04 late check cannot release the only booking after the decision deadline',async()=>{
  const {options,supervisedSession,posts}=await fixture();
  const now=Date.now;
  const client={async query(text,values){
    const result=await options.client.query(text,values);
    if(text.startsWith('/* valid */')) Date.now=()=>now()+31_000;
    return result;
  }};
  const s=supervisedSession({...options,client});
  try {
    assert.deepEqual(await s.prepare(),{state:'prepared'});
    assert.deepEqual(await s.check(),{state:'unknown'});
    assert.deepEqual(await s.observe(),{state:'stopped'});
    assert.deepEqual(posts,[]);
  } finally { Date.now=now; }
  assert.deepEqual(await s.close(),{state:'closed'});
});

for(const count of [5,10]) test('AC-952-SESSION-05 different requests cannot share approvals across '+count+' interleaved members',async()=>{
  const {options,supervisedSession}=await fixture();
  const host=generateKeyPairSync('ed25519'), actor=generateKeyPairSync('ed25519');
  const ids=new Set(), scopes=[], pending=[];
  let writes=0;
  const sessions=Array.from({length:count},(_,index)=>{
    const scope={...options.scope,recipient:'U'+(index+1).toString(16).repeat(32),requestId:'BOOK-'+randomUUID()};
    scopes.push(scope);
    return supervisedSession({...options,scope,hostKey:host.publicKey,operatorKey:actor.publicKey,
      client:{async query(text,args){
        if(text.startsWith('/* prepare */')) writes++;
        return options.client.query(text,args);
      }},
      attest:async bytes=>{
        const row=JSON.parse(bytes);
        if(row.purpose!=='host'||row.stage!=='prepare'||ids.has(row.challengeId))return null;
        ids.add(row.challengeId);
        return sign(null,bytes,host.privateKey);
      },
      decide:async bytes=>{
        const row=JSON.parse(bytes);
        assert.ok(ids.has(row.challengeId));
        assert.equal(row.purpose,'operator');
        assert.equal(row.stage,'prepare');
        assert.deepEqual(row.scope,scopes[index]);
        return new Promise(resolve=>{
          pending.push({resolve,signature:sign(null,bytes,actor.privateKey)});
          if(pending.length===count) {
            for (const [i,p] of pending.entries()) p.resolve(pending[(i+1)%count].signature);
          }
        });
      },
    });
  });
  assert.deepEqual(await Promise.all(sessions.map(s=>s.prepare())),sessions.map(()=>({state:'stopped'})));
  assert.equal(ids.size,count);
  assert.equal(pending.length,count);
  assert.equal(writes,0);
});
