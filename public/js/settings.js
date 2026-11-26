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
    back.href = ({ tech: '/tech', optician: '/optical' }[user.role] || '/');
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
        location.href = ({ tech: '/tech', optician: '/optical' }[user.role] || '/');
        return;
      }
      $('password-ok').textContent = 'Password changed. Other computers using this account have been logged out.';
    } catch (err) {
      $('password-error').textContent = err.message;
    }
  });

  MEC.initHeader().then(showUser).catch(() => { /* api() redirects to login */ });
})();
