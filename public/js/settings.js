/* global MEC */
(function () {
  'use strict';
  const { $, api } = MEC;
  const form = $('password-form');
  let me = null;

  function showUser(user) {
    me = user;
    $('user-username').textContent = user.username;
    $('must-change').hidden = !user.mustChangePassword;
    const back = $('back-link');
    back.href = (user.home || '/');
    back.hidden = user.mustChangePassword;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    $('password-error').textContent = '';
    $('password-ok').textContent = '';
    if (form.next.value !== form.confirm.value) {
      $('password-error').textContent = 'The new passwords don’t match.';
      return;
    }
    try {
      const { user } = await api('POST', '/api/password', { current: form.current.value, next: form.next.value });
      const wasForced = me && me.mustChangePassword;
      form.reset();
      showUser(user);
      if (wasForced) {
        location.href = (user.home || '/');
        return;
      }
      $('password-ok').textContent = 'Password changed. Other computers using this account have been logged out.';
    } catch (err) {
      $('password-error').textContent = err.message;
    }
  });

  // Alerts per queue, for accounts with more than one queue page (e.g. Optician + Checkout).
  function showAlerts(user) {
    const pages = MEC.QUEUE_PAGES.filter((q) => user.roles.includes(q.role));
    $('alerts-form').hidden = user.mustChangePassword || pages.length < 2 || user.roles.includes('doctor');
    $('alert-boxes').replaceChildren(...pages.map((q) => {
      const box = MEC.el('input', { type: 'checkbox', checked: !(user.alerts && user.alerts[q.field] === false) });
      box.addEventListener('change', async () => {
        $('alerts-ok').textContent = '';
        try {
          await MEC.setAlertsFor(q.field, box.checked);
          $('alerts-ok').textContent = `${q.label} alerts ${box.checked ? 'on' : 'off'}.`;
        } catch (err) { box.checked = !box.checked; $('alerts-ok').textContent = err.message; }
      });
      return MEC.el('label', { class: 'alert-box' }, box, MEC.el('span', { textContent: `${q.label} queue` }));
    }));
  }

  MEC.initHeader().then((user) => { showUser(user); showAlerts(user); }).catch(() => { /* api() redirects to login */ });
})();
