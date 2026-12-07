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
