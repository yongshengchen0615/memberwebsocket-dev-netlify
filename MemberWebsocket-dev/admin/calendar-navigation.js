/* Month/day interaction shared by the existing administrator calendars.
   It only consumes authorized snapshots; all edits use the original forms. */
(function (root) {
  'use strict';
  const instances = new WeakMap();
  const dayFormatter = new Intl.DateTimeFormat('zh-Hant-TW', {timeZone:'UTC', year:'numeric', month:'long', day:'numeric', weekday:'long'});
  const labels = { activity:'會員活動', ticket:'活動票券', booking:'預約', technician:'技師休假' };
  const dateKeys = { activity:'adminCalendarDate', ticket:'ticketCalendarDate', booking:'bookingCalendarDate', technician:'technicianCalendarDate' };
  const dateAttributes = { activity:'data-admin-calendar-date', ticket:'data-ticket-calendar-date', booking:'data-booking-calendar-date', technician:'data-technician-calendar-date' };
  const entrySelector = '[data-admin-calendar-item-id], [data-ticket-calendar-item-id], [data-booking-calendar-id]';

  function parseDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return null;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1000 && date.getUTCFullYear() <= 9999 && date.toISOString().slice(0, 10) === value ? date : null;
  }
  function shiftDate(value, days) {
    const date = parseDate(value);
    if (!date || !Number.isSafeInteger(days)) return '';
    date.setUTCDate(date.getUTCDate() + days);
    return Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1000 && date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : '';
  }
  function monthSequence(value) {
    const date = parseDate(value);
    if (!date) return [];
    date.setUTCDate(1);
    return Array.from({length:13}, (_, index) => {
      const month = new Date(date);
      month.setUTCMonth(month.getUTCMonth() + index - 2);
      return month.getUTCFullYear() >= 1000 && month.getUTCFullYear() <= 9999 ? month.toISOString().slice(0, 10) : '';
    }).filter(Boolean);
  }
  function monthDates(value) {
    const date = parseDate(value);
    if (!date) return [];
    date.setUTCDate(1);
    const first = date.toISOString().slice(0, 10);
    const offset = date.getUTCDay();
    return Array.from({length:42}, (_, index) => shiftDate(first, index - offset));
  }
  function minutes(value) {
    const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(String(value || ''));
    return match && +match[1] < 24 && +match[2] < 60 ? +match[1] * 60 + +match[2] : null;
  }
  function bookingSegment(booking, date) {
    if (!parseDate(booking?.bookingDate) || !parseDate(date)) return null;
    const start = minutes(booking.startTime), end = minutes(booking.endTime);
    if (start === null || end === null || start === end) return null;
    if (booking.bookingDate === date) return {start, end:end < start ? 1440 : end, fromPreviousDay:false, continues:end < start};
    if (end < start && end > 0 && shiftDate(booking.bookingDate, 1) === date) return {start:0, end, fromPreviousDay:true, continues:false};
    return null;
  }
  function dateLabel(value) {
    return dayFormatter.format(parseDate(value));
  }
  function node(tag, className, text) {
    const element = root.document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  function button(text, attribute, label) {
    const element = node('button', 'calendar-navigation-button', text);
    element.type = 'button';
    element.setAttribute(attribute, '');
    if (label) element.setAttribute('aria-label', label);
    return element;
  }
  function occursOn(row, date) {
    const start = row.startsOn || row.bookingDate;
    const end = row.endsOn || start;
    return parseDate(start) && parseDate(end) && start <= date && date <= end;
  }

  function connect(options) {
    if (!options.grid || !labels[options.scope] || !parseDate(options.month) || !parseDate(options.today)) return;
    let ui = instances.get(options.grid);
    if (!ui) {
      ui = mount(options.grid, options.scope);
      instances.set(options.grid, ui);
    }
    ui.options = options;
    if (!ui.date || ui.date.slice(0, 7) !== options.month.slice(0, 7)) {
      ui.date = options.today.slice(0, 7) === options.month.slice(0, 7) ? options.today : options.month;
    }
    render(ui);
  }

  function mount(grid, scope) {
    const workspace = grid.closest('.admin-calendar');
    const ui = {grid, workspace, scope, view:'month', date:'', options:null, gesture:null, suppressClick:false};
    workspace.classList.add('calendar-navigation');
    const controls = node('div', 'calendar-navigation-controls');
    const monthLabel = node('label', 'calendar-month-picker-label', '選擇月份');
    ui.monthPicker = node('input');
    ui.monthPicker.type = 'month';
    ui.monthPicker.min = '1000-01';
    ui.monthPicker.max = '9999-12';
    ui.monthPicker.setAttribute('data-calendar-month-picker', '');
    ui.monthPicker.setAttribute('aria-label', labels[scope] + '選擇月份');
    monthLabel.append(ui.monthPicker);
    ui.viewSelect = node('select', 'calendar-view-select');
    ui.viewSelect.setAttribute('data-calendar-view-select', '');
    ui.viewSelect.setAttribute('aria-label', labels[scope] + '檢視方式');
    for (const [value, text] of [['month','月'], ['day','日']]) {
      const option = node('option', '', text);
      option.value = value;
      ui.viewSelect.append(option);
    }
    controls.append(monthLabel, ui.viewSelect);
    ui.monthStrip = node('div', 'calendar-month-strip');
    ui.monthStrip.setAttribute('role', 'group');
    ui.monthStrip.setAttribute('aria-label', labels[scope] + '快速切換月份');
    const toolbar = workspace.querySelector('.admin-calendar-toolbar');
    const monthToday = toolbar.querySelector('.admin-calendar-today-button');
    const monthTitle = toolbar.querySelector('h3');
    const monthButtons = [...toolbar.querySelectorAll('.admin-calendar-month-button')];
    const summary = toolbar.querySelector('p');
    toolbar.replaceChildren(...[monthToday, ...monthButtons, monthTitle, controls].filter(Boolean));
    ui.mini = node('aside', 'calendar-mini');
    ui.mini.setAttribute('data-calendar-mini', '');
    ui.miniTitle = node('h4', 'calendar-mini-title');
    ui.miniGrid = node('div', 'calendar-mini-grid');
    ui.miniGrid.setAttribute('role', 'group');
    ui.miniGrid.setAttribute('aria-label', labels[scope] + '快速選擇日期');
    const miniWeekdays = node('div', 'calendar-mini-weekdays');
    miniWeekdays.setAttribute('aria-hidden', 'true');
    for (const day of ['日','一','二','三','四','五','六']) miniWeekdays.append(node('span', '', day));
    ui.mini.append(ui.miniTitle, miniWeekdays, ui.miniGrid, node('p', 'calendar-mini-caption', '目前日曆'), node('strong', 'calendar-mini-scope', labels[scope]));
    workspace.querySelector('.admin-calendar-weekdays').before(ui.mini, ui.monthStrip);

    ui.day = node('section', 'calendar-day-view');
    ui.day.setAttribute('data-calendar-day-view', '');
    const dayToolbar = node('div', 'calendar-day-toolbar');
    const back = button('‹ 月曆', 'data-calendar-month-view', '返回月曆');
    const previous = button('‹', 'data-calendar-previous-day', '前一天');
    const next = button('›', 'data-calendar-next-day', '後一天');
    const today = button('今天', 'data-calendar-today', '回到今天');
    ui.datePicker = node('input');
    ui.datePicker.type = 'date';
    ui.datePicker.min = '1000-01-01';
    ui.datePicker.max = '9999-12-31';
    ui.datePicker.setAttribute('data-calendar-date-picker', '');
    ui.datePicker.setAttribute('aria-label', labels[scope] + '選擇日期');
    const datePager = node('div', 'calendar-day-pager');
    datePager.append(previous, ui.datePicker, next);
    dayToolbar.append(back, today, datePager);
    ui.dayTitle = node('h4', 'calendar-day-title');
    ui.dayTitle.tabIndex = -1;
    ui.dayBody = node('div', 'calendar-day-body');
    ui.day.append(dayToolbar, ui.dayTitle);
    if (scope === 'booking') mountDayCopy(ui);
    ui.day.append(ui.dayBody);
    grid.after(ui.day);
    if (summary) {
      summary.classList.add('calendar-navigation-summary');
      workspace.append(summary);
    }

    const createArea = node('div', 'calendar-create-area');
    ui.menu = node('div', 'calendar-create-menu');
    ui.menu.id = grid.id + 'CreateMenu';
    ui.menu.hidden = true;
    ui.menu.setAttribute('data-calendar-create-menu', '');
    const action = scope;
    const create = button('新增' + labels[scope], 'data-calendar-create');
    create.setAttribute('data-calendar-create', action);
    ui.menu.append(create);
    ui.add = button('', 'data-calendar-add', labels[scope] + '新增選單');
    ui.add.append(node('span', 'calendar-add-icon', '＋'), node('span', 'calendar-add-caption', '建立'));
    ui.add.classList.add('calendar-add-button');
    ui.add.setAttribute('aria-expanded', 'false');
    ui.add.setAttribute('aria-controls', ui.menu.id);
    createArea.append(ui.menu, ui.add);
    if (scope === 'activity' || scope === 'ticket') toolbar.prepend(createArea);

    ui.monthPicker.addEventListener('change', () => selectMonth(ui, ui.monthPicker.value + '-01'));
    workspace.addEventListener('click', event => {
      const target = event.target.closest('[data-calendar-month]');
      if (target && ui.monthStrip.contains(target)) selectMonth(ui, target.dataset.calendarMonth);
    });
    ui.datePicker.addEventListener('change', () => openDate(ui, ui.datePicker.value, false));
    ui.datePicker.addEventListener('blur', () => {
      if (!parseDate(ui.datePicker.value)) ui.datePicker.value = ui.date;
    });
    ui.monthPicker.addEventListener('blur', () => {
      if (!parseDate(ui.monthPicker.value + '-01')) ui.monthPicker.value = ui.options.month.slice(0, 7);
    });
    ui.viewSelect.addEventListener('change', () => {
      if (ui.viewSelect.value === 'day') openDate(ui, ui.date);
      else showMonth(ui);
    });
    ui.miniGrid.addEventListener('click', event => {
      const target = event.target.closest('[data-calendar-mini-date]');
      if (target) openDate(ui, target.dataset.calendarMiniDate);
    });
    previous.addEventListener('click', () => openDate(ui, shiftDate(ui.date, -1)));
    next.addEventListener('click', () => openDate(ui, shiftDate(ui.date, 1)));
    today.addEventListener('click', () => openDate(ui, ui.options.today));
    if (monthToday) {
      monthToday.textContent = '今天';
      monthToday.setAttribute('aria-label', '回到今天');
      monthToday.addEventListener('click', event => {
        event.stopImmediatePropagation();
        if (ui.view === 'day') openDate(ui, ui.options.today);
        else selectMonth(ui, ui.options.today.slice(0, 7) + '-01');
      }, true);
    }
    back.addEventListener('click', () => showMonth(ui));
    ui.add.addEventListener('click', () => {
      if(ui.options.canCreate===false)return;
      ui.menu.hidden = !ui.menu.hidden;
      ui.add.setAttribute('aria-expanded', String(!ui.menu.hidden));
      if (!ui.menu.hidden) create.focus({preventScroll:true});
    });
    create.addEventListener('click', () => {
      closeMenu(ui);
      if(ui.options.canCreate!==false)ui.options.onCreate(ui.date, ui.add);
    });
    workspace.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !ui.menu.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(ui);
        ui.add.focus({preventScroll:true});
      }
    });
    root.document.addEventListener('click', event => {
      if (!createArea.contains(event.target)) closeMenu(ui);
    });
    grid.addEventListener('click', event => {
      if (ui.suppressClick && event.detail !== 0) {
        ui.suppressClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.target.closest(entrySelector)) return;
      const cell = event.target.closest('[' + dateAttributes[scope] + ']');
      if (!cell) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openDate(ui, cell.dataset[dateKeys[scope]]);
    }, true);
    for (const surface of [grid, ui.dayBody]) {
      surface.addEventListener('pointerdown', event => {
        ui.suppressClick = false;
        ui.gesture = null;
        if (event.pointerType === 'mouse' || event.isPrimary === false || event.target.closest('input, select, textarea')) return;
        ui.gesture = {id:event.pointerId, x:event.clientX, y:event.clientY};
      });
      surface.addEventListener('pointercancel', () => { ui.gesture = null; });
      surface.addEventListener('pointerup', event => {
        const start = ui.gesture;
        ui.gesture = null;
        if (!start || start.id !== event.pointerId) return;
        const dx = event.clientX - start.x, dy = event.clientY - start.y;
        if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        ui.suppressClick = true;
        const direction = dx < 0 ? 1 : -1;
        if (ui.view === 'day') openDate(ui, shiftDate(ui.date, direction));
        else {
          const date = parseDate(ui.options.month);
          date.setUTCMonth(date.getUTCMonth() + direction);
          if (date.getUTCFullYear() >= 1000 && date.getUTCFullYear() <= 9999) selectMonth(ui, date.toISOString().slice(0, 10));
        }
      });
    }
    return ui;
  }

  function closeMenu(ui) {
    ui.menu.hidden = true;
    ui.add.setAttribute('aria-expanded', 'false');
  }
  function showMonth(ui) {
    ui.view = 'month';
    closeMenu(ui);
    render(ui);
    ui.grid.querySelector('button[' + dateAttributes[ui.scope] + '="' + ui.date + '"]')?.focus({preventScroll:true});
  }
  function selectMonth(ui, month) {
    if (!parseDate(month)) {
      if (root.document.activeElement !== ui.monthPicker) ui.monthPicker.value = ui.options.month.slice(0, 7);
      return;
    }
    ui.view = 'month';
    ui.date = ui.options.today.slice(0, 7) === month.slice(0, 7) ? ui.options.today : month;
    closeMenu(ui);
    ui.options.onMonthChange(month);
  }
  function openDate(ui, date, focusTitle = true) {
    if (!parseDate(date)) {
      if (root.document.activeElement !== ui.datePicker) ui.datePicker.value = ui.date;
      return;
    }
    ui.date = date;
    ui.view = 'day';
    closeMenu(ui);
    if (date.slice(0, 7) !== ui.options.month.slice(0, 7)) ui.options.onMonthChange(date.slice(0, 7) + '-01');
    else render(ui);
    if (focusTitle) ui.dayTitle.focus({preventScroll:true});
    ui.options.onDateOpen?.(date);
  }
  function render(ui) {
    const {grid, workspace, options} = ui;
    const isDay = ui.view === 'day';
    workspace.dataset.calendarView = ui.view;
    ui.viewSelect.value = ui.view;
    grid.hidden = isDay;
    ui.day.hidden = !isDay;
    ui.add.hidden=options.canCreate===false;
    ui.add.disabled=ui.add.hidden;
    if(ui.add.hidden)closeMenu(ui);
    workspace.querySelector('.admin-calendar-weekdays').hidden = isDay;
    ui.monthStrip.hidden = isDay;
    if (root.document.activeElement !== ui.monthPicker) ui.monthPicker.value = options.month.slice(0, 7);
    if (root.document.activeElement !== ui.datePicker) ui.datePicker.value = ui.date;
    workspace.querySelector('[data-calendar-previous-day]').disabled = ui.date === '1000-01-01';
    workspace.querySelector('[data-calendar-next-day]').disabled = ui.date === '9999-12-31';
    workspace.querySelectorAll('.admin-calendar-month-button').forEach(button => {
      button.disabled = button.id.endsWith('PreviousMonthButton') ? options.month === '1000-01-01' : options.month === '9999-12-01';
    });
    ui.dayTitle.textContent = dateLabel(ui.date) + ' · ' + labels[ui.scope];
    const chips = monthSequence(options.month).map(month => {
      const year = month.slice(0, 4), number = Number(month.slice(5, 7));
      const chip = button((number === 1 ? year + '年 ' : '') + number + '月', 'data-calendar-month');
      chip.dataset.calendarMonth = month;
      chip.setAttribute('aria-label', year + '年' + number + '月');
      chip.setAttribute('aria-pressed', String(month === options.month));
      return chip;
    });
    const restoreMonthFocus = ui.monthStrip.contains(root.document.activeElement);
    // A new strip starts at its first chip without synchronous layout/scroll
    // measurement. Keep delegated handlers on the persistent workspace.
    const strip = ui.monthStrip.cloneNode(false);
    strip.append(...chips);
    ui.monthStrip.replaceWith(strip);
    ui.monthStrip = strip;
    const selected = chips.find(chip => chip.dataset.calendarMonth === options.month);
    if (restoreMonthFocus) selected?.focus({preventScroll:true});
    grid.querySelectorAll('.admin-calendar-day-button').forEach(day => {
      day.setAttribute('aria-label', dateLabel(day.dataset[dateKeys[ui.scope]]) + '，查看當日' + labels[ui.scope]);
      if (day.dataset[dateKeys[ui.scope]] === ui.date) day.setAttribute('aria-current', 'date');
      else day.removeAttribute('aria-current');
    });
    ui.miniTitle.textContent = workspace.querySelector('.admin-calendar-toolbar h3').textContent;
    const miniDates = monthDates(options.month).map(date => {
      if (!date) return node('span');
      const mini = button(String(Number(date.slice(8))), 'data-calendar-mini-date', dateLabel(date));
      mini.dataset.calendarMiniDate = date;
      mini.classList.toggle('is-outside-month', date.slice(0,7) !== options.month.slice(0,7));
      mini.classList.toggle('is-today', date === options.today);
      mini.setAttribute('aria-pressed', String(date === ui.date));
      return mini;
    });
    const focusedMiniDate = ui.miniGrid.contains(root.document.activeElement)
      ? root.document.activeElement.dataset.calendarMiniDate : '';
    ui.miniGrid.replaceChildren(...miniDates);
    if (focusedMiniDate) miniDates.find(date => date.dataset?.calendarMiniDate === focusedMiniDate)?.focus({preventScroll:true});
    updateDayCopy(ui);
    if (isDay) renderDay(ui);
    // Month view can outlive the previous merchant's permissions or session.
    else if (ui.scope === 'booking' || ui.scope === 'technician') ui.dayBody.replaceChildren();
  }

  const dayCopyStatuses = {
    pending:'待確認', confirmed:'已確認', completed:'已完成', cancellation_requested:'取消申請待審核',
  };
  function formatDayCopy(bookings) {
    const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
    const times = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
    return bookings.map(row => {
      if (!row || !times.test(row.startAt) || !times.test(row.endAt) ||
          !Object.hasOwn(dayCopyStatuses, row.status) || !Array.isArray(row.services) || !Array.isArray(row.technicianNames))
        throw new Error('BOOKING_DAY_COPY_INCOMPLETE');
      const count = Number(row.partySize);
      if (!Number.isSafeInteger(count) || count < 1 || count > 10) throw new Error('BOOKING_DAY_COPY_INCOMPLETE');
      const positions = new Map();
      for (const person of row.participants ?? []) {
        if (!person || !Number.isSafeInteger(person.position) || person.position < 1 || person.position > count ||
            positions.has(person.position) || !Array.isArray(person.services)) throw new Error('BOOKING_DAY_COPY_INCOMPLETE');
        positions.set(person.position, person);
      }
      const participants = Array.from({length:count}, (_, index) => {
        const position = index + 1;
        const person = positions.get(position);
        const legacySolo = count === 1 && !person;
        return {
          position,
          gender: person?.gender ?? (legacySolo ? row.gender : ''),
          items: (person?.services ?? (legacySolo ? row.services : []))
            .map(clean).filter(Boolean).map(serviceTitle => ({serviceTitle})),
          missingItemsLabel:'未記錄',
          technicianName: clean(person?.technicianName)
            || (legacySolo ? row.technicianNames.map(clean).filter(Boolean).join('、') : '') || '未指定',
        };
      });
      return root.BookingCopyText.formatClipboard({
        bookingDate:row.startAt.slice(0,10),startTime:row.startAt.slice(11),
        name:clean(row.name) || '會員',phone:clean(row.phone) || '未填',partySize:count,participants,
      });
    }).join('\n\n──────────\n\n');
  }

  function resetDayCopy(ui) {
    const view = ui.dayCopy;
    view.model = null;
    view.manual.value = '';
    view.manual.hidden = true;
    view.status.textContent = '';
    view.copy.disabled = true;
    view.reload.hidden = true;
  }
  function isDayCopyCurrent(ui, model) {
    return ui.dayCopy.model === model && ui.view === 'day' && ui.date === model.date &&
      ui.options.dayCopyScope?.() === model.scope;
  }
  function mountDayCopy(ui) {
    const area = node('div', 'calendar-day-copy');
    area.hidden = true;
    const copy = button('複製當日預約', 'data-calendar-day-copy');
    const reload = button('重新讀取', 'data-calendar-day-copy-reload');
    const status = node('p', 'calendar-day-copy-status');
    status.setAttribute('role', 'status');
    status.setAttribute('data-day-copy-status', '');
    const manual = node('textarea', 'calendar-day-copy-manual');
    manual.readOnly = true;
    manual.hidden = true;
    manual.setAttribute('aria-label', '當日預約，可手動選取複製');
    area.append(copy, reload, status, manual);
    ui.day.append(area);
    ui.dayCopy = {area, copy, reload, status, manual, model:null};
    reload.addEventListener('click', () => { resetDayCopy(ui); updateDayCopy(ui); });
    copy.addEventListener('click', () => {
      const view = ui.dayCopy, model = view.model;
      if (!model?.text || !isDayCopyCurrent(ui, model)) return;
      const config = ui.options.copyFrontdeskContext?.();
      const plan = root.BookingCopyText?.prepareClipboard?.(model.text,config,config?.business) ?? {text:model.text};
      if (plan.pending) {
        copy.disabled = true;
        view.status.textContent = root.BookingCopyText.frontdeskChecking;
        void plan.pending.then(() => {
          if (!isDayCopyCurrent(ui,model)) return;
          copy.disabled = false;
          view.status.textContent = root.BookingCopyText.frontdeskReady;
        });
        return;
      }
      const {text} = plan;
      const useManual = () => {
        if (!isDayCopyCurrent(ui, model)) return;
        view.manual.value = text;
        view.manual.hidden = false;
        view.manual.focus();
        view.manual.select();
        view.status.textContent = '無法自動複製，請選取下方文字手動複製。';
      };
      try {
        if (typeof root.navigator?.clipboard?.writeText !== 'function') { useManual(); return; }
        // Use the prepared text inside the click gesture (including Safari).
        Promise.resolve(root.navigator.clipboard.writeText(text)).then(() => {
          if (isDayCopyCurrent(ui, model)) view.status.textContent = '已複製當日 ' + model.count + ' 筆預約。';
        }, useManual);
      } catch (_) { useManual(); }
    });
  }
  function updateDayCopy(ui) {
    const view = ui.dayCopy;
    if (!view) return;
    const scope = ui.view === 'day' && typeof ui.options.loadDayCopy === 'function' ? ui.options.dayCopyScope?.() : '';
    view.area.hidden = !scope;
    if (!scope) { resetDayCopy(ui); return; }
    const config = ui.options.copyFrontdeskContext?.();
    const entrance = root.BookingCopyText?.prepareFrontdesk?.(config,config?.business);
    // The timeline snapshot is only an invalidation signal, never the data
    // source for the complete day. Identical refreshes need no extra fetch.
    const revision = JSON.stringify(ui.options.rows
      .filter(row => bookingSegment(row, ui.date))
      .map(row => JSON.stringify([row.bookingId, row.bookingDate, row.updatedAt, row.startTime, row.endTime,
        row.status, row.memberDisplayName, row.technicianName, row.partySize, row.cancellationRequestedAt]))
      .sort());
    if (view.model?.scope === scope && view.model.date === ui.date && view.model.revision === revision) return;
    resetDayCopy(ui);
    const model = {scope, date:ui.date, revision, count:0, text:''};
    view.model = model;
    view.status.textContent = '正在讀取當日預約…';
    void Promise.resolve().then(() => isDayCopyCurrent(ui, model) && ui.options.loadDayCopy(model.date)).then(async result => {
      if (!isDayCopyCurrent(ui, model)) return;
      if (result?.date !== model.date || !Array.isArray(result.bookings)) throw new Error('BOOKING_DAY_COPY_INCOMPLETE');
      model.count = result.bookings.length;
      model.text = model.count ? formatDayCopy(result.bookings) : '';
      if (model.count && entrance) {
        await entrance;
        if (!isDayCopyCurrent(ui,model)) return;
      }
      view.copy.disabled = !model.count;
      view.reload.hidden = false;
      view.status.textContent = model.count ? '當日共 ' + model.count + ' 筆可複製預約。' : '這一天沒有可複製的預約。';
    }).catch(() => {
      if (!isDayCopyCurrent(ui, model)) return;
      view.copy.disabled = true;
      view.reload.hidden = false;
      view.status.textContent = '無法完整讀取當日預約，請重新讀取。';
    });
  }

  function entryButton(ui, row, segment) {
    const isBooking = Boolean(row.bookingId);
    const id = row.bookingId || row.eventTicketId || row.calendarItemId;
    const title = isBooking ? String(row.memberDisplayName || row.memberCode || '會員') : String(row.title || '未命名項目');
    const entry = button('', 'data-calendar-entry');
    entry.dataset.calendarEntry = String(id || '');
    entry.classList.add('calendar-day-entry', row.itemType === 'holiday' ? 'is-holiday' : 'is-event');
    if (isBooking) entry.setAttribute('data-business-requires', 'booking');
    const accent = /^#[a-f0-9]{6}$/i.test(String(row.accent || '')) ? row.accent : '';
    if (accent) entry.style.setProperty('--calendar-item-accent', accent);
    const time = segment ? (segment.fromPreviousDay ? '前日 ' : '') + String(row.startTime || '').slice(0,5) + '–' + String(row.endTime || '').slice(0,5) + (segment.continues ? '（跨日）' : '') : (isBooking ? '時間未提供' : '全天');
    entry.append(node('small', 'calendar-day-entry-time', time), node('strong', '', title));
    if (isBooking) {
      if (row.status === 'pending' && !row.cancellationRequestedAt) entry.dataset.bookingTone = 'pending';
      const status = ({pending:'待確認',confirmed:'已確認',completed:'已完成'})[row.status] || '';
      const details = [status, row.technicianName, row.partySize > 1 ? row.partySize + ' 人' : ''].filter(Boolean).join(' · ');
      entry.append(node('small', '', details));
    }
    entry.addEventListener('click', () => ui.options.onOpen(row, entry));
    return entry;
  }
  function renderDay(ui) {
    const allDay = [], timed = [];
    for (const row of ui.options.rows || []) {
      const segment = row.bookingId ? bookingSegment(row, ui.date) : null;
      if (segment) timed.push({row, segment});
      else if (occursOn(row, ui.date)) allDay.push(row);
    }
    const content = [];
    if (allDay.length) {
      const section = node('div', 'calendar-all-day');
      section.append(node('span', 'calendar-time-label', '全天'));
      const entries = node('div', 'calendar-day-entries');
      allDay.forEach(row => entries.append(entryButton(ui, row)));
      section.append(entries);
      content.push(section);
    }
    const leavesByTechnician = new Map();
    for (const leave of (ui.scope === 'technician' || ui.scope === 'booking') ? (ui.options.technicianLeaves || []) : []) {
      if (occursOn(leave, ui.date) && !leavesByTechnician.has(leave.technicianId))
        leavesByTechnician.set(leave.technicianId, leave);
    }
    if (leavesByTechnician.size) {
      const section = node('div', 'calendar-all-day calendar-technician-leave-day');
      section.append(node('span', 'calendar-time-label', ui.scope === 'booking' ? '活動專屬技師休假' : '技師休假'));
      const entries = node('ul', 'calendar-technician-leave-names');
      for (const leave of leavesByTechnician.values()) entries.append(node('li', '', leave.displayName));
      section.append(entries);
      content.push(section);
    }
    if (!ui.options.bookingCopyOnly && !allDay.length && !timed.length && !leavesByTechnician.size) {
      const empty = node('p', 'calendar-day-empty', '這一天沒有' + labels[ui.scope] + (ui.scope === 'technician' || ui.scope === 'booking' ? '。' : '，可點選「＋」新增。'));
      empty.setAttribute('role', 'status');
      content.push(empty);
    }
    if (ui.scope === 'booking' && !ui.options.bookingCopyOnly) {
      timed.sort((a,b) => a.segment.start - b.segment.start || String(a.row.bookingId).localeCompare(String(b.row.bookingId)));
      const timeline = node('div', 'calendar-day-timeline');
      for (let hour=0; hour<24; hour++) {
        const slot = node('div', 'calendar-hour-row');
        slot.append(node('span', 'calendar-time-label', String(hour).padStart(2,'0') + ':00'));
        const entries = node('div', 'calendar-day-entries');
        timed.filter(item => Math.floor(item.segment.start / 60) === hour).forEach(item => entries.append(entryButton(ui, item.row, item.segment)));
        slot.append(entries);
        timeline.append(slot);
      }
      content.push(timeline);
    }
    ui.dayBody.replaceChildren(...content);
  }

  function clearBookingDayCopy(grid) {
    const ui = instances.get(grid);
    if (!ui?.dayCopy) return;
    resetDayCopy(ui);
    ui.dayCopy.area.hidden = true;
  }

  const api = Object.freeze({connect, shiftDate, monthSequence, monthDates, bookingSegment, clearBookingDayCopy});
  root.MemberAdminCalendarNavigation = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
