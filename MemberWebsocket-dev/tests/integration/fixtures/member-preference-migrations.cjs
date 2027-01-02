const fs = require('node:fs');
const path = require('node:path');
const sql = name => fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');

// Install the actual technician designation and consent extensions around
// the repository's earlier tenant template. No live tenant data is used.
module.exports = async (db,schemas) => {
    // The October provisioning fixture predates the booking policy columns.
    await db.exec(`
      alter table platform_private.tenants add column if not exists expires_at timestamptz;
      create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean);
    `);
    await db.exec(sql('20261205164400_member_suspended_technician_roster.sql'));
    await db.exec(sql('20261204204600_booking_roster_internal_base_writers.sql').match(/create function platform_private\.booking_roster_replace_once[\s\S]+?\$fn\$;/i)[0]);
    const installRoster = s => db.exec(`
      alter table ${s}.members add column booking_allowed_technician_ids uuid[];
      alter table ${s}.booking_technicians add column allowed_service_ids uuid[], add column removed_at timestamptz;
    `);
    await db.exec(sql('20261205164550_booking_primary_selection_policy.sql'));
    await db.exec(sql('20261226031000_booking_activity_exclusive_settings.sql'));
    await installRoster('public');
    for (const schema of schemas) await installRoster(schema);
    await db.exec(sql('20270101161300_member_preferred_technicians.sql'));
    return installRoster;
};
