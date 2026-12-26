const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../booking/calendar-flow.js'),'utf8');

// Exercise the actual date-filter policy functions, independently of DOM and
// server responses. The roster represents only the authenticated member's own
// permitted technicians, and the month map is supplied by the server.
function harness() {
  // Minimal DOM adapter for inspecting actual renderer output when the test
  // runner has no browser; the separate Chromium case checks real semantics.
  class Element {
    constructor(tagName){this.tagName=tagName;this.children=[];this.dataset={};this.classList={toggle(){}};}
    append(...nodes){this.children.push(...nodes);}
    replaceChildren(...nodes){this.children=nodes;}
    querySelectorAll(selector){
      const found=[];
      const add=node=>{if(node.tagName===selector)found.push(node);node.children.forEach(add);};
      this.children.forEach(add);return found;
    }
    addEventListener(){}
    setAttribute(name,value){this[name]=value;}
  }
  const els={bookingDateTechnicianFilter:new Element('fieldset'),
    bookingDateTechnicianChoices:new Element('div'),bookingDateTechnicianLimit:new Element('p'),
    bookingDateTechnicianClear:new Element('button')};
  const first = source.indexOf('  function updateDateFilterRoster(');
  const last = source.indexOf('  function renderCalendar()', first);
  assert.ok(first >= 0 && last > first);
  const state = {
    dateFilterRoster: [], dateFilterPrimaryId: '', dateFilterDesignatedId: '',
    dateFilterDesignation: null, dateFilterRosterKnown: false,
    dateFilterSelected: new Set(), dateFilterLimit: 1, dateFilterAvailable: false,
    month: '2099-12', technicianLeaveMonth: '', workingTechniciansByDate: null,
    workingTechnicianIdsByDate: null, selectableTechniciansByDate: null,
    bookableTechniciansByDate: new Map(),
  };
  const api = vm.runInNewContext(source.slice(first,last) +
    '\n({updateDateFilterRoster,selectedFilterIds,namedFilterIds,visibleDateFilterRoster,dateMatchesTechnicians,renderDateFilter})',
    {state,els,document:{createElement:tag=>new Element(tag)},bookingBlockReason: () => '', isRosterOnlyDate: () => false});
  const technicians = [{technicianId:'a',name:'10號',isActive:true},
    {technicianId:'b',name:'37號',isActive:true},
    {technicianId:'c',name:'50號',isActive:true},
    {technicianId:'d',name:'20號',isActive:true}];
  const day = (n) => '2099-12-'+String(n).padStart(2,'0');
  const working = {
    [day(1)]: ['a','c'], [day(2)]: ['b','c'],
    [day(3)]: ['d'], [day(4)]: ['a','b','c'],
    [day(5)]: ['c'], [day(6)]: ['b','d'],
  };
  const update = (settings, roster=technicians.slice(0,3)) => {
    api.updateDateFilterRoster({ settings: { maxPartySize: 3,...settings }, technicians: roster });
    state.technicianLeaveMonth = state.month;
    state.workingTechnicianIdsByDate = working;
    state.selectableTechniciansByDate = working;
  };
  return {state,api,els,technicians,day,update};
}

test('AC505-024: required multi-designation is an OR for the default calendar, not a fixed first technician', () => {
  const h=harness();
  h.update({primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],requirePrimaryTechnician:true});
  assert.deepEqual(Array.from(h.api.selectedFilterIds()),[],'do not force or implicitly check all activity technicians');
  assert.deepEqual(Array.from(h.api.namedFilterIds()),[],'implicit alternatives are not explicit named choices');
  assert.equal(h.api.dateMatchesTechnicians(h.day(1)),true);
  assert.equal(h.api.dateMatchesTechnicians(h.day(2)),true,'a day where only B works remains eligible');
  assert.equal(h.api.dateMatchesTechnicians(h.day(5)),false,'coworker alone does not satisfy required activity designation');
  assert.deepEqual(Array.from(h.api.visibleDateFilterRoster(),row=>row.technicianId),['a','b','c']);
});

test('AC505-025: explicit named choices still require the same working date and an eligible activity technician', () => {
  const h=harness();
  h.update({primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],requirePrimaryTechnician:true});
  h.state.dateFilterSelected.add('c');
  assert.equal(h.api.dateMatchesTechnicians(h.day(1)),true);
  assert.equal(h.api.dateMatchesTechnicians(h.day(2)),true);
  assert.equal(h.api.dateMatchesTechnicians(h.day(5)),false);
  h.state.dateFilterSelected.add('b');
  assert.equal(h.api.dateMatchesTechnicians(h.day(1)),false);
  assert.equal(h.api.dateMatchesTechnicians(h.day(2)),true);
  assert.deepEqual(Array.from(h.api.namedFilterIds()),['c','b']);
});

test('AC505-026: individual exception does not force activity technicians; authorization and roster revocation still narrow choices', () => {
  const h=harness();
  h.update({primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],requirePrimaryTechnician:false},h.technicians.slice(1,3));
  assert.deepEqual(Array.from(h.api.visibleDateFilterRoster(),row=>row.technicianId),['b','c']);
  assert.equal(h.api.dateMatchesTechnicians(h.day(5)),true);
  h.state.dateFilterSelected.add('b');
  h.update({primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],requirePrimaryTechnician:false},[h.technicians[2]]);
  assert.deepEqual(Array.from(h.api.selectedFilterIds()),[]);
  assert.deepEqual(Array.from(h.api.visibleDateFilterRoster(),row=>row.technicianId),['c']);
});

test('AC505-027: an unavailable or unassigned required designation may not be replaced by a coworker', () => {
  const h=harness();
  h.update({primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],requirePrimaryTechnician:true},[h.technicians[2]]);
  assert.equal(h.state.dateFilterAvailable,false);
  assert.deepEqual(Array.from(h.api.visibleDateFilterRoster()),[]);
  assert.equal(h.api.dateMatchesTechnicians(h.day(1)),false);
});

test('AC505-028: legacy singleton keeps the previous fixed selection and same-day filter', () => {
  const h=harness();
  h.update({primaryTechnicianId:'a',requirePrimaryTechnician:true});
  assert.deepEqual(Array.from(h.api.selectedFilterIds()),['a']);
  assert.equal(h.api.dateMatchesTechnicians(h.day(1)),true);
  assert.equal(h.api.dateMatchesTechnicians(h.day(2)),false);
  assert.deepEqual(Array.from(h.api.visibleDateFilterRoster(),row=>row.technicianId),['a','b','c']);
  h.state.dateFilterSelected.add('c');
  assert.equal(h.api.dateMatchesTechnicians(h.day(1)),true);
  assert.equal(h.api.dateMatchesTechnicians(h.day(6)),false);
});

test('AC505-029: an explicit empty designation array does not resurrect an obsolete scalar',()=>{
  const h=harness();
  h.update({primaryTechnicianId:'a',primaryTechnicianIds:[],requirePrimaryTechnician:true});
  assert.deepEqual(Array.from(h.api.selectedFilterIds()),[]);
  assert.equal(h.state.dateFilterAvailable,true);
  assert.equal(h.api.dateMatchesTechnicians(h.day(5)),true);
});

test('AC505-030: changing the designation set clears stale monthly projections',()=>{
  const h=harness();
  h.update({primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],requirePrimaryTechnician:true});
  h.state.dateFilterSelected.add('b');
  h.api.updateDateFilterRoster({
    settings:{primaryTechnicianId:'a',primaryTechnicianIds:['a'],requirePrimaryTechnician:true,maxPartySize:2},
    technicians:h.technicians.filter(x=>x.technicianId!=='b')
  });
  assert.deepEqual(Array.from(h.api.selectedFilterIds()),['a']);
  assert.equal(h.state.technicianLeaveMonth,'');
  assert.equal(h.state.workingTechnicianIdsByDate,null);
});

const groupSource=fs.readFileSync(path.join(__dirname,'../booking/group-booking.js'),'utf8');

async function groupBootstrap(groupSettings, baseSettings={}) {
  const original=async(_cfg,_type,_id,action)=>action==='user.booking.group.bootstrap'
    ? {settings:groupSettings,technicians:[{technicianId:'a',name:'10號',isActive:true},{technicianId:'b',name:'37號',isActive:true}],bookingGroups:{}}
    : {settings:baseSettings,services:[],bookings:[]};
  const window={BookingSystem:{request:original},addEventListener(){}};
  vm.runInNewContext(groupSource,{window,document:{getElementById:()=>null}});
  return window.BookingSystem.request({},'member','fixture','user.booking.bootstrap', {view:'date-first'});
}
test('AC505-032: only the authoritative group bootstrap supplies the designation array to the calendar',async()=>{
  const result=await groupBootstrap({primaryTechnicianId:'a',primaryTechnicianIds:['a','b','b',null,''],maxPartySize:3,requirePrimaryTechnician:true},{primaryTechnicianIds:['obsolete']});
  assert.deepEqual(Array.from(result.settings.primaryTechnicianIds),['a','b']);
  const legacy=await groupBootstrap({primaryTechnicianId:'a',maxPartySize:3,requirePrimaryTechnician:true},{primaryTechnicianIds:['obsolete']});
  assert.ok(!Object.hasOwn(legacy.settings,'primaryTechnicianIds'));
  assert.equal(legacy.settings.primaryTechnicianId,'a');
  const empty=await groupBootstrap({primaryTechnicianId:'a',primaryTechnicianIds:[],maxPartySize:3,requirePrimaryTechnician:true});
  assert.deepEqual(Array.from(empty.settings.primaryTechnicianIds),[]);
});

test('AC505-033: activity and other technician names are rendered in separate labelled sections, leaving all alternatives unchecked',()=>{
  const h=harness();
  h.update({primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],requirePrimaryTechnician:true});
  h.api.renderDateFilter();
  const groups=h.els.bookingDateTechnicianChoices.children;
  assert.deepEqual(Array.from(groups,x=>x.dataset.dateStaffGroup),['activity','other']);
  assert.equal(groups[0].children[0].textContent,'活動專屬技師');
  assert.equal(groups[1].children[0].textContent,'其他可預約技師');
  assert.deepEqual(Array.from(groups[0].querySelectorAll('input'),x=>[x.value,x.checked,x.disabled]),[['a',false,false],['b',false,false]]);
  assert.deepEqual(Array.from(groups[1].querySelectorAll('input'),x=>[x.value,x.checked,x.disabled]),[['c',false,false]]);
});
