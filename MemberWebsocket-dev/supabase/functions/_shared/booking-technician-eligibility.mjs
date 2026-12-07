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
  // An unassigned technician is an onsite female-service request. A specifically
  // selected technician must still be female (checked again by the DB guard).
  if (gender === 'female' && hasGenderRule && technician && technician.gender !== 'female') {
    return { code: 'BOOKING_FEMALE_TECHNICIAN_REQUIRED', message: '此項目的女性預約人只能選擇女性技師，請指定可服務的女性技師。' };
  }
  return null;
}

// A missing flag is a legacy response before the merchant schema rollout.
export function memberOnsiteViolation(participant, services, allowance) {
  if (participant?.technicianId || allowance === undefined) return null;
  if (allowance === true && participant?.gender === 'female' &&
      services.some(requiresFemaleTechnicianForFemaleClient)) return null;
  return {
    code: 'BOOKING_ONSITE_UNAVAILABLE',
    message: '此預約無法使用現場安排，請選擇可服務的技師；若沒有可選技師，這次無法預約。',
  };
}
