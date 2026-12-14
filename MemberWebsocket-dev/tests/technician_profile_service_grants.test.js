const test = require('node:test');
const assert = require('node:assert/strict');

test('technician profile and service grants are independent of roster and review', async () => {
  const { validOperatorActionGrants, assertOperatorAction } = await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
  const { businessBootstrap } = await import('../supabase/functions/_shared/business-policy.mjs');
  const profile = 'booking.technician-profile';
  const services = 'booking.technician-services';
  const action = suffix => 'admin.booking.resources.technician.' + suffix;
  const endpoint = 'booking-group-api';
  for (const [grant, other, edit, excluded] of [[profile, services, 'profile.update', 'services.update'], [services, profile, 'services.update', 'profile.update']]) {
    assert.equal(validOperatorActionGrants([grant], { booking: true }), true);
    assert.equal(validOperatorActionGrants([grant], { booking: false }), false);
    assert.doesNotThrow(() => assertOperatorAction([grant], endpoint, action(edit), {}));
    assert.throws(() => assertOperatorAction([grant], endpoint, action(excluded), {}), { code: 'OPERATOR_ACTION_FORBIDDEN' });
    assert.throws(() => assertOperatorAction([other], endpoint, action(edit), {}), { code: 'OPERATOR_ACTION_FORBIDDEN' });
    assert.throws(() => assertOperatorAction([grant], endpoint, action('save'), {}), { code: 'OPERATOR_ACTION_FORBIDDEN' });
    const capabilities = features => businessBootstrap({}, { features, operatorActionGrants: [grant] }).operatorCapabilities;
    assert.equal(capabilities({ booking: true }).technicianProfile, grant === profile);
    assert.equal(capabilities({ booking: true }).technicianServices, grant === services);
    assert.equal(capabilities({ booking: true }).technicianRoster, false);
    assert.equal(capabilities({ booking: true }).technicianReview, false);
    assert.equal(capabilities({ booking: true, technician: false }).technicianProfile, false);
    assert.equal(capabilities({ booking: true, technician: false }).technicianServices, false);
  }
  assert.doesNotThrow(() => assertOperatorAction(['booking.roster'], endpoint, action('save'), {}));
});
