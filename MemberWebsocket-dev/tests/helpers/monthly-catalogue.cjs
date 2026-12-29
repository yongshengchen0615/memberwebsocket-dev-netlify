const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

const apiPath = path.resolve(__dirname, '../../supabase/functions/member-profile-api/index.ts');
// Run the real catalogue/profile functions; replace only the external database.
exports.loadCatalogue = async (source = fs.readFileSync(apiPath, 'utf8')) => {
  const shared = await import('../../supabase/functions/_shared/monthly-tier-benefits.mjs');
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-11-15T04:00:00Z'])); }
    static now() { return Date.parse('2026-11-15T04:00:00Z'); }
  }
  const context = vm.createContext({
    ...require('../../supabase/functions/_shared/member-birthday.ts'),
    ...shared,
    // The shared helper is an ESM function with its own global Date. Inject
    // the same fixed test clock at this VM boundary instead of relying on
    // the real calendar month; preserve the existing November assertions.
    currentTaipeiMonth: (now = new FixedDate()) => shared.currentTaipeiMonth(now),
    Date: FixedDate, Intl, URL, Response, console,
    Deno: { env: { get: () => '' } }, businessEnv: () => '',
    businessContext: () => context.tenant,
    serveBusiness: (_name, handler) => { context.handler = handler; },
  });
  vm.runInContext(stripTypeScriptTypes(source.replace(/^import .*\n/gm, '')), context);
  return context;
};

exports.database = ({ rows = {}, errorTable, serviceTotal = 0, hold, delay } = {}) => {
  const calls = [], releases = [];
  const settle = (name, result) => {
    calls.push(name);
    if (hold?.(name)) return new Promise(resolve => releases.push(() => resolve(result)));
    return delay ? delay(name).then(() => result) : Promise.resolve(result);
  };
  const db = { calls, releases, from(table) {
    let cursor = null, from = 0, to = Infinity, single = false;
    const query = {
      select() { return query; }, eq() { return query; }, is() { return query; },
      or() { return query; }, lte() { return query; }, order() { return query; },
      gt(_column, value) { cursor = value; return query; },
      range(start, end) { from = start; to = end; return query; },
      maybeSingle() { single = true; return query; },
      then(resolve, reject) {
        const all = (rows[table] || []).filter(row => !cursor || row.id > cursor);
        const page = all.slice(from, to + 1);
        return settle(table, { data: single ? page[0] || null : page,
          count: (rows[table] || []).length,
          error: errorTable === table ? { message: 'synthetic database failure' } : null,
        }).then(resolve, reject);
      },
    };
    return query;
  }, rpc(name, args) {
    if (name !== 'member_service_minute_totals') throw Error('Unexpected RPC: ' + name);
    return settle(name, { data: [{ member_id: args.p_member_ids[0], total_minutes: serviceTotal }],
      error: errorTable === name ? { message: 'synthetic aggregate failure' } : null });
  } };
  return db;
};
