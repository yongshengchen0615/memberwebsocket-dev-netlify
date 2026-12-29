// Render a LINE booking participant's gender and unassigned female-technician
// requirement from the persisted booking. Never infer gender from the login
// account, an item name, or client-supplied notification text.
import { adminBookingPersonGender } from '../_shared/booking-person-gender.mjs';

const ORDINALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const HEADING = /^第([一二三四五六七八九十]|\s*\d+\s*)位預約$/;
const STORE_SERVICE = '00000000-0000-4000-8000-000000000010';

const key = value => String(value ?? '').trim().toLowerCase();
const sex = value => value === 'female' ? '女性' : value === 'male' ? '男性' : '';

function positionOf(line) {
  const matched = HEADING.exec(String(line || '').trim());
  if (!matched) return null;
  const word = matched[1].trim();
  const position = /^\d+$/.test(word) ? Number(word) : ORDINALS.indexOf(word) + 1;
  return Number.isSafeInteger(position) && position >= 1 && position <= 10 ? position : null;
}

function participantLabel(position) {
  return '第' + (position <= 10 ? ORDINALS[position - 1] : ' ' + position + ' ') + '位預約';
}

// Only recorded genders may be displayed. A specifically selected therapist
// must keep their existing name, regardless of the participant's gender.
export function renderBookingLineParticipantDisplay(message, participants) {
  const original = String(message ?? '');
  const people = new Map();
  for (const participant of Array.isArray(participants) ? participants : []) {
    const position = Number(participant?.position);
    if (!Number.isInteger(position) || position < 1 || position > 10) continue;
    const gender = sex(participant?.gender);
    const femaleOnsite = participant?.gender === 'female' && !participant?.technician_id
      && participant?.female_technician_required === true;
    if (gender || femaleOnsite) people.set(position, {gender, femaleOnsite});
  }
  if (!people.size) return original;

  const lines = original.replace(/\r\n?/g, '\n').split('\n');
  // Old single-person notices may have an ungrouped technician line.
  // Correct that exact recorded assignment in place; never append a
  // contradictory second assignment, or relabel a named technician.
  if (participants.length === 1 && participants[0].legacy_single === true &&
      people.get(1)?.femaleOnsite && !lines.some(line => positionOf(line) !== null) &&
      lines.some(line => /^預約技師：/.test(line.trim()))) {
    let replacement = false;
    return lines.map(line => {
      const trimmed = line.trim();
      if (trimmed === '【櫃檯新增的預約資料】') replacement = true;
      if (trimmed === '【原預約資料】') replacement = false;
      return !replacement && /^預約技師：現場安排\s*$/.test(trimmed)
        ? '預約技師：現場安排女技師' : line;
    }).join('\n').trim();
  }
  const output = [];
  const seen = new Set();
  let isReplacementSection = false;
  let block = null;

  function flush() {
    if (!block) return;
    const participant = people.get(block.position);
    if (!participant || block.isReplacement) {
      output.push(...block.lines);
      block = null;
      return;
    }
    seen.add(block.position);
    const rest = block.lines.slice(1);
    const hasTechnician = rest.some(line => /^預約技師：/.test(line.trim()));
    output.push(block.lines[0]);
    if (participant.gender) output.push('性別：' + participant.gender);
    if (participant.femaleOnsite && !hasTechnician) output.push('預約技師：現場安排女技師');
    for (const line of rest) {
      if (participant.gender && /^性別：/.test(line.trim())) continue;
      if (participant.femaleOnsite && /^預約技師：現場安排\s*$/.test(line.trim())) {
        output.push('預約技師：現場安排女技師');
      } else output.push(line);
    }
    block = null;
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('【') && trimmed.endsWith('】')) {
      flush();
      if (trimmed === '【櫃檯新增的預約資料】') isReplacementSection = true;
      if (trimmed === '【原預約資料】') isReplacementSection = false;
      output.push(line);
      continue;
    }
    const position = positionOf(trimmed);
    if (position !== null) {
      flush();
      block = {position, isReplacement: isReplacementSection, lines: [line]};
    } else if (block) block.lines.push(line);
    else output.push(line);
  }
  flush();

  // Initial INSERT notifications can be queued before booking_participants
  // exist; append only *missing* participant facts after transaction commit.
  // Do not overwrite original/replacement snapshots in frontdesk rejection
  // notices: the new booking is a different resource from job.booking_id.
  const extras = [];
  for (const [position, person] of people) {
    if (seen.has(position)) continue;
    extras.push(participantLabel(position));
    if (person.gender) extras.push('性別：' + person.gender);
    if (person.femaleOnsite) extras.push('預約技師：現場安排女技師');
    extras.push('');
  }
  if (extras.length) {
    const rejection = output.findIndex(line => /^拒絕原因：/.test(line.trim()));
    const replacement = output.findIndex(line => line.trim() === '【櫃檯新增的預約資料】');
    const at = [rejection, replacement].filter(n => n >= 0);
    output.splice(at.length ? Math.min(...at) : output.length, 0, ...extras);
  }
  return output.join('\n').trim();
}

export async function loadBookingLineParticipantDisplay(db, bookingId) {
  const rows = await db.from('booking_participants')
    .select('id,position,gender,technician_id')
    .eq('booking_id', bookingId).order('position', {ascending: true});
  if (rows.error) throw new Error('LINE_PARTICIPANT_GENDER_UNAVAILABLE');
  const people = Array.isArray(rows.data) ? rows.data : [];
  if (!people.length) {
    // Legacy single-person bookings have no participant rows. Use only
    // this tenant's persisted booking and the same verified gender resolver
    // as the administrator copy; no inference from the notice text.
    const legacy = await db.from('bookings')
      .select('id,party_size,technician_id,contact_source,contact_salutation,service_recipient_member_id,members!bookings_member_id_fkey(salutation),recipient:members!bookings_service_recipient_member_id_fkey(salutation)')
      .eq('id', bookingId);
    if (legacy.error) throw new Error('LINE_LEGACY_BOOKING_UNAVAILABLE');
    const booking = legacy.data?.[0];
    if (!booking || Number(booking.party_size || 1) !== 1 || booking.technician_id ||
        adminBookingPersonGender(booking).firstParticipantGender !== 'female') return people;
    const selected = await db.from('booking_items').select('service_id').eq('booking_id',bookingId);
    if (selected.error) throw new Error('LINE_PARTICIPANT_SERVICES_UNAVAILABLE');
    const ids = [...new Set((selected.data || []).map(row => row.service_id)
      .filter(id => id && key(id) !== STORE_SERVICE))];
    if (!ids.length) return people;
    const services = await db.from('booking_services').select('id,female_requires_female_technician').in('id',ids);
    if (services.error) throw new Error('LINE_FEMALE_TECHNICIAN_POLICY_UNAVAILABLE');
    return (services.data || []).some(row => row.female_requires_female_technician === true)
      ? [{position:1,gender:'female',technician_id:null,female_technician_required:true,legacy_single:true}] : people;
  }

  const unassignedWomen = people.filter(person => person.gender === 'female' && !person.technician_id && person.id);
  if (!unassignedWomen.length) return people;

  const selected = await db.from('booking_participant_items')
    .select('participant_id,service_id')
    .in('participant_id', unassignedWomen.map(person => person.id));
  if (selected.error) throw new Error('LINE_PARTICIPANT_SERVICES_UNAVAILABLE');
  const items = (selected.data || []).filter(item => item.service_id && key(item.service_id) !== STORE_SERVICE);
  if (!items.length) return people;
  const ids = [...new Set(items.map(item => item.service_id))];
  const services = await db.from('booking_services').select('id,female_requires_female_technician').in('id', ids);
  if (services.error) throw new Error('LINE_FEMALE_TECHNICIAN_POLICY_UNAVAILABLE');
  const restricted = new Set((services.data || []).filter(row => row.female_requires_female_technician === true).map(row => key(row.id)));
  const required = new Set(items.filter(item => restricted.has(key(item.service_id)))
    .map(item => String(item.participant_id)));
  return people.map(person => ({
    ...person, female_technician_required: required.has(String(person.id)),
  }));
}

export async function enrichBookingLineNotice(db, bookingId, message) {
  const participants = await loadBookingLineParticipantDisplay(db, bookingId);
  return renderBookingLineParticipantDisplay(message, participants);
}
