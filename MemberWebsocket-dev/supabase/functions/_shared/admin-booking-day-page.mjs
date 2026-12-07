// The earlier operational list is deliberately capped; this export must
// either return every row from the selected day or report it was incomplete.
export async function readCompleteBookingDay(load, incomplete, pageSize = 100, maxRows = 5000) {
  const rows = [];
  const seen = new Set();
  let expected = null;
  for (let offset = 0; ; offset += pageSize) {
    const { data, count } = await load(offset, offset + pageSize - 1);
    if (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0 ||
      count > maxRows || (expected !== null && count !== expected)) throw incomplete();
    expected = count;
    for (const row of data) {
      if (!row?.id || seen.has(row.id)) throw incomplete();
      seen.add(row.id);
      rows.push(row);
    }
    if (rows.length === expected) return rows;
    if (rows.length > expected || data.length !== pageSize) throw incomplete();
  }
}
