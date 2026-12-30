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

// Type names are unique (case-insensitive) within a merchant. A partial page,
// ambiguous catalogue or inactive member must not broaden a point ticket.
export function completePointServiceTypes(rows, count) {
  const types = completeBookingServiceTypes(rows, count);
  if (!types.size) return types;
  const seenIds = new Set();
  const spelling = new Map();
  for (const row of rows) {
    const id = String(row?.id || '');
    if (id === storeServiceId || row?.deleted_at) continue;
    const type = String(row?.service_type || '').trim();
    if (!id || !type || seenIds.has(id)) return new Map();
    seenIds.add(id);
    const key = type.toLowerCase();
    if (spelling.has(key) && spelling.get(key) !== type) {
      types.delete(spelling.get(key));
      types.delete(type);
    }
    spelling.set(key,type);
    const title = String(row.title || '').trim();
    if (row.is_active !== true || !title || title === id) types.delete(type);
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
      labels.push(mode === 'summary' ? type : type + (mode === 'all' ? '（所有項目）' : '（任一項目）'));
    }
  }
  return { labels, fullType: labels.length === 1 ? [...shownTypes][0] : undefined };
}
