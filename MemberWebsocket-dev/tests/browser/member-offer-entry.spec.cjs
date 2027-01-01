'use strict';
const { test, expect } = require('playwright/test');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const tab = (page,name) => page.getByRole('tab',{name,exact:true});

async function setup(page, options = {}) {
  await page.setContent('<main class="app-shell"><div id="entry" hidden></div><button>其他功能</button></main>');
  for (const file of ['event/styles.css','theme.css','member/offer-entry.css'])
    await page.addStyleTag({path:path.join(root,file)});
  await page.addScriptTag({path:path.join(root,'member/offer-entry.js')});
  await page.evaluate(({ features={events:true,calendar:true}, initial, empty, waiting, error, theme='light' }) => {
    document.documentElement.dataset.theme = theme;
    const scope = {business:'shop-a',member:'member-a',session:'session-a',generation:1,features};
    const history = {claimId:'used',title:'使用紀錄'};
    const log = window.log = {scope,history,requests:[],cleared:[],submitted:[],waiting,error,selected:''};
    window.changeGrants = features => {
      scope.features = features;
      window.dispatchEvent(new CustomEvent('business:features-changed',{detail:{features}}));
    };
    window.offers = window.MemberOfferEntry.mount(document.querySelector('#entry'), {
      initial, context:() => scope,
      load(kind, {signal}) {
        const value = kind === 'events' ? {offers:empty ? [] : [{claim:{claimId:'claim-1'}}],usedTickets:[history]}
          : {items:empty ? [] : [{calendarItemId:'activity-1'}]};
        const request = {kind,signal};
        log.requests.push(request);
        if (log.error) throw Error('internal');
        if (log.waiting) return new Promise(resolve => { request.resolve = () => resolve(value); });
        return value;
      },
      render(kind, data, panel, {current}) {
        for (const used of data.usedTickets || []) {
          const title = document.createElement('h3');
          title.textContent = used.title;
          panel.append(title);
        }
        const rows = data.offers || data.items;
        for (const row of rows) {
          const id = row.claim?.claimId || row.calendarItemId;
          const choice = document.createElement('input');
          choice.type = 'checkbox';
          choice.setAttribute('aria-label',id);
          choice.onchange = () => { if (current()) log.selected = choice.checked ? id : ''; };
          const submit = document.createElement('button');
          submit.textContent = '送出 ' + id;
          submit.onclick = () => { if (current()) log.submitted.push(id); };
          panel.append(choice,submit);
          log.last = {submit,choice,current};
        }
        if (log.renderError) throw Error('partial list');
        return {empty:rows.length === 0};
      },
      clear(kind) { log.selected = ''; log.cleared.push(kind); }
    });
  },options);
}

for (const [width,theme] of [[320,'light'],[390,'dark'],[1280,'dark']]) {
  test('AC-449-entry-01 accessible same-page choices ' + width + ' ' + theme, async ({page}) => {
    await page.setViewportSize({width,height:760});
    await setup(page,{theme});
    const tickets = tab(page,'優惠券'), activity = tab(page,'會員活動');
    await expect(page.getByRole('tablist',{name:'優惠券與活動'})).toBeVisible();
    await expect(tickets).toHaveAttribute('aria-selected','true');
    await expect(tickets).toHaveAttribute('aria-controls',await page.getByRole('tabpanel',{name:'優惠券'}).getAttribute('id'));
    await expect(page.getByText('使用紀錄',{exact:true})).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(tickets).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(activity).toBeFocused();
    await page.keyboard.press('Home');
    await expect(tickets).toBeFocused();
    await page.keyboard.press('End');
    await expect(activity).toBeFocused();
    expect(await page.evaluate(() => log.requests.length)).toBe(1);
    await page.keyboard.press('Enter');
    await expect(activity).toHaveAttribute('aria-selected','true');
    await expect(page.getByRole('tabpanel',{name:'會員活動'})).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    await expect(tickets).toHaveAttribute('aria-selected','true');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('tabpanel',{name:'優惠券'})).toBeFocused();
    expect(await page.evaluate(() => log.requests.map(r=>r.kind))).toEqual(['events','calendar','events']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    expect((await tickets.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await activity.click();
    await expect(activity).toHaveAttribute('aria-selected','true');
  });
}

test('AC-449-entry-02 one category renders directly, empty differs from disabled and history survives',async ({page}) => {
  await setup(page,{features:{calendar:true},initial:'events',empty:true});
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('目前沒有符合資格的會員活動');
  expect(await page.evaluate(() => log.requests.map(r=>r.kind))).toEqual(['calendar']);
  await page.evaluate(() => changeGrants({events:true}));
  await expect(page.getByRole('status')).toContainText('目前沒有符合資格的優惠券');
  await expect(page.getByText('使用紀錄',{exact:true})).toBeVisible();
  await page.evaluate(() => changeGrants({events:'true',calendar:1}));
  await expect(page.locator('#entry')).toBeHidden();
  await expect(page.locator('#entry')).toBeEmpty();
  await page.evaluate(() => changeGrants({}));
  expect(await page.evaluate(() => log.requests.length)).toBe(2);
  await page.evaluate(() => changeGrants({events:true}));
  await expect(page.getByText('使用紀錄',{exact:true})).toBeVisible();
});

test('AC-449-entry-03 revoked selections and stale handlers cannot submit after regrant',async ({page}) => {
  await setup(page,{initial:'calendar'});
  await page.getByRole('checkbox',{name:'activity-1'}).check();
  expect(await page.evaluate(() => log.selected)).toBe('activity-1');
  await page.evaluate(() => {
    log.old = log.last;
    changeGrants({events:true});
    changeGrants({events:true,calendar:true});
  });
  await expect(tab(page,'優惠券')).toHaveAttribute('aria-selected','true');
  await tab(page,'會員活動').click();
  await page.evaluate(() => {log.old.choice.click(); log.old.submit.click();});
  expect(await page.evaluate(() => [log.old.current(),log.selected,log.submitted])).toEqual([false,'',[]]);
  expect(await page.evaluate(() => log.cleared)).toContain('calendar');
  await page.getByRole('button',{name:'送出 activity-1'}).click();
  expect(await page.evaluate(() => log.submitted)).toEqual(['activity-1']);
  await page.evaluate(() => {
    log.scope.features = {};
    log.last.submit.click();
    offers.sync();
  });
  await expect(page.locator('#entry')).toBeHidden();
  expect(await page.evaluate(() => log.submitted)).toEqual(['activity-1']);
});

test('AC-449-entry-04 permission revocation, newer refresh and access end discard late replies',async ({page}) => {
  await setup(page,{waiting:true});
  await page.evaluate(() => {offers.sync(); offers.sync();});
  expect(await page.evaluate(() => log.requests.length)).toBe(1);
  await page.evaluate(() => changeGrants({calendar:true}));
  await page.evaluate(() => log.requests[0].resolve());
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await page.evaluate(() => {offers.refresh(); log.requests[1].resolve();});
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await page.evaluate(() => log.requests[2].resolve());
  await expect(page.getByRole('checkbox',{name:'activity-1'})).toBeVisible();
  await page.evaluate(() => {
    offers.refresh();
    dispatchEvent(new CustomEvent('member:access-ended'));
    log.requests[3].resolve();
    changeGrants({events:true});
    offers.sync();
  });
  await expect(page.locator('#entry')).toBeEmpty();
  expect(await page.evaluate(() => log.requests.map(r=>r.signal.aborted))).toEqual([true,true,true,true]);
});

test('AC-449-entry-05 changes of shop, member, generation and session invalidate the prior view',async ({page}) => {
  await setup(page);
  for (const change of [{business:'shop-b'}, {member:'member-b'}, {generation:2}, {session:'session-b'}]) {
    await page.getByRole('checkbox').check();
    const state = await page.evaluate(change => {
      const previous = log.last;
      Object.assign(log.scope,change);
      previous.submit.click();
      offers.sync();
      return [previous.current(),log.selected,log.submitted];
    },change);
    expect(state).toEqual([false,'',[]]);
  }
  await page.evaluate(() => {log.waiting = true; offers.refresh();});
  await page.evaluate(() => {log.scope.member=''; log.requests.at(-1).resolve();});
  await expect(page.locator('#entry')).toBeHidden();
  await expect(page.locator('#entry')).toBeEmpty();
});

test('AC-449-entry-06 errors are retryable, unchanged grants do not reload and dispose is final',async ({page}) => {
  await setup(page,{error:true});
  await expect(page.getByRole('status')).toContainText('無法載入優惠券');
  await expect(page.locator('#entry')).not.toContainText('internal');
  await page.evaluate(() => {log.error = false;});
  await page.getByRole('button',{name:'重新載入'}).click();
  await expect(page.getByRole('checkbox')).toBeVisible();
  await page.evaluate(() => {
    changeGrants({events:true,calendar:true,points:true});
    offers.dispose();
    offers.dispose();
    offers.refresh();
    changeGrants({calendar:true});
  });
  await expect(page.locator('#entry')).toBeHidden();
  expect(await page.evaluate(() => log.requests.length)).toBe(2);
});

test('AC-449-entry-07 controls from a failed renderer can no longer submit',async ({page}) => {
  await setup(page);
  await page.evaluate(async () => {log.renderError=true; await offers.refresh();});
  await expect(page.getByRole('button',{name:'重新載入'})).toBeVisible();
  expect(await page.evaluate(() => {
    log.last.submit.click();
    return [log.last.current(),log.submitted];
  })).toEqual([false,[]]);
});

test('AC-449-entry-08 Tab leaves a manually focused tab for the selected panel',async ({page}) => {
  await setup(page,{initial:'calendar'});
  const tickets = tab(page,'優惠券'), activity = tab(page,'會員活動');
  await page.keyboard.press('Tab');
  await expect(activity).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(tickets).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('tabpanel',{name:'會員活動'})).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(activity).toBeFocused();
  expect(await page.evaluate(() => log.requests.length)).toBe(1);
});

test.describe('touch',() => {
  test.use({hasTouch:true,viewport:{width:320,height:640}});
  test('AC-449-entry-09 narrow, enlarged text can switch with a tap and retain its active list on unrelated changes',async ({page}) => {
    await setup(page,{theme:'dark'});
    await page.addStyleTag({content:'html{font-size:200%}'});
    expect((await tab(page,'會員活動').boundingBox()).height).toBeLessThan(100);
    await tab(page,'會員活動').tap();
    await page.getByRole('checkbox').tap();
    await page.evaluate(() => changeGrants({calendar:true}));
    await expect(page.getByRole('checkbox')).toBeChecked();
    await expect(page.getByRole('tablist')).toHaveCount(0);
    await page.evaluate(() => changeGrants({calendar:true,events:true}));
    await expect(tab(page,'會員活動')).toHaveAttribute('aria-selected','true');
    await expect(page.getByRole('checkbox')).toBeChecked();
    expect(await page.evaluate(() => log.requests.length)).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  });
});

test('AC-449-entry-10 a late result after merchant switch cannot start another merchant read',async ({page}) => {
  await setup(page,{waiting:true});
  await page.evaluate(async () => {
    log.scope.business = 'shop-b';
    log.requests[0].resolve();
    await Promise.resolve();
  });
  expect(await page.evaluate(() => log.requests.length)).toBe(1);
  await expect(page.locator('#entry')).toBeHidden();
  await page.evaluate(() => {log.waiting = false; offers.sync();});
  await expect(page.getByRole('checkbox')).toBeVisible();
});
