import { FEATURES, PlatformError } from './platform-policy.mjs';

export const backendPermissionLabels = Object.freeze({
  ...FEATURES, line_settings:'LINE 登入與通道設定', notifications:'本人通知綁定與測試',
});

// Fixed server classifications. An unknown control action has no default grant.
const operations = Object.freeze({
  'platform.application.bootstrap':'workspace','platform.application.ensure':'workspace',
  'platform.shared-login.save':'initial_settings','platform.shared-login-notification.save':'initial_settings',
  'platform.assigned-liff.get':'initial_settings','platform.assigned-liff.confirm':'initial_settings',
  'platform.line.save':'initial_settings','platform.notifications.save':'initial_settings',
  'platform.notification-recipient.config.save':'initial_settings',
  'platform.title.save':'line_settings','platform.member-oa.inspect':'line_settings',
  'platform.member-oa.readiness':'line_settings','platform.webhook.status':'line_settings','platform.webhook.check':'line_settings',
  'platform.frontdesk.get':'frontdesk','platform.frontdesk.history.list':'frontdesk',
  'platform.frontdesk.settings.save':'frontdesk_settings','platform.frontdesk.preferences.save':'frontdesk',
  'platform.frontdesk.rejection-settings.save':'frontdesk','platform.frontdesk.staff.save':'frontdesk',
  'platform.frontdesk.staff.batch':'frontdesk','platform.frontdesk.staff.delete':'frontdesk',
  'platform.notification-recipient.status':'notifications','platform.notification-recipient.begin':'notifications',
  'platform.notification-recipient.progress':'notifications','platform.notification-recipient.finish':'notifications',
  'platform.notification-recipient.revoke':'notifications',
  'platform.merchant-admin.list':'line_settings','platform.merchant-admin.review':'line_settings',
});
export function controlOperation(body) {
  if (body.action==='platform.notifications.test') return body.purpose==='admin'?'notifications':'line_settings';
  return Object.hasOwn(operations,body.action)?operations[body.action]:null;
}
export function backendControlSession(db, {actor,tenant,channel,issuedAt,account,operation}) {
  if (!operation || typeof db.withBackendHeaders!=='function') throw new PlatformError(403,'BUSINESS_FORBIDDEN','無法確認此商家的管理授權。');
  const headers={'x-platform-backend-actor':actor,'x-platform-backend-tenant':tenant,
    'x-platform-backend-channel':channel,'x-platform-backend-issued-at':issuedAt,
    'x-platform-backend-account':String(account),'x-platform-backend-action':operation};
  return db.withBackendHeaders(headers);
}
