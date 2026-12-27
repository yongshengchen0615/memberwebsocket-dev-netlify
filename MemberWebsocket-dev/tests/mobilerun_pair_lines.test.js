const { test } = require('node:test');
const assert = require('node:assert/strict');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/pair-lines.mjs');

const code='預約識別碼：abcde12345';
const date='預約日期：2030-01-20',time='預約時間：12:20';
const keys=[code,date,time,'確認預約'];
const bounds={left:1,top:2,right:39,bottom:24};
function template(label){
  const i=keys.indexOf(label);
  assert.notEqual(i,-1);
  const rgb=new Uint8Array(4*3*3).fill(255);
  rgb.set([15+i,10,15],3);
  rgb.set([3,4,5],24);
  return {width:4,height:3,rgb};
}
function raster(labels){
  const rgb=new Uint8Array(40*26*3).fill(77);
  labels.forEach((label,i)=>{
    const a=template(label);
    for(let y=0;y<3;y++)rgb.set(a.rgb.subarray(y*12,y*12+12),((y+3+i*5)*40+9)*3);
  });
  return {width:40,height:26,rgb};
}

test('AC-952-PAIR-01 only pixels of uniquely matching required lines survive, with intervening content masked',async()=>{
  const {matchLines}=await load();
  const frame=raster([code,date,time]);
  const out=matchLines(frame,[code,date,time].map(text=>({text,bounds})),template);
  assert.equal(out.width,4);assert.equal(out.height,13);
  assert.notEqual(out.rgb.buffer,frame.rgb.buffer);
  assert.equal(out.rgb.includes(77),false);
  assert.deepEqual(out.rgb.slice(0,36),template(code).rgb);
  assert.deepEqual(out.rgb.slice(-36),template(time).rgb);
  assert.ok(out.rgb.slice(36,60).every(x=>x===0));
});
test('AC-952-PAIR-01 reject ambiguous, clipped, reordered, detached and non-matching line evidence',async()=>{
  const {matchLines}=await load();
  const expected=[{text:code,bounds},{text:'確認預約',bounds}];
  for(const labels of [[code],[code,code,'確認預約'],['確認預約',code],[date,'確認預約']])
    assert.throws(()=>matchLines(raster(labels),expected,template));
  const frame=raster([code,'確認預約']);
  assert.throws(()=>matchLines(frame,expected,()=>undefined));
  assert.throws(()=>matchLines(frame,expected,()=>({width:4,height:3,rgb:new Uint8Array(36).fill(77)})));
  assert.throws(()=>matchLines(frame,[{text:code,bounds:{...bounds,left:10}},expected[1]],template));
  assert.throws(()=>matchLines(frame,[{text:code,bounds:{...bounds,top:-1}},expected[1]],template));
});
