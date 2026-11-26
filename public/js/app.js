/* global CATALOGUE, MEC */
(function () {
  'use strict';

  const { $, el, api, sectionById, queueOrder } = window.MEC;

  const state = { patients: [], selectedId: null, me: null };

  // ---------------------------------------------------------------------
  // Build the order form from the catalogue (once)
  // ---------------------------------------------------------------------
  function buildForm() {

    const container = $('sections');
    for (const section of CATALOGUE.sections) {
      const card = el('fieldset', { class: 'section-card', dataset: { section: section.id } },
        el('legend', { textContent: section.title }));

      for (const test of section.tests) {
        const checkbox = el('input', { type: 'checkbox', name: `${section.id}:${test.id}` });
        const time = el('input', {
          type: 'time', class: 'time', name: `${section.id}:${test.id}:time`,
          title: 'Optional: when should this be done?', disabled: true,
        });
        const row = el('div', { class: 'test-row' },
          el('label', { class: 'test-check' }, checkbox, el('span', { textContent: test.label })));

        const groupsWrap = el('div', { class: 'groups' });
        const groupInputs = [];
        for (const group of test.groups || []) {
          const pillRow = el('div', { class: 'pill-row small' });
          group.choices.forEach((choice, i) => {
            const radio = el('input', {
              type: 'radio', name: `${section.id}:${test.id}:${group.id}`, value: choice.id,
              checked: i === 0, disabled: true,
            });
            groupInputs.push(radio);
            pillRow.append(el('label', { class: 'pill' }, radio, el('span', { textContent: choice.label })));
          });
          groupsWrap.append(pillRow);
        }
        if (groupInputs.length) row.append(groupsWrap);

        row.append(el('label', { class: 'time-label' }, el('span', { textContent: 'Time' }), time));

        checkbox.addEventListener('change', () => {
          row.classList.toggle('selected', checkbox.checked);
          time.disabled = !checkbox.checked;
          groupInputs.forEach((r) => { r.disabled = !checkbox.checked; });
        });
        card.append(row);
      }

      if (section.notes) {
        card.append(el('textarea', {
          name: `${section.id}:notes`, class: 'notes', rows: 2, maxLength: 500,
          placeholder: `Written instructions for ${section.title} (optional)`,
        }));
      }
      container.append(card);
    }

    const destWrap = $('destinations');
    for (const d of CATALOGUE.destinations) {
      destWrap.append(el('label', { class: 'pill' },
        el('input', { type: 'radio', name: 'destination', value: d.id, required: true }),
        el('span', { textContent: d.label })));
    }

    $('order-form').addEventListener('submit', submitOrder);
    $('cancel-order').addEventListener('click', cancelOrder);
  }

  // Read the form into the shape the server expects.
  function readForm() {
    const form = $('order-form');
    const order = { sections: {}, destination: form.destination.value };
    for (const section of CATALOGUE.sections) {
      const s = { tests: {} };
      for (const test of section.tests) {
        const selected = form[`${section.id}:${test.id}`].checked;
        const options = {};
        for (const g of test.groups || []) options[g.id] = form[`${section.id}:${test.id}:${g.id}`].value;
        s.tests[test.id] = { selected, options, time: form[`${section.id}:${test.id}:time`].value };
      }
      if (section.notes) s.notes = form[`${section.id}:notes`].value;
      order.sections[section.id] = s;
    }
    return order;
  }

  // Fill the form from an existing order (or clear it).
  function fillForm(order) {
    const form = $('order-form');
    const bySection = Object.fromEntries((order?.sections || []).map((s) => [s.id, s]));
    for (const section of CATALOGUE.sections) {
      const saved = bySection[section.id];
      for (const test of section.tests) {
        const savedTest = saved?.tests.find((t) => t.id === test.id);
        const cb = form[`${section.id}:${test.id}`];
        cb.checked = !!savedTest;
        form[`${section.id}:${test.id}:time`].value = savedTest?.time || '';
        for (const g of test.groups || []) {
          form[`${section.id}:${test.id}:${g.id}`].value = savedTest?.options[g.id] || g.choices[0].id;
        }
        cb.dispatchEvent(new Event('change'));
      }
      if (section.notes) form[`${section.id}:notes`].value = saved?.notes || '';
    }
    form.querySelectorAll('input[name="destination"]').forEach((r) => {
      r.checked = order ? r.value === order.destination : false;
    });
    // The server records whoever sends or updates the request.
    $('order-doctor').textContent = state.me ? state.me.displayName : '';
    $('form-error').textContent = '';
    $('submit-order').textContent = order ? 'Update request' : 'Send to imaging';
    $('cancel-order').hidden = !order;
  }

  async function submitOrder(e) {
    e.preventDefault();
    const patient = selectedPatient();
    if (!patient) return;
    $('form-error').textContent = '';
    try {
      await api('PUT', `/api/patients/${patient.id}/order`, readForm());
    } catch (err) {
      $('form-error').textContent = err.message;
    }
  }

  // ---------------------------------------------------------------------
  // Optical / Dispensary tab
  // ---------------------------------------------------------------------
  // ---- Prescription grid helpers -------------------------------------
  const RX = CATALOGUE.optical;
  const rxName = (eye, f) => `rx:${eye}:${f}`;

  /** Tidies a typed value: "-2.5" -> "-2.50", "2" -> "+2.00", "pl" -> "Plano", axis "90.0" -> "90". */
  function formatRx(field, raw) {
    const v = String(raw || '').trim();
    if (!v) return '';
    if (field !== 'axis' && /^(pl|plano)$/i.test(v)) return 'Plano';
    const n = Number(v.replace(/^\+/, ''));
    if (!Number.isFinite(n)) return v;
    if (field === 'axis') return String(Math.round(n));
    if (field === 'sph' && n === 0) return 'Plano';
    return `${n > 0 ? '+' : n < 0 ? '-' : ''}${Math.abs(n).toFixed(2)}`;
  }

  /** Why a value looks unusual (shown as an orange outline), or '' if it looks fine. */
  function rxWarning(field, value, eyeValues) {
    if (field === 'axis') {
      if (!value) return eyeValues.cyl && eyeValues.cyl !== 'Plano' ? 'CYL entered without an axis' : '';
      const n = Number(value);
      return Number.isInteger(n) && n >= 1 && n <= 180 ? '' : 'Axis is usually 1–180';
    }
    if (!value || value === 'Plano') return '';
    const n = Number(value.replace(/^\+/, ''));
    if (!Number.isFinite(n)) return 'Not a number';
    if (Math.abs(n * 4 - Math.round(n * 4)) > 1e-9) return 'Usually in 0.25 steps';
    if (field === 'add' && n <= 0) return 'Add is usually positive';
    if (Math.abs(n) > 30) return 'Unusually large';
    return '';
  }

  function checkRxGrid() {
    const form = $('optical-form');
    for (const eye of RX.rxEyes) {
      const values = Object.fromEntries(RX.rxFields.map((f) => [f.id, form[rxName(eye.id, f.id)].value]));
      for (const f of RX.rxFields) {
        const input = form[rxName(eye.id, f.id)];
        const warn = input.disabled ? '' : rxWarning(f.id, input.value, values);
        input.classList.toggle('rx-warn', !!warn);
        input.title = warn;
      }
    }
  }

  function buildRxGrid() {
    const grid = el('table', { class: 'rx-grid' },
      el('thead', {}, el('tr', {}, el('th'), ...RX.rxFields.map((f) => el('th', { textContent: f.label })))));
    const body = el('tbody');
    for (const eye of RX.rxEyes) {
      const row = el('tr', {}, el('th', { textContent: eye.label }));
      for (const f of RX.rxFields) {
        const input = el('input', {
          type: 'text', name: rxName(eye.id, f.id), class: 'rx-input', maxLength: 8, autocomplete: 'off',
          inputMode: 'decimal', disabled: true, 'aria-label': `${eye.label} ${f.label}`,
        });
        input.addEventListener('blur', () => { input.value = formatRx(f.id, input.value); checkRxGrid(); });
        input.addEventListener('input', checkRxGrid);
        row.append(el('td', {}, input));
      }
      body.append(row);
    }
    grid.append(body);
    const noChange = el('input', { type: 'checkbox', name: 'rx:nochange', disabled: true });
    const note = el('input', {
      type: 'text', name: 'optical:prescription:detail', class: 'optical-detail rx-note', maxLength: 300, disabled: true,
      placeholder: 'Or describe the Rx here (e.g. contact lenses, prism)',
    });
    const wrap = el('div', { class: 'rx-wrap' }, grid,
      el('label', { class: 'rx-nochange-label' }, noChange, el('span', { textContent: 'No Rx change' })), note);
    noChange.addEventListener('change', updateRxEnabled);
    return wrap;
  }

  /** Grid boxes are usable when Prescription is ticked and "No Rx change" isn't. */
  function updateRxEnabled() {
    const form = $('optical-form');
    const on = form['optical:prescription'].checked;
    form['rx:nochange'].disabled = !on;
    form['optical:prescription:detail'].disabled = !on; // the note stays usable with "No Rx change"
    for (const eye of RX.rxEyes) {
      for (const f of RX.rxFields) form[rxName(eye.id, f.id)].disabled = !on || form['rx:nochange'].checked;
    }
    checkRxGrid();
  }

  function buildOpticalForm() {
    const wrap = $('optical-items');
    for (const item of CATALOGUE.optical.items) {
      const checkbox = el('input', { type: 'checkbox', name: `optical:${item.id}` });
      const row = el('div', { class: `test-row optical-row${item.type === 'rx' ? ' optical-rx' : ''}` },
        el('label', { class: 'test-check' }, checkbox, el('span', { textContent: item.label })));
      let detail = null;
      if (item.type === 'rx') {
        row.append(buildRxGrid());
      } else {
        detail = el('input', {
          type: 'text', class: 'optical-detail', name: `optical:${item.id}:detail`,
          maxLength: 300, placeholder: item.placeholder || 'Details', disabled: true,
        });
        row.append(detail);
      }
      checkbox.addEventListener('change', () => {
        row.classList.toggle('selected', checkbox.checked);
        if (detail) {
          detail.disabled = !checkbox.checked;
          if (checkbox.checked && document.activeElement === checkbox) detail.focus();
        } else {
          updateRxEnabled();
        }
      });
      wrap.append(row);
    }
    $('optical-form').addEventListener('submit', submitOptical);
    $('cancel-optical').addEventListener('click', cancelOptical);
  }

  function readOptical() {
    const form = $('optical-form');
    const items = {};
    for (const item of CATALOGUE.optical.items) {
      const selected = form[`optical:${item.id}`].checked;
      if (item.type === 'rx') {
        const rx = {};
        for (const eye of RX.rxEyes) {
          rx[eye.id] = {};
          for (const f of RX.rxFields) rx[eye.id][f.id] = formatRx(f.id, form[rxName(eye.id, f.id)].value);
        }
        items[item.id] = { selected, noChange: form['rx:nochange'].checked, rx, detail: form['optical:prescription:detail'].value };
      } else {
        items[item.id] = { selected, detail: form[`optical:${item.id}:detail`].value };
      }
    }
    return { items, notes: form['optical-notes'].value };
  }

  function fillOptical(optical) {
    const form = $('optical-form');
    const byId = Object.fromEntries((optical?.items || []).map((i) => [i.id, i]));
    for (const item of CATALOGUE.optical.items) {
      const saved = byId[item.id];
      const cb = form[`optical:${item.id}`];
      cb.checked = !!saved;
      if (item.type === 'rx') {
        form['rx:nochange'].checked = !!saved?.noChange;
        form['optical:prescription:detail'].value = saved?.detail || '';
        for (const eye of RX.rxEyes) {
          for (const f of RX.rxFields) form[rxName(eye.id, f.id)].value = saved?.rx?.[eye.id]?.[f.id] || '';
        }
      } else {
        form[`optical:${item.id}:detail`].value = saved?.detail || '';
      }
      cb.dispatchEvent(new Event('change'));
    }
    form['optical-notes'].value = optical?.notes || '';
    $('optical-error').textContent = '';
    $('submit-optical').textContent = optical ? 'Update optical request' : 'Send to optician';
    $('cancel-optical').hidden = !optical;
  }

  async function submitOptical(e) {
    e.preventDefault();
    const patient = selectedPatient();
    if (!patient) return;
    $('optical-error').textContent = '';
    try {
      await api('PUT', `/api/patients/${patient.id}/optical`, readOptical());
    } catch (err) {
      $('optical-error').textContent = err.message;
    }
  }

  async function cancelOptical() {
    const patient = selectedPatient();
    if (!patient || !confirm(`Cancel the optical request for ${patient.name}?`)) return;
    try {
      await api('DELETE', `/api/patients/${patient.id}/optical`);
    } catch (err) {
      $('optical-error').textContent = err.message;
    }
  }

  // Imaging / Optical tabs on the request form
  function showFormTab(formId) {
    document.querySelectorAll('.form-tab').forEach((t) => t.classList.toggle('active', t.dataset.form === formId));
    $('order-form').hidden = formId !== 'order-form';
    $('optical-form').hidden = formId !== 'optical-form';
  }
  document.querySelectorAll('.form-tab').forEach((t) => t.addEventListener('click', () => showFormTab(t.dataset.form)));

  const REQUEST_STATUS = {
    order: { queued: 'waiting', 'in-progress': 'in imaging' },
    optical: { queued: 'waiting', 'in-progress': 'with optician' },
  };
  function updateTabStatus(p) {
    for (const field of ['order', 'optical']) {
      const r = p && p[field];
      $(`tab-status-${field}`).textContent = r ? `· ${REQUEST_STATUS[field][r.status]}` : '';
    }
  }

  async function cancelOrder() {
    const patient = selectedPatient();
    if (!patient || !confirm(`Cancel the imaging request for ${patient.name}?`)) return;
    try {
      await api('DELETE', `/api/patients/${patient.id}/order`);
    } catch (err) {
      $('form-error').textContent = err.message;
    }
  }

  // ---------------------------------------------------------------------
  // Patient list
  // ---------------------------------------------------------------------
  // Only the doctor's own (and unassigned) patients can be opened.
  function selectedPatient() {
    return state.patients.find((p) => p.id === state.selectedId && p.editable) || null;
  }

  function selectPatient(id) {
    state.selectedId = id;
    renderList();
    const patient = selectedPatient();
    $('no-selection').hidden = !!patient;
    $('patient-panel').hidden = !patient;
    if (patient) {
      $('order-patient').textContent = patient.name;
      fillForm(patient.order);
      fillOptical(patient.optical);
      updateTabStatus(patient);
    }
  }

  const STATUS_LABEL = { queued: 'Waiting for imaging', 'in-progress': 'In imaging' };

  function matchesSearch(p) {
    const q = $('patient-search').value.trim().toLowerCase();
    return !q || p.name.toLowerCase().includes(q);
  }

  function renderList() {
    const queue = queueOrder(state.patients);
    const queuePos = new Map();
    queue.filter((p) => p.order.status === 'queued').forEach((p, i) => queuePos.set(p.id, i + 1));

    // ---- Left: patient list (in queue first, then newest arrivals)
    const list = $('patient-list');
    list.replaceChildren();
    const rank = (p) => (p.order ? 0 : p.optical ? 1 : 2);
    const queueIndex = new Map(queue.map((p, i) => [p.id, i]));
    const sorted = [...state.patients].sort((a, b) =>
      rank(a) - rank(b) ||
      (a.order ? queueIndex.get(a.id) - queueIndex.get(b.id) : b.addedAt - a.addedAt));

    const mine = sorted.filter((p) => p.editable);
    for (const p of mine) {
      if (!matchesSearch(p)) continue;
      const status = p.order?.status;
      const item = el('li', {
        class: `patient ${p.id === state.selectedId ? 'active' : ''} ${status ? `status-${status}` : ''}`,
      });
      item.addEventListener('click', () => selectPatient(p.id));
      item.append(el('div', { class: 'patient-head' },
        el('strong', { textContent: p.name },
          p.unassigned ? el('span', { class: 'unassigned', textContent: 'Unassigned', title: 'eVisionCare doctor not matched to an account' }) : null),
        el('span', { class: 'badges' },
          status
            ? el('span', { class: `badge badge-${status}`,
                textContent: status === 'queued' ? `#${queuePos.get(p.id)} in queue` : STATUS_LABEL[status] })
            : null,
          p.optical
            ? el('span', { class: 'badge badge-optical',
                textContent: p.optical.status === 'queued' ? 'Optical: waiting' : 'With optician' })
            : null)));
      list.append(item);
    }

    $('patient-empty').hidden = mine.length > 0;
    if (mine.length && !list.children.length) {
      list.append(el('li', { class: 'empty', textContent: 'No patients match your search.' }));
    }

    queueView.render();

    const counts = MEC.queueCounts(state.patients);
    $('stat-queued').textContent = `${counts.waiting} waiting`;
    $('stat-progress').textContent = `${counts.inImaging} in imaging`;
  }

  const queueView = MEC.createQueue({
    root: $('queue-bar'),
    layout: 'row',
    storageKey: 'mec-imaging-machine',
    getPatients: () => state.patients,
    getSelectedId: () => state.selectedId,
    // Other doctors' patients are visible in the queue but can't be opened.
    onSelect: (id) => { if (state.patients.some((p) => p.id === id && p.editable)) selectPatient(id); },
    labels: { start: 'Start imaging', back: 'Back to queue', complete: () => 'Complete' },
  });

  $('patient-search').addEventListener('input', renderList);

  // ---------------------------------------------------------------------
  // Live updates
  // ---------------------------------------------------------------------
  function applySnapshot(data) {
    const prevSelected = selectedPatient();
    state.patients = data.patients;
    const nowSelected = selectedPatient();

    renderList();
    if (prevSelected && !nowSelected) {
      selectPatient(null);
    } else if (nowSelected) {
      // Someone (maybe us) changed this patient's requests – refresh the forms.
      if (JSON.stringify(prevSelected?.order) !== JSON.stringify(nowSelected.order)) fillForm(nowSelected.order);
      if (JSON.stringify(prevSelected?.optical) !== JSON.stringify(nowSelected.optical)) fillOptical(nowSelected.optical);
      updateTabStatus(nowSelected);
    }
  }

  buildForm();
  buildOpticalForm();
  renderList();
  MEC.initHeader().then((me) => {
    state.me = me;
    MEC.connect(applySnapshot);
  }).catch(() => { /* api() redirects to login */ });
})();
