// Historical export name retained for callers. A verified merchant's booking
// grant determines direct member cancellation, completely independent of the
// frontdesk and LINE relay. Do not accept a mode flag from browser payloads.
export function directFrontdeskCancellationEnabled(tenant) {
  return tenant?.features?.booking === true;
}
