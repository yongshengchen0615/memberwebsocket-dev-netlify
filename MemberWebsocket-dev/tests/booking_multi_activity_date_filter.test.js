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
    append(...nodes){nodes.forEach(node=>{node.parent=this;this.children.push(node);});}
    replaceChildren(...nodes){this.children=[];this.append(...nodes);}
    insertBefore(node,before){node.parent=this;const index=this.children.indexOf(before);this.children.splice(index<0?this.children.length:index,0,node);}
    remove(){this.parent.children.splice(this.parent.children.indexOf(this),1);}
    querySelectorAll(selector){
      const found=[];
      const match=node=>selector.startsWith('.')?node.className===selector.slice(1)
        :selector==='[data-date-staff-group="activity"]'?node.dataset.dateStaffGroup==='activity':node.tagName===selector;
      const add=node=>{if(match(node))found.push(node);node.children.forEach(add);};
      this.children.forEach(add);return found;
    }
    querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
    addEventListener(){}
    setAttribute(name,value){this[name]=value;}
  }
  const els={bookingDateTechnicianFilter:new Element('fieldset'),
    bookingDateTechnicianChoices:new Element('div'),bookingDateLegacyBenefitNote:new Element('p'),bookingDateTechnicianLimit:new Element('p'),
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
  const window = {};
  const api = vm.runInNewContext(source.slice(first,last) +
    '\n({updateDateFilterRoster,selectedFilterIds,namedFilterIds,visibleDateFilterRoster,dateMatchesTechnicians,renderDateFilter})',
    {state,els,window,document:{createElement:tag=>new Element(tag)},bookingBlockReason: () => '', isRosterOnlyDate: () => false});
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
  return {state,api,els,technicians,day,update,window};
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

test('AC505-HINT: grant state controls benefit note without replacing technician checkboxes',()=>{
  const h=harness();
  h.update({primaryTechnicianIds:['a','b'],requirePrimaryTechnician:false});
  const choices=h.els.bookingDateTechnicianChoices;
  const note=()=>choices.querySelector('.booking-date-technician-benefit-note');
  h.api.renderDateFilter();
  assert.equal(note(),null,'missing merchant context must not imply grants');
  const original=choices.querySelector('input');
  h.window.BusinessContext={allows:()=>undefined};
  h.api.renderDateFilter();
  assert.equal(note(),null,'unknown grants are not enabled');
  h.window.BusinessContext={allows:()=>true};
  h.api.renderDateFilter();
  assert.equal(note().textContent,'須預約活動專屬技師，才可使用活動優惠、票券及集點權益。');
  h.state.dateFilterSelected.add('c');
  h.window.BusinessContext={allows:feature=>feature==='points'};
  h.api.renderDateFilter();
  assert.equal(note().textContent,'須預約活動專屬技師，才可使用集點權益。');
  assert.equal(choices.querySelector('input'),original);
  assert.equal(choices.querySelectorAll('input').find(input=>input.value==='c').checked,true);
  h.window.BusinessContext={allows:()=>false};
  h.api.renderDateFilter();
  assert.equal(note(),null);
  h.window.BusinessContext={allows:()=>true};
  h.update({primaryTechnicianIds:[],requirePrimaryTechnician:false});
  h.api.renderDateFilter();
  assert.equal(note(),null,'no configured technician must not show benefit note');
});

test('AC505-HINT legacy scalar applies the note without restructuring the checkbox track',()=>{
  const h=harness();
  const choices=h.els.bookingDateTechnicianChoices;
  const note=h.els.bookingDateLegacyBenefitNote;
  h.update({primaryTechnicianId:'a',requirePrimaryTechnician:true});
  h.window.BusinessContext={allows:()=>true};
  h.api.renderDateFilter();
  const original=choices.querySelector('input');
  assert.equal(original.checked,true);
  assert.equal(original.disabled,true);
  assert.equal(note.hidden,false);
  assert.equal(note.textContent,'須預約活動專屬技師，才可使用活動優惠、票券及集點權益。');
  assert.equal(choices.children[0].tagName,'label');
  h.update({primaryTechnicianId:'a',requirePrimaryTechnician:false});
  h.api.renderDateFilter();
  assert.equal(choices.querySelector('input'),original);
  assert.equal(original.checked,false);
  assert.equal(original.disabled,false);
  h.state.dateFilterSelected.add('c');
  h.window.BusinessContext={allows:()=>undefined};
  h.api.renderDateFilter();
  assert.equal(note.hidden,true);
  assert.equal(note.textContent,'');
  assert.equal(choices.querySelectorAll('input').find(x=>x.value==='c').checked,true);
  h.window.BusinessContext={allows:()=>false};
  h.api.renderDateFilter();
  assert.equal(note.hidden,true);
  h.window.BusinessContext={allows:()=>true};
  h.update({primaryTechnicianId:'',requirePrimaryTechnician:false});
  h.api.renderDateFilter();
  assert.equal(note.hidden,true);
  h.update({primaryTechnicianId:'a',requirePrimaryTechnician:true},[h.technicians[2]]);
  h.api.renderDateFilter();
  assert.equal(note.hidden,true);
});

const normalService='20000000-0000-4000-8000-000000000011';
const femaleService='20000000-0000-4000-8000-000000000012';
async function groupChoiceHarness({required=true,ids=['a','b'],roster=['a','b','c'],checked=[],dated=['a','b','c']}={}) {
  const techs=[{technicianId:'a',name:'10號',gender:'male',isActive:true,allowedServiceIds:null},
    {technicianId:'b',name:'37號',gender:'female',isActive:true,allowedServiceIds:null},
    {technicianId:'c',name:'50號',gender:'female',isActive:true,allowedServiceIds:null}].filter(t=>roster.includes(t.technicianId));
  const services=[{serviceId:normalService,title:'一般服務',isActive:true,durationMinutes:40,priceAmount:100},
    {serviceId:femaleService,title:'限定女技師',isActive:true,durationMinutes:30,priceAmount:100,femaleRequiresFemaleTechnician:true}];
  const date='2099-12-10',listeners=new Map(),notices=[];
  const orig=async(_cfg,_type,_id,action)=>action==='user.booking.group.bootstrap'
    ? {settings:{maxPartySize:3,primaryTechnicianId:'a',...(ids===null?{}:{primaryTechnicianIds:ids}),
        requirePrimaryTechnician:required,memberPrimaryOptional:!required,memberTechnicianRestricted:true,
        allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:true},technicians:techs,bookingGroups:{}}
    : {settings:{},services,bookings:[]};
  const window={BookingSystem:{request:orig,showNotice:msg=>notices.push(msg)},
    addEventListener:(type,fn)=>listeners.set(type,fn),dispatchEvent(){}};
  const document={getElementById:id=>id==='bookingDate'?{value:date,dispatchEvent(){}}:null,querySelectorAll:()=>[]};
  const instrumented=groupSource.replace(/\}\)\(\);\s*$/,()=>`window.__choice={state,technicianEligibleForParticipant,hasChosenPrimary,primaryTechnicianOffers,renderParticipantCards,buildParticipants,onsiteOptionAllowed,ensureParticipantCount,reconcileParticipantTechnicians,initialTechnicianId};\n})();`);
  assert.notEqual(instrumented,groupSource);
  class FixtureEvent{constructor(type,options={}){this.type=type;this.detail=options.detail;}}
  vm.runInNewContext(instrumented,{window,document,Event:FixtureEvent,CustomEvent:FixtureEvent});
  await window.BookingSystem.request({},'member','fixture','user.booking.bootstrap',{view:'date-first'});
  const api=window.__choice;
  api.state.partySize=2;
  api.ensureParticipantCount(false);
  api.state.participantGenders=['female','female'];
  api.state.participantTechnicians=['',''];
  api.state.participantOnsite=[false,false];
  api.state.primaryItems=[{serviceId:normalService,quantity:1}];
  api.state.extras=[[{serviceId:normalService,selectionId:'guest'}]];
  listeners.get('booking:date-technicians-updated')({detail:{date,technicianIds:dated,selectedTechnicianIds:checked,
    primaryOnlyDefault:ids===null&&checked.length===1&&checked[0]==='a'}});
  const allowed=index=>techs.filter(t=>api.technicianEligibleForParticipant(index,t)).map(t=>t.technicianId);
  return {api,allowed,notices,window,listeners};
}

test('AC505-034: a required multi-designation never silently locks the legacy first ID, and the only implicit named choice is for self',async()=>{
  const h=await groupChoiceHarness({dated:['b','c']});
  assert.equal(h.api.state.participantTechnicians[0],'');
  assert.deepEqual(h.allowed(0),['b']);
  assert.deepEqual(h.allowed(1),[],'implicit alternatives do not expose unchecked named staff for guests');
  h.api.state.participantTechnicians[0]='b';
  h.api.renderParticipantCards();
  assert.equal(h.api.state.participantTechnicians[0],'b');
  assert.equal(h.api.hasChosenPrimary(),true);
  assert.equal(h.api.onsiteOptionAllowed(1),true);
});

test('AC505-035: explicitly checked coworker keeps implicit activity choice for self, and actual booking payload keeps the selected second designation',async()=>{
  const h=await groupChoiceHarness({checked:['c'],dated:['a','b','c']});
  assert.deepEqual(h.allowed(0),['a','b']);
  h.api.state.primaryItems=[{serviceId:femaleService,quantity:1}];
  assert.deepEqual(h.allowed(0),['b'],'female-only service filters out the male activity technician');
  h.api.state.participantTechnicians=['b','c'];
  h.api.renderParticipantCards();
  assert.deepEqual(h.allowed(1),['c']);
  const participants=h.api.buildParticipants([{serviceId:femaleService,quantity:1}],true);
  assert.deepEqual(Array.from(participants,row=>row.technicianId),['b','c']);
});

test('AC505-036: explicit checked activity choices constrain self, and a wrong self or duplicate assignment is blocked',async()=>{
  const h=await groupChoiceHarness({checked:['a','c'],dated:['a','b','c']});
  assert.deepEqual(h.allowed(0),['a']);
  h.api.state.participantTechnicians=['b','c'];
  assert.throws(()=>h.api.buildParticipants([{serviceId:normalService,quantity:1}],true),{code:'BOOKING_PRIMARY_TECHNICIAN_REQUIRED'});
  h.api.state.participantTechnicians=['a','c'];
  assert.throws(()=>h.api.buildParticipants([{serviceId:femaleService,quantity:1}],true));
  h.api.state.participantTechnicians=['a','a'];
  assert.throws(()=>h.api.buildParticipants([{serviceId:normalService,quantity:1}],true),{code:'DUPLICATE_PARTICIPANT_TECHNICIAN'});
});

test('AC505-037: individual exception still allows ordinary technician; explicit empty designation does not force stale legacy ID',async()=>{
  const h=await groupChoiceHarness({required:false,checked:['c'],dated:['a','b','c']});
  assert.deepEqual(h.allowed(0),['c']);
  const empty=await groupChoiceHarness({required:true,ids:[],checked:['c'],dated:['c']});
  assert.deepEqual(empty.allowed(0),['c']);
  assert.equal(empty.api.state.requirePrimaryTechnician,false);
});

test('AC505-038: legacy singleton remains fixed and female-only choices are hidden for fixed male technician',async()=>{
  const h=await groupChoiceHarness({ids:null,checked:['a'],dated:['a','b','c']});
  assert.equal(h.api.state.participantTechnicians[0],'a');
  assert.equal(h.api.primaryTechnicianOffers(femaleService),false);
  assert.deepEqual(h.allowed(0),['a']);
});

test('AC505-039: unselected companion and revoked designation cannot be submitted even if stale draft state retained the IDs',async()=>{
  const h=await groupChoiceHarness({dated:['b','c']});
  h.api.state.participantTechnicians=['b','c'];
  assert.throws(()=>h.api.buildParticipants([{serviceId:normalService,quantity:1}],true),{code:'BOOKING_TECHNICIAN_UNAVAILABLE'});
  h.api.state.participantTechnicians=['b',''];
  h.api.state.participantOnsite[1]='general';
  assert.deepEqual(Array.from(h.api.buildParticipants([{serviceId:normalService,quantity:1}],true),p=>p.technicianId),['b',null]);
  const revoked=await groupChoiceHarness({roster:['a','c'],dated:['a','b','c'],checked:['c']});
  revoked.api.state.participantTechnicians=['b','c'];
  assert.throws(()=>revoked.api.buildParticipants([{serviceId:normalService,quantity:1}],true),{code:'BOOKING_PRIMARY_TECHNICIAN_REQUIRED'});
  revoked.api.reconcileParticipantTechnicians();
  assert.equal(revoked.api.state.participantTechnicians[0],'');
});

test('AC505-042: ending access clears explicitly selected multi-activity and guest roster assignments',async()=>{
  const h=await groupChoiceHarness({checked:['c'],dated:['b','c']});
  h.api.state.participantTechnicians=['b','c'];
  h.listeners.get('member:access-ended')();
  assert.deepEqual(Array.from(h.api.state.participantTechnicians),['','']);
  assert.equal(h.api.hasChosenPrimary(),false);
  assert.deepEqual(h.allowed(0),[]);
  assert.deepEqual(h.allowed(1),[]);
});

test('AC518: date badges show only preferred available IDs by default, explicit filters and fallback retain control',()=>{
 const h=harness();
 const rows=h.technicians.map(t=>({...t,preferred:['a','b'].includes(t.technicianId)}));
 h.update({primaryTechnicianIds:[],requirePrimaryTechnician:false},rows);
 h.api.renderDateFilter();
 assert.deepEqual(Array.from(h.api.selectedFilterIds()),[]);
 const start=source.indexOf('  function updateTechnicianBadges(');
 const end=source.indexOf('  function renderTechnicianLeaveStatus()',start);
 const update=vm.runInNewContext(source.slice(start,end)+'\nupdateTechnicianBadges',{
   state:h.state,reservationRestricted:()=>false,dateFilterWorkingIdMap:()=>h.state.workingTechnicianIdsByDate,
   namedFilterIds:h.api.namedFilterIds,isRosterOnlyDate:()=>false,document:{createElement:()=>({setAttribute(){}})}
 });
 const badge=n=>{
   let shown;
   const button={dataset:{date:h.day(n)},querySelector(){return null;},appendChild(el){shown=el;},setAttribute(){}};
   update(button);
   return shown?.textContent;
 };
 h.state.workingTechniciansByDate=new Map(Object.entries(h.state.workingTechnicianIdsByDate).map(([date,ids])=>[date,ids.map(id=>rows.find(t=>t.technicianId===id).name)]));
 h.state.selectableTechniciansByDate={...h.state.workingTechnicianIdsByDate,[h.day(4)]:['a','c']};
 assert.equal(badge(1),'常約 10號');
 assert.equal(badge(2),'常約 37號');
 assert.equal(badge(4),'常約 10號','working but unavailable 37 is not promoted');
 assert.equal(badge(5),'50號');
 h.state.dateFilterSelected.add('c');
 assert.equal(badge(1),'50號');
});
