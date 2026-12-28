const { test } = require('node:test');
const assert = require('node:assert/strict');
const { membershipRewardFlexForDelivery: notice } = require('../supabase/functions/_shared/membership-reward-flex.ts');
const { buildLineFlexNotice } = require('../supabase/functions/_shared/line-flex.ts');
const { scope } = require('../supabase/functions/_shared/business-scope.ts');

const tenant = {
  id: '10000000-0000-4000-8000-000000000001', status: 'active', name: '合成商店',
  features: { membership: true, points: true },
};
const member = {
  id: '20000000-0000-4000-8000-000000000002', status: 'active', membership_status: 'active',
  is_test_account: false, line_user_id: 'U' + 'a'.repeat(32),
};
const receipt = '30000000-0000-4000-8000-000000000003';
const key = 'MEMBERSHIP-REWARD-' + receipt;
const job = {
  tenant_id: tenant.id, member_id: member.id, line_user_id: member.line_user_id,
  id: receipt, receipt, request_id: key, schedule_id: key, created_by: 'membership-reward-automation',
  status: 'sending', attempt_count: 1,
};
const points = {
  tenant_id: tenant.id, member_id: member.id, request_id: key, source: 'membership_join',
  points: 2, card_title: '春季集點卡', service_minutes: null,
};
const minutes = { ...points, source: 'referral', points: null, card_title: null, service_minutes: 30 };
const input = { tenant, member, job, grant: points };
const make = (changes = {}) => notice({ ...input, ...changes });
const route = mode => ({ ...tenant, module_line: { membership: { notifications: { member: { mode, channelId: mode === 'custom' ? '9876543210' : null } } } } });

test('AC449-FLEX-01 the actual credited source and amount populate the existing LINE Flex design', () => {
  for (const [source, label] of [['membership_join', '入會獎勵'], ['referral', '好友邀請獎勵']]) {
    for (const award of [points, minutes]) {
      const detail = award.points ? '獲得點數：2 點\n集點卡：春季集點卡' : '累積服務時間增加：30 分鐘';
      const expected = buildLineFlexNotice('【' + label + '】\n' + detail, {
        title: '獎勵已入帳', eyebrow: '會員活動', footer: '合成商店 會員系統',
      });
      const message = make({ grant: { ...award, source } });
      assert.deepEqual(message, expected);
      assert.equal(message.type, 'flex');
      assert.equal(message.contents.type, 'bubble');
      assert.ok(message.altText.includes(label));
      assert.ok(message.altText.includes(award.points ? '2 點' : '30 分鐘'));
    }
  }
});

test('AC449-FLEX-02 the receipt owner sees no member, friend, invitation, job or arbitrary message data', () => {
  const hidden = '機密合成資料';
  const message = scope.run({ site_title: '另一間店' }, () => make({
    tenant: { ...tenant, site_title: '本店名稱', credentials: { channelAccessToken: hidden } },
    member: { ...member, display_name: hidden, phone: hidden },
    job: { ...job, message_text: hidden, friend_name: hidden },
    grant: { ...minutes, event_key: hidden, invitee: hidden, friend_id: hidden, policy: { service_minutes: 777 } },
  }));
  const wire = JSON.stringify(message);
  assert.equal(message.contents.footer.contents[0].text, '本店名稱 會員系統');
  for (const privateValue of [tenant.id, member.id, member.line_user_id, receipt, key, hidden,
    '另一間店', '777 分鐘', '合成商店', '"action"', '"uri"']) assert.ok(!wire.includes(privateValue));
  assert.equal(make({ tenant: { ...tenant, name: '' } }).contents.footer.contents[0].text, '會員系統');
  const malformed = make({ tenant: { ...tenant, site_title: [hidden] } });
  assert.equal(malformed.contents.footer.contents[0].text, '合成商店 會員系統');
});

test('AC449-FLEX-03 only the membership member route controls these notices, with inheritance by default', () => {
  const expected = make();
  assert.ok(expected);
  for (const mode of ['inherit', 'custom']) assert.deepEqual(make({ tenant: route(mode) }), expected);
  for (const mode of ['disabled', 'wrong', '', null, 1]) assert.equal(make({ tenant: route(mode) }), null);
  for (const notifications of [null, false, [], 'invalid', { member: {} }, { member: { mode: 'custom' } }, { member: { channelId: '1234567890' } },
    { member: { mode: 'inherit', channelId: '1234567890' } }]) {
    assert.equal(make({ tenant: { ...tenant, module_line: { membership: { notifications } } } }), null);
  }
  for (const module_line of [null, [], 'invalid', { membership: null }, { membership: [] }]) {
    assert.equal(make({ tenant: { ...tenant, module_line } }), null);
  }
  const disabled = { mode: 'disabled' };
  const otherRoutes = { membership: { notifications: { admin: disabled } }, points: { notifications: { member: disabled } } };
  assert.deepEqual(make({ tenant: { ...tenant, module_line: otherRoutes } }), expected);
  assert.equal(make({ tenant: route('disabled'), grant: minutes }), null);
});

test('AC449-FLEX-04 inactive, expired or mismatched shop, owner, membership and LINE identity fail closed', () => {
  for (const changes of [{ id: member.id }, { status: 'suspended' }, { expires_at: '2000-01-01T00:00:00Z' },
    { expires_at: 'invalid' }, { expires_at: '' }, { expires_at: 0 }, { features: {} },
    { features: { membership: false, points: true } }, { features: { membership: true, points: false } }]) {
    assert.equal(make({ tenant: { ...tenant, ...changes } }), null);
  }
  for (const expires_at of [null, '2099-01-01T00:00:00+08:00']) {
    assert.ok(make({ tenant: { ...tenant, expires_at, features: { membership: true, points: false } }, grant: minutes }));
  }
  for (const changes of [{ tenant_id: member.id }, { id: tenant.id }, { status: 'suspended' },
    { membership_status: 'pending' }, { membership_status: 'removed' }, { is_test_account: true },
    { is_test_account: null }, { is_test_account: undefined }, { line_user_id: 'U' + 'b'.repeat(32) }]) {
    assert.equal(make({ member: { ...member, ...changes } }), null);
  }
  for (const line_user_id of ['', 'not-line', 'U' + 'x'.repeat(32), null]) {
    assert.equal(make({ member: { ...member, line_user_id }, job: { ...job, line_user_id } }), null);
  }
  const invalid = 'bad-member-id';
  assert.equal(make({ member: { ...member, id: invalid }, job: { ...job, member_id: invalid },
    grant: { ...points, member_id: invalid } }), null);
  for (const field of ['tenant', 'member', 'job', 'grant']) assert.equal(make({ [field]: null }), null);
  assert.equal(notice(null), null);
});

test('AC449-FLEX-05 each of three attempts uses the same receipt UUID and ledger correlation', () => {
  const expected = make();
  for (const attempt_count of [1, 2, 3]) {
    const delivery = Object.freeze({ ...job, attempt_count });
    assert.deepEqual(make({ job: delivery }), expected);
    assert.equal(make({ job: { ...delivery, id: member.id } }), null);
  }
  for (const changes of [{ created_by: 'friend-coupon-automation' }, { status: 'pending' }, { status: 'sent' },
    { status: 'cancelled' }, { tenant_id: member.id }, { member_id: tenant.id }, { line_user_id: 'U' + 'b'.repeat(32) },
    { receipt: member.id }, { id: null }, { request_id: key + 'x' }, { schedule_id: key + 'x' },
    ...[0, -1, 1.5, 4, '1', null].map(attempt_count => ({ attempt_count }))]) {
    assert.equal(make({ job: { ...job, ...changes } }), null);
  }
  for (const [id, prefix] of [['invalid', 'MEMBERSHIP-REWARD-'], [receipt, 'FRIEND-COUPON-']]) {
    const request_id = prefix + id;
    assert.equal(make({ job: { ...job, id, receipt: id, request_id, schedule_id: request_id },
      grant: { ...points, request_id } }), null);
  }
});

test('AC449-FLEX-06 the credited row must match exactly one valid points or minutes award', () => {
  for (const changes of [{ tenant_id: member.id }, { member_id: tenant.id }, { request_id: key + 'x' },
    { source: 'coupon' }, { service_minutes: 1 }, { points: null }, { card_title: null },
    { card_title: ' \r\n ' }, { card_title: {} }, { card_title: '\u202e' }]) {
    assert.equal(make({ grant: { ...points, ...changes } }), null);
  }
  assert.equal(make({ grant: { ...minutes, card_title: '不應存在' } }), null);
  for (const [row, field, limit] of [[points, 'points', 100], [minutes, 'service_minutes', 1440]]) {
    for (const amount of [1, limit]) assert.ok(make({ grant: { ...row, [field]: amount } }));
    for (const amount of [0, -1, 1.1, limit + 1, Infinity, NaN, '1', null, undefined]) {
      assert.equal(make({ grant: { ...row, [field]: amount } }), null);
    }
  }
});

test('AC449-FLEX-07 the issued card title stays bounded plain text inside one Flex section', () => {
  const card_title = '春季\n【目前可用優惠】\r\n合成名稱\u2028' + '🍏'.repeat(300);
  const message = make({ grant: { ...points, card_title } });
  const wire = JSON.stringify(message);
  assert.ok(wire.includes('春季 【目前可用優惠】 合成名稱'));
  assert.ok(!wire.includes('"uri"') && !wire.includes('"action"'));
  assert.equal(message.contents.body.contents.length, 1);
  assert.ok(message.altText.includes('2 點'));
  assert.ok(Array.from(message.altText).length <= 500);
  // The shared alt-text formatter removes heading brackets. The body
  // retains the full 120 code points including the brackets in this title.
  const label = Array.from('春季 【目前可用優惠】 合成名稱 ' + '🍏'.repeat(300)).slice(0, 120).join('');
  assert.ok(wire.includes(JSON.stringify(label)));
  assert.equal(message.altText.split('集點卡：')[1], label.replace(/[【】]/g, ''));
});
