/* global CATALOGUE */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') node.className = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k in node) node[k] = v;
      else node.setAttribute(k, v);
    }
    for (const c of children) if (c != null) node.append(c);
    return node;
  };

  const state = { patients: [], selectedId: null, machine: 'all' };
  const DOCTOR_KEY = 'mec-imaging-doctor';
  const MACHINE_KEY = 'mec-imaging-machine';

  // ---------------------------------------------------------------------
  // Lookups
  // ---------------------------------------------------------------------
  const sectionById = Object.fromEntries(CATALOGUE.sections.map((s) => [s.id, s]));
  const destinationLabel = Object.fromEntries(CATALOGUE.destinations.map((d) => [d.id, d.label]));

  function testLabel(sectionId, test) {
    const def = sectionById[sectionId].tests.find((t) => t.id === test.id);
    if (!def) return test.id;
    const opts = (def.groups || []).map((g) => g.choices.find((c) => c.id === test.options[g.id])?.label);
    return [def.label, ...opts.filter(Boolean)].join(' ');
  }

  function formatTime(hhmm) {
    if (!hhmm) return '';
    const [h, m] = hhmm.split(':').map(Number);
    const suffix = h >= 12 ? 'PM' : 'AM';
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${suffix}`;
  }

  // ---------------------------------------------------------------------
  // API
  // ---------------------------------------------------------------------
  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ---------------------------------------------------------------------
  // Build the order form from the catalogue (once)
  // ---------------------------------------------------------------------
  function buildForm() {
    const doctorSelect = $('doctor');
    doctorSelect.append(el('option', { value: '', textContent: '— Select doctor —' }));
    for (const d of CATALOGUE.doctors) doctorSelect.append(el('option', { value: d, textContent: d }));
    try { doctorSelect.value = localStorage.getItem(DOCTOR_KEY) || ''; } catch { /* ignore */ }
    doctorSelect.addEventListener('change', () => {
      try { localStorage.setItem(DOCTOR_KEY, doctorSelect.value); } catch { /* ignore */ }
    });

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
    const order = { sections: {}, destination: form.destination.value, doctor: $('doctor').value };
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
    if (order?.doctor) $('doctor').value = order.doctor;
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
  function selectedPatient() {
    return state.patients.find((p) => p.id === state.selectedId) || null;
  }

  function selectPatient(id) {
    state.selectedId = id;
    renderList();
    const patient = selectedPatient();
    $('no-selection').hidden = !!patient;
    $('order-form').hidden = !patient;
    if (patient) {
      $('order-patient').textContent = patient.name;
      fillForm(patient.order);
    }
  }

  const STATUS_LABEL = { queued: 'Waiting for imaging', 'in-progress': 'In imaging' };

  function matchesSearch(p) {
    const q = $('patient-search').value.trim().toLowerCase();
    return !q || p.name.toLowerCase().includes(q);
  }

  // Imaging queue: in imaging first, then waiting by request time.
  function queueOrder() {
    return state.patients
      .filter((p) => p.order)
      .sort((a, b) =>
        (a.order.status === 'in-progress' ? 0 : 1) - (b.order.status === 'in-progress' ? 0 : 1) ||
        a.order.requestedAt - b.order.requestedAt);
  }

  function minutesSince(ts) {
    const m = Math.floor((Date.now() - ts) / 60000);
    return m < 1 ? 'just now' : `${m} min`;
  }

  function renderList() {
    const queue = queueOrder();
    const queuePos = new Map();
    queue.filter((p) => p.order.status === 'queued').forEach((p, i) => queuePos.set(p.id, i + 1));

    // ---- Left: patient list (in queue first, then newest arrivals, then done)
    const list = $('patient-list');
    list.replaceChildren();
    const rank = (p) => (p.order ? 0 : p.completedAt ? 2 : 1);
    const queueIndex = new Map(queue.map((p, i) => [p.id, i]));
    const sorted = [...state.patients].sort((a, b) =>
      rank(a) - rank(b) ||
      (a.order ? queueIndex.get(a.id) - queueIndex.get(b.id) : b.addedAt - a.addedAt));

    for (const p of sorted) {
      if (!matchesSearch(p)) continue;
      const status = p.order?.status;
      const item = el('li', {
        class: `patient ${p.id === state.selectedId ? 'active' : ''} ${status ? `status-${status}` : ''}`,
      });
      item.addEventListener('click', () => selectPatient(p.id));
      item.append(el('div', { class: 'patient-head' },
        el('strong', { textContent: p.name }),
        status
          ? el('span', { class: `badge badge-${status}`,
              textContent: status === 'queued' ? `#${queuePos.get(p.id)} in queue` : STATUS_LABEL[status] })
          : p.completedAt
            ? el('span', { class: 'badge badge-done', textContent: '✓ Imaging done' })
            : null));
      if (p.caseStatus) item.append(el('div', { class: 'case-status', textContent: p.caseStatus }));
      list.append(item);
    }

    $('patient-empty').hidden = state.patients.length > 0;
    if (state.patients.length && !list.children.length) {
      list.append(el('li', { class: 'empty', textContent: 'No patients match your search.' }));
    }

    renderQueue();

    const inProg = queue.filter((p) => p.order.status === 'in-progress').length;
    $('stat-queued').textContent = `${queue.length - inProg} waiting`;
    $('stat-progress').textContent = `${inProg} in imaging`;
  }

  // ---- Top: machine tabs
  const hasMachine = (p, machine) => machine === 'all' || p.order.sections.some((s) => s.id === machine);

  function buildTabs() {
    try {
      const saved = localStorage.getItem(MACHINE_KEY);
      if (saved && (saved === 'all' || sectionById[saved])) state.machine = saved;
    } catch { /* ignore */ }

    const tabs = $('queue-tabs');
    const all = [{ id: 'all', title: 'All' }, ...CATALOGUE.sections];
    for (const m of all) {
      const tab = el('button', { type: 'button', class: 'queue-tab', role: 'tab', dataset: { machine: m.id } },
        el('span', { textContent: m.title }), el('span', { class: 'tab-count', textContent: '0' }));
      tab.addEventListener('click', () => {
        state.machine = m.id;
        try { localStorage.setItem(MACHINE_KEY, m.id); } catch { /* ignore */ }
        renderQueue();
      });
      tabs.append(tab);
    }
  }

  // ---- Top: imaging queue
  function renderQueue() {
    const fullQueue = queueOrder();

    // Tab counts and active state.
    for (const tab of $('queue-tabs').children) {
      const id = tab.dataset.machine;
      const active = id === state.machine;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.querySelector('.tab-count').textContent = fullQueue.filter((p) => hasMachine(p, id)).length;
    }

    const queue = fullQueue.filter((p) => hasMachine(p, state.machine));
    const queuePos = new Map();
    queue.filter((p) => p.order.status === 'queued').forEach((p, i) => queuePos.set(p.id, i + 1));

    const strip = $('queue');
    strip.replaceChildren();
    $('queue-empty').hidden = queue.length > 0;
    $('queue-empty').textContent = state.machine === 'all'
      ? 'No one is waiting for imaging.'
      : `No one is waiting for ${sectionById[state.machine].title}.`;

    for (const p of queue) {
      const status = p.order.status;
      const card = el('li', {
        class: `queue-card status-${status} ${p.id === state.selectedId ? 'active' : ''}`,
      });
      card.addEventListener('click', () => selectPatient(p.id));

      card.append(el('div', { class: 'queue-head' },
        el('span', { class: 'queue-pos', textContent: status === 'in-progress' ? 'NOW' : `#${queuePos.get(p.id)}` }),
        el('strong', { textContent: p.name }),
        el('span', { class: 'queue-wait', title: 'Time since requested',
          textContent: status === 'in-progress' ? 'In imaging' : minutesSince(p.order.requestedAt) })));

      const tests = el('ul', { class: 'patient-tests' });
      // With a machine selected, list its tests first and grey out the rest.
      const sections = [...p.order.sections].sort((a, b) =>
        (b.id === state.machine) - (a.id === state.machine));
      for (const sec of sections) {
        const other = state.machine !== 'all' && sec.id !== state.machine ? 'other-machine' : '';
        for (const t of sec.tests) {
          tests.append(el('li', { class: other },
            el('span', { class: 'tag', textContent: sectionById[sec.id].title }),
            ` ${testLabel(sec.id, t)}`,
            t.time ? el('span', { class: 'time-tag', textContent: ` @ ${formatTime(t.time)}` }) : null));
        }
        if (sec.notes) {
          tests.append(el('li', { class: `note ${other}` },
            el('span', { class: 'tag', textContent: sectionById[sec.id].title }), ` “${sec.notes}”`));
        }
      }
      card.append(tests);
      card.append(el('div', { class: 'patient-meta',
        textContent: `Then → ${destinationLabel[p.order.destination]}${p.order.doctor ? ` · ${p.order.doctor}` : ''}` }));

      const actions = el('div', { class: 'patient-actions' });
      if (status === 'queued') actions.append(actionButton('Start imaging', () => setStatus(p, 'in-progress')));
      if (status === 'in-progress') actions.append(actionButton('Back to queue', () => setStatus(p, 'queued'), 'secondary'));
      actions.append(actionButton('Complete', () => completePatient(p), 'done'));
      card.append(actions);
      strip.append(card);
    }
  }

  // Keep the "waiting X min" labels fresh.
  setInterval(renderQueue, 30000);

  function actionButton(text, onClick, variant = '') {
    const b = el('button', { type: 'button', class: `small ${variant}`, textContent: text });
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    return b;
  }

  async function setStatus(p, status) {
    try { await api('PATCH', `/api/patients/${p.id}/order`, { status }); } catch (err) { alert(err.message); }
  }

  async function completePatient(p) {
    const dest = destinationLabel[p.order.destination];
    if (!confirm(`Imaging done for ${p.name}? Send them to: ${dest}.`)) return;
    try { await api('POST', `/api/patients/${p.id}/complete`); } catch (err) { alert(err.message); }
  }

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
    } else if (nowSelected && JSON.stringify(prevSelected?.order) !== JSON.stringify(nowSelected.order)) {
      // Someone (maybe us) changed this patient's request – refresh the form.
      fillForm(nowSelected.order);
    }
  }

  function connect() {
    const conn = $('connection');
    const source = new EventSource('/api/events');
    source.onopen = () => { conn.textContent = 'Live'; conn.className = 'conn conn-on'; };
    source.onmessage = (e) => applySnapshot(JSON.parse(e.data));
    source.onerror = () => { conn.textContent = 'Reconnecting…'; conn.className = 'conn conn-off'; };
  }

  buildForm();
  buildTabs();
  renderQueue();
  connect();
})();
