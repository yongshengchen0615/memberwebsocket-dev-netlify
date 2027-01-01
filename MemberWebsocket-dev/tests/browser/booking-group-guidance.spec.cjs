const { test, expect } = require('playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

async function mountGroupGuidance(page,hasFriends=false) {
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
  await page.addStyleTag({content:read('booking/required-scroll.css')});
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
  await page.evaluate((hasFriends) => {
    const companionFriends=hasFriends?[{id:'20000000-0000-4000-8000-000000000002',name:'合成同行好友',gender:'female'}]:[];
    window.BookingServiceTypeColor = { slot: () => 0 };
    if (!window.crypto.randomUUID) {
      window.crypto.randomUUID = () => '50000000-0000-4000-8000-000000000001';
    }
    window.BookingSystem = {
      request: async (_config, _type, _token, action) => action === 'user.booking.group.bootstrap'
        ? {
          settings: { maxPartySize: 3, primaryTechnicianId: 'tech-1' },
          technicians: [{ technicianId: 'tech-1', name: '主要技師', isActive: true }],
          bookingGroups: {},companionFriends,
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
        bookingGroups: {},companionFriends,
      },
    }), { status: 200 });
  },hasFriends);
  await page.addScriptTag({ content: read('booking/service-category-picker.js') });
  await page.addScriptTag({ content: read('booking/required-scroll.js') });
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

  return errors;
}

test('mobile group booking scrolls expanded technician field into view and highlights missing services', async ({ page }) => {
  const errors=await mountGroupGuidance(page);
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
  await expect(second.locator('.participant-technician-field select')).toBeDisabled();
  await expect(second.locator('.service-category-trigger')).toBeDisabled();
  await second.locator('.participant-gender-field select').selectOption('female');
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
  // A guest can clear their gender after selecting a service; the existing
  // selection is retained while further edits are gated.
  await second.locator('.participant-gender-field select').selectOption('');
  await expect(second.locator('.selected-service-item')).toContainText('測試服務');
  const rebound=container.locator('.booking-required-scroll-notice');
  async function scrollPast(field) {
    await field.evaluate(node=>{
      const scroller=node.closest('.booking-selection-modal-body');
      scroller.scrollTop+=node.getBoundingClientRect().top-scroller.getBoundingClientRect().top-45;
    });
    const box=await container.boundingBox();
    await page.mouse.move(box.x+25,box.y+90);
    await page.waitForTimeout(275);
    await page.mouse.wheel(0,420);
  }
  await scrollPast(second.locator('.participant-gender-field'));
  await expect(rebound).toHaveText(/第一位.*請選擇性別/);
  await expect(first).toHaveAttribute('open','');
  await first.locator('.participant-gender-field select').selectOption('male');
  await expect(rebound).toHaveCount(0);
  await second.locator('summary').evaluate(el=>el.click());
  await expect(second).toHaveAttribute('open','');
  await scrollPast(second.locator('.participant-gender-field'));
  await expect(rebound).toHaveText(/第二位.*請選擇性別/);
  await expect(second.locator('.participant-gender-field')).toHaveClass(/booking-required-field-outline/);
  await second.locator('.participant-gender-field select').selectOption('female');
  await expect(rebound).toHaveCount(0);
  await second.locator('.selected-service-item .selected-service-remove').click();
  await scrollPast(second.locator('.service-picker-fieldset'));
  await expect(rebound).toHaveText(/第二位.*請選擇服務項目/);
  await first.locator('summary').evaluate(el=>el.click());
  await expect(rebound).toHaveCount(0);
  await first.locator('.participant-gender-field select').selectOption('male');
  // Latest member rule: in a group as well as solo, the first primary
  // selection is fixed. An unavailable primary must not be replaced by a companion.
  const fixed=first.locator('.participant-technician-field select');
  await expect(fixed).toBeDisabled();
  await expect(fixed).toHaveValue('tech-1');
  await expect(first.locator('summary strong')).toContainText('本人');
  await expect(rebound).toHaveCount(0);
  expect(errors).toEqual([]);
});


test('AC-COMPANION-GENDER-SCROLL — ordinary companion with eligible friends rebounds to gender, never optional friend',async({page})=>{
  const errors=await mountGroupGuidance(page,true);
  const first=page.locator('.participant-card[data-participant-index="0"]'),second=page.locator('.participant-card[data-participant-index="1"]');
  await first.locator('summary').evaluate(el=>el.click());
  await expect(first).toHaveAttribute('open','');
  await first.locator('.participant-gender-field select').selectOption('male');
  await expect(first.locator('.participant-technician-field select')).toBeDisabled();
  await expect(first.locator('.participant-technician-field select')).toHaveValue('tech-1');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:'service-1',quantity:1}]}})));
  await second.locator('summary').evaluate(el=>el.click());
  await expect(second).toHaveAttribute('open','');
  const optional=second.locator('.participant-friend-field'),gender=second.locator('.participant-gender-field');
  await expect(optional.locator('select')).toHaveValue('');
  await expect(optional.locator('option')).toHaveText(['一般同行者','合成同行好友']);
  await expect(gender.locator('select')).toHaveValue('');
  const container=page.locator('.booking-selection-modal-body');
  await gender.evaluate(node=>{
    const scroller=node.closest('.booking-selection-modal-body');
    scroller.scrollTop+=node.getBoundingClientRect().top-scroller.getBoundingClientRect().top-45;
  });
  const box=await container.boundingBox();
  await page.mouse.move(box.x+25,box.y+90);
  await page.waitForTimeout(275);
  await page.mouse.wheel(0,420);
  const rebound=container.locator('.booking-required-scroll-notice');
  await expect(rebound).toHaveText(/第二位.*請選擇性別/);
  await expect(gender).toHaveClass(/booking-required-field-outline/);
  await expect(optional).not.toHaveClass(/booking-required-field-outline/);
  await expect(optional.locator('select')).toHaveValue('');
  await gender.locator('select').selectOption('female');
  await expect(rebound).toHaveCount(0);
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
    'booking/required-scroll.css',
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
  test('AC-SELF-GENDER-' + width + ': self selection is visible, and companions retain their independent gender', async ({page}) => {
    await page.setViewportSize({width,height:850});
    await page.setContent(`<!doctype html><html lang="zh-Hant"><body>
      <section id="bookingView">
        <fieldset class="service-picker-fieldset"><legend>預約項目</legend></fieldset>
        <fieldset class="selected-service-fieldset"><legend>已選項目</legend></fieldset>
        <div id="selectionSummary"></div>
        <input id="bookingDate" value="">
      </section></body></html>`);
    await page.addStyleTag({content:read('booking/group-booking.css')});
    await page.addStyleTag({content:read('booking/required-scroll.css')});
    await page.evaluate(() => {
      // Inline about:blank fixtures can lack secure-context randomUUID; production LIFF uses HTTPS.
      if (!window.crypto.randomUUID) window.crypto.randomUUID = () => '50000000-0000-4000-8000-000000000001';
      window.BookingServiceTypeColor = {slot:()=>0};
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
    const selfGender=card.locator('.participant-gender-field select');
    await expect(selfGender).toHaveValue('female');
    await expect(selfGender).toBeDisabled();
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

    // A member-profile refresh must never replace the companion's separate choice.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('booking:member-loaded',{detail:{profile:{salutation:'mr'}}})));
    await expect(selfGender).toHaveValue('male');
    await expect(selfGender).toBeDisabled();
    await expect(second.locator('.participant-gender-field select')).toHaveValue('female');
    await expect(page.locator('#friendBookingRecipient')).toHaveCount(0);
    await expect(card.locator('.participant-technician-field option[value="tech-m"]')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}

test('downward user scrolling rebounds only when an applicable unfinished field leaves the modal', async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.setContent(`<!doctype html><html lang="zh-Hant"><body>
    <section id="appointmentPanel" role="dialog">
     <div class="booking-selection-modal-body" tabindex="0">
      <div style="height:45px"></div><label id="gender">性別<select aria-label="性別"><option></option><option value="female">女性</option></select></label>
      <label id="technician">技師<select aria-label="技師"><option value="">現場安排</option></select></label>
      <fieldset id="services"><legend>服務項目</legend><button id="pick" type="button">增加</button></fieldset>
      <textarea aria-label="選填備註"></textarea><div style="height:850px"></div>
     </div>
    </section>
  </body></html>`);
  await page.addStyleTag({content:`
   .booking-selection-modal-body{height:220px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;}
   label,fieldset{display:block;min-height:62px;margin:0;padding:4px;}
   .booking-required-scroll-notice{margin:0;min-height:24px;}
  `});
  await page.addScriptTag({content:read('booking/required-scroll.js')});
  await page.evaluate(()=>{
   const scroller=document.querySelector('.booking-selection-modal-body');
   const fields=[['gender','請選擇性別'],['services','請選擇服務項目']];
   const complete=new Set();
   const guard=BookingRequiredScroll.install(scroller,()=>fields
     .filter(([id])=>!complete.has(id))
     .map(([id,message])=>({element:document.getElementById(id),message})));
   document.querySelector('#gender select').addEventListener('change',()=>{complete.add('gender');guard.refresh();});
   document.querySelector('#pick').addEventListener('click',()=>{complete.add('services');guard.refresh();});
  });
  const body=page.locator('.booking-selection-modal-body');
  const notice=body.locator('.booking-required-scroll-notice');
  await body.evaluate(e=>{e.scrollTop=280;});
  await expect.poll(()=>body.evaluate(e=>e.scrollTop)).toBe(280);
  await expect(notice).toHaveCount(0);
  await page.mouse.move(180,100);await page.mouse.wheel(0,-280);
  await expect.poll(()=>body.evaluate(e=>e.scrollTop)).toBe(0);
  await expect(notice).toHaveCount(0);
  await page.mouse.wheel(0,310);
  await expect(notice).toHaveText('請選擇性別');
  expect(await notice.evaluate(n=>n.getBoundingClientRect().top>=n.parentElement.getBoundingClientRect().top)).toBe(true);
  const afterGenderReturn=await body.evaluate(e=>e.scrollTop);
  await body.evaluate(el=>el.addEventListener('wheel',()=>{
    requestAnimationFrame(()=>requestAnimationFrame(()=>{el.dataset.secondWheelSettled='true';}));
  },{once:true}));
  await page.mouse.wheel(0,310);
  await expect(body).toHaveAttribute('data-second-wheel-settled','true');
  await expect.poll(()=>body.evaluate(el=>el.scrollTop)).toBe(afterGenderReturn);
  await expect(notice).toHaveText('請選擇性別');
  await body.getByLabel('性別').selectOption('female');
  await expect(notice).toHaveCount(0);
  await body.evaluate(e=>{e.scrollTop=92;});
  await expect.poll(()=>body.evaluate(e=>e.scrollTop)).toBe(92);
  await page.waitForTimeout(275); // start a separate wheel gesture after the settled scroll
  await page.mouse.wheel(0,280);
  await expect(notice).toHaveText('請選擇服務項目');
  await page.getByRole('button',{name:'增加'}).click();
  await expect(notice).toHaveCount(0);
  await body.evaluate(e=>{e.scrollTop=90;});
  await page.waitForTimeout(275);
  await page.mouse.wheel(0,435);
  await expect.poll(()=>body.evaluate(e=>e.scrollTop)).toBeGreaterThan(370);
  await expect(notice).toHaveCount(0);
});

for(const nativeScrollEnd of [true,false])
test('native touch scroll returns to an unfinished service, including resize/focus guard (scrollend='+nativeScrollEnd+')', async ({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:720},hasTouch:true,isMobile:true,deviceScaleFactor:1});
  const page=await context.newPage();
  try {
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
      <section id="appointmentPanel" role="dialog">
        <div id="scroller" style="height:320px;overflow-y:auto;overscroll-behavior:contain">
          <div style="height:55px"></div><fieldset id="service" style="height:85px"><legend>服務項目</legend></fieldset>
          <input aria-label="選填"><div style="height:900px"></div>
        </div>
      </section>`);
    await page.addScriptTag({content:read('booking/required-scroll.js')});
    await page.evaluate(useScrollEnd=>{
      const scroller=document.querySelector('#scroller');
      const add=scroller.addEventListener.bind(scroller);
      if(!useScrollEnd)scroller.addEventListener=(name,...args)=>{if(name!=='scrollend')add(name,...args);};
      BookingRequiredScroll.install(scroller,()=>[{element:document.querySelector('#service'),message:'請選擇服務項目'}]);
    },nativeScrollEnd);
    const note=page.locator('.booking-required-scroll-notice');
    await page.getByRole('textbox',{name:'選填'}).focus();
    await page.setViewportSize({width:390,height:615});
    await page.locator('#scroller').evaluate(e=>{e.scrollTop=260;});
    await expect(note).toHaveCount(0);
    await page.locator('#scroller').evaluate(e=>{document.activeElement.blur();e.scrollTop=0;});
    const cdp=await context.newCDPSession(page);
    const touch=async(type,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:220,y,id:1}]:[]});
    await touch('touchStart',285);
    for(const y of [255,215,166,109,45])await touch('touchMove',y);
    await expect(note).toHaveText('請選擇服務項目'); // The finger is still on the screen.
    await touch('touchEnd');
    await expect(note).toHaveText('請選擇服務項目');
    await expect(note).toBeInViewport();
  }finally{await context.close();}
});

test('required-field return follows the actual booking stylesheet after a desktop/mobile change', async ({page})=>{
  await page.setViewportSize({width:1024,height:700});
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <section id="appointmentPanel" class="booking-selection-modal" role="dialog">
      <div class="booking-selection-modal-card"><div class="booking-selection-modal-heading">預約</div>
        <div class="booking-selection-modal-body">
          <label id="gender" style="display:block;height:70px">性別</label><div style="height:1100px"></div>
        </div><div class="booking-selection-modal-footer">下一步</div>
      </div>
    </section>`);
  for(const file of ['calendar-flow.css','booking-mobile.css','group-booking.css','required-scroll.css'])await page.addStyleTag({content:read('booking/'+file)});
  await page.addScriptTag({content:read('booking/required-scroll.js')});
  await page.evaluate(()=>{
    window.guard=BookingRequiredScroll.installBookingDialog(document.querySelector('.booking-selection-modal-body'),
      ()=>[{element:document.querySelector('#gender'),message:'請選擇性別'}]);
  });
  const modal=page.locator('.booking-selection-modal-card');
  const body=page.locator('.booking-selection-modal-body');
  const notice=page.locator('.booking-required-scroll-notice');
  await expect(modal).toHaveCSS('overflow-y','auto');
  await expect(body).toHaveCSS('overflow-y','visible');
  await page.locator('#gender').hover();
  await page.mouse.wheel(0,440);
  await expect(notice).toHaveText('請選擇性別');
  await expect(notice).toBeInViewport();
  await page.setViewportSize({width:390,height:720});
  await expect(notice).toHaveCount(0);
  await expect(body).toHaveCSS('overflow-y','auto');
  await body.evaluate(e=>{e.scrollTop=0;});
  await page.locator('#gender').hover();
  await page.mouse.wheel(0,440);
  await expect(notice).toHaveText('請選擇性別');
  await expect(notice).toBeInViewport();
  await expect(notice).toHaveAttribute('aria-atomic','true');
  await expect(notice).toHaveCSS('font-weight','800');
  await expect(notice).toHaveCSS('border-inline-start-style','solid');
  await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
  await expect(notice).toHaveCSS('background-color','rgb(56, 37, 9)');
});

test('touch returns during late momentum before it settles and rejects unrelated scrolling', async ({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:720},hasTouch:true,isMobile:true,deviceScaleFactor:1});
  const page=await context.newPage();
  try {
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <section id="appointmentPanel"><div id="scroller" style="height:320px;overflow:auto">
        <fieldset id="service" style="height:490px"><legend>服務項目</legend></fieldset><div style="height:950px"></div>
      </div></section>`);
    await page.addScriptTag({content:read('booking/required-scroll.js')});
    await page.evaluate(()=>{
      const scroller=document.querySelector('#scroller');
      // The platform emits scroll at a variable cadence. Drive deterministic
      // compositor-equivalent offsets below and verify the no-scrollend path.
      const add=scroller.addEventListener.bind(scroller);
      scroller.addEventListener=(name,...args)=>{if(name!=='scrollend') add(name,...args);};
      window.guard=BookingRequiredScroll.install(scroller,()=>[
        {element:document.querySelector('#service'),message:'請選擇服務項目'},
      ]);
      scroller.addEventListener('touchmove',()=>{window.lastTouchMove=performance.now();},{passive:true});
    });
    const cdp=await context.newCDPSession(page);
    const send=(type,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:200,y,id:1}]:[]});
    await send('touchStart',245);
    await send('touchMove',225);
    await send('touchMove',203);
    await send('touchEnd');
    const duringFling=await page.evaluate(()=>new Promise(resolve=>{
      const scroller=document.querySelector('#scroller');
      const initial=scroller.scrollTop;
      const start=performance.now();
      const frames=[];
      const noteSelector='.booking-required-scroll-notice';
      let crossingTime=null;
      const noticeObserver=new MutationObserver(() => {
        if(document.querySelector(noteSelector)&&crossingTime===null)crossingTime=performance.now();
      });
      noticeObserver.observe(scroller,{childList:true,subtree:true});
      function next(now) {
        const progress=Math.min(1,(now-start)/720);
        const target=initial+(560-initial)*progress;
        scroller.scrollTop=target;
        if (target>=520 && progress<1)frames.push(crossingTime!==null);
        if(progress<1)requestAnimationFrame(next);
        else {
          noticeObserver.disconnect();
          resolve({seenWhileScrolling:frames.some(Boolean),age:now-window.lastTouchMove});
        }
      }
      requestAnimationFrame(next);
    }));
    expect(duringFling.age).toBeGreaterThan(350);
    expect(duringFling.seenWhileScrolling).toBe(true);
    const notice=page.locator('.booking-required-scroll-notice');
    await expect(notice).toHaveText('請選擇服務項目');
    await expect(notice).toBeInViewport();
    await page.evaluate(()=>{guard.clear();document.querySelector('#scroller').scrollTop=0;});
    await send('touchStart',245);
    await send('touchMove',222);
    await page.waitForTimeout(100); // finish without a fling
    await send('touchEnd');
    await page.waitForTimeout(250); // the fallback expires touch intent before unrelated programmatic scrolling
    await page.locator('#scroller').evaluate(e=>{e.scrollTop=530;});
    await expect.poll(()=>page.locator('#scroller').evaluate(e=>e.scrollTop)).toBe(530);
    await expect(notice).toHaveCount(0);
  }finally{await context.close();}
});

test('a touch fling expands an initially offscreen collapsed guest before scrolling settles', async ({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:720},hasTouch:true,isMobile:true,deviceScaleFactor:1});
  const page=await context.newPage();
  try {
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <div id="scroller" style="height:300px;overflow:auto;overflow-anchor:none">
        <div style="height:395px"></div>
        <details id="guest"><summary>第三位預約人</summary><label id="gender">性別</label></details>
        <div style="height:1200px"></div>
      </div>`);
    await page.addScriptTag({content:read('booking/required-scroll.js')});
    await page.evaluate(()=>{
      const scroller=document.querySelector('#scroller'),guest=document.querySelector('#guest');
      const add=scroller.addEventListener.bind(scroller);
      scroller.addEventListener=(type,...args)=>{if(type!=='scrollend')add(type,...args);};
      const field={element:document.querySelector('#gender'),message:'第三位預約人：請選擇性別'};
      const collapsed={element:guest.querySelector('summary'),reveal:()=>{
        guest.open=true;
        return field;
      }};
      BookingRequiredScroll.install(scroller,()=>[guest.open?field:collapsed]);
    });
    const cdp=await context.newCDPSession(page);
    const send=(type,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:175,y,id:1}]:[]});
    await send('touchStart',240);
    await send('touchMove',220);
    await send('touchMove',198);
    const aboveFold=await page.locator('#guest summary').evaluate(summary=>
      summary.getBoundingClientRect().top>document.querySelector('#scroller').getBoundingClientRect().bottom);
    expect(aboveFold).toBe(true);
    await send('touchEnd');
    // Drive sampled momentum offsets while keeping the actual touch intent.
    // Never reach the scroll limit and do not send a second gesture.
    const outcome=await page.evaluate(()=>new Promise(resolve=>{
      const scroller=document.querySelector('#scroller'),guest=document.querySelector('#guest');
      const initial=scroller.scrollTop,start=performance.now();
      function advance(now){
        const progress=Math.min(1,(now-start)/700);
        if(guest.open||progress===1){
          resolve({opened:guest.open,beforeEnd:progress<1,inView:scroller.scrollTop<scroller.scrollHeight-scroller.clientHeight-100});
          return;
        }
        scroller.scrollTop=initial+(570-initial)*progress;
        requestAnimationFrame(advance);
      }
      requestAnimationFrame(advance);
    }));
    expect(outcome).toEqual({opened:true,beforeEnd:true,inView:true});
    await expect(page.locator('.booking-required-scroll-notice')).toHaveText('第三位預約人：請選擇性別');
    await expect(page.locator('.booking-required-scroll-notice')).toBeInViewport();
  }finally{await context.close();}
});

test('member onsite option requires the right service, guest and merchant setting',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.setContent(`<main id="appointmentPanel"><div class="booking-selection-modal-body">
   <fieldset class="service-picker-fieldset"><div id="servicePicker"></div></fieldset>
   <fieldset class="selected-service-fieldset"><div id="selectedServiceList"></div></fieldset>
   <div id="selectionSummary"></div><div id="formMessage"></div><input id="bookingDate" value="2099-03-01">
 </div></main>`);
 await page.evaluate(()=>{
  if (!window.crypto.randomUUID) window.crypto.randomUUID = () => '50000000-0000-4000-8000-000000000001';
  window.onsiteAllowed=true;window.onsiteGeneral=false;window.femaleActive=true;window.groupCalls=[];
  window.BookingServiceTypeColor={slot:()=>0};
  window.BookingSystem={
   clientError:(code,message)=>Object.assign(new Error(message),{code}),showNotice:()=>{},
   request:async(_config,_role,_token,action,payload)=>{
    if(action==='user.booking.group.bootstrap')return {
     settings:{maxPartySize:3,requirePrimaryTechnician:false,allowMemberOnsiteFemale:window.onsiteAllowed,allowMemberOnsiteGeneral:window.onsiteGeneral},
     technicians:[
      {technicianId:'woman',name:'女技師 10 號',gender:'female',isActive:window.femaleActive},
      {technicianId:'man',name:'男技師 11 號',gender:'male',isActive:true},
      {technicianId:'unspecified',name:'未設定性別技師',gender:'unspecified',isActive:true},
     ],bookingGroups:{},
    };
    if(action==='user.booking.bootstrap')return {bookings:[],settings:{},services:[
     {serviceId:'restricted',title:'限定項目',durationMinutes:30,isActive:true,femaleRequiresFemaleTechnician:true},
     {serviceId:'general',title:'一般項目',durationMinutes:30,isActive:true,femaleRequiresFemaleTechnician:false},
    ]};
    window.groupCalls.push({action,payload});
    return {slots:[]};
   },
  };
 });
 await page.addScriptTag({content:read('booking/group-booking.js')});
 await page.evaluate(()=>{
  document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
  window.loadFixture=()=>BookingSystem.request({},'member','fixture','user.booking.bootstrap');
  window.selectFixture=(serviceId)=>window.dispatchEvent(new CustomEvent('booking:selection-changed',{detail:{items:[{serviceId,quantity:1}]}}));
  window.askSlots=(serviceId)=>BookingSystem.request({},'member','fixture','user.booking.slots',{items:serviceId?[{serviceId,quantity:1}]:[],bookingDate:'2099-03-01'});
  window.tryCreate=async(serviceId)=>{
   try {
    await BookingSystem.request({},'member','fixture','user.booking.create',{items:[{serviceId,quantity:1}],bookingDate:'2099-03-01',startAt:'2099-03-01T02:00:00Z'});
    return null;
   } catch(error) { return error.code; }
  };
  return window.loadFixture();
 });
 const gender=page.getByRole('combobox',{name:'第一位預約性別'});
 const tech=page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select');
 await gender.selectOption('female');
 // Assert the real select option, not the unrelated scroll prompt or slot status.
 await expect(tech.locator('option[value=""]')).toHaveText('請選擇技師');
 await tech.click();
 await expect(tech.locator('option')).not.toContainText(['請先選擇預約項目']);
 await tech.press('Escape');
 await tech.selectOption('woman');
 await expect(tech).toHaveValue('woman');
 await expect(tech.locator('option[value="woman"]')).toHaveText('女技師 10 號（女）');
 await expect(tech.locator('option[value="man"]')).toHaveText('男技師 11 號（男）');
 await expect(tech.locator('option[value="unspecified"]')).toHaveText('未設定性別技師');
 await tech.selectOption('');
 await page.evaluate(()=>window.selectFixture('general'));
 await expect(tech.locator('option[value="onsite"]')).toHaveCount(0);
 await page.evaluate(()=>{
  window.dispatchEvent(new CustomEvent('booking:selection-changed',{detail:{items:[]}}));
  window.onsiteGeneral=true;
  return window.loadFixture();
 });
 await expect(tech.locator('option[value="onsite"]')).toHaveText('現場安排');
 await expect(tech).toHaveValue('');
 await tech.selectOption('onsite');
 const noService=await page.evaluate(()=>window.groupCalls.length);
 await page.evaluate(()=>window.askSlots(undefined));
 expect(await page.evaluate(()=>window.groupCalls.length)).toBe(noService);
 await page.evaluate(()=>window.selectFixture('general'));
 await expect(tech).toHaveValue('onsite');
 await page.evaluate(()=>window.askSlots('general'));
 expect(await page.evaluate(()=>window.groupCalls.at(-1).payload.participants[0])).toMatchObject({technicianId:null,gender:'female'});
 await gender.selectOption('male');
 await gender.selectOption('female');
 await page.evaluate(()=>window.selectFixture('restricted'));
 await expect(tech.locator('option[value="onsite"]')).toHaveText('現場安排女技師');
 await expect(tech.locator('option[value="man"]')).toHaveCount(0);
 await expect(tech).toHaveValue('onsite');
 await expect(page.locator('#selectionSummary')).toContainText('現場安排女技師');
 await page.evaluate(()=>window.askSlots('restricted'));
 expect(await page.evaluate(()=>window.groupCalls.at(-1).payload.participants[0])).toMatchObject({technicianId:null,gender:'female'});
 await gender.selectOption('male');
 await expect(tech.locator('option[value="onsite"]')).toHaveText('現場安排');
 await gender.selectOption('female');
 await expect(tech).toHaveValue('');
 await tech.selectOption('onsite');
 await page.evaluate(()=>{window.onsiteAllowed=false;window.femaleActive=false;return window.loadFixture();});
 await expect(tech.locator('option')).toHaveText('無法預約');
 const before=await page.evaluate(()=>window.groupCalls.length);
 expect(await page.evaluate(()=>BookingGroupUI.missingItemsHint())).toContain('沒有可服務的女性技師，無法預約');
 expect(await page.evaluate(()=>BookingGroupUI.practiceGuide())).toMatchObject({index:0,field:'technician',status:'unavailable',reason:expect.stringContaining('沒有可服務的女性技師，無法預約')});
 await page.evaluate(()=>window.askSlots('restricted'));
 expect(await page.evaluate(()=>window.tryCreate('restricted'))).toBe('BOOKING_ONSITE_UNAVAILABLE');
 expect(await page.evaluate(()=>window.groupCalls.length)).toBe(before);
 await page.evaluate(()=>{window.femaleActive=true;return window.loadFixture();});
 await tech.selectOption('woman');
 await page.evaluate(()=>window.askSlots('restricted'));
 expect(await page.evaluate(()=>window.groupCalls.at(-1).payload.participants[0].technicianId)).toBe('woman');
 await page.evaluate(()=>{window.onsiteAllowed=true;return window.loadFixture();});
 await tech.selectOption('onsite');
 await page.locator('.participant-add-button').click();
 const second=page.locator('.participant-card[data-participant-index="1"]');
 await second.locator('.participant-gender-field select').selectOption('female');
 const secondTech=second.locator('.participant-technician-field select');
 await expect(secondTech.locator('option[value=""]')).toHaveText('請選擇技師');
 await expect(secondTech.locator('option[value="onsite"]')).toHaveText('現場安排');
 await secondTech.selectOption('onsite');
 await second.getByRole('button',{name:'第二位預約增加 一般項目'}).click();
 await expect(tech.locator('option[value="onsite"]')).toHaveText('現場安排女技師');
 await expect(secondTech).toHaveValue('onsite');
 await expect(secondTech.locator('option[value="onsite"]')).toHaveText('現場安排');
 await page.evaluate(()=>window.askSlots('restricted'));
 expect(await page.evaluate(()=>window.groupCalls.at(-1).payload.participants)).toMatchObject([
  {technicianId:null,gender:'female',items:[{serviceId:'restricted'}]},
  {technicianId:null,gender:'female',items:[{serviceId:'general'}]},
 ]);
 await page.locator('.participant-add-button').click();
 const third=page.locator('.participant-card[data-participant-index="2"]');
 await third.locator('.participant-gender-field select').selectOption('female');
 const thirdTech=third.locator('.participant-technician-field select');
 await thirdTech.selectOption('onsite');
 await third.getByRole('button',{name:'第三位預約增加 限定項目'}).click();
 await expect(thirdTech).toHaveValue('onsite');
 await expect(thirdTech.locator('option:checked')).toHaveText('現場安排女技師');
 await expect(secondTech.locator('option:checked')).toHaveText('現場安排');
 await expect(tech.locator('option:checked')).toHaveText('現場安排女技師');
 await page.evaluate(()=>window.askSlots('restricted'));
 expect(await page.evaluate(()=>window.groupCalls.at(-1).payload.participants)).toMatchObject([
  {technicianId:null,gender:'female',items:[{serviceId:'restricted'}]},
  {technicianId:null,gender:'female',items:[{serviceId:'general'}]},
  {technicianId:null,gender:'female',items:[{serviceId:'restricted'}]},
 ]);
 const slotGuests=await page.evaluate(()=>window.groupCalls.at(-1).payload.participants);
 expect(await page.evaluate(()=>window.tryCreate('restricted'))).toBeNull();
 expect(await page.evaluate(()=>window.groupCalls.at(-1))).toMatchObject({
  action:'user.booking.group.create',payload:{participants:slotGuests},
 });
 await page.evaluate(()=>{window.onsiteGeneral=false;return window.loadFixture();});
 await expect(tech).toHaveValue('onsite');
 await expect(secondTech.locator('option[value="onsite"]')).toHaveCount(0);
});

test('required primary leaves applicable onsite choices for other guests and explains how to unlock them',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.setContent('<main id="appointmentPanel"><div class="booking-selection-modal-body"><fieldset class="service-picker-fieldset"><div id="servicePicker"></div></fieldset><fieldset class="selected-service-fieldset"><div id="selectedServiceList"></div></fieldset><div id="selectionSummary"></div><div id="formMessage"></div><input id="bookingDate" value="2099-03-01"></div></main>');
 await page.evaluate(()=>{
  if(!crypto.randomUUID) crypto.randomUUID=()=> '50000000-0000-4000-8000-000000000001';
  window.BookingServiceTypeColor={slot:()=>0};
  window.groupCalls=[];
  window.BookingSystem={showNotice:()=>{},request:async(_c,_r,_t,action,payload)=>{
   if(action==='user.booking.group.bootstrap')return {settings:{
    maxPartySize:3,requirePrimaryTechnician:true,primaryTechnicianId:'primary',
    allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:true,
   },technicians:[{technicianId:'primary',name:'指定技師',gender:'male',isActive:true},{technicianId:'other',name:'其他技師',gender:'male',isActive:true}],bookingGroups:{}};
   if(action==='user.booking.bootstrap')return {settings:{},bookings:[],services:[
    {serviceId:'ordinary',title:'一般項目',durationMinutes:30,isActive:true,femaleRequiresFemaleTechnician:false},
    {serviceId:'restricted',title:'限定項目',durationMinutes:30,isActive:true,femaleRequiresFemaleTechnician:true},
   ]};
   window.groupCalls.push({action,payload});
   return {slots:[]};
  }};
 });
 await page.addScriptTag({content:read('booking/group-booking.js')});
 await page.evaluate(async()=>{
  document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
  await BookingSystem.request({},'member','fixture','user.booking.bootstrap');
  window.dispatchEvent(new CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:'ordinary',quantity:1}]}}));
 });
 const guest=i=>page.locator(`.participant-card[data-participant-index="${i}"]`);
 const tech=i=>guest(i).locator('.participant-technician-field select');
 const gender=i=>guest(i).locator('.participant-gender-field select');
 await gender(0).selectOption('male');
 const showRoster=ids=>page.evaluate(technicianIds=>window.dispatchEvent(new CustomEvent(
  'booking:date-technicians-updated',{detail:{date:'2099-03-01',technicianIds}})),ids);
 const loadMember=id=>page.evaluate(lineUserId=>window.dispatchEvent(new CustomEvent(
  'booking:member-loaded',{detail:{profile:{lineUserId,salutation:'mr'}}})),id);
 await loadMember('first-fixture');
 await showRoster(null);
 await expect(tech(0)).not.toHaveValue('primary');
 await showRoster(['other']);
 await expect(tech(0)).toHaveValue('');
 // The first guest gets the default only if the primary is on this day's roster.
 await showRoster(['primary','other']);
 await expect(tech(0)).toHaveValue('primary');
 await expect(tech(0).locator('option[value="onsite"]')).toHaveCount(0);
 // Authorization lifecycle: no inherited default after switching or ending access.
 await loadMember('second-fixture');
 await expect(tech(0)).toHaveValue('');
 await showRoster(['primary','other']);
 await expect(tech(0)).toHaveValue('primary');
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('member:access-ended')));
 await loadMember('third-fixture');
 await expect(tech(0)).toHaveValue('');
 await showRoster(['primary','other']);
 await expect(tech(0)).toHaveValue('primary');
 // Both solo and group keep the member's primary locked.
 await expect(tech(0)).toBeDisabled();
 await page.locator('.participant-add-button').click();
 await gender(1).selectOption('male');
 await expect(tech(1).locator('option[value="onsite"]')).toHaveText('現場安排');
 await expect(tech(0)).toBeDisabled();
 await expect(tech(0)).toHaveValue('primary');
 await expect(guest(0).locator('summary strong')).toContainText('本人');
 await expect(tech(1).locator('option[value="primary"]')).toHaveJSProperty('disabled',true);
 await guest(1).getByRole('button',{name:'第二位預約增加 一般項目'}).click();
 await tech(1).selectOption('other');
 await page.locator('.participant-add-button').click();
 await gender(2).selectOption('female');
 await expect(tech(2).locator('option[value="onsite"]')).toHaveText('現場安排');
 await tech(2).selectOption('onsite');
 await guest(2).getByRole('button',{name:'第三位預約增加 限定項目'}).click();
 await expect(tech(2).locator('option:checked')).toHaveText('現場安排女技師');
 await expect(tech(1)).toHaveValue('other');
 await expect(tech(0)).toHaveValue('primary');
 await page.evaluate(()=>BookingSystem.request({},'member','fixture','user.booking.slots',{
  items:[{serviceId:'ordinary',quantity:1}],bookingDate:'2099-03-01',
 }));
 const expected=[
  {technicianId:'primary',gender:'male',items:[{serviceId:'ordinary'}]},
  {technicianId:'other',gender:'male',items:[{serviceId:'ordinary'}]},
  {technicianId:null,gender:'female',items:[{serviceId:'restricted'}]},
 ];
 expect(await page.evaluate(()=>window.groupCalls.at(-1))).toMatchObject({
  action:'user.booking.group.slots',payload:{participants:expected},
 });
 await page.evaluate(()=>BookingSystem.request({},'member','fixture','user.booking.create',{
  items:[{serviceId:'ordinary',quantity:1}],bookingDate:'2099-03-01',startTime:'13:30',
 }));
 expect(await page.evaluate(()=>window.groupCalls.at(-1))).toMatchObject({
  action:'user.booking.group.create',payload:{participants:expected},
 });
 // Losing the required primary's actual roster availability must disable
 // booking and remove guest onsite options, not move the primary to a companion.
 await showRoster(['other']);
 await expect(tech(0)).toHaveValue('');
 await expect(tech(0)).toBeDisabled();
 await expect(tech(2)).toHaveValue('');
 await expect(tech(0).locator('option[value="onsite"]')).toHaveCount(0);
 await expect(tech(2).locator('option[value="onsite"]')).toHaveCount(0);
 const invalid=await page.evaluate(async()=>{
  const before=window.groupCalls.length;
  try{
   await BookingSystem.request({},'member','fixture','user.booking.create',{
    items:[{serviceId:'ordinary',quantity:1}],bookingDate:'2099-03-01',startTime:'13:30',
   });
  }catch(e){return {code:e.code,calls:window.groupCalls.length-before};}
  return null;
 });
 expect(invalid).toEqual({code:'BOOKING_PRIMARY_TECHNICIAN_REQUIRED',calls:0});
});

for (const preferred of [false,true]) test((preferred?'AC518: promote only the available preference – ':'')+'dated member technician roster hides those on leave and replaces a stale choice with the same name',async({page})=>{
 await page.setContent('<main id="appointmentPanel"><div class="booking-selection-modal-body"><fieldset class="service-picker-fieldset"><div id="servicePicker"></div></fieldset><fieldset class="selected-service-fieldset"><div id="selectedServiceList"></div></fieldset><div id="selectionSummary"></div><div id="formMessage"></div><input id="bookingDate" value="2099-03-01"></div></main>');
 await page.evaluate(preferred=>{
  window.BookingServiceTypeColor={slot:()=>0};
  window.BookingSystem={showNotice:()=>{},request:async(_c,_r,_t,action)=>action==='user.booking.group.bootstrap'?{
   settings:{maxPartySize:2,requirePrimaryTechnician:false,primaryTechnicianId:'primary'},
   technicians:[{technicianId:'primary',name:'主要',gender:'male',isActive:true},
    {technicianId:'manual-off',name:'同名技師',gender:'male',isActive:true},
    {technicianId:'manual-on',name:'同名技師',gender:'male',isActive:true,...(preferred?{preferred:true}:{})}],bookingGroups:{}
  }:{settings:{},services:[],bookings:[]}};
 },preferred);
 await page.addScriptTag({content:read('booking/group-booking.js')});
 await page.evaluate(async()=>{
  document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
  await BookingSystem.request({},'member','test','user.booking.bootstrap');
  window.setDatedRoster=(date,technicianIds)=>{
   document.getElementById('bookingDate').value=date;
   window.dispatchEvent(new CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds}}));
  };
  window.setDatedRoster('2099-03-01',['primary','manual-on']);
 });
 const picker=page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select');
 await expect(picker.locator('option[value="primary"]')).toHaveCount(1);
 await expect(picker.locator('option[value="manual-on"]')).toHaveCount(1);
 await expect(picker.locator('option[value="manual-off"]')).toHaveCount(0);
 if(preferred){
  await expect(picker.locator('optgroup[label="常預約技師"] option')).toHaveCount(1);
  await expect(picker.locator('optgroup[label="常預約技師"] option')).toHaveAttribute('value','manual-on');
  await expect(picker).toHaveValue('');
  await picker.selectOption('primary');
  await expect(picker).toHaveValue('primary');
 }
 const reloads=await page.evaluate(()=>{
  let count=0;
  document.getElementById('bookingDate').addEventListener('change',()=>{count++;});
  window.setDatedRoster('2099-03-01',null);
  const pending=count;
  window.setDatedRoster('2099-03-01',['primary','manual-on']);
  const resolved=count;
  window.setDatedRoster('2099-03-01',['primary','manual-on']);
  return [pending,resolved,count];
 });
 expect(reloads).toEqual([0,1,1]);
 await picker.selectOption('manual-on');
 await page.evaluate(()=>window.setDatedRoster('2099-03-02',['primary','manual-off']));
 await expect(picker).toHaveValue('');
 await expect(picker.locator('option[value="manual-on"]')).toHaveCount(0);
 await expect(picker.locator('option[value="manual-off"]')).toHaveCount(1);
 await expect(picker.locator('optgroup')).toHaveCount(0);
});

for (const [grouped,missing,jumpToGuest] of [
 [false,'service'],[false,'time'],[true,'service'],[true,'gender'],[true,'technician'],
 [true,'gender',2],[true,'technician',3],
]) {
 test(jumpToGuest
  ? `one fast downward scroll catches offscreen collapsed guest ${jumpToGuest} above the bottom`
  : `missing required booking field opens only its guest and outlines the required field (${grouped?'two guests':'one guest'}, ${missing})`,async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:grouped?'no-preference':'reduce'});
  await page.setContent(`<section id="appointmentPanel" class="booking-selection-modal">
    <div class="booking-selection-modal-card"><div class="booking-selection-modal-body">
    <fieldset class="service-picker-fieldset"><legend>可選預約項目</legend><div id="servicePicker"></div></fieldset>
    <fieldset class="selected-service-fieldset"><div id="selectedServiceList"></div></fieldset>
    <div id="selectionSummary"></div><div id="formMessage"></div>
    <fieldset class="slot-fieldset" style="min-height:100px"><legend>可預約時間</legend><div id="slotGrid"></div></fieldset>
    <input id="bookingDate" value="2099-03-01"><div style="height:950px"></div></div></div></section>`);
  await page.addStyleTag({content:read('booking/group-booking.css')});
  await page.addStyleTag({content:read('booking/required-scroll.css')});
  await page.addStyleTag({content:`.booking-selection-modal-body{max-height:295px;overflow:auto;margin:18px}.service-picker-fieldset{min-height:100px}`});
  await page.evaluate(()=>{
    window.BookingServiceTypeColor={slot:()=>0};
    window.BookingSystem={showNotice:()=>{},request:async(_cfg,_type,_token,action)=>action==='user.booking.group.bootstrap'?
      {settings:{maxPartySize:3,requirePrimaryTechnician:false,allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:false},
       technicians:[{technicianId:'one',name:'一號',isActive:true},{technicianId:'two',name:'二號',isActive:true}],bookingGroups:{}}:
      {settings:{},bookings:[],slots:[],services:[{serviceId:'sample',title:'測試服務',isActive:true,durationMinutes:30}]}};
    if(!crypto.randomUUID)crypto.randomUUID=()=> '50000000-0000-4000-8000-000000000001';
  });
  for(const name of ['booking/required-scroll.js','booking/group-booking.js'])await page.addScriptTag({content:read(name)});
  await page.evaluate(async()=>{
    document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
    await BookingSystem.request({},'member','fixture','user.booking.bootstrap');
  });
  const cards=page.locator('#participantCardList .participant-card'),first=cards.nth(0),target=cards.nth(jumpToGuest?jumpToGuest-1:grouped?1:0);
  await first.locator('.participant-gender-field select').selectOption('male');
  await first.locator('.participant-technician-field select').selectOption('one');
  if(missing==='time')await page.evaluate(()=>{
    window.dispatchEvent(new CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:'sample',quantity:1}]}}));
    const grid=document.getElementById('slotGrid');
    const button=document.createElement('button');
    button.className='slot-button';
    button.textContent='15:00';
    button.setAttribute('aria-pressed','false');
    button.onclick=()=>{
      button.setAttribute('aria-pressed','true');
      window.BookingGroupUI.refreshRequiredFields();
    };
    grid.append(button);
  });
  if(grouped){
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:'sample',quantity:1}]}})));
    await page.locator('.participant-add-button').click();
    if(jumpToGuest===3){
      const second=cards.nth(1);
      await second.locator('.participant-gender-field select').selectOption('female');
      await second.locator('.participant-technician-field select').selectOption('two');
      await second.getByRole('button',{name:/增加 測試服務/}).click();
      await page.locator('.participant-add-button').click();
    }
    if(missing==='gender'){
      await expect(target.locator('.participant-technician-field select')).toBeDisabled();
      await expect(target.getByRole('button',{name:/增加 測試服務/})).toBeDisabled();
    }else{
      await target.locator('.participant-gender-field select').selectOption('male');
      if(missing!=='technician')await target.locator('.participant-technician-field select').selectOption('two');
      if(missing!=='service')await target.getByRole('button',{name:/增加 測試服務/}).click();
    }
    await first.locator('summary').evaluate(el=>el.click());
    await expect(target).not.toHaveAttribute('open','');
    // Wait for the manual card switch's smooth scroll. Otherwise under load
    // its pending frame can move the anchor again before the wheel gesture.
    await expect.poll(()=>first.locator('summary').evaluate(el=>{
      const panel=el.closest('.booking-selection-modal-body');
      const offset=el.getBoundingClientRect().top-panel.getBoundingClientRect().top;
      return offset>=-1 && offset<20;
    })).toBe(true);
  }
  const anchor=missing==='time'?page.locator('.slot-fieldset'):target.locator(grouped?'summary':'.service-picker-fieldset');
  const scroller=page.locator('.booking-selection-modal-body');
  const notice=scroller.locator('.booking-required-scroll-notice');
  await anchor.evaluate((el,jump)=>{
    const scroller=el.closest('.booking-selection-modal-body');
    scroller.scrollTo({top:scroller.scrollTop+el.getBoundingClientRect().top-scroller.getBoundingClientRect().top-(jump?scroller.clientHeight+40:45),behavior:'instant'});
  },Boolean(jumpToGuest));
  await expect.poll(()=>anchor.evaluate((el,jump)=>{
    const panel=el.closest('.booking-selection-modal-body');
    const offset=el.getBoundingClientRect().top-panel.getBoundingClientRect().top;
    const expected=jump?panel.clientHeight+40:45;
    return Math.abs(offset-expected)<5;
  },Boolean(jumpToGuest))).toBe(true);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(notice).toHaveCount(0);
  const rect=await scroller.boundingBox();
  await page.mouse.move(rect.x+26,rect.y+140);
  if(jumpToGuest)await scroller.evaluate(panel=>{
    window.bookingCrossingOffsets=[];
    panel.addEventListener('scroll',()=>window.bookingCrossingOffsets.push({top:panel.scrollTop,max:panel.scrollHeight-panel.clientHeight}),{passive:true});
  });
  await page.mouse.wheel(0,jumpToGuest?560:410);
  if(jumpToGuest){
    await expect.poll(()=>page.evaluate(()=>window.bookingCrossingOffsets.length)).toBeGreaterThan(0);
    expect(await page.evaluate(()=>window.bookingCrossingOffsets.every(({top,max})=>top<max-100))).toBe(true);
  }
  await expect(target).toHaveAttribute('open','');
  const message={time:'請選擇預約時間',service:'請選擇服務項目',gender:'請選擇性別',technician:'請選擇技師'};
  await expect((missing==='time'?scroller:target).locator('.booking-required-scroll-notice')).toContainText(message[missing]);
  if(grouped)await expect(first).not.toHaveAttribute('open','');
  if(jumpToGuest===3){
    const second=cards.nth(1);
    await expect(second).not.toHaveAttribute('open','');
    await expect(second.locator('.participant-gender-field select')).toHaveValue('female');
    await expect(second.locator('.participant-technician-field select')).toHaveValue('two');
  }
  const field=missing==='time'?anchor:target.locator({service:'.service-picker-fieldset',gender:'.participant-gender-field',technician:'.participant-technician-field'}[missing]);
  await expect(field).toHaveClass(/booking-required-field-outline/);
  await expect(scroller.locator('.booking-required-field-outline')).toHaveCount(1);
  expect(await field.evaluate(el=>getComputedStyle(el).animationName)).toBe(grouped?'booking-required-field-pulse':'none');
  await expect.poll(()=>notice.evaluate(el=>{
    const rect=el.getBoundingClientRect(),scroller=el.closest('.booking-selection-modal-body').getBoundingClientRect();
    return rect.top>=scroller.top&&rect.bottom<=scroller.bottom;
  })).toBe(true);
  if(missing==='time'){
    await page.getByRole('button',{name:'15:00'}).click();
  }else if(missing==='gender'){
    await target.locator('.participant-gender-field select').selectOption('male');
  }else if(missing==='technician'){
    await target.locator('.participant-technician-field select').selectOption('two');
  }else if(grouped){
    await target.getByRole('button',{name:/增加 測試服務/}).click();
  }else{
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:'sample',quantity:1}]}})));
  }
  await expect(notice).toHaveCount(0);
  await expect(scroller.locator('.booking-required-field-outline')).toHaveCount(0);
 });
}


for (const missing of ['gender','technician']) {
  test(`adding a service cannot bypass an earlier unselected ${missing}`, async ({page}) => {
    await page.setContent(`<section id="appointmentPanel">
      <div id="scroller" style="height:210px;overflow:auto">
        <div style="height:60px"></div>
        <div id="gender" style="height:60px">性別</div>
        <div id="technician" style="height:60px">技師</div>
        <div style="height:450px"></div><button id="later">增加服務</button>
        <div style="height:850px"></div>
      </div></section>`);
    await page.addScriptTag({content:read('booking/required-scroll.js')});
    await page.evaluate(missing=>{
      const scroller=document.querySelector('#scroller'), control=document.querySelector('#'+missing);
      let serviceMissing=true;
      const guard=BookingRequiredScroll.install(scroller,()=>[
        {element:control,message:missing==='gender'?'請選擇性別':'請選擇技師'},
        ...(serviceMissing?[{element:document.querySelector('#later'),message:'請選擇服務項目'}]:[]),
      ]);
      document.querySelector('#later').onclick=()=>{serviceMissing=false;guard.refresh();};
    },missing);
    const body=page.locator('#scroller'), notice=body.locator('.booking-required-scroll-notice');
    await page.getByRole('button',{name:'增加服務'}).click();
    await expect.poll(()=>body.evaluate((el,id)=>document.getElementById(id).getBoundingClientRect().bottom<el.getBoundingClientRect().top,missing)).toBe(true);
    await expect(notice).toHaveCount(0);
    const rect=await body.boundingBox();
    await page.mouse.move(rect.x+25,rect.y+150);
    await page.mouse.wheel(0,420);
    await expect(notice).toHaveText(missing==='gender'?'請選擇性別':'請選擇技師');
    await expect(notice).toBeInViewport();
    await body.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await expect.poll(()=>body.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)).toBe(0);
    await expect(notice).not.toBeInViewport();
    // At the bottom the browser cannot generate a further scroll event.
    // A genuine downward attempt must still return to the same missing field.
    await page.mouse.wheel(0,300);
    await expect(notice).toBeInViewport();
  });
}

test('opening or using the technician select dismisses a stale service prompt without skipping the next real scroll', async ({page})=>{
  await page.setContent(`<section id="appointmentPanel">
    <div id="scroller" style="height:270px;overflow:auto">
      <label class="participant-technician-field">技師
        <select><option value="a">甲技師</option><option value="b">乙技師</option></select>
      </label><fieldset id="services" class="service-picker-fieldset" style="height:100px"><legend>服務</legend></fieldset>
      <div style="height:800px"></div>
    </div></section>`);
  await page.addScriptTag({content:read('booking/required-scroll.js')});
  await page.evaluate(()=>{
    BookingRequiredScroll.install(document.querySelector('#scroller'),()=>[
      {element:document.querySelector('#services'),message:'請選擇服務項目'},
    ]);
  });
  const body=page.locator('#scroller'), notice=body.locator('.booking-required-scroll-notice');
  const picker=page.getByRole('combobox',{name:'技師'});
  const rect=await body.boundingBox();
  await page.mouse.move(rect.x+230,rect.y+160);
  await page.mouse.wheel(0,420);
  await expect(notice).toHaveText('請選擇服務項目');
  await picker.click();
  await expect(notice).toHaveCount(0);
  await picker.press('ArrowDown');
  await picker.press('Enter');
  await expect(notice).toHaveCount(0);
  await page.mouse.move(rect.x+230,rect.y+165);
  await page.mouse.wheel(0,420);
  await expect(notice).toHaveText('請選擇服務項目');
});

test('AC-STORE-NAME-007: new booking preview uses the current name and history keeps the booked name',async({page})=>{
 const storeId='00000000-0000-4000-8000-000000000010';
 await page.setContent('<main id="appointmentPanel"><div id="servicePicker"></div><div id="selectedServiceList"></div><div id="selectionSummary"></div><div id="formMessage"></div><input id="bookingDate" value="2099-03-01"></main><div id="old-booking"></div>');
 await page.evaluate(storeId=>{
  window.BookingSystem={showNotice:()=>{},request:async(_c,_r,_t,action)=>action==='user.booking.group.bootstrap'?{
   settings:{maxPartySize:2,requirePrimaryTechnician:false},
   technicians:[],bookingGroups:{}
  }:{settings:{storeServiceName:'到店暖身'},services:[
   {serviceId:'regular',title:'一般服務',durationMinutes:40,priceAmount:850,isActive:true},
   {serviceId:storeId,title:'到店暖身',durationMinutes:10,priceAmount:0,isActive:true},
  ],bookings:[]}};
 },storeId);
 await page.addScriptTag({content:read('booking/group-booking.js')});
 await page.evaluate(async storeId=>{
  document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
  await BookingSystem.request({},'member','test','user.booking.bootstrap');
  window.dispatchEvent(new CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:'regular',quantity:1}]}}));
  const person={items:[{serviceId:'regular',serviceTitle:'一般服務',unitDurationMinutes:40,quantity:1,unitPriceAmount:850}]};
  BookingGroupUI.renderBookingHistoryCard(document.getElementById('old-booking'),{
   bookingId:'old', participants:[person], items:[{serviceId:storeId,serviceTitle:'過往服務',storeServiceName:'過往服務',unitDurationMinutes:10,quantity:1}],
  });
 },storeId);
 await expect(page.locator('#selectionSummary')).toContainText('含到店暖身 10 分鐘',{timeout:3000});
 await expect(page.locator('#old-booking')).toContainText('含過往服務 10 分鐘');
 await expect(page.locator('#old-booking')).not.toContainText('到店暖身');
});

test('mobile service category colors match across member, admin, snapshot and desk scopes',async({page})=>{
  await page.setViewportSize({width:320,height:720});
  const scopes=[['appointmentPanel',''],['bookingAdminCrudModal',''],['accessibleAdminModal',''],['ordinary-desk','frontdesk-edit-fields'],['shared-desk','frontdesk-edit-fields']];
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'+scopes.map(([id,cls])=>
    `<section id="${id}" class="${cls}"><div class="service-picker test-catalog">`+
    [0,1].map((slot,i)=>`<section class="service-type-group booking-service-category ${cls?'service-type-color-'+slot:''}" ${cls?'':'data-service-type-color="'+slot+'"'} data-service-category="type${slot}"><strong>${i?'腳底':'身體'}</strong><div class="service-picker"><button>增加</button></div></section>`).join('')+
    '</div></section>').join(''));
  for(const sheet of ['theme.css','booking/service-category-picker.css'])
    await page.addStyleTag({content:read(sheet)});
  await page.addScriptTag({content:read('booking/service-category-picker.js')});
  await page.evaluate(()=>document.querySelectorAll('.test-catalog').forEach((catalog,i)=>BookingServiceCategoryPicker.enhance(catalog,i,{localState:true})));
  for(const theme of ['light','dark']){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    const before=await page.locator('.test-catalog').evaluateAll(catalogs=>catalogs.map(c=>[...c.querySelectorAll('.service-category-trigger')].map(b=>({bg:getComputedStyle(b).backgroundColor,border:getComputedStyle(b).borderInlineStartColor}))));
    // Both slots visibly differ, and the corresponding slot is identical in all roles.
    expect(before[0][0].bg).not.toBe(before[0][1].bg);
    expect(before[0][0].border).not.toBe(before[0][1].border);
    for(const c of before)expect(c).toEqual(before[0]);
    for(const [id] of scopes){
      const trigger=page.locator('#'+id+' .service-category-trigger').first();
      await trigger.click();await expect(trigger).toHaveAttribute('aria-expanded','true');
      expect(await trigger.evaluate(b=>b.scrollWidth<=b.clientWidth+1)).toBe(true);
      await trigger.click();await expect(trigger).toHaveAttribute('aria-expanded','false');
    }
  }
});

test('AC-COMPANION-UI-001 — mobile attendee choice shows only names and prevents selecting a friend twice', async ({page})=>{
  await page.setViewportSize({width:320,height:720});
  await page.emulateMedia({reducedMotion:'reduce'});
  const errors=[];page.on('pageerror',err=>errors.push(err.message));
  await page.setContent(`<!doctype html><html lang="zh-Hant"><body><main id="bookingView">
    <fieldset class="service-picker-fieldset"><legend>服務項目</legend></fieldset>
    <fieldset class="selected-service-fieldset"><legend>已選項目</legend></fieldset>
    <div id="selectionSummary"></div><div id="formMessage"></div><input id="bookingDate" value="">
    </main></body></html>`);
  await page.addStyleTag({content:'body{margin:0}#bookingView{padding:8px;box-sizing:border-box}'});
  for(const file of ['booking/group-booking.css','booking/required-scroll.css','booking/service-category-picker.css'])
    await page.addStyleTag({content:read(file)});
  const f1='20000000-0000-4000-8000-000000000001',f2='20000000-0000-4000-8000-000000000002';
  await page.evaluate(({f1,f2})=>{
    window.CompanionFixture={settings:{maxPartySize:3,requirePrimaryTechnician:false},technicians:[],bookingGroups:{},companionFriends:[
      {id:f1,name:'合成測試同行好友甲',gender:'female'},{id:f2,name:'LongSyntheticCompanionNameWithoutSpaces',gender:'male'}]};
    window.BookingSystem={request:async(_config,_type,_token,action)=>action==='user.booking.group.bootstrap'?
      window.CompanionFixture:{settings:{},bookings:[],services:[]},clientError:(code,message)=>Object.assign(new Error(message),{code})};
    window.fetch=async()=>new Response(JSON.stringify({ok:true,data:window.CompanionFixture}),{status:200});
  },{f1,f2});
  await page.addScriptTag({content:read('booking/group-booking.js')});
  await page.evaluate(async()=>{
    document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
    await BookingSystem.request({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'test'},'member','fixture-token','user.booking.bootstrap');
  });
  await expect(page.locator('[data-participant-friend="0"]')).toHaveCount(0);
  await page.locator('.participant-add-button').click();
  const second=page.locator('[data-participant-friend="1"]');
  await expect(second.locator('option')).toHaveText(['一般同行者','合成測試同行好友甲','LongSyntheticCompanionNameWithoutSpaces']);
  await second.selectOption(f2);
  await expect(page.locator('[data-participant-index="1"] summary')).toContainText('LongSyntheticCompanionNameWithoutSpaces');
  await page.locator('.participant-add-button').click();
  const duplicate=page.locator('[data-participant-friend="2"] option[value="'+f2+'"]');
  await expect(duplicate).toHaveCount(0);
  const third=page.locator('[data-participant-friend="2"]');
  await expect(third.locator('option')).toHaveText(['一般同行者','合成測試同行好友甲']);
  await third.selectOption(f1);
  await expect(second.locator('option')).toHaveText(['一般同行者','LongSyntheticCompanionNameWithoutSpaces']);
  await page.locator('.participant-remove-button').click();
  await expect(second.locator('option')).toHaveText(['一般同行者','合成測試同行好友甲','LongSyntheticCompanionNameWithoutSpaces']);
  await expect(second).toHaveValue(f2);
  await second.selectOption(f1);
  await expect(page.locator('[data-participant-index="1"] summary')).toContainText('合成測試同行好友甲');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await expect(page.locator('body')).not.toContainText(f2);
  expect(errors).toEqual([]);
});

for(const width of [390,1280])test('AC505-040: first participant chooses one eligible activity technician and checked guests remain independent ('+width+')',async({page})=>{
 await page.setViewportSize({width,height:844});
 await page.setContent('<main id="appointmentPanel"><div class="booking-selection-modal-body"><fieldset class="service-picker-fieldset"><div id="servicePicker"></div></fieldset><fieldset class="selected-service-fieldset"><div id="selectedServiceList"></div></fieldset><div id="selectionSummary"></div><div id="formMessage"></div><input id="bookingDate" value="2099-03-01"></div></main>');
 await page.evaluate(()=>{
  if(!crypto.randomUUID)crypto.randomUUID=()=> '50000000-0000-4000-8000-000000000001';
  window.BookingServiceTypeColor={slot:()=>0};
  window.groupCalls=[];
  window.BookingBenefits={setServiceContext(rows,partySize){window.offerContext={rows,partySize};}};
  window.BookingSystem={showNotice(){},request:async(_c,_r,_t,action,payload)=>{
   if(action==='user.booking.group.bootstrap')return {settings:{maxPartySize:2,primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],
    requirePrimaryTechnician:true,memberTechnicianRestricted:true,allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:true},
    technicians:[{technicianId:'a',name:'10號',gender:'male',isActive:true},{technicianId:'b',name:'37號',gender:'female',isActive:true},
      {technicianId:'c',name:'50號',gender:'female',isActive:true}],bookingGroups:{}};
   if(action==='user.booking.bootstrap')return {settings:{},bookings:[],services:[
    {serviceId:'ordinary',title:'一般項目',durationMinutes:30,isActive:true,femaleRequiresFemaleTechnician:false},
    {serviceId:'restricted',title:'限定項目',priceAmount:800,durationMinutes:30,isActive:true,femaleRequiresFemaleTechnician:true},
   ]};
   window.groupCalls.push({action,payload});return {slots:[]};
  }};
 });
 await page.addScriptTag({content:read('booking/group-booking.js')});
 await page.evaluate(async()=>{
  document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
  await BookingSystem.request({},'member','fixture','user.booking.bootstrap');
  window.dispatchEvent(new CustomEvent('booking:date-technicians-updated',{detail:{
    date:'2099-03-01',technicianIds:['a','b','c'],selectedTechnicianIds:['c']}}));
 });
 const person=i=>page.locator('.participant-card[data-participant-index="'+i+'"]');
 const tech=i=>person(i).locator('.participant-technician-field select');
 const gender=i=>person(i).locator('.participant-gender-field select');
 await gender(0).selectOption('female');
 await expect(tech(0)).toBeEnabled();
 await expect(tech(0)).toHaveValue('');
 const rule=page.locator('#primaryTechnicianRule');
 await expect(rule).toContainText('10號、37號');
 await expect(tech(0).locator('option[value="a"]')).toContainText('活動專屬技師');
 await expect(tech(0).locator('option[value="b"]')).toContainText('活動專屬技師');
 await expect(tech(0).locator('option[value="c"],option[value="onsite"]')).toHaveCount(0);
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:'restricted',quantity:1}]}})));
 await expect(tech(0).locator('option[value="a"]')).toHaveCount(0);
 await expect(rule).toContainText('37號');
 await expect(rule).not.toContainText('10號');
 await tech(0).selectOption('b');
 await page.locator('.participant-add-button').click();
 await gender(1).selectOption('female');
 await expect(tech(1).locator('option[value="a"],option[value="b"]')).toHaveCount(0);
 await expect(tech(1).locator('option[value="c"]')).toHaveCount(1);
 await tech(1).selectOption('c');
 await person(1).getByRole('button',{name:'第二位預約增加 一般項目'}).click();
 await expect(tech(0)).toHaveValue('b');
 await page.evaluate(()=>BookingSystem.request({},'member','fixture','user.booking.slots',{items:[{serviceId:'restricted',quantity:1}],bookingDate:'2099-03-01'}));
 expect(await page.evaluate(()=>window.groupCalls.at(-1))).toMatchObject({action:'user.booking.group.slots',payload:{participants:[
   {technicianId:'b',gender:'female',items:[{serviceId:'restricted'}]},
   {technicianId:'c',gender:'female',items:[{serviceId:'ordinary'}]}
 ]}});
 expect(await page.evaluate(()=>window.offerContext)).toEqual({rows:[{serviceId:'restricted',amount:800}],partySize:2});
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking:date-technicians-updated',{detail:{
  date:'2099-03-01',technicianIds:['a','c'],selectedTechnicianIds:['c']}})));
 await expect(tech(0)).toHaveValue('');
 await expect(tech(0).locator('option[value="a"],option[value="b"],option[value="c"],option[value="onsite"]')).toHaveCount(0);
 await expect(rule).toContainText('沒有符合');
 await expect(rule).not.toContainText('37號');
 expect(await page.evaluate(()=>window.offerContext)).toEqual({rows:[],partySize:2});
 const result=await page.evaluate(async()=>{
  const before=window.groupCalls.length;
  try{await BookingSystem.request({},'member','fixture','user.booking.create',{items:[{serviceId:'restricted',quantity:1}],bookingDate:'2099-03-01',startTime:'13:00'});}
  catch(e){return {code:e.code,sent:window.groupCalls.length-before};}return null;
 });
 expect(result).toEqual({code:'BOOKING_PRIMARY_TECHNICIAN_REQUIRED',sent:0});
});
