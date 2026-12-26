const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORE = '00000000-0000-4000-8000-000000000010';
const failure = (code, message) => ({code, message});

const configuredDesignations = (primary, primaryIds) => [...new Set(
  (Array.isArray(primaryIds) ? primaryIds : [primary]).filter(id => typeof id === 'string' && UUID.test(id)).map(id => id.toLowerCase())
)];
// The manual route considers every explicitly selected participant. Use the
// actual alternate's clock while reusing the canonical single-clock reader;
// never mutate the tenant settings or change member-specific slot policy.
export function adminPhoneRosterSlotPolicy(settings, participants) {
  const ids = configuredDesignations(settings.primary_technician_id, settings.primary_technician_ids);
  const selected = participants.find(person => ids.includes(person.technicianId))?.technicianId;
  const primaryId = selected || ids[0] || '';
  const cfg = Array.isArray(settings.primary_technician_ids) && settings.primary_technician_ids.length > 1
    ? { ...settings, primary_technician_id:primaryId, primary_technician_ids:primaryId ? [primaryId] : [] }
    : settings;
  return {cfg, primaryId};
}

// The phone form has no member profile. The first person's gender follows
// the chosen contact salutation and each further person chooses explicitly.
export function normalizeAdminPhoneRosterPeople(value, {primary, primaryIds, required, max, salutation}) {
  if (!Array.isArray(value) || value.length < 1 || value.length > Math.min(Number(max) || 1, 10)) {
    return failure('INVALID_PARTY_SIZE','請重新開啟登記預約表單並確認預約人數。');
  }
  const staff = new Set(), participants = [];
  for (const [index, person] of value.entries()) {
    if (!Array.isArray(person?.items) || !person.items.length || person.items.length > 20) {
      return failure('INVALID_BOOKING_ITEMS',`請為第 ${index + 1} 位預約人選擇項目。`);
    }
    if (!['male','female'].includes(person.gender)) {
      return failure('BOOKING_PARTICIPANT_GENDER_REQUIRED',`請選擇第 ${index + 1} 位預約人的性別。`);
    }
    if (index === 0 && person.gender !== (salutation === 'mr' ? 'male' : 'female')) {
      return failure('BOOKING_PROFILE_GENDER_MISMATCH','第一位預約人的性別需與客人稱謂一致。');
    }
    if (!(person.technicianId === null || (typeof person.technicianId === 'string' && UUID.test(person.technicianId)))) {
      return failure('BOOKING_TECHNICIAN_REQUIRED',`請為第 ${index + 1} 位預約人選擇技師或現場安排。`);
    }
    const technicianId = person.technicianId?.toLowerCase() ?? null;
    if (technicianId && staff.has(technicianId)) {
      return failure('DUPLICATE_PARTICIPANT_TECHNICIAN','同一位技師不能同時安排給兩位預約人。');
    }
    if (technicianId) staff.add(technicianId);
    const services = new Set(), items = [];
    for (const item of person.items) {
      if (typeof item?.serviceId !== 'string' || !UUID.test(item.serviceId) || item.serviceId.toLowerCase() === STORE) {
        return failure('INVALID_BOOKING_ITEMS','請選擇正確的預約項目。');
      }
      if ((item.quantity ?? 1) !== 1) {
        return failure('PHONE_BOOKING_SINGLE_SERVICE_QUANTITY','登記預約每個項目限選一份。');
      }
      const serviceId = item.serviceId.toLowerCase();
      if (services.has(serviceId)) {
        return failure('DUPLICATE_BOOKING_SERVICE','同一位預約人的相同項目不可重複列出。');
      }
      services.add(serviceId);
      items.push({serviceId,quantity:1});
    }
    participants.push({gender:person.gender,technicianId,items});
  }
  const configured = configuredDesignations(primary, primaryIds);
  const designation = Array.isArray(primaryIds) ? '活動專屬技師' : '活動專屬技師';
  if (required && !configured.length) return failure('BOOKING_PRIMARY_TECHNICIAN_MISSING','商家尚未設定'+designation+'。');
  if (required && !configured.some(id => staff.has(id))) {
    return failure('BOOKING_PRIMARY_TECHNICIAN_REQUIRED','每筆預約至少要有一位選擇'+designation+'。');
  }
  return {participants};
}
