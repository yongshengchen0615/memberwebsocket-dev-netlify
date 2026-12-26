(() => {
  'use strict';

  // Presentation state only. Selected services, prices and validation remain
  // owned by app.js / group-booking.js, not by this responsive picker.
  const openByParticipant = new Map();
  let optionSequence = 0;
  let scrollSequence = 0;

  function scrollHeading(heading, { restoreFocus = false, isCurrent = () => true } = {}) {
    if (!heading || !window.matchMedia?.('(max-width: 768px)')?.matches) return;
    const sequence = ++scrollSequence;
    window.requestAnimationFrame(() => {
      if (sequence !== scrollSequence || !heading.isConnected || !isCurrent() ||
          heading.closest('.hidden, [hidden], .participant-card:not([open]), .frontdesk-edit-participant-card:not([open])')) return;
      // Keyboard users may lose their focused Add button during a successful
      // re-render. Restore focus in-place, without taking it from a notice.
      if (restoreFocus && document.activeElement === document.body) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
      const body = heading.closest('.booking-selection-modal-body, #bookingAdminCrudModal .booking-admin-modal-card, .frontdesk-edit-fields');
      if (body) {
        const offset = heading.getBoundingClientRect().top - body.getBoundingClientRect().top;
        if (offset >= 0 && offset <= 9) return; // Already aligned with the 8px scroll margin.
      }
      heading.scrollIntoView?.({
        block: 'start',
        inline: 'nearest',
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth',
      });
    });
  }

  function scrollToStart(fieldset, restoreFocus) {
    scrollHeading(fieldset?.querySelector(':scope > legend'), { restoreFocus });
  }

  function setExpanded(section, expanded) {
    section.dataset.serviceCategoryOpen = expanded ? 'true' : 'false';
    const trigger = Array.from(section.children).find((child) => child.classList?.contains('service-category-trigger'));
    trigger?.setAttribute('aria-expanded', String(expanded));
  }

  function enhance(container, participantIndex, { localState = false, selectionState = null } = {}) {
    if (!container) return;
    const scope = String(participantIndex);
    // An admin card retains its picker DOM, so its state can die with the
    // modal. Member cards are recreated and still use their indexed state.
    let localCategory = '';
    const getOpen = () => selectionState ? selectionState.openCategory : localState ? localCategory : openByParticipant.get(scope);
    const setOpen = (category) => {
      if (selectionState) selectionState.openCategory = category;
      else if (localState) localCategory = category;
      else openByParticipant.set(scope, category);
    };
    const sections = Array.from(container.children).filter((node) => node.classList?.contains('service-type-group'));
    if (!sections.length) return;
    container.classList.add('booking-service-category-grid');

    sections.forEach((section) => {
      const children = Array.from(section.children);
      const heading = children.find((child) => child.tagName === 'STRONG');
      const options = children.find((child) => child.classList?.contains('service-picker'));
      if (!heading || !options) return;

      const category = String(section.dataset.serviceCategory || heading.textContent || '').trim();
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'service-category-trigger';
      trigger.setAttribute('aria-controls', 'booking-service-category-options-' + (++optionSequence));
      options.id = trigger.getAttribute('aria-controls');
      const title = document.createElement('span');
      title.textContent = heading.textContent;
      const chevron = document.createElement('span');
      chevron.className = 'service-category-chevron';
      chevron.setAttribute('aria-hidden', 'true');
      chevron.textContent = '⌄';
      trigger.append(title, chevron);
      section.insertBefore(trigger, heading);
      section.dataset.serviceCategory = category;
      setExpanded(section, getOpen() === category);

      trigger.addEventListener('click', () => {
        if(!trigger.isConnected)return;
        const next = getOpen() === category ? '' : category;
        setOpen(next);
        sections.forEach((item) => setExpanded(item, item.dataset.serviceCategory === next));
        if (next) scrollHeading(trigger, { isCurrent: () => getOpen() === category });
      });
    });

    // The appointment dialog already owns keyboard focus; Escape closes only
    // the category list and returns focus to its trigger.
    if (container.dataset.categoryEscapeBound !== 'true') {
      container.dataset.categoryEscapeBound = 'true';
      container.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' ||
            (localState && !window.matchMedia?.('(max-width: 768px)')?.matches)) return;
        const opened = Array.from(container.children).find((section) => section.dataset?.serviceCategoryOpen === 'true' && !section.hidden);
        if (!opened) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen('');
        setExpanded(opened, false);
        Array.from(opened.children).find((child) => child.classList?.contains('service-category-trigger'))?.focus();
      });
    }
  }

  // Move existing editor rows between the available and selected sections.
  // Their native inputs and listeners remain the source of truth: duration,
  // quantity, server payloads and permission checks stay with each editor.
  function mountEditableRows(container, entries, participantIndex, serviceTypes = []) {
    const selectionState = {};
    const create = (tag, className, text) => {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text) element.textContent = text;
      return element;
    };

    function render(focusedEntry) {
      let availableCatalog;
      container.replaceChildren();
      container.classList.add('booking-editable-service-stack');
      for (const selected of [false, true]) {
        const field = create('fieldset', 'booking-editable-service-list');
        if (selected) field.dataset.editableSelected = '';
        field.append(create('legend', '', selected ? '目前選擇' : '可選項目'));
        const catalog = create('div', 'service-picker');
        if (!selected) availableCatalog = catalog;
        field.append(catalog);
        container.append(field);
        const groups = new Map();
        for (const entry of entries) {
          if (entry.check.checked !== selected) continue;
          const name = String(entry.category || '').trim() || '其他';
          const key = window.BookingServiceTypeColor?.normalize(name) || name.toLowerCase();
          if (!groups.has(key)) groups.set(key, { key, name, label: name, entries: [] });
          groups.get(key).entries.push(entry);
        }
        const sorter = window.BookingServicePriceSort;
        const groupRows = Array.from(groups.values());
        const visibleGroups = sorter?.sortGroupsByType(groupRows, serviceTypes) || groupRows;
        for (const group of visibleGroups) {
          const key = group.key;
          const section = create('section', 'booking-phone-service-group service-type-group');
          const options = create('div', 'service-picker booking-editable-service-options');
          if (!selected) {
            section.classList.add('booking-service-category');
            section.dataset.serviceCategory = key;
          }
          const color = window.BookingServiceTypeColor?.slot(group.name);
          if (Number.isInteger(color)) {
            section.dataset.serviceTypeColor = String(color);
            section.classList.add('booking-phone-type-' + color);
          }
          section.setAttribute('aria-label', group.name + '服務');
          section.append(create('strong', '', group.name + '（' + group.entries.length + '）'), options);
          const visibleEntries = !selected && sorter ? sorter.sortEntriesByPrice(group.entries, entry => entry.service) : group.entries;
          for (const entry of visibleEntries) {
            entry.action.textContent = selected ? '移除' : '增加';
            entry.action.setAttribute('aria-label', entry.action.textContent + ' ' + entry.title);
            entry.action.className = selected ? 'selected-service-remove' : 'service-add-button';
            entry.row.classList.toggle('is-selected', selected);
            options.append(entry.row);
          }
          catalog.append(section);
        }
        if (!groups.size) field.append(create('p', 'booking-editable-service-empty', selected ? '尚未選擇預約項目' : '目前沒有其他可加入的項目'));
      }
      enhance(availableCatalog, participantIndex, { localState: true, selectionState });
      if (focusedEntry) {
        const section = focusedEntry.row.closest('.booking-service-category');
        const collapsed = section?.dataset.serviceCategoryOpen === 'false' && window.matchMedia?.('(max-width: 768px)')?.matches;
        const target = collapsed ? section.querySelector('.service-category-trigger') : focusedEntry.action;
        target?.focus({ preventScroll: true });
        target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
      }
    }
    for (const [order, entry] of entries.entries()) {
      entry.check.dataset.editableOrder = String(order);
      entry.row.dataset.editableServiceRow = '';
      entry.row.classList.add('booking-editable-service-row');
      entry.check.hidden = true;
      entry.check.tabIndex = -1;
      entry.action = create('button', '');
      entry.action.type = 'button';
      entry.action.addEventListener('click', () => {
        if (entry.check.disabled) return;
        entry.check.checked = !entry.check.checked;
        entry.check.dispatchEvent(new Event('input', { bubbles: true }));
        entry.check.dispatchEvent(new Event('change', { bubbles: true }));
      });
      entry.row.append(entry.action);
      entry.check.addEventListener('change', () => render(document.activeElement === entry.action ? entry : null));
    }
    render();
  }

  window.BookingServiceCategoryPicker = { enhance, scrollToStart, mountEditableRows,
    capturePracticeView:()=>[...openByParticipant.entries()],
    restorePracticeView:(entries=[])=>{scrollSequence++;openByParticipant.clear();for(const [key,value] of entries)openByParticipant.set(key,value);
      // The closed first participant's picker may still have its previous DOM.
      // Sync it in place without loading services from an expired context.
      for (const section of document.querySelectorAll('#servicePicker .service-type-group')) {
        setExpanded(section, openByParticipant.get('0') === section.dataset.serviceCategory);
      }
    }
  };
})();
