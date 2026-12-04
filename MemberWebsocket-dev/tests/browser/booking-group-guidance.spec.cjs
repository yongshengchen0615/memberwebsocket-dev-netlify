const { test, expect } = require('playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('mobile group booking scrolls expanded technician field into view and highlights missing services', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.setContent(`<!doctype html><html lang="zh-Hant"><body>
    <section id="appointmentPanel" class="booking-selection-modal">
      <div class="booking-selection-modal-card">
        <div class="booking-selection-modal-heading">預約</div>
        <div class="booking-selection-modal-body">
          <fieldset class="service-picker-fieldset"><legend>可選預約項目</legend><div id="servicePicker"></div></fieldset>
          <fieldset class="selected-service-fieldset"><legend>目前選擇</legend><div id="selectedServiceList"></div></fieldset>
          <div id="selectionSummary" class="hidden"></div>
          <div id="formMessage" class="hidden"></div>
          <input id="bookingDate" value="">
          <div class="fixture-tail" aria-hidden="true"></div>
        </div>
      </div>
    </section>
  </body></html>`);
  await page.addStyleTag({ content: read('booking/group-booking.css') });
  await page.addStyleTag({ content: read('booking/service-category-picker.css') });
  await page.addStyleTag({ content: `
    body { margin: 0; font-family: system-ui, sans-serif; }
    #appointmentPanel { width: min(100%, 390px); margin: 0 auto; }
    .booking-selection-modal-heading { padding: 20px; height: 48px; }
    .booking-selection-modal-body { height: 280px; overflow-y: auto; padding: 12px; border: 1px solid #bbb; }
    .service-picker-fieldset { min-height: 280px; }
    .fixture-tail { height: 550px; }
    .hidden { display: none; }
  ` });
  await page.evaluate(() => {
    window.BookingServiceTypeColor = { slot: () => 0 };
    if (!window.crypto.randomUUID) {
      window.crypto.randomUUID = () => '50000000-0000-4000-8000-000000000001';
    }
    window.BookingSystem = {
      request: async (_config, _type, _token, action) => action === 'user.booking.group.bootstrap'
        ? {
          settings: { maxPartySize: 3, primaryTechnicianId: 'tech-1' },
          technicians: [{ technicianId: 'tech-1', name: '主要技師', isActive: true }],
          bookingGroups: {},
        }
        : {
          settings: {}, bookings: [],
          services: [{ serviceId: 'service-1', title: '測試服務', durationMinutes: 40, priceAmount: 800, isActive: true }],
        },
      clientError: (code, message) => Object.assign(new Error(message), { code }),
    };
    window.fetch = async () => new Response(JSON.stringify({
      ok: true, data: {
        settings: { maxPartySize: 3, primaryTechnicianId: 'tech-1' },
        technicians: [{ technicianId: 'tech-1', name: '主要技師', isActive: true }],
        bookingGroups: {},
      },
    }), { status: 200 });
  });
  await page.addScriptTag({ content: read('booking/service-category-picker.js') });
  await page.addScriptTag({ content: read('booking/group-booking.js') });
  await page.evaluate(async () => {
    document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true }));
    await BookingSystem.request(
      { supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' },
      'member', 'fixture-token', 'user.booking.bootstrap',
    );
    const addPerson = document.querySelector('.participant-add-button');
    if (!addPerson) throw new Error('Expected inline add-participant button');
    addPerson.click();
  });

  const first = page.locator('.participant-card[data-participant-index="0"]');
  const second = page.locator('.participant-card[data-participant-index="1"]');
  const warning = second.locator('.participant-item-warning');
  await expect(second).toHaveAttribute('open', '');
  await expect(first).not.toHaveAttribute('open', '');
  await expect(warning).toBeHidden();
  // Adding opens the new participant; switching back must keep the earlier card reachable.
  await first.locator('summary').evaluate((element) => element.click());
  await expect(first).toHaveAttribute('open', '');
  await expect(second).not.toHaveAttribute('open', '');

  // AC-004: switching to the first participant brings their technician selector into view.
  // The upper bound alone falsely passes when the element is scrolled above the viewport.
  // Wait for the actual layout result from the requestAnimationFrame scroll, not a timer.
  await expect.poll(async () => first.evaluate((card) => {
    const container = document.querySelector('.booking-selection-modal-body')?.getBoundingClientRect();
    const summary = card.querySelector('summary')?.getBoundingClientRect();
    const technician = card.querySelector('.participant-technician-field')?.getBoundingClientRect();
    if (!container || !summary || !technician) return false;
    const summaryOffset = summary.top - container.top;
    return summaryOffset >= -1 && summaryOffset < 25
      && technician.top >= container.top && technician.top < container.bottom;
  })).toBe(true);
  const firstTechnician = await first.locator('.participant-technician-field').boundingBox();
  const firstContainer = await page.locator('.booking-selection-modal-body').boundingBox();
  expect(firstTechnician.y).toBeGreaterThanOrEqual(firstContainer.y);
  expect(firstTechnician.y).toBeLessThan(firstContainer.y + firstContainer.height);

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('booking:selection-changed', {
    detail: { items: [{ serviceId: 'service-1', quantity: 1 }] },
  })));
  await expect(warning).toBeVisible();
  await expect(warning).toHaveText('還未選擇預約項目');
  expect(await warning.evaluate((element) => getComputedStyle(element).fontSize)).not.toBe('16px');
  expect(await warning.evaluate((element) => getComputedStyle(element).color)).toBe('rgb(156, 61, 49)');

  const container = page.locator('.booking-selection-modal-body');
  const summary = second.locator('summary');
  await page.evaluate(() => {
    const container = document.querySelector('.booking-selection-modal-body');
    const summary = document.querySelector('.participant-card[data-participant-index="1"] > summary');
    const bounds = container.getBoundingClientRect();
    container.scrollTop += summary.getBoundingClientRect().top - (bounds.bottom - 55);
  });
  const before = await summary.evaluate((element) => {
    const parent = document.querySelector('.booking-selection-modal-body');
    return element.getBoundingClientRect().top - parent.getBoundingClientRect().top;
  });
  expect(before).toBeGreaterThan(140);

  // Native click without Playwright's automatic pre-click scrolling.
  await summary.evaluate((element) => element.click());
  await expect(second).toHaveAttribute('open', '');
  // A negative summary offset is not "in view". Include the technician in the
  // same sampled layout so an early poll cannot pass before the scroll finishes.
  await expect.poll(async () => second.evaluate((card) => {
    const container = document.querySelector('.booking-selection-modal-body')?.getBoundingClientRect();
    const summary = card.querySelector('summary')?.getBoundingClientRect();
    const technician = card.querySelector('.participant-technician-field')?.getBoundingClientRect();
    if (!container || !summary || !technician) return false;
    const summaryOffset = summary.top - container.top;
    return summaryOffset >= -1 && summaryOffset < 20
      && technician.top >= container.top && technician.top < container.bottom;
  })).toBe(true);
  const technician = second.locator('.participant-technician-field');
  const fieldBox = await technician.boundingBox();
  const containerBox = await container.boundingBox();
  expect(fieldBox.y).toBeGreaterThanOrEqual(containerBox.y);
  expect(fieldBox.y).toBeLessThan(containerBox.y + containerBox.height);

  // AC-007: add a service using a keyboard. The old button is removed
  // during the real participant re-render; the new fieldset legend is live.
  await second.locator('.service-category-trigger').click();
  const add = second.getByRole('button', { name: /增加 測試服務/ });
  await add.focus();
  const legend = second.locator('.service-picker-fieldset > legend');
  const offset = () => legend.evaluate(node => node.getBoundingClientRect().top -
    node.closest('.booking-selection-modal-body').getBoundingClientRect().top);
  expect(await offset()).toBeLessThan(0);
  await add.press('Enter');
  await expect(second.locator('.participant-item-warning')).toBeHidden();
  await expect(second.locator('.selected-service-item')).toContainText('測試服務');
  await expect(second).toHaveAttribute('open', '');
  await expect(first).not.toHaveAttribute('open', '');
  await expect(legend).toHaveText('可選預約項目');
  await expect(legend).toBeFocused();
  await expect.poll(offset).toBeGreaterThanOrEqual(0);
  await expect.poll(offset).toBeLessThan(24);
  expect(errors).toEqual([]);
});


test('each booking participant retains one tinted surface across nested content on mobile and desktop', async ({ page }) => {
  await page.setContent(`<!doctype html><html lang="zh-Hant" data-theme="light"><body>
    <section id="bookingView">
      <div id="appointmentPanel">
        <div class="participant-card-list">
          ${Array.from({ length: 10 }, (_, index) => `
            <details class="participant-card" data-participant-index="${index}" open>
              <summary>第${index + 1}位預約人</summary>
              <div class="participant-card-body">
                <label class="participant-technician-field">預約技師
                  <select><option>現場安排</option></select>
                </label>
                <fieldset class="service-picker-fieldset">
                  <legend>可選預約項目</legend>
                  <section class="service-info service-type-group service-type-color-0">
                    <strong>身體</strong><div class="service-picker">
                      <div class="service-choice">身體按摩 <button class="service-add-button" type="button">增加</button></div>
                    </div>
                  </section>
                </fieldset>
                <fieldset class="selected-service-fieldset">
                  <legend>目前選擇</legend>
                  <div class="selected-service-item">已選按摩</div>
                </fieldset>
                <label class="participant-note-field">個別備註
                  <textarea aria-label="個別備註"></textarea>
                </label>
              </div>
            </details>`).join('')}
        </div>
      </div>
    </section>
  </body></html>`);
  // The real booking page loads these sheets in this relative order. Later
  // global theme/mobile rules must not bring back white participant panels.
  for (const sheet of [
    'booking/styles.css',
    'booking/member-booking-format.css',
    'booking/group-booking.css',
    'theme.css',
    'experience.css',
    'booking/booking-mobile.css',
  ]) await page.addStyleTag({ content: read(sheet) });

  for (const theme of ['light', 'dark']) {
    await page.locator('html').evaluate((node, value) => { node.dataset.theme = value; }, theme);
    for (const width of [390, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      // Theme.css transitions button color during mode switches. Assert the
      // fully settled foreground, not an intermediate animation frame.
      // Poll real computed styles instead of guessing a sleep duration.
      await expect.poll(async () => page.locator('.participant-card').first().evaluate((card) => (
        getComputedStyle(card.querySelector('.service-add-button')).color === getComputedStyle(card).color
      ))).toBe(true);
      const surfaces = await page.locator('.participant-card').evaluateAll((cards) => cards.map((card) => {
        const color = (node) => getComputedStyle(node).backgroundColor;
        const selectors = [
          'summary',
          '.participant-card-body',
          '.service-picker-fieldset',
          '.selected-service-fieldset',
          '.service-info.service-type-group',
          '.service-choice',
          '.selected-service-item',
          '.participant-technician-field select',
          '.participant-note-field textarea',
        ];
        return {
          card: color(card),
          accentRgb: getComputedStyle(card).getPropertyValue('--participant-rgb').trim(),
          nested: selectors.map((selector) => ({ selector, color: color(card.querySelector(selector)) })),
          serviceBorder: getComputedStyle(card.querySelector('.service-info.service-type-group')).borderLeftColor,
          groupTopBorder: getComputedStyle(card.querySelector('.service-info.service-type-group')).borderTopColor,
          choiceBorder: getComputedStyle(card.querySelector('.service-choice')).borderTopColor,
          chosenBorder: getComputedStyle(card.querySelector('.selected-service-item')).borderTopColor,
          actionBackground: color(card.querySelector('.service-add-button')),
          actionForeground: getComputedStyle(card.querySelector('.service-add-button')).color,
          cardForeground: getComputedStyle(card).color,
        };
      }));
      expect(surfaces).toHaveLength(10);
      expect(new Set(surfaces.map((surface) => surface.card)).size,
        `${theme} ${width}px: each booking participant needs an identifiable tint`).toBe(10);
      for (const surface of surfaces) {
        expect(surface.card.startsWith('rgb(') || surface.card.startsWith('rgba(')).toBe(true);
        expect(surface.card).not.toBe('rgb(255, 255, 255)');
        const alphaText = surface.card.match(/,\s*([\d.]+)\)$/)?.[1];
        expect(alphaText, `${theme} ${width}px: tint must use transparent RGB`).toBeTruthy();
        const alpha = Number(alphaText);
        expect(alpha, 'Card tint should remain visible without dominating the interface')
          .toBeGreaterThanOrEqual(theme === 'light' ? 0.10 : 0.16);
        expect(alpha, 'Card tint should be a soft wash instead of a saturated block')
          .toBeLessThanOrEqual(theme === 'light' ? 0.17 : 0.25);
        const accent = surface.accentRgb.split(/\s+/).map(Number);
        expect(accent).toHaveLength(3);
        expect(accent.every((channel) => Number.isInteger(channel))).toBe(true);
        expect(Math.max(...accent) - Math.min(...accent),
          'Participant accent colors should share a muted, coherent saturation range')
          .toBeLessThanOrEqual(75);
        const competing = surface.nested.filter((entry) => entry.color !== 'rgba(0, 0, 0, 0)');
        expect(competing, `${theme} ${width}px: all participant surfaces must stay unfilled`)
          .toEqual([]);
        // Booking options follow the participant's hue, while only the narrow
        // service-type left rule retains the category's original accent.
        const rgbChannels = (value) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
        for (const optionColor of [
          surface.groupTopBorder, surface.choiceBorder, surface.chosenBorder, surface.actionBackground,
        ]) {
          expect(rgbChannels(optionColor), `${theme} ${width}px: booking option mismatches participant palette`)
            .toEqual(accent);
        }
        expect(surface.serviceBorder, 'The category accent must remain separate')
          .not.toBe(surface.groupTopBorder);
        expect(surface.actionForeground, 'Action text must match the participant foreground')
          .toBe(surface.cardForeground);
      }
    }
  }
});


for (const width of [390, 1280]) {
  test('AC-SELF-GENDER-' + width + ': self appointment inherits membership title, friends use their own gender', async ({page}) => {
    await page.setViewportSize({width,height:850});
    await page.setContent(`<!doctype html><html lang="zh-Hant"><body>
      <section id="bookingView">
        <fieldset class="service-picker-fieldset"><legend>預約項目</legend></fieldset>
        <fieldset class="selected-service-fieldset"><legend>已選項目</legend></fieldset>
        <section id="friendsPanel"><select id="friendBookingRecipient">
          <option value="">本人</option><option value="FRIEND001">好友</option>
        </select></section>
        <div id="selectionSummary"></div>
        <input id="bookingDate" value="">
      </section></body></html>`);
    await page.addStyleTag({content:read('booking/group-booking.css')});
    await page.evaluate(() => {
      window.__friendCode = '';
      // Inline about:blank fixtures can lack secure-context randomUUID; production LIFF uses HTTPS.
      if (!window.crypto.randomUUID) window.crypto.randomUUID = () => '50000000-0000-4000-8000-000000000001';
      window.BookingServiceTypeColor = {slot:()=>0};
      window.MemberFriends = {selected:()=>window.__friendCode,syncBookingVisibility:()=>{}};
      window.BookingSystem = {
        request: async (_config,_type,_token,action) => action === 'user.booking.group.bootstrap'
          ? {settings:{maxPartySize:2,primaryTechnicianId:'tech-m',requirePrimaryTechnician:false},
              technicians:[
                {technicianId:'tech-m',name:'男技師',gender:'male',isActive:true},
                {technicianId:'tech-f',name:'女技師',gender:'female',isActive:true},
              ],
              serviceTypeRules:[{serviceType:'Care',femaleRequiresFemaleTechnician:true}],bookingGroups:{}}
          : {settings:{},bookings:[],services:[
              {serviceId:'care-1',serviceType:'Care',title:'保養',durationMinutes:60,priceAmount:800,isActive:true,femaleRequiresFemaleTechnician:true},
              {serviceId:'care-2',serviceType:'Care',title:'同類型不限技師項目',durationMinutes:60,priceAmount:800,isActive:true,femaleRequiresFemaleTechnician:false},
            ]},
        showNotice:()=>{},
      };
    });
    await page.addScriptTag({content:read('booking/group-booking.js')});
    await page.evaluate(async () => {
      document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
      await BookingSystem.request({},'member','token','user.booking.bootstrap');
      window.dispatchEvent(new CustomEvent('booking:selection-changed',{
        detail:{items:[{serviceId:'care-1',quantity:1}]},
      }));
      window.dispatchEvent(new CustomEvent('booking:member-loaded',{
        detail:{profile:{salutation:'ms'}},
      }));
    });
    const card=page.locator('.participant-card[data-participant-index="0"]');
    await expect(card.locator('.participant-gender-profile-notice')).toContainText('小姐');
    await expect(card.locator('.participant-gender-field select')).toHaveCount(0);
    await expect(card.locator('.participant-technician-field option[value="tech-m"]')).toHaveCount(0);
    await expect(card.locator('.participant-technician-field option[value="tech-f"]')).toHaveCount(1);
    const onsite=card.locator('.participant-technician-field option[value=""]');
    await expect(onsite).toHaveText('現場安排女技師');
    await expect(onsite).toBeEnabled();
    await expect(card.locator('.participant-technician-field select')).toHaveValue('');
    expect(await page.evaluate(() => BookingGroupUI.missingItemsHint())).toBe('');
    await expect(page.locator('#selectionSummary')).toContainText('預約技師：現場安排女技師');

    // Two services in the same category can now differ. An explicit
    // unrestricted item overrides legacy payload category rules during rollout.
    const selectPrimaryItem=serviceId=>page.evaluate(serviceId=>window.dispatchEvent(new CustomEvent('booking:selection-changed',
      {detail:{items:[{serviceId,quantity:1}]}})),serviceId);
    await selectPrimaryItem('care-2');
    await expect(card.locator('.participant-technician-field option[value="tech-m"]')).toHaveCount(1);
    await expect(onsite).toHaveText('現場安排');
    await selectPrimaryItem('care-1');
    await expect(card.locator('.participant-technician-field option[value="tech-m"]')).toHaveCount(0);
    await expect(onsite).toHaveText('現場安排女技師');

    // The second participant used to be blocked with 「請選擇可服務的女性技師」.
    await page.locator('.participant-add-button').click();
    const second=page.locator('.participant-card[data-participant-index="1"]');
    await second.locator('.participant-gender-field select').selectOption('female');
    await second.locator('.service-add-button').first().click();
    await expect(second.locator('.selected-service-item')).toHaveCount(1);
    await expect(second.locator('.participant-technician-field option[value=""]')).toHaveText('現場安排女技師');
    await expect(second.locator('.participant-technician-field option[value=""]')).toBeEnabled();
    await expect(second.locator('.participant-technician-field select')).toHaveValue('');
    expect(await page.evaluate(() => BookingGroupUI.missingItemsHint())).toBe('');

    await page.evaluate(() => {
      window.__friendCode='FRIEND001';
      const select=document.getElementById('friendBookingRecipient');
      select.value='FRIEND001';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await expect(card.locator('.participant-gender-profile-notice')).toHaveCount(0);
    const friendGender=card.locator('.participant-gender-field select');
    await expect(friendGender).toHaveValue('');
    // Adding the second person collapsed the first card. Reopen it before interacting.
    await card.locator('summary').click();
    await expect(card).toHaveAttribute('open', '');
    await friendGender.selectOption('female');
    await expect(friendGender).toHaveValue('female');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('booking:member-loaded',{detail:{profile:{salutation:'mr'}}})));
    await expect(friendGender).toHaveValue('female');
    await page.evaluate(() => {
      window.__friendCode='';
      const select=document.getElementById('friendBookingRecipient');
      select.value='';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await expect(card.locator('.participant-gender-profile-notice')).toContainText('先生');
    await expect(card.locator('.participant-gender-field select')).toHaveCount(0);
    await expect(card.locator('.participant-technician-field option[value="tech-m"]')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}
