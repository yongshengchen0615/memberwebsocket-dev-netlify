// Offline data only. No LINE channel, device, credentials, or booking writes.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspectSyntheticNativeSource:inspect}=require('../../validation/952-native-source.mjs');

const original='600000000000000001', reply='600000000000000002';
const reference='123abcde-f012-4345-89ab-cdef01234567';
const user=n=>'U'+n.repeat(32);
const fixture=(code='123abcdef0',type='group')=>{
  const scope={tenantId:'store-a',channelId:'channel-a',destination:user('a'),authorizationVersion:'v3',
    destinationId:'binding-a',routeEpoch:'route-a',senderId:user('b'),roomType:type,roomId:(type==='group'?'C':'R')+'c'.repeat(32)};
  const target={deliveryId:'job-a',providerTaskId:'task-a',deviceId:'phone-a',leaseId:'lease-a',
    bookingId:'booking-a',bookingVersion:'pending-a',replyReference:reference};
  const expectedText='預約識別碼：'+code+'\n\n預約日期：2099-01-01\n預約人：合成甲\n電話：合成電話';
  const envelope=(id,userId,timestamp,message)=>({
    scope:{...scope},signatureVerified:true,destination:scope.destination,
    event:{type:'message',mode:'active',webhookEventId:id,timestamp,deliveryContext:{isRedelivery:false},
      source:{type,[type+'Id']:scope.roomId,userId},message:{type:'text',...message}}
  });
  return {
    now:150, scope, authorized:true,validFrom:80,validUntil:200,complete:true,consumed:false,
    deliveries:[{scope:{...scope},target,eventKind:'created',status:'sent',submittedAt:93,sentAt:110,expectedText}],
    // Assumed independent evidence, never inferred from a LINE message.
    attestation:{source:'synthetic-device-send',scope:{...scope},target:{...target},messageId:original,
      verified:true,manualPasteExcluded:true},
    lookup:{scope:'global-created-events',complete:true,code,
      matches:[{tenantId:scope.tenantId,bookingId:target.bookingId,replyReference:reference}]},
    events:[envelope('event-1',scope.senderId,100,{id:original,text:expectedText}),
      envelope('event-2',user('d'),124,{id:reply,text:'合成回覆',quotedMessageId:original})]
  };
};
function check(input,code='123abcdef0') {
  const result=inspect(input);
  assert.deepEqual(result,{decision:'review',reason:'native_jump_unverified',
    relation:{deliveryId:'job-a',nativeOriginalKey:original,nativeQuoteKey:reply,sentCode:code}});
  assert.doesNotMatch(JSON.stringify(result),/合成|store-a|channel-a|binding-a|phone-a|lease-a|U[abcd]{32}/);
}
function deny(input) {
  const result=inspect(input);
  assert.equal(result.decision,'review');
  assert.match(result.reason,/^(scope|delivery|event|reference)_unverified$/);
  assert.deepEqual(Object.keys(result).sort(),['decision','reason']);
}
function cases(...changes) {
  for(const change of changes) {
    const input=fixture();
    change(input);
    deny(input);
  }
}

test('AC952-SOURCE-01 LINE relations supply opaque string IDs only and never prove a native jump',()=>{
  assert.equal(Number(original),Number(reply),'numbers would lose the difference between these IDs');
  for(const code of ['123abc','123abcde','123abcdef0',reference]) {
    for(const type of ['group','room'])check(fixture(code,type),code);
  }
  const input=fixture();
  input.events[1].event.message.text='先不要，待確認';
  input.events[1].event.independentlyVerified=true;
  input.nativeJump={independentlyVerified:true};
  check(input); // Neither semantic interpretation nor permission to act.
});

test('AC952-SOURCE-02 require the original event, exact text and a unique independent send attestation',()=>{
  cases(x=>delete x.attestation,x=>delete x.attestation.manualPasteExcluded,
    x=>x.attestation.manualPasteExcluded=false,x=>x.attestation.verified=false,
    x=>x.attestation.source='line-webhook',x=>x.attestation.messageId=reply,
    x=>x.attestation.target.leaseId='another',x=>x.attestation.target.providerTaskId='old',
    x=>x.attestation.target.deviceId='other',x=>x.attestation.target.bookingVersion='changed',
    x=>x.deliveries.push(structuredClone(x.deliveries[0])),x=>x.deliveries[0].status='review',
    x=>x.deliveries[0].eventKind='cancelled',x=>x.events.shift(),
    x=>x.events[0].event.message.text+='!',x=>x.events[0].event.message.text=x.events[0].event.message.text.replace('\n\n','\n'),
    x=>x.events[0].event.message.quotedMessageId='other',x=>x.events[0].event.source.userId=user('d'));
});

test('AC952-SOURCE-03 reject partial, ambiguous, revoked, expired and cross-room or tenant evidence',()=>{
  cases(x=>x.complete=false,x=>x.authorized=false,x=>x.consumed=true,x=>x.validFrom=101,x=>x.validUntil=x.now,
    x=>x.events[1].signatureVerified=false,x=>x.events[0].signatureVerified=false,
    x=>x.events[1].destination=user('d'),x=>x.events[0].scope.tenantId='store-b',
    x=>x.attestation.scope.channelId='another',x=>x.deliveries[0].scope.authorizationVersion='old',
    x=>x.events[1].scope.routeEpoch='revoked',x=>x.events[0].scope.destinationId='binding-b',
    x=>x.events[1].event.source.groupId='C'+'d'.repeat(32),x=>x.events[0].event.source.type='user',
    x=>x.events[0].event.source.roomId='R'+'a'.repeat(32),x=>x.events[1].event.mode='standby',
    x=>x.events[0].event.timestamp=90,x=>x.events[0].event.timestamp=111,
    x=>x.events[1].event.timestamp=99,x=>x.events[1].event.timestamp=151);
});

test('AC952-SOURCE-04 never infer an incoming native quote from self, plain text, token or message order',()=>{
  cases(x=>delete x.events[1].event.source.userId,x=>delete x.events[0].event.source.userId,
    x=>x.events[1].event.source.userId=x.scope.senderId,x=>x.events[1].event.message.id=original,
    x=>x.events[1].event.message.quotedMessageId='another',x=>x.events[1].event.message.quotedMessageId=Number(original),
    x=>x.events[1].event.message.id=Number(reply),x=>x.events[1].event.message.type='sticker',
    x=>x.events[1].event.message.text='',x=>{const m=x.events[1].event.message;delete m.quotedMessageId;m.quoteToken=original;m.text=original;});
});

test('AC952-SOURCE-05 redelivery is idempotent, conflicting duplicates and unsends fail closed',()=>{
  const input=fixture(),retry=structuredClone(input.events[0]);
  retry.event.deliveryContext.isRedelivery=true;
  input.events.unshift(retry);
  input.events.reverse();
  check(input);
  retry.event.message.text+='!';
  deny(input);
  cases(x=>x.events[1].event.webhookEventId='event-1',
    x=>{const second=structuredClone(x.events[1]);second.event.webhookEventId='event-3';x.events.push(second);});
  for(const messageId of [original,reply]) {
    const x=fixture();
    x.events.unshift({...x.events[0],event:{type:'unsend',webhookEventId:'event-3',unsend:{messageId}}});
    deny(x);
  }
});

test('AC952-SOURCE-06 require the observed exact code and complete cross-tenant uniqueness even for older formats',()=>{
  for(const code of ['','123ab','123abcde11','123abcdef01','123abcdef0\n預約識別碼：123abcdef0'])deny(fixture(code));
  cases(x=>x.lookup.matches.push({...x.lookup.matches[0],tenantId:'store-b',active:false}),
    x=>x.lookup.matches=[],x=>x.lookup.matches[0].bookingId='another',
    x=>x.events[0].event.message.text=x.events[0].event.message.text.replace('123abcdef0','123abc'));
  deny(null);
});

test('AC952-SOURCE-07 an older code needs its own global lookup; another room cannot inherit these event IDs',()=>{
  cases(x=>x.lookup.code=reference,x=>x.lookup.scope='current-merchant',x=>x.lookup.complete=false,
    x=>x.events[1].event.source.userId=x.scope.destination);
  const a=fixture(),b=fixture();
  b.scope.roomId='C'+'d'.repeat(32);
  b.scope.destinationId='another-binding';
  b.attestation.scope={...b.scope};
  b.deliveries[0].scope={...b.scope};
  deny(b);
  check(a);
});
