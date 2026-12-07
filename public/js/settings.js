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

  // Alerts per queue: every queue this account can see (its own on by default, others off).
  let notifyReady = false;
  function showAlerts(user) {
    const kinds = MEC.alertKinds(user);
    const pages = MEC.QUEUE_PAGES.filter((q) => kinds.includes(q.field));
    $('alerts-form').hidden = user.mustChangePassword || !pages.length;
    if (!notifyReady && !$('alerts-form').hidden) { MEC.setupNotifyButton($('alerts-notify'), 'You\'ll be alerted about the queues ticked above.'); notifyReady = true; }
    $('alert-boxes').replaceChildren(...pages.map((q) => {
      const own = user.roles.includes(q.role);
      const box = MEC.el('input', { type: 'checkbox', checked: MEC.alertsOn(q.field, user), dataset: { kind: q.field } });
      box.addEventListener('change', async () => {
        $('alerts-ok').textContent = '';
        try {
          await MEC.setAlertsFor(q.field, box.checked);
          $('alerts-ok').textContent = `${q.label} alerts ${box.checked ? 'on' : 'off'}.`;
        } catch (err) { box.checked = !box.checked; $('alerts-ok').textContent = err.message; }
      });
      const extra = q.field === 'checkout' ? ' (and checkout-desk messages)' : '';
      return MEC.el('label', { class: 'alert-box' }, box, MEC.el('span', { textContent: `${q.label} queue${extra}` }),
        own ? null : MEC.el('span', { class: 'alert-note', textContent: 'not your queue: off unless ticked' }));
    }));
  }

  // ---- Doctors: their colour on queue cards
  const PALETTE = ['#3387c5', '#2e8b57', '#8e4dbf', '#c2416b', '#e07a1f', '#c9a227', '#0f8b8d', '#5b6b8c', '#b23a48', '#6a994e', '#d1495b', '#393c7f'];
  function showColor(user) {
    $('color-form').hidden = user.mustChangePassword || !user.roles.includes('doctor');
    if ($('color-form').hidden) return;
    const preview = $('color-preview');
    preview.textContent = user.displayName;
    const paint = (c) => {
      preview.style.background = c || ''; preview.style.color = c ? MEC.textOn(c) : ''; preview.style.borderColor = c || '';
      document.querySelectorAll('.swatch').forEach((sw) => sw.classList.toggle('chosen', sw.dataset.color === (c || '')));
    };
    const save = async (c) => {
      $('color-ok').textContent = '';
      try {
        await api('PUT', '/api/me/look', { color: c });
        paint(c);
        $('color-ok').textContent = c ? 'Saved.' : 'Back to the plain bubble.';
      } catch (err) { $('color-ok').textContent = err.message; }
    };
    const custom = MEC.el('input', { type: 'color', class: 'swatch-custom', title: 'Any colour', value: user.color && !PALETTE.includes(user.color) ? user.color : '#888888' });
    custom.addEventListener('change', () => save(custom.value));
    $('color-swatches').replaceChildren(
      MEC.el('button', { type: 'button', class: 'swatch none', dataset: { color: '' }, title: 'No colour (plain bubble)', textContent: '–' }),
      ...PALETTE.map((c) => {
        const b = MEC.el('button', { type: 'button', class: 'swatch', dataset: { color: c }, title: c });
        b.style.background = c;
        return b;
      }),
      MEC.el('label', { class: 'swatch-custom-wrap', title: 'Pick any colour' }, custom, MEC.el('span', { textContent: 'Other…' })));
    $('color-swatches').addEventListener('click', (e) => {
      const b = e.target.closest('.swatch');
      if (b) save(b.dataset.color || null);
    });
    paint(user.color);
  }

  // ---- Everyone: colour theme (three colours)
  function showTheme(user) {
    $('theme-form').hidden = user.mustChangePassword;
    if ($('theme-form').hidden) return;
    const form = $('theme-form');
    const current = () => ({ navy: form.navy.value, blue: form.blue.value, sky: form.sky.value });
    const setInputs = (t) => { const d = MEC.THEME_PRESETS[0]; for (const k of ['navy', 'blue', 'sky']) form[k].value = (t && t[k]) || d[k]; };
    const markPreset = () => {
      const c = current();
      document.querySelectorAll('.theme-preset').forEach((b) => {
        const p = MEC.THEME_PRESETS.find((x) => x.id === b.dataset.id);
        b.classList.toggle('chosen', ['navy', 'blue', 'sky'].every((k) => p[k] === c[k]));
      });
    };
    const preview = () => { MEC.applyTheme(current()); markPreset(); $('theme-ok').textContent = ''; checkMain(); };
    const checkMain = () => {
      const tooLight = MEC.textOn(form.navy.value) !== '#ffffff';
      $('theme-error').textContent = tooLight ? 'That main colour is too light for white text. Pick a darker one.' : '';
      $('theme-save').disabled = tooLight;
    };
    $('theme-presets').replaceChildren(...MEC.THEME_PRESETS.map((p) => {
      const b = MEC.el('button', { type: 'button', class: 'theme-preset', dataset: { id: p.id } },
        MEC.el('span', { class: 'theme-dots' }, ...['navy', 'blue', 'sky'].map((k) => { const d = MEC.el('span', { class: 'dot' }); d.style.background = p[k]; return d; })),
        MEC.el('span', { textContent: p.name }));
      b.addEventListener('click', () => { setInputs(p); preview(); });
      return b;
    }));
    for (const k of ['navy', 'blue', 'sky']) form[k].addEventListener('input', preview);
    $('theme-save').addEventListener('click', async () => {
      const t = current();
      const isDefault = ['navy', 'blue', 'sky'].every((k) => MEC.THEME_PRESETS[0][k] === t[k]);
      try {
        const { user: u } = await api('PUT', '/api/me/look', { theme: isDefault ? null : t });
        MEC.rememberTheme(u.theme);
        $('theme-ok').textContent = 'Theme saved. It applies on every page and computer you log in to.';
      } catch (err) { $('theme-error').textContent = err.message; }
    });
    $('theme-reset').addEventListener('click', async () => {
      setInputs(null); preview();
      try {
        await api('PUT', '/api/me/look', { theme: null });
        MEC.rememberTheme(null);
        $('theme-ok').textContent = 'Back to the Milton Eye Care colours.';
      } catch (err) { $('theme-error').textContent = err.message; }
    });
    setInputs(user.theme); markPreset(); checkMain();
  }

  MEC.initHeader().then((user) => { showUser(user); showAlerts(user); showColor(user); showTheme(user); }).catch(() => { /* api() redirects to login */ });
})();
