const test=require('node:test');
const assert=require('node:assert/strict');
const {buildPracticeJourney,validatePracticeStep}=require('../user-practice.js');
test('all member page and registration states have their own complete local practice through result',()=>{
 for(const surface of ['memberSetup','memberTerms','member','points','event','calendar','booking']){
  const steps=buildPracticeJourney(surface,key=>key!=='bookingBlocked');
  assert.ok(steps.length>=2);assert.ok(steps.every(s=>s.fields?.length||s.action));assert.equal(steps.at(-1).result,true);
 }
});
test('booking and modification require date, selections and benefit confirmation; unavailable features omitted',()=>{
 const steps=buildPracticeJourney('booking',k=>k!=='bookingBlocked');
 const date=steps.find(s=>s.id==='booking-date');assert.equal(validatePracticeStep(date,{}),false);assert.equal(validatePracticeStep(date,{date:'tomorrow'}),true);
 for(const prefix of ['booking','booking-edit']){
  const index=steps.findIndex(s=>s.id===prefix+'-time');
  const time=steps[index];
  assert.equal(validatePracticeStep(time,{}),false);
  assert.equal(validatePracticeStep(time,{time:'14',reminder:'none',benefit:'none'}),true);
  assert.equal(validatePracticeStep(time,{time:'14',reminder:'none',benefit:'demo'}),true);
  assert.equal(validatePracticeStep(time,{time:'14',reminder:'none'}),true);
  assert.equal(time.fields.some(f=>f.key==='benefit'),true);
  assert.equal(steps[index+1].id,prefix+'-review');
  assert.equal(steps[index+2].id,prefix+'-result');
 }
 assert.ok(!buildPracticeJourney('booking',()=>false).some(s=>s.fields?.some(f=>f.key==='benefit')));
 assert.ok(!buildPracticeJourney('booking',()=>false).some(s=>s.id.includes('snapshot')));
 assert.ok(!buildPracticeJourney('booking',k=>k==='bookingBlocked').some(s=>s.id==='booking-date'));
});
test('OTP requires sending local practice code first and correct mock code',()=>{
 const verify=buildPracticeJourney('memberSetup',()=>true).find(s=>s.id==='setup-verify');
 assert.equal(validatePracticeStep(verify,{otp:'123456'}),false);assert.equal(validatePracticeStep(verify,{otp:'123456',sent:true}),true);assert.equal(validatePracticeStep(verify,{otp:'123455',sent:true}),false);
});
test('registration accepts blank or valid month/day only',()=>{
 const step=buildPracticeJourney('memberSetup').find(s=>s.id==='setup-profile');
 assert.equal(step.fields.find(f=>f.key==='birthday').type,'birthday-picker');
 const data={surname:'王',salutation:'mr',country:'tw',phone:'0912000000'};
 assert.equal(validatePracticeStep(step,{...data,birthday:'1990-02-30'}),false);
 assert.equal(validatePracticeStep(step,data),true);
 assert.equal(validatePracticeStep(step,{...data,birthday:'1990-06-15'}),false);
 assert.equal(validatePracticeStep(step,{...data,birthday:'02-30'}),false);
 assert.equal(validatePracticeStep(step,{...data,birthday:'02-29'}),true);
 assert.equal(validatePracticeStep(step,{...data,birthday:'06-15'}),true);
});
test('point transfer accepts one recipient code via typed or friend picker; positive in-balance amount only',()=>{
 const steps=buildPracticeJourney('points',k=>k==='pointTransfer'),recipient=steps.find(s=>s.id==='points-lookup'),amount=steps.find(s=>s.id==='points-transfer');
 assert.equal(recipient.fields[0].type,'member-recipient');assert.equal(validatePracticeStep(recipient,{friendCode:'DEMO-002'}),true);
 assert.equal(validatePracticeStep(amount,{amount:'2'}),true);assert.equal(validatePracticeStep(amount,{amount:'7'}),false);assert.equal(validatePracticeStep(amount,{amount:'0'}),false);
});
test('no-show policy/history exercise only when available, and restriction shows correct reason',()=>{
 const disabled=buildPracticeJourney('booking',()=>false);
 assert.ok(!disabled.some(s=>s.id.includes('no-show')));
 const enabled=buildPracticeJourney('booking',k=>['noShowPolicy','noShowHistory'].includes(k));
 assert.ok(enabled.some(s=>s.id==='booking-no-show-policy'&&s.details.includes('寬限')));
 assert.ok(enabled.some(s=>s.id==='booking-no-show-history'));
 const restricted=buildPracticeJourney('booking',k=>['bookingBlocked','noShowRestricted'].includes(k));
 assert.ok(restricted.find(s=>s.id==='booking-blocked').details.includes('爽約'));
 assert.ok(!restricted.some(s=>s.id==='booking-date'));
});
test('online edit practice follows original edit policy independently of cancellation and validates dates',()=>{
 const {canPracticeOnlineEdit}=require('../user-practice.js');
 const {canModifyOnline}=require('../booking/onsite-edit-policy.js');
 const now=Date.parse('2026-12-25T09:00:00+08:00');
 assert.equal(canPracticeOnlineEdit({settings:{minAdvanceDays:3},today:'2026-12-25',now,canModifyOnline}),true);
 assert.equal(canPracticeOnlineEdit({settings:{minAdvanceDays:-1},today:'2026-12-25',now,canModifyOnline}),false);
 assert.equal(canPracticeOnlineEdit({settings:{minAdvanceDays:0},today:'',now,canModifyOnline}),false);
});
