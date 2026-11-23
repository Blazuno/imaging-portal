/* global CATALOGUE, MEC */
(function () {
  'use strict';

  const { $, el, api, store, sectionById, queueOrder } = window.MEC;

  const state = { patients: [], selectedId: null };
  const DOCTOR_KEY = 'mec-imaging-doctor';

  // ---------------------------------------------------------------------
  // Build the order form from the catalogue (once)
  // ---------------------------------------------------------------------
  function buildForm() {
    const doctorSelect = $('doctor');
    doctorSelect.append(el('option', { value: '', textContent: '— Select doctor —' }));
    for (const d of CATALOGUE.doctors) doctorSelect.append(el('option', { value: d, textContent: d }));
    doctorSelect.value = store(DOCTOR_KEY) || '';
    doctorSelect.addEventListener('change', () => store(DOCTOR_KEY, doctorSelect.value));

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

  function renderList() {
    const queue = queueOrder(state.patients);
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
    onSelect: (id) => selectPatient(id),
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
    } else if (nowSelected && JSON.stringify(prevSelected?.order) !== JSON.stringify(nowSelected.order)) {
      // Someone (maybe us) changed this patient's request – refresh the form.
      fillForm(nowSelected.order);
    }
  }

  buildForm();
  renderList();
  MEC.connect(applySnapshot);
})();
