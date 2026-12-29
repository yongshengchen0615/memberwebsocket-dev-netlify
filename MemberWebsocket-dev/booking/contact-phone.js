(() => {
  'use strict';

  // Display Taiwan mobiles locally; leave stored numbers and SMS verification untouched.
  function format(value) {
    const phone = String(value ?? '').trim();
    const compact = phone.replace(/[()\s.\-]/g, '');
    const match = /^(?:\+?8860?9|09)(\d{8})$/.exec(compact);
    return match ? `09${match[1]}` : phone;
  }

  function dial(value) {
    const number = String(value ?? '').replace(/[()\s.\-]/g, '');
    return /^\+?\d{6,15}$/.test(number) ? number : '';
  }

  window.BookingContactPhone = Object.freeze({ format, dial });
})();
