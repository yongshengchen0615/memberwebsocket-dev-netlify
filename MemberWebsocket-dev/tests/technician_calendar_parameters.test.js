const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const file=relative=>fs.readFileSync(path.join(__dirname,'..',relative),'utf8');

test('AC452-01: a single calendar hosts appointment viewing and explicit multi-day editing',()=>{
  const html=file('technician/index.html');
  assert.equal((html.match(/class="vacation-calendar"/g)||[]).length,1);
  assert.match(html,/id="bookingCalendarDates"/);
  assert.match(html,/id="vacationEdit"/);
  assert.match(html,/id="vacationView"/);
  const app=file('technician/app.js');
  assert.match(app,/blockedDates/);
  assert.match(app,/fullDates/);
  assert.match(app,/temporaryEditVersion/);
  assert.match(app,/expectedVersion: state.version/);
});
test('AC452-06: both merchant editors preserve old limits and use actual shifts for new quotas',()=>{
  for(const [source,markup] of [['admin/booking-resources.js','admin/booking-resources.js'],['platform/app.js','platform/index.html']]){
    const text=file(source);
    assert.match(file(markup),/各上班時段最多幾位休假/);
    assert.doesNotMatch(text,/日期（留空為每日）/);
    assert.match(text,/shiftQuotas/);
    assert.match(text,/\.shifts/);
  }
});
test('AC452-08: new operation detail is explicit and independent of roster permission',()=>{
  const acl=file('admin/business-workspace.js');
  const platform=file('platform/app.js');
  assert.match(acl,/technicianParameters/);
  assert.match(platform,/'booking\.technician-parameters':'編輯技師預約參數'/);
  for(const source of [file('admin/booking-resources.js'),platform]){
    assert.match(source,/parameters\.save/);
    assert.match(source,/vacation\.grant/);
    for (const field of ['bookingBufferMinutes','maxEndOverrunMinutes','earlyBookingMinutes','temporaryEditVersion'])
      assert.ok(source.includes(field),field);
  }
});

test('AC452-02: month 24 reaches its actual last day while a shortened horizon allows removal only',()=>{
  const source=file('technician/app.js');
  const part=(start,stop)=>{
    const first=source.indexOf(start),last=source.indexOf(stop,first+1);
    assert.ok(first>=0 && last>first,start);
    return source.slice(first,last);
  };
  const state={leavePolicy:{enabled:true,editingOpen:true,latestDate:'2029-01-31'},vacations:[]};
  const api=require('node:vm').runInNewContext([
    part('  const isoDay =','  function shiftLabel('),
    part('  function temporaryEdit(','  function renderLeavePolicy('),
    part('  const vacationAt =','  function canDraftLeave('),
    part('  function setBookingDateMarker(','  function updateMonthMarkers('),
    '({technicalLeaveLimit,setBookingDateMarker})',
  ].join('\n'),{state,selectedDates:new Map(),bookedDates:new Set(),blockedDates:new Set(),fullDates:new Set(),editingLeave:true});
  const today='2027-01-01';
  function date(value){
    const button={dataset:{bookingDate:value},toggleAttribute(){},setAttribute(){}};
    api.setBookingDateMarker(button,today,api.technicalLeaveLimit(today));
    return button.dataset.unavailable;
  }
  assert.equal(date('2029-01-31'),'false');
  assert.equal(date('2029-02-01'),'true');
  state.leavePolicy.latestDate='2027-02-28';
  assert.equal(date('2027-02-28'),'false');
  assert.equal(date('2027-03-01'),'true');
  state.vacations=[{startDate:'2027-03-01',endDate:'2027-03-01',source:'technician'}];
  assert.equal(date('2027-03-01'),'false');
  state.vacations.push({startDate:'2029-01-31',endDate:'2029-01-31',source:'technician'});
  assert.equal(date('2029-01-30'),'true');
  assert.equal(date('2029-01-31'),'false');
  state.leavePolicy={enabled:false,editingOpen:true};
  assert.equal(date('2029-01-31'),'false');
  state.vacations[1].source='admin';
  assert.equal(date('2029-01-31'),'true');
  assert.equal(date('2028-12-31'),'false');
  assert.equal(date('2029-01-01'),'true');
});
