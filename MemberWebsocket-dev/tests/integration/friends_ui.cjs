const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'../..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function member(fragment='') {
  const dom=new JSDOM(read('member/index.html'),{url:'https://member.test/member/'+fragment,runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[];
  w.MemberSystem={getSession:()=>({config:{business:'shop-a'},idToken:'isolated'}),formatDate:s=>s,
    request:async(_c,_t,_token,action,payload)=>{calls.push({action,payload});return {rewardExpiresOn:'2099-01-01'};}};
  w.eval(read('member/member-growth.js'));
  const emit=(extra={})=>w.dispatchEvent(new w.CustomEvent('member-profile-ready',{detail:{profile:{lineUserId:'QA',profileComplete:true,memberCode:'MEMBER-001',...extra}}}));
  return {w,calls,emit,d:w.document,close:()=>w.close()};
}
test('member surface drops add-friend controls and ignores obsolete links without making a request',()=>{
  for(const hash of ['#friend=MEMBER-002','#friends']){
    const {d,emit,calls,close}=member(hash);
    try {
      emit();
      assert.ok(d.getElementById('openMemberReferral'));
      assert.equal(d.getElementById('memberReferralModal').classList.contains('hidden'),true);
      for(const id of ['openMemberFriends','memberFriendsModal','friendAddForm','friendLookupCode','confirmFriendRequest']) assert.equal(d.getElementById(id),null);
      assert.deepEqual(calls,[]);
    } finally{close();}
  }
  for(const page of ['member/index.html','booking/index.html']) assert.doesNotMatch(read(page),/friends\.js/);
});
test('reward and legacy invite links prefill only after a complete member, without binding until submit',async()=>{
  for(const [url,prefill,expected] of [
    ['#reward=MEMBER-002','MEMBER-002',{memberCode:'MEMBER-002'}],
    ['?invite=ABCDEF0123','#invite=ABCDEF0123',{inviteCode:'ABCDEF0123'}]
  ]){
    const {w,d,emit,calls,close}=member(url);
    try {
      emit({profileComplete:false});
      assert.equal(d.getElementById('memberReferralModal').classList.contains('hidden'),true);
      emit();
      const field=d.getElementById('memberReferralInviteCode');
      assert.equal(d.getElementById('memberReferralModal').classList.contains('hidden'),false);
      assert.equal(field.value,prefill);
      assert.deepEqual(calls,[]);
      field.value='MEMBER-003';
      emit();
      assert.equal(field.value,'MEMBER-003','a realtime refresh must not overwrite the input of an existing session');
      field.value=prefill;
      d.getElementById('memberReferralForm').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(calls.length,1);
      const {requestId,...submitted}=calls[0].payload;
      assert.ok(requestId);
      assert.equal(calls[0].action,'member.referral.bind');
      assert.deepEqual(submitted,expected);
      assert.match(d.getElementById('memberReferralStatus').textContent,/邀請成功/);
    }finally{close();}
  }
});
test('growth API allows invite actions, not friend writes; existing gift recipients can still be read',()=>{
  const api=read('supabase/functions/member-growth-api/index.ts');
  assert.match(api,/member: new Set\(\["member.invitation.create","member.invitation.summary","member.invitation.retry","member.referral.bind","member.line.official-account","member.received-bookings.list"\]\)/);
  assert.doesNotMatch(api,/member\.friend\.(lookup|request|accept|remove|block)/);
  assert.match(api,/else if \(action === "member.friend.list"\)[\s\S]*?p_operation:"list",p_code:""/);
  assert.match(api,/event: new Set\(\["event.today-usable","member.friend.list"\]\)/);
  assert.match(api,/points: new Set\(\[[^\]]*?"member.friend.list"\]\)/);
});
