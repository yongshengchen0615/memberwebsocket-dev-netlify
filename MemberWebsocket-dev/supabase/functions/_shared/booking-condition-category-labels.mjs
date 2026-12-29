// Only an exhaustive tenant catalogue can prove that an entire type is selected.
// Disabled rows remain selectable in the admin editor; deleted and system rows
// are not catalogue choices and cannot make a partial selection look complete.
const storeServiceId = '00000000-0000-4000-8000-000000000010';

export function completeBookingServiceTypes(rows, count) {
  const types = new Map();
  if (!Array.isArray(rows) || !Number.isInteger(count) || count !== rows.length) return types;
  for (const row of rows) {
    const id = String(row?.id || '');
    const type = String(row?.service_type || '').trim();
    if (!id || id === storeServiceId || !type || row.deleted_at) continue;
    if (!types.has(type)) types.set(type, []);
    types.get(type).push(id);
  }
  return types;
}

// Collapse within one logical selection only, never across alternative groups.
export function compactBookingConditionNames(ids, titles, completeTypes, mode) {
  const selected = new Set(ids.map(String).filter(Boolean));
  const typeById = new Map();
  for (const [type, members] of completeTypes) {
    if (members.length && members.every(id => selected.has(id))) {
      for (const id of members) typeById.set(id, type);
    }
  }
  const shownTypes = new Set();
  const labels = [];
  for (const id of selected) {
    const type = typeById.get(id);
    if (!type) labels.push(titles.get(id) || '已停用項目');
    else if (!shownTypes.has(type)) {
      shownTypes.add(type);
      labels.push(type + (mode === 'all' ? '（所有項目）' : '（任一項目）'));
    }
  }
  return { labels, fullType: labels.length === 1 ? [...shownTypes][0] : undefined };
}
