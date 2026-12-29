const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

const root = path.resolve(__dirname, '..');
const moduleUrl = pathToFileURL(path.join(root,
  'supabase/functions/booking-line-notifications/participant-display.mjs')).href;
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const participant = (position, gender, technician_id, female_technician_required = false) =>
  ({id: 'p' + position, position, gender, technician_id, female_technician_required});

function mockDb(rows, failure = '') {
  const reads = [];
  const db = {
    from(table) {
      const trace = {table};
      reads.push(trace);
      const result = () => ({
        data: (rows[table] || []).filter(row => Object.entries(trace).every(([field,value]) => {
          if (field === 'table' || field === 'fields' || !(field in row)) return true;
          return Array.isArray(value) ? value.includes(row[field]) : row[field] === value;
        })),
        error: table === failure ? new Error('offline') : null,
      });
      const chain = {
        select(fields) {trace.fields=fields;return this;},
        eq(column,value) {trace[column]=value;return this;},
        in(column,value) {trace[column]=value;return this;},
        order() {return Promise.resolve(result());},
        then(resolve,reject) {return Promise.resolve(result()).then(resolve,reject);},
      };
      return chain;
    },
  };
  return {db,reads};
}

test('AC-LINE-GENDER-001: two people retain independent persisted genders and specified technician', async () => {
  const {renderBookingLineParticipantDisplay: render} = await import(moduleUrl);
  const raw = ['【預約確認】','日期：2026/12/02','時段：10:00–12:00','第一位預約',
    '預約項目：肩頸','預約技師：10技師','','第二位預約',
    '預約項目：身體60','預約技師：現場安排'].join('\n');
  const people = [participant(1,'male','t10'),participant(2,'female',null,true)];
  const gendered = render(raw, people);
  assert.match(gendered,/第一位預約\n性別：男性\n預約項目：肩頸\n預約技師：10技師/);
  assert.match(gendered,/第二位預約\n性別：女性\n預約項目：身體60\n預約技師：現場安排女技師/);
  assert.equal((gendered.match(/性別：/g) || []).length,2);
  assert.equal((gendered.match(/現場安排女技師/g) || []).length,1);
  assert.equal(render(gendered,people),gendered,'delivery retries must not duplicate');
});

test('AC-LINE-GENDER-002: unrestricted female and unknown genders are never guessed', async () => {
  const {renderBookingLineParticipantDisplay: render} = await import(moduleUrl);
  const initial='【預約】\n第一位預約\n預約技師：現場安排';
  const result = render(initial,[participant(1,'female',null,false)]);
  assert.match(result,/性別：女性/);
  assert.match(result,/預約技師：現場安排$/);
  assert.doesNotMatch(result,/現場安排女技師/);
  assert.equal(render(initial,[participant(1,'unknown',null,true)]),initial);
});

test('AC-LINE-GENDER-003: INSERT notice queued without participant blocks gains post-commit data', async () => {
  const {renderBookingLineParticipantDisplay: render} = await import(moduleUrl);
  const original='【預約】\n預約人：王小姐\n日期：2026/12/02\n預約人數：2 位';
  const people=[participant(1,'female',null,true),participant(2,'male','t9')];
  const result=render(original,people);
  assert.match(result,/第一位預約\n性別：女性\n預約技師：現場安排女技師/);
  assert.match(result,/第二位預約\n性別：男性/);
  assert.equal(render(result,people),result);
  assert.ok(result.includes(original));
});

test('AC-LINE-GENDER-004: rejection details stay before reason and preserve prose', async () => {
  const {renderBookingLineParticipantDisplay: render} = await import(moduleUrl);
  const output=render('【預約未通過】\n預約人：王小姐\n拒絕原因：沒有空檔\n請改日預約',
    [participant(1,'female',null,true)]);
  assert.ok(output.indexOf('性別：女性')<output.indexOf('拒絕原因：'));
  assert.match(output,/拒絕原因：沒有空檔\n請改日預約/);
});

test('AC-LINE-GENDER-005: original frontdesk booking gender is not copied into replacement', async () => {
  const {renderBookingLineParticipantDisplay: render} = await import(moduleUrl);
  const input=['【櫃檯拒絕預約】','【原預約資料】','第1位預約',
    '預約項目：身體60','預約技師：現場安排','【櫃檯新增的預約資料】','第1位預約',
    '預約項目：修腳','預約技師：其他技師'].join('\n');
  const notice=render(input,[participant(1,'female',null,true)]);
  assert.match(notice,/【原預約資料】\n第1位預約\n性別：女性/);
  const replacement=notice.slice(notice.indexOf('【櫃檯新增的預約資料】'));
  assert.doesNotMatch(replacement,/性別：女性|現場安排女技師/);
  assert.match(replacement,/預約技師：其他技師/);
});

test('AC-LINE-GENDER-006: item policy rather than category, drives the onsite qualifier', async () => {
  const {loadBookingLineParticipantDisplay: load,renderBookingLineParticipantDisplay: render} = await import(moduleUrl);
  const fixture=mockDb({
    booking_participants:[participant(1,'female',null),participant(2,'male',null),
      participant(3,'female','female-tech'),participant(4,'female',null)],
    booking_participant_items:[
      {participant_id:'p1',service_id:'s1'},
      {participant_id:'p2',service_id:'s1'},
      {participant_id:'p3',service_id:'s1'},{participant_id:'p4',service_id:'s2'}],
    booking_services:[{id:'s1',service_type:'舒壓服務',female_requires_female_technician:true},
      {id:'s2',service_type:'舒壓服務',female_requires_female_technician:false}],
  });
  const people=await load(fixture.db,'booking-a');
  assert.equal(people[0].female_technician_required,true);
  assert.equal(people[1].female_technician_required,false);
  assert.equal(people[2].female_technician_required,false);
  assert.equal(people[3].female_technician_required,false);
  assert.match(render('【預約】\n第一位預約\n預約技師：現場安排',people),/現場安排女技師/);
  assert.deepEqual(fixture.reads.map(x=>x.table),['booking_participants','booking_participant_items',
    'booking_services']);
  assert.deepEqual(fixture.reads[1].participant_id,['p1','p4']);
  assert.deepEqual(fixture.reads[2].id,['s1','s2']);
});

test('AC-LINE-GENDER-007: assigned technicians need only one tenant read', async () => {
  const {loadBookingLineParticipantDisplay: load} = await import(moduleUrl);
  const fixture=mockDb({booking_participants:[participant(1,'female','tech-a'),participant(2,'male','tech-b')]});
  const people=await load(fixture.db,'booking-id');
  assert.deepEqual(people.map(x=>x.gender),['female','male']);
  assert.deepEqual(fixture.reads.map(x=>x.table),['booking_participants']);
});

test('AC-LINE-GENDER-008: failed tenant reads do not silently send incomplete booking LINE', async () => {
  const {loadBookingLineParticipantDisplay: load} = await import(moduleUrl);
  const fixture={booking_participants:[participant(1,'female',null)],
    booking_participant_items:[{participant_id:'p1',service_id:'s1'}]};
  for(const failed of ['booking_participants','booking_participant_items','booking_services']){
    await assert.rejects(load(mockDb(fixture,failed).db,'booking-id'),/LINE_.*UNAVAILABLE/);
  }
  await assert.rejects(load(mockDb(fixture,'booking_services').db,'booking-id'),/LINE_FEMALE_TECHNICIAN_POLICY_UNAVAILABLE/);
});

test('AC-LINE-GENDER-009: worker enriches after recipient authorization and before push', () => {
  const worker=read('supabase/functions/booking-line-notifications/index.ts');
  const presentation=read('supabase/functions/booking-line-notifications/delivery.ts');
  const member=read('supabase/functions/booking-line-notifications/member-pending-cards.mjs');
  assert.match(worker,/loadBookingLineParticipantDisplay\(db, bookingId\)/);
  assert.match(worker,/renderBookingLineParticipantDisplay\(deliveryJob.message_text, people\)/);
  const renderCall = worker.lastIndexOf('renderBookingLineParticipantDisplay(deliveryJob.message_text, people)');
  assert.ok(worker.indexOf('platform_frontdesk_delivery')<renderCall);
  assert.ok(worker.indexOf('loadBookingReminderMessage(db, job.booking_id)')<
    renderCall);
  assert.ok(worker.indexOf('redactFriendPhone')<renderCall);
  assert.ok(renderCall<worker.indexOf('const result = await deliver'));
  assert.match(presentation,/currentParticipant.gender = value/);
  assert.match(presentation,/fieldRow\('性別', participant.gender\)/);
  assert.match(presentation,/frontdeskLine\(.*person.gender/);
  assert.match(presentation,/includes\(label\)/);
  assert.match(member,/if \(person.gender\) contents.push\(line\('性別', person.gender\)\)/);
  assert.match(worker,/participantDisplayCache/);
});

test('legacy single-person LINE notice uses the same permitted female onsite assignment as copy and relay', async () => {
  const {loadBookingLineParticipantDisplay: load,renderBookingLineParticipantDisplay: render}=await import(moduleUrl);
  const fixture=mockDb({booking_participants:[],bookings:[{id:'booking-a',party_size:1,
    contact_source:'member',contact_salutation:'ms',technician_id:null,members:{salutation:'mr'}}],
    booking_items:[{booking_id:'booking-a',service_id:'restricted'}],
    booking_services:[{id:'restricted',female_requires_female_technician:true}]});
  const people=await load(fixture.db,'booking-a');
  const original='【預約提醒】\n第一位預約\n預約項目：身體60\n預約技師：現場安排';
  assert.match(render(original,people),/預約技師：現場安排女技師$/);
  const legacy='【預約】\n預約項目：身體60\n預約技師：現場安排';
  assert.equal(render(legacy,people),'【預約】\n預約項目：身體60\n預約技師：現場安排女技師');
  assert.equal(render(render(legacy,people),people),render(legacy,people));
  const replacement=['【櫃檯拒絕預約】','【原預約資料】','預約技師：現場安排',
    '【櫃檯新增的預約資料】','預約技師：現場安排'].join('\n');
  assert.equal(render(replacement,people),replacement.replace('預約技師：現場安排','預約技師：現場安排女技師'));
  const named=legacy.replace('現場安排','技師10');
  assert.equal(render(named,people),named,'keep a historical named assignment unchanged');
  for(const failed of ['bookings','booking_items','booking_services'])
    await assert.rejects(load(mockDb({booking_participants:[],bookings:[{id:'booking-a',party_size:1,
      contact_source:'member',contact_salutation:'ms',technician_id:null}],booking_items:[{booking_id:'booking-a',service_id:'restricted'}]},failed).db,'booking-a'),/LINE_.*UNAVAILABLE/);
});

test('legacy LINE fallback never infers a friend or multi-person assignment from the booker',async()=>{
  const {loadBookingLineParticipantDisplay: load,renderBookingLineParticipantDisplay: render}=await import(moduleUrl);
  const original='【預約提醒】\n第一位預約\n預約技師：現場安排';
  const base={id:'booking-a',party_size:1,contact_source:'member',contact_salutation:'ms',technician_id:null};
  for(const booking of [{...base,party_size:2},{...base,contact_source:'phone'},
    {...base,technician_id:'assigned'},{...base,service_recipient_member_id:'friend',recipient:{salutation:'mr'}},
    {...base,contact_salutation:'mr'}]){
    const fixture=mockDb({booking_participants:[],bookings:[booking],
      booking_items:[{booking_id:'booking-a',service_id:'restricted'}],
      booking_services:[{id:'restricted',female_requires_female_technician:true}]});
    assert.equal(render(original,await load(fixture.db,'booking-a')),original);
  }
});
