/* global MEC */
// Owner page: retail products and samples (names for the checkout
// dropdowns), and accounts (add / edit / remove, flags, passwords).
(function () {
  'use strict';
  const { $, el, api } = MEC;
  const FLAG_LABELS = { doctor: 'Doctor', tech: 'Imaging (co-op)', optician: 'Optician', checkout: 'Checkout', owner: 'Owner' };
  let me = null;
  let accounts = [];
  let editing = null; // username being edited, or '' for a new account

  // ---- Tabs
  document.querySelectorAll('.form-tab').forEach((t) => t.addEventListener('click', () => {
    document.querySelectorAll('.form-tab').forEach((x) => x.classList.toggle('active', x === t));
    document.querySelectorAll('.admin-panel').forEach((p) => { p.hidden = p.id !== t.dataset.panel; });
    if (t.dataset.panel === 'panel-accounts') loadAccounts();
    if (t.dataset.panel === 'panel-wipe') loadWipe();
  }));

  // ---- Products / samples
  for (const panel of document.querySelectorAll('.admin-panel[data-list]')) {
    const list = panel.dataset.list;
    const form = panel.querySelector('.add-row');
    const error = panel.querySelector('.form-error');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.textContent = '';
      try {
        await api('POST', `/api/products/${list}`, { name: form.name.value });
        form.reset();
        form.name.focus();
      } catch (err) {
        error.textContent = err.message;
      }
    });
  }

  function renderLists(data) {
    for (const panel of document.querySelectorAll('.admin-panel[data-list]')) {
      const list = panel.dataset.list;
      const items = MEC.byName(data[list]);
      const ul = panel.querySelector('.name-list');
      ul.replaceChildren(...items.map((x) => {
        const remove = el('button', { type: 'button', class: 'small secondary', textContent: 'Remove' });
        remove.addEventListener('click', async () => {
          const keep = list === 'opticians' ? 'Patients they\'ve already started keep their name.' : 'Requests already sent keep it.';
          if (!confirm(`Remove "${x.name}" from the list? (${keep})`)) return;
          try { await api('DELETE', `/api/products/${list}/${x.id}`); } catch (err) { alert(err.message); }
        });
        return el('li', {}, el('span', { textContent: x.name }), remove);
      }));
      if (!items.length) ul.append(el('li', { class: 'empty', textContent: 'Nothing added yet.' }));
    }
  }

  // ---- Patient list: when it's wiped
  const pad = (n) => String(n).padStart(2, '0');
  /** ms -> "2026-11-30T23:00" for a datetime-local box (this computer's time). */
  const toLocalInput = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const whenText = (ms) => new Date(ms).toLocaleString([], { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  let wipeDailyShown = '';

  function showWipe(s) {
    const form = $('wipe-form');
    form.wipeTime.value = s.wipeTime;
    form.nextWipeAt.value = toLocalInput(s.nextWipeAt);
    wipeDailyShown = s.wipeTime;
    $('wipe-status').textContent = `${s.patients} patient${s.patients === 1 ? '' : 's'} saved now. Next wipe: ${whenText(s.nextWipeAt)}.`;
  }

  async function loadWipe() {
    $('wipe-error').textContent = '';
    try { showWipe(await api('GET', '/api/settings')); } catch (err) { $('wipe-error').textContent = err.message; }
  }

  // Changing the daily time moves the next wipe to match (it can still be changed after).
  $('wipe-form').wipeTime.addEventListener('change', () => {
    const t = $('wipe-form').wipeTime.value;
    if (!t || t === wipeDailyShown) return;
    const [h, m] = t.split(':').map(Number);
    const d = new Date();
    d.setHours(h, m, 0, 0);
    if (d <= new Date()) d.setDate(d.getDate() + 1);
    $('wipe-form').nextWipeAt.value = toLocalInput(d.getTime());
  });

  $('wipe-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = $('wipe-form');
    $('wipe-error').textContent = '';
    try {
      showWipe(await api('PUT', '/api/settings', {
        wipeTime: form.wipeTime.value, nextWipeAt: new Date(form.nextWipeAt.value).getTime(),
      }));
      $('wipe-status').textContent += ' Saved.';
    } catch (err) {
      $('wipe-error').textContent = err.message;
    }
  });

  $('wipe-now').addEventListener('click', async () => {
    if (!confirm('Wipe the patient list now? Every patient and open request is cleared for everyone. This can\'t be undone.')) return;
    try { showWipe(await api('POST', '/api/settings/wipe-now')); } catch (err) { $('wipe-error').textContent = err.message; }
  });

  // ---- Accounts
  async function loadAccounts() {
    const data = await api('GET', '/api/accounts');
    accounts = data.accounts;
    $('accounts-about').textContent = `Portal version ${data.version} · accounts file: ${data.usersFile}`;
    renderAccounts();
  }

  function renderAccounts() {
    $('accounts').replaceChildren(...accounts.map((a) => {
      const edit = el('button', { type: 'button', class: 'small secondary', textContent: 'Edit' });
      edit.addEventListener('click', () => openForm(a));
      return el('tr', { class: a.username === me.username ? 'is-me' : '' },
        el('td', {}, el('strong', { textContent: a.username }), a.username === me.username ? el('span', { class: 'you', textContent: ' (you)' }) : null),
        el('td', { textContent: a.firstName }),
        el('td', { textContent: a.displayName }),
        el('td', {}, ...a.roles.map((r) => el('span', { class: `flag flag-${r}`, textContent: FLAG_LABELS[r] || r }))),
        el('td', { textContent: (a.evcNames || []).join(', ') }),
        el('td', {}, edit));
    }));
  }

  function buildFlagBoxes() {
    $('flag-boxes').replaceChildren(...Object.entries(FLAG_LABELS).map(([id, label]) => {
      const box = el('input', { type: 'checkbox', name: `flag-${id}`, value: id });
      box.addEventListener('change', updateEvcField);
      return el('label', { class: 'pill' }, box, el('span', { textContent: label }));
    }));
  }

  function updateEvcField() {
    document.querySelector('.evc-field').hidden = !$('account-form')['flag-doctor'].checked;
  }

  function openForm(a) {
    const form = $('account-form');
    editing = a ? a.username : '';
    $('account-form-title').textContent = a ? `Edit ${a.username}` : 'Add account';
    form.username.value = a ? a.username : '';
    form.firstName.value = a ? a.firstName : '';
    form.displayName.value = a ? a.displayName : '';
    form.evcNames.value = a ? (a.evcNames || []).join(', ') : '';
    form.password.value = '';
    form.password.required = !a;
    $('password-hint').textContent = a ? 'Leave blank to keep the current password.' : 'Their starting password.';
    form.mustChange.checked = true;
    for (const id of Object.keys(FLAG_LABELS)) form[`flag-${id}`].checked = !!a && a.roles.includes(id);
    $('remove-account').hidden = !a || a.username === me.username;
    $('account-error').textContent = '';
    updateEvcField();
    form.hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    form.username.focus();
  }

  $('add-account').addEventListener('click', () => openForm(null));
  $('cancel-account').addEventListener('click', () => { $('account-form').hidden = true; });

  $('account-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = $('account-form');
    const body = {
      username: form.username.value,
      firstName: form.firstName.value,
      displayName: form.displayName.value,
      evcNames: form.evcNames.value,
      roles: Object.keys(FLAG_LABELS).filter((id) => form[`flag-${id}`].checked),
      password: form.password.value,
      mustChangePassword: form.mustChange.checked,
    };
    $('account-error').textContent = '';
    try {
      if (editing) await api('PUT', `/api/accounts/${encodeURIComponent(editing)}`, body);
      else await api('POST', '/api/accounts', body);
      form.hidden = true;
      await loadAccounts();
      // If the owner renamed themselves, their session follows; refresh "me".
      if (editing === me.username) me = await MEC.initHeader();
    } catch (err) {
      $('account-error').textContent = err.message;
    }
  });

  $('remove-account').addEventListener('click', async () => {
    if (!editing || !confirm(`Remove the account "${editing}"? They will be logged out and can't log in again.`)) return;
    try {
      await api('DELETE', `/api/accounts/${encodeURIComponent(editing)}`);
      $('account-form').hidden = true;
      await loadAccounts();
    } catch (err) {
      $('account-error').textContent = err.message;
    }
  });

  buildFlagBoxes();
  // "← Back": to the portal page you came from (doctor, imaging, optical,
  // checkout...), or your own home page if you opened Owner directly.
  function setupBack(user) {
    let target = null;
    try { target = sessionStorage.getItem('mec-last-page'); } catch { /* ignore */ }
    // Only pages this account can open.
    const allowed = { '/': 'doctor', '/tech': 'tech', '/optical': 'optician', '/checkout': 'checkout' };
    if (target && !(user.roles.includes(allowed[target]) || user.roles.includes('doctor'))) target = null;
    const home = user.home && user.home !== '/admin' ? user.home : (user.roles.includes('doctor') ? '/' : '/settings');
    const link = $('back-link');
    link.href = target || home;
    const names = { '/': 'Doctor view', '/tech': 'Imaging room', '/optical': 'Optical', '/checkout': 'Checkout', '/settings': 'Settings' };
    link.textContent = `← Back to ${names[(target || home).split('?')[0]] || 'the portal'}`;
  }

  MEC.initHeader().then((user) => {
    me = user;
    setupBack(user);
    MEC.connect((data) => renderLists(data));
  }).catch(() => { /* api() redirects to login */ });
})();
