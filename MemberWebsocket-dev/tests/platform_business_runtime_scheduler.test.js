const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const migration = fs.readFileSync(path.resolve(__dirname, '../supabase/migrations/20261101040000_restore_platform_business_runtime.sql'),'utf8');
test('tenant scheduler recovery names only the tenant runtime and uses cron.alter_job',()=>{
  assert.match(migration, /platform-business-runtime/);
  assert.match(migration, /cron\.alter_job\s*\(/);
  assert.match(migration, /active\s*:=\s*true/);
  assert.doesNotMatch(migration, /cron\.alter_job\s*\([^;]*issue-fixed-tickets/s);
  assert.doesNotMatch(migration, /cron\.alter_job\s*\([^;]*dispatch-scheduled-grant-messages/s);
});
test('monitoring covers the business runtime schedule without exposing cron commands',()=>{
  assert.match(migration, /admin_e2e_automation_health/);
  assert.match(migration, /'platform-business-runtime',\s*interval\s*'5 minutes'/);
  assert.doesNotMatch(migration, /'command',\s*command/);
});

const grantSecretRecovery = fs.readFileSync(
  path.resolve(__dirname, '../supabase/migrations/20261201230000_restore_tenant_grant_dispatch_secret.sql'),
  'utf8',
);

test('AC-001: missing tenant grant-dispatch credentials are restored only in Vault using random bytes', () => {
  assert.match(grantSecretRecovery, /vault\.create_secret\s*\(/);
  assert.match(grantSecretRecovery, /extensions\.gen_random_bytes\s*\(\s*32\s*\)/);
  assert.match(grantSecretRecovery, /GRANT_MESSAGE_DISPATCH_SECRET/);
  assert.doesNotMatch(grantSecretRecovery, /(?:insert\s+into\s+public\.scheduled_grant_messages|update\s+public\.scheduled_grant_messages)/i);
  assert.doesNotMatch(grantSecretRecovery, /cron\.(?:schedule|alter_job|unschedule)\s*\(/i);
});

test('AC-002/003: restoration preserves usable secrets and fails closed for invalid ones', () => {
  assert.match(grantSecretRecovery, /if\s+exists\s*\([\s\S]*?from\s+vault\.secrets/i);
  assert.match(grantSecretRecovery, /from\s+vault\.decrypted_secrets/i);
  assert.match(grantSecretRecovery, /raise\s+exception\s+'GRANT_DISPATCH_SECRET_INVALID'/i);
  assert.match(grantSecretRecovery, /raise\s+exception\s+'GRANT_DISPATCH_SECRET_RESTORE_FAILED'/i);
});
