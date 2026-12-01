// Shared contract for member booking slot previews and writes.
// A null allowed_service_ids is the pre-existing unrestricted technician policy.
export function isOilMassageService(service) {
  const label = [
    service?.title, service?.service_title, service?.serviceTitle,
    service?.service_type, service?.serviceType, service?.description,
  ].filter((part) => typeof part === 'string').join(' ');
  return label.includes('油壓');
}

export function bookingTechnicianViolation(participant, technician, services) {
  const gender = participant?.gender ?? '';
  if (!['', 'male', 'female'].includes(gender)) {
    return { code: 'INVALID_PARTICIPANT_GENDER', message: '請選擇正確的預約人性別。' };
  }
  const rows = Array.isArray(services) ? services : [];
  const isOil = rows.some(isOilMassageService);
  if (isOil && !gender) {
    return { code: 'BOOKING_PARTICIPANT_GENDER_REQUIRED', message: '預約油壓前，請先選擇每位預約人的性別。' };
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
  if (gender === 'female' && isOil && (!technician || technician.gender !== 'female')) {
    return { code: 'BOOKING_FEMALE_OIL_TECHNICIAN_REQUIRED', message: '女性客人預約油壓，必須指定女性技師。' };
  }
  return null;
}
