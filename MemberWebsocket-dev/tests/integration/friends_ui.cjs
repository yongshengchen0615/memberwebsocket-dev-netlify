const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'../..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function member(fragment='', handlers={}) {
  const dom=new JSDOM(read('member/index.html'),{url:'https://member.test/member/'+fragment,runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[];
  let session={config:{business:'shop-a'},idToken:'isolated'};
  w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
  w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');this.dispatchEvent(new w.Event('close'));};
  w.MemberSystem={getSession:()=>session,formatDate:s=>s,
    request:async(_c,_t,_token,action,payload)=>{calls.push({action,payload});return handlers[action] ? handlers[action](payload) : {rewardExpiresOn:'2099-01-01'};}};
  w.eval(read('member/member-growth.js'));
  if(fs.existsSync(path.join(root,'member/member-friends.js')))w.eval(read('member/member-friends.js'));
  const emit=(extra={})=>w.dispatchEvent(new w.CustomEvent('member-profile-ready',{detail:{profile:{lineUserId:'QA',profileComplete:true,memberCode:'MEMBER-001',...extra}}}));
  return {w,calls,emit,d:w.document,setSession(value){session=value;},close:()=>w.close()};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('AC-001: friend UI opens on demand and never auto-applies obsolete links',async()=>{
  const {d,w,emit,calls,close}=member('#friend=MEMBER-002',{
    'member.friend.list':()=>({friends:[]}),
    'member.friend.lookup':()=>({memberCode:'MEMBER-002',displayName:'陳○'}),
    'member.friend.request':()=>({status:'pending'}),
  });
  try{
    emit({profileComplete:false});
    const open=d.getElementById('openMemberFriends');
    assert.equal(open.hidden,true);
    emit();
    assert.equal(open.hidden,false);
    assert.equal(d.getElementById('openMemberReferral'),null);
    assert.equal(d.getElementById('friendAutoRewardHint').hidden,false);
    assert.equal(d.getElementById('memberFriendsModal').open,false);
    assert.equal(d.getElementById('friendLookupCode').value,'');
    assert.deepEqual(calls,[]);
    open.click();
    await tick();
    assert.equal(d.getElementById('memberFriendsModal').open,true);
    assert.deepEqual(calls.map(x=>x.action),['member.friend.list']);
    const input=d.getElementById('friendLookupCode'), form=d.getElementById('friendAddForm');
    const enter=value=>{
      input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));
      form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
    };
    enter('MEMBER-001'); await tick();
    assert.equal(calls.length,1,'own code cannot be submitted');
    enter('member-002'); await tick();
    assert.equal(calls.at(-1).action,'member.friend.lookup');
    assert.equal(calls.some(x=>x.action==='member.friend.request'),false);
    assert.match(d.getElementById('friendStatus').textContent,/陳○/);
    d.getElementById('confirmFriendRequest').click();
    d.getElementById('confirmFriendRequest').click();
    await tick();
    assert.equal(calls.filter(x=>x.action==='member.friend.request').length,1);
    assert.equal(calls.find(x=>x.action==='member.friend.request').payload.memberCode,'MEMBER-002');
    assert.match(d.getElementById('friendStatus').textContent,/等待對方接受/);
    assert.equal(d.getElementById('memberReferralModal').classList.contains('hidden'),true);
    emit({referralRewardsEnabled:false});
    assert.equal(d.getElementById('friendAutoRewardHint').hidden,true);
    assert.equal(open.hidden,false,'existing friend actions do not require coupon eligibility');
    w.BusinessContext={allows:key=>key!=='events'};
    emit({referralRewardsEnabled:true});
    assert.equal(d.getElementById('friendAutoRewardHint').hidden,true,'disabled merchant offers cannot advertise automatic rewards');
    assert.equal(open.hidden,false);
    assert.equal(calls.some(x=>x.action==='member.referral.bind'),false);
  }finally{close();}
  assert.doesNotMatch(read('booking/index.html'),/friends\.js|openMemberFriends/);
});

test('AC-001: only incoming consent can be accepted, and reopening never retains another shop data',async()=>{
  let resolve; const delayed=new Promise(done=>{resolve=done;});
  let count=0;
  const f=member('',{
    'member.friend.list':()=>++count===1?{friends:[
      {memberCode:'MEMBER-OLD01',displayName:'舊○',incoming:true,status:'pending'},
      {memberCode:'MEMBER-OLD02',displayName:'待○',incoming:false,status:'pending'},
    ]}:count===2?delayed:{friends:[]},
    'member.friend.accept':()=>({status:'accepted'}),
  });
  try{
    const {d,emit,calls,setSession}=f;
    emit();d.getElementById('openMemberFriends').click();await tick();
    const list=d.getElementById('memberFriendList');
    assert.equal(list.querySelectorAll('[data-operation="accept"]').length,1);
    list.querySelector('[data-operation="accept"]').click();
    await tick();
    assert.equal(calls.find(x=>x.action==='member.friend.accept')?.payload.memberCode,'MEMBER-OLD01');
    setSession({config:{business:'shop-b'},idToken:'other'});emit({lineUserId:'QA-B'});
    assert.equal(d.getElementById('memberFriendsModal').open,false);
    d.getElementById('openMemberFriends').click();await tick();
    resolve({friends:[{memberCode:'MEMBER-OLD03',displayName:'不應顯示',incoming:true,status:'accepted'}]});
    await tick();
    assert.doesNotMatch(list.textContent,/舊|不應顯示|MEMBER-OLD/);
    assert.equal(list.querySelectorAll('li').length,0);
  }finally{f.close();}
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
test('growth API limits friend writes to the merchant member entry; gifts only read',()=>{
  const api=read('supabase/functions/member-growth-api/index.ts');
  assert.match(api,/member: new Set\([\s\S]*?\.\.\.MEMBER_FRIEND_ACTIONS/);
  assert.match(api,/MEMBER_FRIEND_ACTIONS[\s\S]*?["']accept["']/);
  assert.match(api,/clientType === "member" && action.startsWith\("member.friend."\) && !businessContext\(\)/);
  assert.match(api,/booking:\s*new Set\(\)/);
  assert.match(api,/event: new Set\(\["event.today-usable","member.friend.list"\]\)/);
  assert.match(api,/points: new Set\(\[[^\]]*?"member.friend.list"\]\)/);
});
