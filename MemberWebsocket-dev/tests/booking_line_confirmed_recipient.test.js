const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {stripTypeScriptTypes} = require('node:module');
const {join} = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname,'../supabase/functions/booking-line-notifications/index.ts'),'utf8');
const worker = new vm.Script(stripTypeScriptTypes(source.slice(source.indexOf('const json ='))));
const bookingId = 'b682e735-735b-41de-a5f1-29ed7ce6de55';
const recipient = 'U'+'a'.repeat(32);
const noticeId = '037554e1-eba8-4a6a-9aa3-42c8736bf6e1';

// Exercise the actual dispatch handler. Stop at the transport boundary.
// Mutations occur after claim and participant loading, before the final send.
async function run(change, attempt=1, event=bookingId+':confirmed:2026-12-27 12:00:00+00') {
  const job = {id:noticeId, channel:'member', booking_id:bookingId, event_key:event, recipient,
    status:'sending', attempt_count:attempt, next_attempt_at:new Date(Date.now()+120000).toISOString(),
    accepted_at:null, message_text:'booking'};
  const state = {
    outbox:{...job}, booking:{status:'confirmed', cancellation_requested_at:null, cancellation_reviewed_at:null,
      member_id:'owner', service_recipient_member_id:attempt===1?'friend':null,
      members:{id:'owner',status:'active',is_test_account:false,line_user_id:recipient}},
  };
  const sent=[], writes=[];
  const db = {
    async rpc(name) {
      switch(name) {
        case 'booking_notification_config':return {data:{BOOKING_NOTIFICATION_DISPATCH_SECRET:'fixture',LINE_BOOKING_MEMBER_CHANNEL_ACCESS_TOKEN:'local'}};
        case 'platform_notification_admin_fanout':return {data:0};
        case 'claim_booking_notifications_v3':return {data:[job]};
        case 'skip_booking_notification_for_test_member':
        case 'skip_invalid_booking_reminder':return {data:false};
        case 'finish_booking_notification':return {data:true};
        default:throw Error(name);
      }
    },
    from(table) {
      const filters={};
      let patch,deadline,fields;
      return {
        eq(k,v){filters[k]=v;return this;},
        gt(k,v){assert.equal(k,'next_attempt_at');deadline=v;return this;},
        update(value){patch=value;return this;},
        select(columns){
          fields=columns;
          if(!patch)return this;
          assert.equal(table,'notice_outbox');
          assert.equal(filters.id,job.id);
          assert.equal(filters.status,'sending');
          assert.equal(filters.attempt_count,attempt);
          assert.ok(deadline);
          writes.push(patch.last_error);
          return {data:[{id:job.id}]};
        },
        async maybeSingle(){
          if(table==='bookings'){
            assert.equal(filters.id,bookingId);
            if(state.readError)return {error:{code:'unavailable'}};
            return {data:structuredClone(state.booking)};
          }
          assert.equal(table,'notice_outbox');
          assert.equal(filters.id,noticeId);
          assert.match(fields,/bookings\([\s\S]*members!bookings_member_id_fkey/);
          if(state.readError)return {error:{code:'unavailable'}};
          const match=Object.entries(filters).every(([k,v])=>state.outbox[k]===v);
          return {data:match?{...state.outbox,bookings:structuredClone(state.booking)}:null};
        },
      };
    },
  };
  let handle;
  worker.runInNewContext({
    serveBusiness:(_,fn)=>{handle=fn;},Response,createClient:()=>db,businessEnv:()=>'',
    secureEqual:(a,b)=>a===b,directFrontdeskCancellationEnabled:()=>false,businessContext:()=>({}),
    isAdminNewBooking:()=>false,loadBookingLineParticipantDisplay:async()=>[],
    renderBookingLineParticipantDisplay:text=>{change(state);return text;},
    deliver:async row=>{sent.push([row.id,row.recipient]);return {accepted:true,status:200};},
  });
  const res=await handle(new Request('https://local.invalid/',{
    method:'POST',headers:{'x-dispatch-secret':'fixture'},body:'{}',
  }));
  assert.equal(res.status,200);
  return {sent,writes,result:await res.json()};
}

test('AC-952-01 member confirmation never follows a changed or revoked LINE binding',async()=>{
  for(const change of [
    s=>{s.booking.members.line_user_id='U'+'b'.repeat(32);},
    s=>{s.booking.members.status='disabled';},
    s=>{s.booking.members.is_test_account=true;},
    s=>{s.booking.members=null;},
    s=>{s.booking.members=[s.booking.members,s.booking.members];},
    s=>{s.booking.members.id='friend';},
  ]){
    const r=await run(change,2);
    assert.deepEqual(r.sent,[]);
    assert.deepEqual(r.writes,['BOOKING_RECIPIENT_UNAUTHORIZED']);
    assert.equal(r.result.skipped,1);
  }
});

test('AC-952-02 cancellation after claim suppresses member confirmation',async()=>{
  for(const change of [s=>{s.booking.status='cancelled';},s=>{s.booking.cancellation_requested_at='2026-12-27';}]){
    const r=await run(change);
    assert.deepEqual(r.sent,[]);
    assert.deepEqual(r.writes,['BOOKING_NO_LONGER_CONFIRMED']);
  }
});

test('AC-952-02 unavailable reads or stale claims neither push nor finalize another attempt',async()=>{
  for(const change of [
    s=>{s.readError=true;},s=>{s.outbox.attempt_count++;},s=>{s.outbox.status='accepted';},
    s=>{s.outbox.accepted_at='2026-12-27';},s=>{s.outbox.event_key+='other';},
    s=>{s.outbox.recipient='U'+'b'.repeat(32);},s=>{s.outbox.booking_id='other';},
    s=>{s.outbox.next_attempt_at=new Date(0).toISOString();},
  ]){
    const r=await run(change);
    assert.deepEqual(r.sent,[]);
    assert.deepEqual(r.writes,[]);
    assert.equal(r.result.accepted,0);
  }
});

test('AC-952-03 valid owner and retry keep the exact same outbox ID and member, edits unchanged',async()=>{
  for(const attempt of [1,2]){
    const r=await run(s=>{if(attempt===2)s.booking.members=[s.booking.members];},attempt);
    assert.deepEqual(r.sent,[[noticeId,recipient]]);
    assert.equal(r.result.accepted,1);
  }
  const edit=await run(s=>{s.readError=true;},1,bookingId+':modified_by_admin:2026');
  assert.deepEqual(edit.sent,[[noticeId,recipient]]);
});
