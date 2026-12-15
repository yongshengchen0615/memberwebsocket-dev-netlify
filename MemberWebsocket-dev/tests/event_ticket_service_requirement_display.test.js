const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const {completeBookingServiceTypes,compactBookingConditionNames}=require('../supabase/functions/_shared/booking-condition-category-labels.mjs');

function serviceLabel(row, entries, completeTypes = new Map()) {
  const api = read('supabase/functions/api/index.ts');
  const start = api.indexOf('function ticketRequiredServiceLabel(');
  assert.ok(start !== -1, 'event bootstrap must have a reusable requirement formatter');
  const end = api.indexOf('\n}\n', start);
  assert.ok(end !== -1, 'formatter function must have a closing brace');
  const source = stripTypeScriptTypes(api.slice(start, end + 2));
  const format = vm.runInNewContext(source + '\nticketRequiredServiceLabel', { Map, Set, compactBookingConditionNames });
  return format(row, new Map(entries), completeTypes);
}

function ticketCard(ticket, options = {}) {
  const window = {};
  const document = {
    createElement(tag) {
      return {
        tag, children: [], textContent: '', className: '',
        classList: { add() {} },
        style: { setProperty() {} },
        append(...children) { this.children.push(...children); },
      };
    },
    createTextNode(value) { return { textContent: value }; },
  };
  vm.runInNewContext(read('event-ticket-ui.js'), { window, document });
  const card = window.EventTicketUI.create(ticket, options);
  const plain = (node) => String(node.textContent || '') + (node.children || []).map(plain).join('');
  return plain(card);
}

test('AC-001: event ticket shows the exact required booking item but unrestricted tickets do not', () => {
  const titles = [['service-a', '身體 60 分鐘']];
  assert.equal(serviceLabel({ required_service_ids: [] }, titles), '');
  const requirement = serviceLabel({ required_service_ids: ['service-a'], required_service_match_mode: 'any' }, titles);
  assert.equal(requirement, '需預約「身體 60 分鐘」項目');
  assert.match(ticketCard({ title: '優惠活動', requiredServiceRequirementLabel: requirement }, { showServiceRequirement: true }), /預約項目條件.*需預約「身體 60 分鐘」項目/);
  assert.doesNotMatch(ticketCard({ title: '優惠活動' }, { showServiceRequirement: true }), /預約項目條件/);
  assert.doesNotMatch(ticketCard({ title: '優惠活動', requiredServiceRequirementLabel: requirement }), /預約項目條件/, 'booking page already has a condition row');
});

test('AC-002: all/any/alternative groups describe their real logical conditions', () => {
  const titles = [['s1', '按摩 60'], ['s2', '足浴 30'], ['s3', '臉部保養']];
  assert.equal(serviceLabel({ required_service_ids: ['s1', 's2'], required_service_match_mode: 'any' }, titles), '需預約「按摩 60、足浴 30」其中一個項目');
  assert.equal(serviceLabel({ required_service_ids: ['s1', 's2'], required_service_match_mode: 'all' }, titles), '需預約所有指定項目：「按摩 60、足浴 30」');
  assert.equal(serviceLabel({ required_service_groups: [['s1', 's2'], ['s3']] }, titles), '需預約「按摩 60＋足浴 30」或「臉部保養」其中一組的所有項目');
});

test('AC-003: missing service catalog entries never leak raw database IDs or conceal a restriction', () => {
  const label = serviceLabel({ required_service_ids: ['unknown-uuid'], required_service_match_mode: 'any' }, []);
  assert.match(label, /已停用項目/);
  assert.doesNotMatch(label, /unknown-uuid/);
});

test('AC-004: bootstrap supplies resolved conditions to event cards and the detail dialog', () => {
  const api = read('supabase/functions/api/index.ts');
  const app = read('event/app.js');
  const html = read('event/index.html');
  assert.match(api, /requiredServiceRequirementLabel: ticketRequiredServiceLabel\(/);
  assert.match(api, /from\("booking_services"\)/);
  assert.match(app, /showServiceRequirement: true/);
  assert.match(app, /ticketModalServiceRequirement/);
  assert.match(html, /id="ticketModalServiceRequirement"/);
});


test('full booking categories replace titles; partial categories and original conditions remain distinct', () => {
  const titles = [['s1','指壓 60 分鐘'],['s2','指壓 90 分鐘'],['f1','腳底 40 分鐘'],['f2','腳底 60 分鐘']];
  const types = new Map([['身體指壓',['s1','s2']],['腳底按摩',['f1','f2']]]);
  const ids = ['s1','s2','f1'];
  const rule = serviceLabel({required_service_ids:ids,required_service_match_mode:'any'},titles,types);
  assert.match(rule,/身體指壓/);
  assert.match(rule,/腳底 40 分鐘/);
  assert.doesNotMatch(rule,/指壓 [69]0 分鐘|腳底按摩/);
  assert.match(rule,/其中一個/);
  assert.deepEqual(ids,['s1','s2','f1'],'presentation must not change stored conditions');
  const all = serviceLabel({required_service_ids:['s1','s2'],required_service_match_mode:'all'},titles,types);
  assert.match(all,/身體指壓/);
  assert.match(all,/所有/);
  const groups = serviceLabel({required_service_groups:[['s1','s2'],['f1']]},titles,types);
  assert.match(groups,/身體指壓.*或.*腳底 40 分鐘.*其中一組/);
  assert.doesNotMatch(groups,/指壓 [69]0 分鐘/);
  const separate = serviceLabel({required_service_groups:[['s1'],['s2']]},titles,types);
  assert.match(separate,/指壓 60 分鐘.*或.*指壓 90 分鐘/);
  assert.doesNotMatch(separate,/身體指壓/);
});

test('member calendar follows the exact same compaction without shortening the amount or party rule', () => {
  const api=read('supabase/functions/member-calendar-api/index.ts');
  const start=api.indexOf('function activityUsageLabels('), end=api.indexOf('\n}\n',start);
  assert.ok(start!==-1&&end>start);
  const format=vm.runInNewContext(stripTypeScriptTypes(api.slice(start,end+2))+'\nactivityUsageLabels',{Map,Set,compactBookingConditionNames});
  const titles=new Map([['s1','指壓 60 分鐘'],['s2','指壓 90 分鐘'],['f1','腳底 40 分鐘']]);
  const types=new Map([['身體指壓',['s1','s2']]]);
  const result=format({requiredServiceGroups:[['s1','s2','f1']],minBookingAmountMode:'selected_services',
    minBookingAmount:1000,minBookingServiceIds:['s1','s2'],minBookingPartySize:2,maxBookingPartySize:2},titles,types);
  assert.match(result[0], /身體指壓.*腳底 40 分鐘/);
  assert.doesNotMatch(result[0], /指壓 [69]0 分鐘/);
  assert.match(result[1],/指壓 60 分鐘.*指壓 90 分鐘.*1,000/);
  assert.equal(result[2],'每筆預約須剛好 2 位');
});


test('partial or truncated catalogues never declare a full type', () => {
  const rows=[
    {id:'s1',service_type:'身體指壓'},
    {id:'s2',service_type:'身體指壓',is_active:false},
    {id:'s3',service_type:'身體指壓',deleted_at:'2026-01-01'},
    {id:'00000000-0000-4000-8000-000000000010',service_type:'身體指壓'},
  ];
  assert.equal(completeBookingServiceTypes(rows,5).size,0);
  assert.equal(completeBookingServiceTypes(rows,null).size,0);
  const types=completeBookingServiceTypes(rows,4);
  assert.deepEqual(types.get('身體指壓'),['s1','s2']);
  assert.deepEqual(compactBookingConditionNames(['s1'],new Map([['s1','指壓 60 分鐘']]),types,'any'),
    {labels:['指壓 60 分鐘'],fullType:undefined});
  assert.equal(compactBookingConditionNames(['s1','s2'],new Map(),types,'any').fullType,'身體指壓');
});
