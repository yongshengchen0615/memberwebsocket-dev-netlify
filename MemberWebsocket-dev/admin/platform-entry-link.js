(() => {
  'use strict';
  const params = new URLSearchParams(location.search);
  const merchant = params.get('business');
  if (!merchant || merchant.length < 3 || merchant.length > 40 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(merchant)) return;
  const surface = location.pathname.startsWith('/admin/frontdesk-settings/') ? 'frontdesk' : 'admin';
  const destination = '/platform/?' + new URLSearchParams({merchantView:surface,merchant});
  if (params.get('platformView') === '1') {
    location.replace(destination);
    return;
  }
  document.addEventListener('DOMContentLoaded', () => {
    const link = document.getElementById('platformMerchantViewLink');
    if (link) {
      link.href = destination;
      link.hidden = false;
    }
  }, {once:true});
})();
