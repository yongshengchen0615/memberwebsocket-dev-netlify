const { test } = require('node:test');
const assert = require('node:assert/strict');

const read = () => import('../supabase/functions/_shared/admin-booking-day-page.mjs');
const incomplete = () => new Error('BOOKING_DAY_COPY_INCOMPLETE');
const page = (ids,count) => ({data:ids.map(id=>({id})),count});

test('AC-DAY-COPY-SQL-001: export reads every stable page and handles empty days', async () => {
  const {readCompleteBookingDay}=await read();
  const entries=Array.from({length:401},(_entry,i)=>({id:'BOOK-'+i}));
  const requests=[];
  const result=await readCompleteBookingDay(async (from,to)=>{
    requests.push([from,to]);
    return {data:entries.slice(from,to+1),count:entries.length};
  },incomplete);
  assert.deepEqual(result,entries);
  assert.deepEqual(requests,[[0,99],[100,199],[200,299],[300,399],[400,499]]);
  assert.deepEqual(await readCompleteBookingDay(async()=>page([],0),incomplete),[]);
});

test('AC-DAY-COPY-SQL-002: export refuses falsely complete results, duplicates, and invalid counts', async () => {
  const {readCompleteBookingDay}=await read();
  for(const pages of [[page(['a','b'],3),page(['b'],3)], [page(['a','b'],3),page(['c'],4)],
    [page(['a'],2)], [page([],null)], [page([],5001)], [page(['a','b','c'],2)]]){
    let segment=0;
    await assert.rejects(readCompleteBookingDay(async()=>pages[segment++],incomplete,2),/BOOKING_DAY_COPY_INCOMPLETE/);
  }
  const failure=new Error('BACKEND_NOT_AVAILABLE');
  await assert.rejects(readCompleteBookingDay(async()=>{throw failure;},incomplete),error=>error===failure);
});

test('shared day export keeps overlap predicates, local time, contact formatting and multi-person details', async () => {
  const {adminDayBookingCopy}=await import('../supabase/functions/_shared/admin-booking-day-copy.ts');
  const log=[];
  const row={
    id:'copy-fixture',booking_date:'2026-12-14',start_at:'2026-12-14T23:30:00',end_at:'2026-12-15T01:00:00',
    status:'confirmed',party_size:2,member_id:'member-fixture',members:{surname:'合成',salutation:'mr',phone:'+886 900 000 000'},
    booking_items:[{service_title:'腳底60分',quantity:2}],
    booking_participants:[{position:1,booking_technicians:{name:'06'},booking_participant_items:[{service_title:'腳底60分',quantity:1}]},
      {position:2,gender:'female',booking_technicians:{name:'10'}}],
  };
  const q={};
  for(const method of ['select','in','lt','gt','order'])q[method]=(...args)=>{log.push([method,...args]);return q;};
  q.range=async(...args)=>{log.push(['range',...args]);return {data:[row],count:1};};
  const db={from(table){assert.equal(table,'bookings');return q;}};
  const result=await adminDayBookingCopy(db,'2026-12-15',err=>err,(_status,code)=>new Error(code));
  assert.deepEqual(log.slice(1),[
    ['in','status',['pending','confirmed','completed']],['lt','start_at','2026-12-16T00:00:00'],
    ['gt','end_at','2026-12-15T00:00:00'],['order','start_at',{ascending:true}],['order','id',{ascending:true}],['range',0,99],
  ]);
  assert.deepEqual(result,{
    date:'2026-12-15',bookings:[{
      startAt:'2026-12-14 23:30',endAt:'2026-12-15 01:00',name:'合成先生',phone:'0900000000',gender:'male',
      status:'confirmed',partySize:2,technicianNames:['06','10'],services:['腳底60分 × 2'],
      participants:[{position:1,gender:'male',services:['腳底60分'],technicianName:'06'},
        {position:2,gender:'female',services:[],technicianName:'10'}],
    }],
  });
});
