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

  window.BookingServiceCategoryPicker = { enhance, scrollToStart };
})();
