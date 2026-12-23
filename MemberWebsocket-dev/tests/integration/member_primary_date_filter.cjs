const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.resolve(__dirname,'../../booking/calendar-flow.js'),'utf8');
function fixture(){
 const dom=new JSDOM('<section id="filter"><div id="choices"></div><p id="limit"></p><button id="clear"></button></section>',{runScripts:'outside-only'});const w=dom.window;
 const start=source.indexOf('  function updateDateFilterRoster('),end=source.indexOf('  function renderCalendar()',start);
 assert.ok(start>=0&&end>start);
 const h=w.eval(`(()=>{const state={dateFilterRoster:[],dateFilterPrimaryId:'',dateFilterRosterKnown:false,dateFilterSelected:new Set(),dateFilterLimit:2,dateFilterAvailable:false,bookableTechniciansByDate:new Map(),month:'2026-12',technicianLeaveMonth:''};
 const els={bookingDateTechnicianFilter:document.getElementById('filter'),bookingDateTechnicianChoices:document.getElementById('choices'),bookingDateTechnicianLimit:document.getElementById('limit'),bookingDateTechnicianClear:document.getElementById('clear')};
 const bookingBlockReason=()=>false,isRosterOnlyDate=()=>false;function renderCalendar(){renderDateFilter();}
 ${source.slice(start,end)}
 return {state,update:detail=>{updateDateFilterRoster(detail);renderDateFilter()},selectedFilterIds,dateMatchesTechnicians};})()`);
 return {...h,w,close:()=>w.close(),input:id=>w.document.querySelector('input[value="'+id+'"]')};
}
const primary={technicianId:'a',name:'10',isActive:true},other={technicianId:'b',name:'37',isActive:true};
const settings={primaryTechnicianId:'a',primaryTechnicianName:'10',maxPartySize:2};
test('optional designated primary does not filter or lock other authorized working technicians',()=>{
 const f=fixture();try{
  f.update({settings:{...settings,requirePrimaryTechnician:false},technicians:[primary,other]});
  assert.ok(f.input('a')&&!f.input('a').checked&&!f.input('a').disabled);
  assert.match(f.input('a').closest('label').textContent,/主要技師/);
  assert.ok(f.input('b')&&!f.input('b').disabled);
  f.state.technicianLeaveMonth='2026-12';f.state.workingTechnicianIdsByDate={'2026-12-24':['b'],'2026-12-25':['a','b']};
  f.input('b').click();assert.deepEqual(Array.from(f.selectedFilterIds()),['b']);assert.equal(f.dateMatchesTechnicians('2026-12-24'),true);
  f.input('a').click();assert.deepEqual(new Set(f.selectedFilterIds()),new Set(['a','b']));assert.equal(f.dateMatchesTechnicians('2026-12-24'),false);
  f.input('a').click();assert.equal(f.dateMatchesTechnicians('2026-12-24'),true);
  f.update({settings:{...settings,requirePrimaryTechnician:true},technicians:[primary,other]});
  assert.ok(f.input('a').checked&&f.input('a').disabled);assert.equal(f.state.technicianLeaveMonth,'');
 }finally{f.close()}
});
test('unassigned optional designation is marked but never selectable or included in filters',()=>{
 const f=fixture();try{
  f.update({settings:{...settings,requirePrimaryTechnician:false},technicians:[other]});
  assert.ok(f.input('a')&&f.input('a').disabled&&!f.input('a').checked);
  assert.match(f.input('a').closest('label').textContent,/10（主要技師）/);
  assert.ok(f.input('b')&&!f.input('b').disabled);
  assert.equal(f.selectedFilterIds().length,0);
  f.input('a').click();assert.equal(f.selectedFilterIds().length,0);
  f.input('b').click();assert.deepEqual(Array.from(f.selectedFilterIds()),['b']);
 }finally{f.close()}
});
