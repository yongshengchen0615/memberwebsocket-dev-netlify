/* Optional allow-list inside an offer's normal period. There is no second save:
   only the original editor submits these dates, with its existing version. */
(() => {
  'use strict';
  const valid = day => typeof day === 'string' && day >= '1000-01-01' && window.MemberAdminCalendarScopes.validIsoDate(day);
  const monthOf = day => day.slice(0,7) + '-01';
  const asDate = day => new Date(day + 'T00:00:00Z');
  const monthLabel = new Intl.DateTimeFormat('zh-TW', { timeZone:'UTC', year:'numeric', month:'long' });
  const invalidDays = '無法確認原有的可使用日期，請重新載入。';
  const unavailable = '日期設定或權限已變更，請重新載入確認後再儲存。';
  const ready = days => Array.isArray(days) && days.length > 0 &&
    days.every((day,i) => valid(day) && (!i || day > days[i-1]));

  // #505 returns the complete designation list, including those with no
  // vacations. A partial overlap must not close a day for a coworker.
  function leaveDays(data, first, last, days) {
    const ids = data?.technicianIds, rows = data?.technicianLeaves;
    if (data?.scope !== 'activity-exclusive' || !Array.isArray(ids) || !Array.isArray(rows) ||
      Object.keys(data).length !== 3 || ids.some(id => typeof id !== 'string' ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) || new Set(ids).size !== ids.length ||
      rows.some(row => !ids.includes(row?.technicianId) || Object.keys(row).length !== 4 ||
        typeof row.displayName !== 'string' || !row.displayName.trim() ||
        !valid(row.startDate) || !valid(row.endDate) || row.startDate > row.endDate ||
        row.startDate < first || row.endDate > last)) throw new Error('休假資料不完整');
    return new Set(days.filter(day => ids.length && ids.every(id => rows.some(row =>
      row.technicianId === id && row.startDate <= day && row.endDate >= day))));
  }

  function mount({ ticket, record, available, business, today }) {
    const prefix = ticket ? 'eventTicket' : 'calendarItem';
    const input = suffix => document.getElementById(prefix + suffix);
    const start = input('StartsOn'), end = input('EndsOn'), type = input('Type');
    const applicable = () => ticket ? ['coupon','lottery'].includes(type.value) : type.value === 'event';
    const stored = record?.usableDates;
    const malformed = stored != null && !ready(stored);
    const selected = new Set(malformed ? [] : stored);
    const previous = new Set(selected);
    const blocked = new Set();
    const section = document.createElement('section');
    section.className = 'offer-days';
    section.innerHTML = `
      <label><input type="checkbox">只限指定日期使用</label>
      <div data-details>
        <p>先設定活動期間，再點日期或拖曳一段。從已選日期開始可取消選取。活動專屬技師全員排休時無法新增。</p>
        <div class="booking-admin-technician-vacation-toolbar">
          <button type="button" data-prev aria-label="上個月">‹</button>
          <strong data-month aria-live="polite"></strong>
          <button type="button" data-next aria-label="下個月">›</button>
        </div>
        <div class="booking-admin-technician-vacation-grid booking-admin-technician-vacation-week" aria-hidden="true">
          <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>
        </div>
        <div class="booking-admin-technician-vacation-grid" data-offer-grid role="group" aria-label="可使用日期"></div>
        <p data-count aria-live="polite"></p>
        <button type="button" data-clear>清除選取</button>
        <button type="button" data-retry>重新讀取排休</button>
      </div>
      <p role="status"></p>`;
    input('DateRangeTitle').closest('.date-range-control').after(section);
    const find = selector => section.querySelector(selector);
    const toggle = find('input'), grid = find('[data-offer-grid]'), status = find('[role=status]');
    const prev = find('[data-prev]'), next = find('[data-next]'), retry = find('[data-retry]');
    const clear = find('[data-clear]'), count = find('[data-count]');
    const bounds = () => [start.value, ticket && input('ValidityMode').value === 'relative'
      ? '' : end.value || (ticket ? '' : start.value)];
    const within = day => {
      const [from,to] = bounds();
      return (!from || from <= day) && (!to || day <= to);
    };
    const permitted = () => Boolean(available() && section.isConnected);
    let month, generation = 0, drag, phase, saving = false, access;
    toggle.checked = stored != null;
    function summarize() {
      clear.disabled = saving || !selected.size;
      const dates = [...selected].sort();
      const outside = dates.filter(day => !within(day));
      const off = dates.filter(day => blocked.has(day));
      count.textContent = '已選 ' + dates.length + ' 天' +
        (outside.length ? '，期間外 ' + outside.length + ' 天，請調整活動期間或清除選取。' : '') +
        (off.length ? '，其中 ' + off.length + ' 天已排休。' : '');
    }
    function paint(days) {
      for (const button of grid.children) {
        const day = button.dataset.offerDate;
        if (!day) continue;
        const chosen = days.has(day);
        button.setAttribute('aria-pressed', String(chosen));
        button.setAttribute('aria-label', day + (chosen ? '，已選' : '') + (blocked.has(day) ? '，排休' : ''));
      }
    }
    function cancel() {
      if (drag) { drag = null; paint(selected); }
    }
    function selectRange(a,b,add) {
      const result = new Set(selected);
      for (const button of grid.querySelectorAll('button:enabled')) {
        const day = button.dataset.offerDate;
        if (day >= (a < b ? a : b) && day <= (a < b ? b : a)) {
          if (add) result.add(day);
          else result.delete(day);
        }
      }
      return result;
    }
    const hit = event => document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-offer-date]');
    grid.addEventListener('pointerdown', event => {
      const button = event.target.closest('[data-offer-date]');
      if (!button || button.disabled || !event.isPrimary || event.button !== 0 || !permitted() || saving) return;
      const day = button.dataset.offerDate;
      grid.setPointerCapture(event.pointerId);
      drag = {id:event.pointerId, start:day, add:!selected.has(day)};
      paint(selectRange(day,day,drag.add));
    });
    grid.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      const cell = hit(event);
      paint(grid.contains(cell) ? selectRange(drag.start,cell.dataset.offerDate,drag.add) : selected);
    });
    grid.addEventListener('pointerup', event => {
      if (drag?.id !== event.pointerId) return;
      const cell = hit(event);
      if (permitted() && !saving && grid.contains(cell)) {
        const dates = selectRange(drag.start,cell.dataset.offerDate,drag.add);
        selected.clear();
        for (const day of dates) selected.add(day);
      }
      cancel();
      summarize();
    });
    for (const name of ['pointercancel','lostpointercapture']) grid.addEventListener(name, event => {
      if (event.pointerId === drag?.id) cancel();
    });
    grid.addEventListener('click', event => {
      // Keyboard and assistive clicks have no pointer sequence.
      const button = event.target.closest('[data-offer-date]');
      if (event.detail || !button || button.disabled || !permitted() || saving) return;
      const day = button.dataset.offerDate;
      if (selected.has(day)) selected.delete(day); else selected.add(day);
      paint(selected);
      summarize();
    });
    function move(step) {
      const d = asDate(month);
      d.setUTCMonth(d.getUTCMonth() + step);
      month = d.toISOString().slice(0,10);
      render();
    }
    prev.onclick = () => move(-1);
    next.onclick = () => move(1);
    retry.onclick = () => render();
    clear.onclick = () => { selected.clear(); paint(selected); summarize(); };
    toggle.onchange = () => render(true);
    async function render(resetMonth = false) {
      const revision = ++generation;
      cancel();
      grid.replaceChildren();
      access = permitted();
      section.hidden = !applicable() || !access;
      if (section.hidden) return;
      toggle.disabled = malformed || saving;
      const details = find('[data-details]');
      details.hidden = malformed || !toggle.checked;
      status.textContent = malformed ? invalidDays : '';
      if (details.hidden) return;
      const [from,to] = bounds();
      if (!month || resetMonth) {
        const anchor = [...selected].sort().find(within) || from || (to && to < today ? to : today);
        month = monthOf(valid(anchor) ? anchor : today);
      }
      const first = month;
      const lastDate = asDate(first);
      lastDate.setUTCMonth(lastDate.getUTCMonth()+1,0);
      const last = lastDate.toISOString().slice(0,10);
      prev.disabled = first <= '1000-01-01' || Boolean(from && first <= from);
      next.disabled = last >= '9999-12-31' || Boolean(to && last >= to);
      find('[data-month]').textContent = monthLabel.format(lastDate);
      retry.hidden = true;
      summarize();
      if ((!ticket && !from) || (from && !valid(from)) || (to && !valid(to)) || (from && to && from > to)) {
        phase = 'invalid';
        status.textContent = '請先確認活動起迄日期。';
        return;
      }
      phase = 'loading';
      status.textContent = '正在查詢排休…';
      const current = () => generation === revision && permitted();
      const days = Array.from({length:lastDate.getUTCDate()}, (_,i) => first.slice(0,8) + String(i+1).padStart(2,'0'));
      try {
        const data = await window.MemberAdminBookingTechnicianLeave.load({
          business, startDate:first, endDate:last, scope:'activity-exclusive'
        });
        if (!current()) return;
        const off = leaveDays(data,first,last,days);
        const blanks = Array.from({length:asDate(first).getUTCDay()}, () => document.createElement('span'));
        const cells = days.map(day => {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.offerDate = day;
          button.disabled = !within(day) || off.has(day);
          if (day === today) button.setAttribute('aria-current','date');
          button.textContent = String(Number(day.slice(-2)));
          if (off.has(day)) {
            blocked.add(day);
            button.dataset.leave = 'true';
          } else blocked.delete(day);
          return button;
        });
        phase = 'ready';
        status.textContent = '';
        grid.replaceChildren(...blanks,...cells);
        paint(selected);
        summarize();
      } catch {
        if (!current()) return;
        phase = 'error';
        status.textContent = '排休資料尚未確認，請重新讀取。';
        retry.hidden = false;
      }
    }
    render(true);
    return {
      render,
      syncAccess() {
        if (access !== permitted()) render();
      },
      dispose() { ++generation; section.remove(); },
      lock(value) {
        saving = value;
        section.inert = saving;
        toggle.disabled = malformed || saving;
        summarize();
      },
      collect(offer) {
        if (malformed) return invalidDays;
        if (!permitted() || (applicable() && section.hidden) || drag || saving) return unavailable;
        if (!ticket && /[?&]source=event-ticket-calendar(?:[&#]|$)/.test(offer.linkUrl || '') &&
            (stored != null || toggle.checked)) return '活動票券同步項目不可另設可使用日期。';
        if (!applicable()) return stored != null ? '請先移除指定日期並儲存，再變更種類。' : '';
        if (!toggle.checked) {
          if (stored != null) offer.usableDates = null;
          return '';
        }
        if (phase !== 'ready') return '請先確認排休資料再儲存。';
        const dates = [...selected].sort();
        if (!dates.length) return '請選擇至少一天，或取消勾選「只限指定日期使用」。';
        if (dates.some(day => !within(day))) return '已選日期超出活動期間，請確認後再儲存。';
        if (dates.some(day => blocked.has(day) && !previous.has(day))) return '部分新選日期已有排休，請重新選擇。';
        offer.usableDates = dates;
        return '';
      }
    };
  }
  window.MemberAdminOfferDates = Object.freeze({mount});
})();
