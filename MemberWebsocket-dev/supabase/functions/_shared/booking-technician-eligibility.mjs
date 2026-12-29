// Shared contract for group-booking quotes and writes.
// Restriction is explicitly set by the administrator on the service item,
// never inferred from a service title such as "油壓".
// Null allowed_service_ids retains the legacy unrestricted technician policy.
export function requiresFemaleTechnicianForFemaleClient(service) {
  return typeof service?.female_requires_female_technician === 'boolean'
    ? service.female_requires_female_technician : service?.femaleRequiresFemaleTechnician === true;
}

export function bookingTechnicianViolation(participant, technician, services) {
  const gender = participant?.gender ?? '';
  if (!['', 'male', 'female'].includes(gender)) {
    return { code: 'INVALID_PARTICIPANT_GENDER', message: '請選擇正確的預約人性別。' };
  }
  const rows = Array.isArray(services) ? services : [];
  const hasGenderRule = rows.some(requiresFemaleTechnicianForFemaleClient);
  if (hasGenderRule && !gender) {
    return { code: 'BOOKING_PARTICIPANT_GENDER_REQUIRED', message: '此預約項目有性別服務限制，請先選擇預約人性別。' };
  }
  const technicianId = participant?.technicianId || null;
  if (technicianId && !technician) {
    return { code: 'BOOKING_TECHNICIAN_DISABLED', message: '所選技師目前無法預約。' };
  }
  if (technician && Array.isArray(technician.allowed_service_ids)) {
    const allowed = new Set(technician.allowed_service_ids.map(String));
    if (rows.some((service) => !allowed.has(String(service?.id || service?.serviceId || service?.service_id || '')))) {
      return { code: 'BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED', message: '所選技師無法提供其中一項服務，請更換技師或預約項目。' };
    }
  }
  // A named technician for a restricted female participant must be female
  // (checked again by the DB guard). Onsite permission is checked separately.
  if (gender === 'female' && hasGenderRule && technician && technician.gender !== 'female') {
    return { code: 'BOOKING_FEMALE_TECHNICIAN_REQUIRED', message: '此項目的女性預約人只能選擇女性技師，請指定可服務的女性技師。' };
  }
  return null;
}

// Both missing flags indicate a legacy response before schema rollout.
/** @param {boolean | undefined} [allowGeneral] */
export function memberOnsiteViolation(participant, services, allowFemale, allowGeneral = undefined) {
  if (participant?.technicianId || (allowFemale === undefined && allowGeneral === undefined)) return null;
  const femaleRule = services.some(requiresFemaleTechnicianForFemaleClient);
  const gender = participant?.gender;
  const restricted = femaleRule && gender === 'female';
  if ((!femaleRule || gender === 'female' || gender === 'male') &&
      (restricted ? allowFemale : allowGeneral) === true) return null;
  return {
    code: 'BOOKING_ONSITE_UNAVAILABLE',
    message: '此預約無法使用現場安排，請選擇可服務的技師；若沒有可選技師，這次無法預約。',
  };
}

// Only recovery uses this indexed lookup. Use the tenant-scoped client and
// member established by the route, never member identity from the request.
export async function findCommittedMemberOnsiteWrite(s, memberId, requestId, bookingId, legacySingle = false) {
  let query=s.from('bookings').select(legacySingle ? '*' : 'id')
    .eq('request_id',requestId).eq('member_id',memberId).is('service_recipient_member_id',null);
  if (bookingId) query=query.eq('id',bookingId);
  if (legacySingle) query=query.eq('party_size',1).eq('contact_source','member');
  const result=await query.maybeSingle();
  if (result.error) throw result.error;
  return result.data;
}
