const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('./helpers/edge-test-fs.cjs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const source = fs.readFileSync(path.join(__dirname,'../supabase/functions/booking-receipt-api/index.ts'),'utf8');
const listSource=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/admin-receipt-list.ts'),'utf8');
const effectiveSettlementSource=listSource.slice(listSource.indexOf('function effectiveSettlement('),listSource.indexOf('export async function adminList('));
const code = source.slice(source.indexOf('async function prepare('),source.indexOf('async function finalize('));
const member = { id:'10000000-0000-4000-8000-000000000001' };
const body = { bookingId:'30000000-0000-4000-8000-000000000001',requestId:'receipt-request',mimeType:'image/jpeg',sizeBytes:100 };

for (const status of ['pending_upload','awaiting_review','bound']) {
  test(`receipt prepare: ${status} cannot grant overwrite access to a submitted snapshot`, async () => {
    const signed = [];
    const context = vm.createContext({
      asText:(value) => String(value || ''),
      ALLOWED_MIME:new Set(['image/jpeg']),MAX_FILE_BYTES:5242880,
      BUCKET:'booking-receipts',
      crypto:require('node:crypto').webcrypto,extensionFor:() => 'jpg',
      ApiError:class extends Error {},dbError:(error) => error,
    });
    vm.runInContext(stripTypeScriptTypes(effectiveSettlementSource+code),context);
    const db = {
      rpc:async () => ({ data:{ status,receiptId:'receipt',objectPath:'object',alreadyPrepared:true },error:null }),
      storage:{ from:() => ({ createSignedUploadUrl:async (path,options) => { signed.push({ path,upsert:options.upsert }); return { data:{ token:'fixture',path } }; } }) },
    };
    const result = await context.prepare(db,{},member,body);
    if (status === 'pending_upload') {
      assert.deepEqual(signed,[{ path:'object',upsert:false }]);
      assert.equal(result.uploadToken,'fixture');
    } else {
      assert.equal(signed.length,0);
      assert.equal(result.uploadToken,undefined);
      assert.equal(result.status,status);
    }
  });
}

test('the member receipt list prefers the submitted snapshot over failed or pending replacements', async () => {
  const code = source.slice(source.indexOf('async function memberList('),source.indexOf('async function prepare('));
  const context = vm.createContext({localTaipeiNowMs:() => Date.now(),Date,ApiError:class extends Error {}});
  vm.runInContext(stripTypeScriptTypes(effectiveSettlementSource+code),context);
  const rows = [{id:body.bookingId,status:'confirmed',booking_receipts:[
    { receipt_id:'old',status:'awaiting_review',created_at:'2026-10-01T00:00:00Z' },
    { receipt_id:'pending',status:'pending_upload',created_at:'2026-10-02T00:00:00Z' },
    { receipt_id:'failed',status:'failed',created_at:'2026-10-03T00:00:00Z' },
  ]}];
  const q = { select(){return q;},eq(){return q;},in(){return q;},order(){return q;},single:async () => ({data:{snapshot_location_required:false}}),limit:async () => ({ data:rows }) };
  const result = await context.memberList({ from:() => q },member);
  assert.equal(result.bookings[0].receipt.receiptId,'old');
  assert.equal(result.bookings[0].canSubmitReceipt,true);
});


test('AC-SNAPSHOT-READ: standard receipt metadata does not query or return standalone snapshots', async () => {
  const code=source.slice(source.indexOf('async function memberList('),source.indexOf('async function prepare('));
  const context=vm.createContext({localTaipeiNowMs:()=>Date.now(),Date,ApiError:class extends Error{}});
  vm.runInContext(stripTypeScriptTypes(effectiveSettlementSource+code),context);
  const tables=[];
  const predicates=[];
  const q={select(){return q;},eq(...args){predicates.push(args);return q;},or(){return q;},in(){return q;},order(){return q;},limit:async()=>({data:[]}),single:async()=>({data:{snapshot_location_required:false}})};
  const db={from:table=>{tables.push(table);return q;}};
  for(const args of [{activeHistory:true,receiptScope:'bookings'},{activeHistory:true},{receiptId:''}]){
    tables.length=0;
    predicates.length=0;
    const result=await context.memberList(db,member,args);
    assert.deepEqual(tables,['bookings']);
    assert.ok(predicates.some(([key,value])=>key==='booking_receipts.submission_mode'&&value==='booking'));
    assert.equal(Object.hasOwn(result,'submissions'),false);
  }
});


test('AC-SNAPSHOT-SCOPES: mode, GPS check and notification have separate receipt query footprints', async () => {
  const code=source.slice(source.indexOf('async function memberList('),source.indexOf('async function prepare('));
  const context=vm.createContext({localTaipeiNowMs:()=>Date.now(),Date,ApiError:class extends Error {
    constructor(status,code){super(code);this.status=status;this.code=code;}
  }});
  vm.runInContext(stripTypeScriptTypes(effectiveSettlementSource+code),context);
  const receiptId='BR-'+'a'.repeat(32), row={receipt_id:receiptId,status:'bound'};
  const calls=[];
  const tableNames=()=>calls.filter(([type])=>type==='from').map(([,name])=>name);
  const db={from(table){
    calls.push(['from',table]);
    const q={};
    for(const method of ['select','eq','in','order'])q[method]=(...args)=>{calls.push([method,table,...args]);return q;};
    q.limit=async count=>{calls.push(['limit',table,count]);return {data:[row]};};
    q.maybeSingle=async()=>({data:row});
    q.single=async()=>({data:{snapshot_location_required:false}});
    return q;
  }};
  const policy=await context.memberList(db,member,{receiptScope:'snapshot-policy'});
  assert.equal(policy.snapshotLocationRequired,false);
  assert.deepEqual(tableNames(),['booking_settings']);
  calls.length=0;
  const history=await context.memberList(db,member,{receiptScope:'snapshots'});
  assert.equal(history.submissions[0].receiptId,receiptId);
  assert.equal(history.snapshotLocationRequired,false);
  assert.deepEqual(tableNames().sort(),['booking_receipts','booking_settings']);
  assert.ok(calls.some(call=>call[0]==='limit'&&call[2]===10));
  calls.length=0;
  const linked=await context.memberList(db,member,{receiptScope:'linked-snapshot',receiptId,memberId:'forged-caller'});
  assert.deepEqual(tableNames(),['booking_receipts']);
  assert.equal(linked.submissions.length,1);
  assert.ok(calls.some(([,table,col,value])=>table==='booking_receipts'&&col==='member_id'&&value===member.id));
  assert.ok(calls.some(([,table,col,value])=>table==='booking_receipts'&&col==='receipt_id'&&value===receiptId));
  assert.ok(!calls.some(([type])=>type==='limit'),'notification does not query the recent snapshot list');
  calls.length=0;
  await assert.rejects(context.memberList(db,member,{receiptScope:'bogus'}),{status:400,code:'INVALID_RECEIPT_SCOPE'});
  await assert.rejects(context.memberList(db,member,{receiptScope:'linked-snapshot',receiptId:'bad'}),{status:400,code:'INVALID_RECEIPT_ID'});
  assert.deepEqual(tableNames(),[]);
});


test('bound accessible receipt replay skips consumed benefit validation and reaches idempotent register RPC', async () => {
  const validateCode = source.slice(
    source.indexOf('async function validateAccessibleBenefits('),
    source.indexOf('async function registrationOptions(')
  );
  const context = vm.createContext({
    normalizeAccessibleBenefits:(value) => Array.isArray(value) ? value : [],
    dbError:(error) => error,
    ApiError:class extends Error {},
    String,
  });
  vm.runInContext(stripTypeScriptTypes(validateCode),context);
  let selected = '';
  const query = {
    select(value){ selected = String(value || ''); return query; },
    eq(){ return query; },
    maybeSingle:async () => ({ data:{ member_id:member.id,status:'bound' },error:null }),
  };
  const result = await context.validateAccessibleBenefits(
    { from:(table) => { assert.equal(table,'booking_receipts'); return query; } },
    'receipt-bound',
    '',
    [],
    [{kind:'points',id:'already-redeemed-ticket'}]
  );
  assert.deepEqual(Array.from(result),[]);
  assert.match(selected,/status/);
});


test('accessible history preserves released ticket reason without exposing raw redemption metadata',async()=>{
  const code=listSource.slice(listSource.indexOf('async function adminList('));
  const context=vm.createContext({ApiError:class extends Error {}});vm.runInContext(stripTypeScriptTypes(effectiveSettlementSource+code),context);
  const row={receipt_id:'QA-RECEIPT',booking_id:body.bookingId,status:'bound',bookings:{id:body.bookingId,status:'completed',booking_benefit_selections:[
    {benefit_kind:'points',title_snapshot:'QA coupon',status:'cancelled',result:{cancellationReason:'booking_services_changed',privateMetadata:'not-public'}},
    {benefit_kind:'event',title_snapshot:'QA used',status:'redeemed',result:null},
  ]}};
  let call=0;const q={select(){return q;},eq(){return q;},in(){return q;},order(){return q;},limit:async()=>({data:call++?[row]:[],error:null})};
  const result=await context.adminList({from:()=>q},(...args)=>new Error(args.join(':')));const benefits=result.accessibleRecords[0].benefits;
  assert.equal(benefits[0].cancellationReason,'booking_services_changed');assert.equal(benefits[1].cancellationReason,'');
  assert.equal(benefits[0].title,'QA coupon');assert.equal(Object.hasOwn(benefits[0],'result'),false);assert.equal(JSON.stringify(result).includes('privateMetadata'),false);
});

test('AC-SNAPSHOT-FIFTH-005: history exposes the associated booking CAS version, never the receipt version',async()=>{
  const code=listSource.slice(listSource.indexOf('async function adminList('));
  const context=vm.createContext({ApiError:class extends Error {}});vm.runInContext(stripTypeScriptTypes(effectiveSettlementSource+code),context);
  const receiptVersion='2026-12-25T00:00:00Z', bookingVersion='2026-12-25T00:10:00Z';
  const row={receipt_id:'QA-RECEIPT',booking_id:body.bookingId,status:'bound',updated_at:receiptVersion,bookings:{id:body.bookingId,status:'completed',updated_at:bookingVersion,party_size:2}};
  const missing={...row,receipt_id:'QA-UNLINKED',booking_id:null,bookings:null};
  const mismatch={...row,receipt_id:'QA-MISMATCH',bookings:{...row.bookings,id:'other-booking'}};
  let call=0; const projections=[];const q={select(v){projections.push(v);return q;},eq(){return q;},in(){return q;},order(){return q;},limit:async()=>({data:call++?[row,missing,mismatch]:[],error:null})};
  const result=await context.adminList({from:()=>q},(...args)=>new Error(args.join(':')));
  assert.match(projections[1],/id,booking_date,start_time,status,total_duration_minutes,completed_at,updated_at/);
  assert.equal(result.accessibleRecords[0].bookingUpdatedAt,bookingVersion);
  assert.equal(result.accessibleRecords[0].bookingPartySize,2);
  assert.equal(result.accessibleRecords[0].updatedAt,receiptVersion);
  assert.equal(result.accessibleRecords[1].bookingUpdatedAt,null);
  assert.equal(result.accessibleRecords[1].bookingPartySize,null);
  assert.equal(result.accessibleRecords[2].bookingUpdatedAt,null);
  assert.equal(result.accessibleRecords[2].bookingPartySize,null);
});

test('AC429: disabling receipt review between upload and finalization must not fail or delete the pending upload', async () => {
 const calls=[];
 const receipt={member_id:member.id,submission_mode:'booking',status:'pending_upload',declared_mime_type:'image/jpeg',
  declared_size_bytes:100,object_path:'synthetic/receipt'};
 const context=vm.createContext({
  asText:String,BUCKET:'booking-receipts',MAX_FILE_BYTES:5242880,
  sniffMime:()=>receipt.declared_mime_type,fileSha256Hex:async()=>'a'.repeat(64),
  dbError:e=>Object.assign(new Error(e.message),{code:e.message}),
  drainCleanupQueue:async()=>calls.push('cleanup')
 });
 vm.runInContext(stripTypeScriptTypes(source.slice(source.indexOf('async function finalize('),source.indexOf('function selectionLimit('))),context);
 const db={
  from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:receipt})})})}),
  storage:{from:()=>({download:async()=>({data:new Blob([new Uint8Array(100)])})})},
  rpc:async name=>{calls.push(name);return {error:{message:'BOOKING_RECEIPT_REVIEW_DISABLED'}};}
 };
 await assert.rejects(context.finalize(db,{},member,{receiptId:'fixture'}),{code:'BOOKING_RECEIPT_REVIEW_DISABLED'});
 assert.deepEqual(calls,['finalize_booking_receipt_request']);
});
