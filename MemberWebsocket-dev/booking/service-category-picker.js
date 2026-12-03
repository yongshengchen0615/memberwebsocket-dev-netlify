(() => {
  'use strict';

  // Presentation state only. Selected services, prices and validation remain
  // owned by app.js / group-booking.js, not by this responsive picker.
  const openByParticipant = new Map();
  let optionSequence = 0;

  function setExpanded(section, expanded) {
    section.dataset.serviceCategoryOpen = expanded ? 'true' : 'false';
    const trigger = Array.from(section.children).find((child) => child.classList?.contains('service-category-trigger'));
    trigger?.setAttribute('aria-expanded', String(expanded));
  }

  function enhance(container, participantIndex) {
    if (!container) return;
    const scope = String(participantIndex);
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
      setExpanded(section, openByParticipant.get(scope) === category);

      trigger.addEventListener('click', () => {
        const next = openByParticipant.get(scope) === category ? '' : category;
        openByParticipant.set(scope, next);
        sections.forEach((item) => setExpanded(item, item.dataset.serviceCategory === next));
      });
    });

    // The appointment dialog already owns keyboard focus; Escape closes only
    // the category list and returns focus to its trigger.
    if (container.dataset.categoryEscapeBound !== 'true') {
      container.dataset.categoryEscapeBound = 'true';
      container.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        const opened = Array.from(container.children).find((section) => section.dataset?.serviceCategoryOpen === 'true');
        if (!opened) return;
        event.preventDefault();
        event.stopPropagation();
        openByParticipant.set(scope, '');
        setExpanded(opened, false);
        Array.from(opened.children).find((child) => child.classList?.contains('service-category-trigger'))?.focus();
      });
    }
  }

  window.BookingServiceCategoryPicker = { enhance };
})();
