// The form may only patch whole rule groups. The endpoint must apply these
// groups to the current same-tenant row with a required optimistic version.
const sharedGroups = {
  tiers: ['allowedTierKeys', 'visibilityPolicy'],
  services: ['requiredServiceIds', 'requiredServiceGroups', 'requiredServiceMatchMode'],
  amount: ['minBookingAmountMode', 'minBookingAmount', 'minBookingServiceIds'],
  party: ['minBookingPartySize', 'maxBookingPartySize'],
};
const eventGroups = {
  ...sharedGroups,
  validity: ['startsOn', 'endsOn', 'validityMode', 'validityDays'],
};
const offerGroups = new Map([['events', eventGroups], ['calendar', sharedGroups]]);

const invalid = () => Object.assign(Error('只能更新完整的票券或活動條件。'), {
  status: 400, code: 'INVALID_OFFER_RULE_FIELDS',
});
const forbidden = () => Object.assign(Error('你沒有修改這項條件的權限，請聯絡總管理員。'), {
  status: 403, code: 'OPERATOR_ACTION_FORBIDDEN',
});

export function selectOperatorOfferFields(feature, patch, grants) {
  const groups = offerGroups.get(feature);
  if (!groups || !patch || typeof patch !== 'object' || Array.isArray(patch)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(patch))) throw invalid();
  const fields = Object.keys(patch);
  if (!fields.length || fields.some(field => !Object.values(groups).some(group => group.includes(field)))) throw invalid();
  const permissions = Object.entries(groups).flatMap(([group, keys]) => {
    const selected = keys.filter(key => Object.hasOwn(patch, key));
    if (selected.length && selected.length !== keys.length) throw invalid();
    return selected.length ? [feature + '.' + group] : [];
  });
  if (grants != null && (!Array.isArray(grants)
      || (!grants.includes(feature + '.manage') && !permissions.every(key => grants.includes(key))))) throw forbidden();
  return { fields, permissions };
}

export const operatorOfferFeature = action => action === 'admin.event-tickets.rules.save' ? 'events'
  : action === 'admin.calendar-items.rules.save' ? 'calendar' : null;

export function operatorOfferPermissionIds() {
  return [...offerGroups].flatMap(([feature, groups]) => Object.keys(groups).map(group => feature + '.' + group));
}

function calendarDate(value) {
  if (value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) throw invalid();
  const instant = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(+instant) || instant.toISOString().slice(0, 10) !== value) throw invalid();
  return value;
}

export async function normalizeOperatorOfferFields(feature, rules, helpers) {
  const { permissions } = selectOperatorOfferFields(feature, rules, null);
  const allowed = suffix => permissions.includes(feature + '.' + suffix);
  const result = {};
  if (allowed('tiers')) {
    const { allowedTierKeys, visibilityPolicy } = rules;
    if (!Array.isArray(allowedTierKeys) || !allowedTierKeys.length
        || new Set(allowedTierKeys).size !== allowedTierKeys.length
        || !allowedTierKeys.every(key => ['general','silver','gold','platinum'].includes(key))
        || !['eligible_only','higher_preview'].includes(visibilityPolicy)) throw invalid();
    result.allowed_tier_keys = allowedTierKeys;
    result.visibility_policy = visibilityPolicy;
  }
  if (allowed('services')) {
    const { requiredServiceIds, requiredServiceGroups, requiredServiceMatchMode } = rules;
    if (!['any','all','groups'].includes(requiredServiceMatchMode)
        || !Array.isArray(requiredServiceIds) || !Array.isArray(requiredServiceGroups)) throw invalid();
    const groupMode = requiredServiceMatchMode === 'groups';
    if (groupMode ? requiredServiceIds.length || !requiredServiceGroups.length : requiredServiceGroups.length) throw invalid();
    result.required_service_ids = groupMode ? [] : await helpers.serviceIds(requiredServiceIds);
    result.required_service_groups = groupMode ? await helpers.serviceGroups(requiredServiceGroups) : [];
    result.required_service_match_mode = requiredServiceMatchMode === 'all' ? 'all' : 'any';
  }
  if (allowed('amount')) {
    const { minBookingAmountMode: mode, minBookingAmount: amount, minBookingServiceIds: ids } = rules;
    if (!['none','total','selected_services'].includes(mode) || !Number.isSafeInteger(amount)
        || (mode === 'none' ? amount !== 0 : amount < 1 || amount > 10000000)
        || !Array.isArray(ids) || (mode !== 'selected_services' && ids.length)) throw invalid();
    const serviceIds = mode === 'selected_services' ? await helpers.serviceIds(ids) : [];
    if (mode === 'selected_services' && !serviceIds.length) throw invalid();
    result.min_booking_amount_mode = mode;
    result.min_booking_amount = amount;
    result.min_booking_service_ids = serviceIds;
  }
  if (allowed('party')) {
    const { minBookingPartySize: min, maxBookingPartySize: max } = rules;
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || min > 20 || max < 0 || max > 20
        || (max > 0 && max !== min)) throw invalid();
    result.min_booking_party_size = min;
    result.max_booking_party_size = max;
  }
  if (allowed('validity')) {
    const { validityMode: mode, validityDays: days } = rules;
    const start = calendarDate(rules.startsOn), end = calendarDate(rules.endsOn);
    if (!['fixed','relative','both'].includes(mode) || (start && end && end < start)
        || (mode === 'both' && !end) || (mode === 'relative' && end)
        || (mode === 'fixed' ? days !== null : !Number.isSafeInteger(days) || days < 1 || days > 3650)) throw invalid();
    result.starts_on = start;
    result.ends_on = end;
    result.validity_mode = mode;
    result.validity_days = days;
  }
  return result;
}

const conflict = () => Object.assign(Error('條件或權限可能已更新，請重新整理後再試。'), { status: 409, code: 'CONFLICT' });

export async function saveOperatorOfferRules({db, feature, id, version, rules, actor, helpers, now = Date.now}) {
  if (!offerGroups.has(feature) || typeof id !== 'string' || !id || typeof version !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(version)
      || !Number.isFinite(Date.parse(version))) throw invalid();
  const patch = await normalizeOperatorOfferFields(feature, rules, helpers);
  const event = feature === 'events';
  const table = event ? 'event_tickets' : 'calendar_items';
  const key = event ? 'event_ticket_id' : 'calendar_item_id';
  const eligible = query => {
    const scoped = query.eq(key, id).eq('updated_at', version);
    // Automatically issued referral instances and linked calendar shadows are
    // not definitions this permission can edit.
    return event ? scoped.is('deleted_at', null).is('referral_source_event_ticket_id', null)
      : scoped.eq('item_type', 'event').is('source_event_ticket_id', null);
  };
  const current = await eligible(db.from(table).select('*')).maybeSingle();
  if (current.error) throw current.error;
  if (!current.data) throw conflict();
  const changed = Object.fromEntries(Object.entries(patch).filter(([column,value]) =>
    JSON.stringify(value) !== JSON.stringify(current.data[column])));
  if (!Object.keys(changed).length) return {row:current.data,unchanged:true};
  const updatedAt = new Date(Math.max(now(), Date.parse(version)+1)).toISOString();
  const result = await eligible(db.from(table).update({...changed,updated_at:updatedAt,updated_by:actor}))
    .eq('id', current.data.id).select('*').maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) throw conflict();
  return {row:result.data,unchanged:false};
}
