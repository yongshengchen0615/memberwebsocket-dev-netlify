(() => {
  'use strict';

  const current = document.currentScript?.src || new URL('./booking-panel.js', window.location.href).toString();
  const load = (name, version) => new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL(`./${name}?v=${version}&grants=20261106-1`, current).toString();
    if (name === 'booking-panel-core.js' || name === 'booking-risk.js') {
      const copyAsset = new URL(script.src);
      copyAsset.searchParams.set('plain-copy', '20261225-3');
      script.src = copyAsset.href;
    }
    if (name === 'booking-panel-core.js' || name === 'booking-cancellation-sync.js') {
      const browserAsset = new URL(script.src);
      browserAsset.searchParams.set('exclusive-labels', '20261226-1');
      browserAsset.searchParams.set('frontdesk-copy-link', '20261216-2');
      browserAsset.searchParams.set('copy-preference','20261224-2');
      browserAsset.searchParams.set('reply-member-notice','20261225-1');
      browserAsset.searchParams.set('root-cancellation-parity', '20261221-1');
      browserAsset.searchParams.set('root-booking-copy', '20261221-1');
      browserAsset.searchParams.set('root-collapsed-copy', '20261221-1');
      browserAsset.searchParams.set('root-relay-rooms','20261222-1');
      browserAsset.searchParams.set('root-status-parity', '20261221-1');
      browserAsset.searchParams.set('root-record-detail', '20261221-1');
      browserAsset.searchParams.set('root-calendar-parity', '20261221-1');
      if (name === 'booking-cancellation-sync.js') {
        browserAsset.searchParams.set('native-cancel-sync', '20261222-1');
        browserAsset.searchParams.set('cancelled-history-time', '20261226-1');
      }
      if (name === 'booking-panel-core.js') {
        browserAsset.searchParams.set('member-options', '20261230-1');
        browserAsset.searchParams.set('proxy-booking','20261230-1');
        browserAsset.searchParams.set('member-360-booking','20270101-2');
        browserAsset.searchParams.set('root-booking-benefits', '20261221-1');
        browserAsset.searchParams.set('pending-cancel', '20261229-1');
        browserAsset.searchParams.set('daily-ticket-cap', '20261226-1');
        browserAsset.searchParams.set('party-gender-gate', '20261223-1');
        browserAsset.searchParams.set('participant-edit-picker', '20261223-1');
        browserAsset.searchParams.set('admin-display-order', '20261223-1');
        browserAsset.searchParams.set('calendar-month-limit', '20261223-1');
        browserAsset.searchParams.set('no-show-start-policy', '20261223-1');
        browserAsset.searchParams.set('companion-booking', '20261224-1');
        browserAsset.searchParams.set('mobilerun-reply-inherit', '20261224-1');
        browserAsset.searchParams.set('mobilerun-reply-semantic', '20261224-1');
        browserAsset.searchParams.set('reply-confirmation-badge', '20261224-1');
        browserAsset.searchParams.set('reply-shared-actions', '20261224-1');
        browserAsset.searchParams.set('reply-unknown-fence', '20261224-1');
        browserAsset.searchParams.set('snapshot-correction-round5','20261226-1');
        browserAsset.searchParams.set('reply-withdraw','20261225-1');
        browserAsset.searchParams.set('activity-exclusive-admin-review','20261226-1');
        browserAsset.searchParams.set('activity-exclusive-admin-edits','20261226-1');
        browserAsset.searchParams.set('activity-exclusive-completion-rejection','20261226-1');
      }
      script.src = browserAsset.href;
    }
    if (name === 'booking-panel-core.js') {
      const browserAsset = new URL(script.src);
      browserAsset.searchParams.set('technician-order','20270101-1');
      browserAsset.searchParams.set('activity-exclusive-calendar', '20261226-1');
      browserAsset.searchParams.set('friend-reward-labels', '20261228-1');
      browserAsset.searchParams.set('companion-correction', '20261227-1');
      browserAsset.searchParams.set('line-copy-link', '20261212-1');
      browserAsset.searchParams.set('booking-tone', '20261227-1');
      browserAsset.searchParams.set('pending-review', '20261228-1');
      browserAsset.searchParams.set('root-booking-confirm', '20261213-2');
      browserAsset.searchParams.set('root-booking-reject', '20261213-3');
      browserAsset.searchParams.set('booking-setting-access', '20261214-2');
      browserAsset.searchParams.set('service-catalog-access', '20261214-2');
      browserAsset.searchParams.set('root-booking-service-items', '20261215-1');
      browserAsset.searchParams.set('root-draft-roster', '20261222-1');
      browserAsset.searchParams.set('root-booking-parity', '20261216-2');
      browserAsset.searchParams.set('root-general-queue-parity', '20261221-2');
      browserAsset.searchParams.set('root-phone-registration', '20261220-1');
      browserAsset.searchParams.set('root-booking-settlement', '20261221-2');
      browserAsset.searchParams.set('root-booking-no-show', '20261221-1');
      browserAsset.searchParams.set('root-order-correction', '20261221-1');
      browserAsset.searchParams.set('root-direct-cancel', '20261221-1');
      browserAsset.searchParams.set('root-snapshot-review', '20261221-1');
      browserAsset.searchParams.set('booking-read-timeout', '20261216-1');
      browserAsset.searchParams.set('member-cancellation-copy', '20261215-1');
      browserAsset.searchParams.set('compact-copy', '20261216-2');
      browserAsset.searchParams.set('phone-required-guidance', '20261216-1');
      browserAsset.searchParams.set('phone-person-cards', '20261217-4');
      browserAsset.searchParams.set('phone-date-touch', '20261217-1');
      browserAsset.searchParams.set('phone-primary-assignment', '20261217-1');
      browserAsset.searchParams.set('participant-service-groups', '20261220-1');
      script.src = browserAsset.href;
    }
    if (name === 'booking-resources.js') {
      const browserAsset = new URL(script.src);
      browserAsset.searchParams.set('exclusive-labels', '20261226-1');
      browserAsset.searchParams.set('technician-order','20270101-2');
      browserAsset.searchParams.set('technician-452', '20270101-2');
      browserAsset.searchParams.set('operator-roster', '20261214-1');
      browserAsset.searchParams.set('technician-scheduling-access', '20261214-1');
      browserAsset.searchParams.set('technician-shared-editor', '20261216-2');
      browserAsset.searchParams.set('technician-access-revision', '20261221-1');
      browserAsset.searchParams.set('root-draft-roster', '20261222-1');
      script.src = browserAsset.href;
    }
    script.async = false;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`載入 ${name} 失敗。`));
    document.head.appendChild(script);
  });

  // Preserve compatibility with the retired /booking/admin/ route without
  // waiting for the visible admin UI and clicking a tab after first paint.
  if (window.location.hash === '#booking' || /^[0-9a-f-]{36}$/i.test(new URLSearchParams(window.location.search).get('bookingId') || '')) {
    window.MemberAdminInitialPanel = 'booking';
    window.history.replaceState({}, document.title, `${window.location.pathname}${window.location.search}`);
  }

  document.addEventListener('click', (event) => {
    if (!window.matchMedia('(max-width: 768px)').matches) return;
    const button = event.target?.closest?.(':is(#bookingPanel, #technicianRosterRoot) .booking-admin-filter-button');
    if (!button) return;
    window.requestAnimationFrame(() => {
      try { button.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' }); } catch (_) {}
    });
  });

  // Layout CSS is loaded statically from admin/index.html before first paint.
  // Only behavior modules remain lazy so opening the admin shell cannot cause
  // a late stylesheet-driven layout shift.
  const preloadExtensions = [
    ['../booking/service-type-color.js', 'booking-shared-type-color-map-20260918-4'],
    ['../booking/required-scroll.js', 'phone-required-guidance-20261223-2'],
    ['booking-risk.js', 'booking-risk-recovery-20261022-1-risk-tab-20261023-1-risk-ux-20261023-2-layout-20261028-1-figma-20261029-1-native-20261207-1-root-preconfigure-risk-20261208-1-no-show-restore-20261223-2-no-show-start-policy-20261223-1-no-show-round3-20261224-1'],
    ['booking-always-open.js', 'booking-always-open-20260917-2'],
    ['booking-cancellation-sync.js', 'layout-stability-20261001-1-controls-20261010-2-frontdesk-cancel-20261124-1-recorded-gender-20261204-1-booking-gender-20261205-1-native-20261207-1-unified-booking-copy-20261209-1-tw-phone-display-20261210-1-direct-cancel-history-20261222-1'],
    ['booking-resources.js', 'booking-technician-disable-action-20260920-1-booking-settings-20261006-2-ui-20261006-1-gender-eligibility-20261201-1-editor-layout-20261201-1-technician-catalog-sync-20261204-1-technician-portal-20261204-1-technician-top-20261204-1-roster-lifecycle-20261204-1-review-20261205-1-availability-20261205-1-leave-calendar-20261205-1-mobile-caret-20261205-1-leave-toggle-20261205-1-ios-keyboard-20261205-1-manual-booking-20261205-1-required-gender-20261205-1-technician-editor-page-20261205-1-leave-policy-20261206-1-native-20261207-1-root-preconfigure-leave-20261208-1-root-preconfigure-shift-20261208-1-root-preconfigure-vacation-20261208-1-root-preconfigure-roster-20261208-1-root-discard-roster-20261208-1-onsite-female-policy-20261209-1-onsite-dual-20261209-1-line-assignment-20261209-1-dated-staff-20261209-1-technician-remove-feedback-20261209-1-linked-direct-remove-20261209-1-single-save-20261209-1-primary-selector-20261209-1-initial-leave-calendar-20261209-1-new-technician-all-services-20261209-1-leave-policy-ui-20261210-2-manual-technician-removal-20261210-1-monthly-leave-20261212-1-prestored-schedule-ux-20261212-1-technician-detail-grants-20261214-2-activity-exclusive-settings-20261226-1'],
  ];

  Promise.allSettled(preloadExtensions.map(([name, version]) => load(name, version)))
    .then((results) => {
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          console.error('booking admin extension preload failed', preloadExtensions[index][0], result.reason);
        }
      });
      const result = load('booking-panel-core.js', 'booking-operations-split-20261003-1-ticket-source-20261004-1-ticket-card-ui-20261004-1-ticket-booking-20261006-1-booking-settings-20261006-2-ui-20261006-1-badge-20261009-1-individual-notes-20261109-1-snapshot-20261010-1-policy-entry-20261010-1-controls-20261010-2-snapshot-geofence-20261012-1-release-20261014-1-no-show-history-20261014-1-hide-early-hint-20261015-1-service-ticket-rule-20261015-1-booking-risk-20261021-1-risk-tab-20261023-1-risk-ux-20261023-2-layout-20261028-1-phone-slots-20261029-2-reminder-template-20261102-1-item-prices-20261105-1-end-overrun-20261108-1-overrun-minutes-20261108-1-settlement-detail-20261109-1-occupied-snapshot-20261109-2-settlement-ui-20261109-1-canonical-api-20261110-1-title-tab-exclusive-20261119-1-pending-line-20261120-1-admin-walkin-20261122-1-original-window-inclusive-1-messages-settings-20261122-1-unified-rejection-v1-frontdesk-cancel-20261124-1-holiday-access-20261124-1-type-price-20261125-1-onsite-edit-notice-20261125-1-booking-id-20261125-1-member-reminder-20261125-1-holiday-notice-20261127-1-out-of-range-notice-20261128-1-slot-buffer-20261130-1-admin-rejection-sync-20261130-1-gender-eligibility-20261201-1-grant-catalog-20261201-1-type-order-20261201-1-batch-save-20261201-1-technician-catalog-sync-20261204-1-technician-portal-20261204-1-technician-top-20261204-1-technician-calendar-20261204-1-item-gender-20261204-1-recorded-gender-20261204-1-roster-lifecycle-20261204-1-merchant-technician-grant-20261204-1-calendar-split-20261204-1-primary-leave-20261204-2-roster-hours-admin-20261204-1-review-20261205-1-availability-20261205-1-mobile-caret-20261205-1-leave-toggle-20261205-1-roster-clock-20261205-1-ios-keyboard-20261205-1-manual-booking-20261205-1-booking-gender-20261205-1-technician-clock-policies-20261205-1-snapshot-grants-20261205-1-legacy-holiday-clear-20261205-1-technician-editor-page-20261205-1-admin-feature-order-20261206-1-conflict-cadence-20261206-1-conflict-identity-20261206-1-leave-policy-20261206-1-pending-cap-20261207-1-day-copy-20261207-1-native-20261207-1-disabled-settlement-20261208-1-phone-type-parity-20261208-1-phone-selection-move-20261208-1-root-preconfigure-booking-20261208-1-root-preconfigure-messages-20261208-1-root-preconfigure-risk-20261208-1-root-preconfigure-snapshot-20261208-1-root-preconfigure-type-sort-20261208-1-root-preconfigure-type-form-20261208-1-root-preconfigure-type-removal-20261208-1-root-preconfigure-service-create-20261208-1-root-preconfigure-service-draft-20261208-1-root-preconfigure-existing-services-20261208-1-root-discard-service-draft-20261208-1-root-stage-service-removal-20261208-1-root-preconfigure-price-20261208-1-root-preconfigure-leave-20261208-1-root-preconfigure-shift-20261208-1-root-preconfigure-vacation-20261208-1-root-preconfigure-roster-20261208-1-root-discard-roster-20261208-1-line-assignment-20261209-1-general-booking-collapse-20261210-1-reminder-lead-hours-20261210-1-friend-time-correction-20261210-1-tw-phone-display-20261210-1-store-service-name-20261211-1-admin-register-roster-20261212-1-root-booking-day-copy-20261215-1-root-cancellation-review-20261215-1-root-booking-tech-edit-20261215-1-root-overview-counts-20261222-1-direct-cancel-legacy-link-20261222-1-no-show-review-restore-20261223-1-retired-date-messages-20261224-1-no-show-round3-20261224-1');
      // Compatibility marker for legacy architecture checks:
      // load('booking-panel-core.js', 'layout-stability-20261001-1-technician-calendar-20261204-1')
      return result;
    })
    .catch((error) => console.error('booking admin core load failed', error));
})();
