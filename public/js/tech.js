/* global MEC, CATALOGUE */
// Imaging room page: the technicians see the queue, start the next
// patient (they're now in imaging) and mark them complete.
(function () {
  'use strict';

  const { $, sectionById, testLabel, formatTime } = MEC;
  let patients = [];

  const queueView = MEC.createQueue({
    root: $('queue-bar'),
    layout: 'grid',
    storageKey: 'mec-imaging-room-machine',
    getPatients: () => patients,
    labels: {
      start: 'Start',
      back: 'Return to queue',
      complete: (p) => (p.order.next ? `Complete → ${p.order.next}` : 'Complete'),
    },
  });

  function render() {
    queueView.render();
    const { waiting, inImaging } = MEC.queueCounts(patients);
    $('stat-queued').textContent = `${waiting} waiting`;
    $('stat-progress').textContent = `${inImaging} in imaging`;
    // Waiting count in the browser tab, so it's visible even when minimised.
    document.title = waiting ? `(${waiting}) Imaging Room – Milton Eye Care Portal` : 'Imaging Room – Milton Eye Care Portal';
  }

  // -------------------------------------------------------------------------
  // Windows notifications (shown by Chrome/Edge through Windows itself)
  //   - a new patient is added to the queue
  //   - a requested time is reached for a patient still waiting
  // Only for the machine tab this computer is showing ("All" = everything).
  // -------------------------------------------------------------------------
  const seenRequests = new Map(); // patient id -> requestedAt, to spot new requests
  let firstSnapshot = true;

  // Due-time alerts already shown today (kept across page reloads).
  const DUE_KEY = `mec-due-${new Date().toDateString()}`;
  const dueShown = new Set(JSON.parse(sessionStorage.getItem(DUE_KEY) || '[]'));
  const rememberDue = (key) => {
    dueShown.add(key);
    try { sessionStorage.setItem(DUE_KEY, JSON.stringify([...dueShown])); } catch { /* ignore */ }
  };

  // Windows notification (if allowed) + chime (if on); clicking shows the patient.
  const notify = (title, body, { patientId, tag, sticky } = {}) =>
    MEC.alertUser(title, body, { tag, sticky, onClick: () => patientId && queueView.highlight(patientId) });

  /** "Exam room · " for alerts. */
  const where = (p) => (p.location ? `${MEC.locationLabel[p.location]} · ` : '');

  const relevant = (p) => queueView.hasMachine(p, queueView.machine());

  /** "OCT Macula, VF Threshold 24-2 Standard" (only this computer's machine when a tab is chosen). */
  function testsText(p) {
    const parts = [];
    for (const sec of p.order.sections) {
      if (queueView.machine() !== 'all' && sec.id !== queueView.machine()) continue;
      for (const t of sec.tests) parts.push(`${sectionById[sec.id].title} ${testLabel(sec.id, t)}`);
    }
    return parts.join(', ') || 'see written instructions';
  }

  function checkNewRequests() {
    for (const p of patients) {
      if (!p.order) continue;
      const known = seenRequests.get(p.id);
      seenRequests.set(p.id, p.order.requestedAt);
      if (firstSnapshot || known === p.order.requestedAt) continue;
      if (p.order.status !== 'queued' || !relevant(p)) continue;
      notify(`New patient for imaging: ${p.name}`,
        `${where(p)}${testsText(p)}${p.order.next ? ` · then ${p.order.next}` : ''}`,
        { patientId: p.id, tag: `new-${p.id}` });
    }
    for (const id of [...seenRequests.keys()]) {
      if (!patients.some((p) => p.id === id && p.order)) seenRequests.delete(id);
    }
    firstSnapshot = false;
  }

  function checkDueTimes() {
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    for (const p of patients) {
      if (!p.order || p.order.status !== 'queued' || !relevant(p)) continue;
      for (const sec of p.order.sections) {
        if (queueView.machine() !== 'all' && sec.id !== queueView.machine()) continue;
        for (const t of sec.tests) {
          if (!t.time) continue;
          const [h, m] = t.time.split(':').map(Number);
          if (nowMinutes < h * 60 + m) continue;
          const key = `${p.id}|${sec.id}|${t.id}|${t.time}`;
          if (dueShown.has(key)) continue;
          rememberDue(key);
          notify(`${formatTime(t.time)}: ${p.name} is due`,
            `${where(p)}${sectionById[sec.id].title} ${testLabel(sec.id, t)} was requested for ${formatTime(t.time)}.`,
            { patientId: p.id, tag: `due-${key}`, sticky: true });
        }
      }
    }
  }

  MEC.setupNotifyButton($('notify-toggle'), 'You\'ll be alerted about new patients and requested times.');
  MEC.setupChimeButton($('chime-toggle'), $('chime-volume'), $('chime-test'));
  MEC.setupRepeat({
    checkbox: $('repeat-on'),
    minutes: $('repeat-min'),
    storageKey: 'mec-repeat-imaging',
    what: 'imaging',
    getWaiting: () => patients
      .filter((p) => p.order && p.order.status === 'queued' && relevant(p))
      .map((p) => ({ name: p.name, since: p.order.requestedAt })),
  });
  setInterval(checkDueTimes, 15000);

  // -------------------------------------------------------------------------
  // New patient: add someone by hand (e.g. the extension is down, or a
  // glasses pickup). Optional: the doctor they're seeing, and/or what they
  // need from optical.
  // -------------------------------------------------------------------------
  const { el } = MEC;
  const QUICK = CATALOGUE.optical.quickItems;

  /** Optical choices (Order glasses, Pickup, Repair, Other) into `container`; used by New patient and Send to dispensary. */
  function buildOpticalChoices(container, prefix) {
    for (const item of QUICK) {
      const checkbox = el('input', { type: 'checkbox', name: `${prefix}:${item.id}` });
      const extras = [];
      for (const c of item.choices || []) {
        extras.push(el('label', { class: 'pill' }, el('input', { type: 'checkbox', name: `${prefix}:${item.id}:${c.id}`, disabled: true }),
          el('span', { textContent: c.label })));
      }
      const note = item.note
        ? el('input', { type: 'text', class: 'optical-detail', name: `${prefix}:${item.id}:detail`, maxLength: 300, placeholder: 'Additional notes here', disabled: true })
        : null;
      const row = el('div', { class: 'test-row optical-row' },
        el('label', { class: 'test-check' }, checkbox, el('span', { textContent: item.label })),
        extras.length ? el('div', { class: 'pill-row small' }, ...extras) : null, note);
      checkbox.addEventListener('change', () => {
        row.classList.toggle('selected', checkbox.checked);
        row.querySelectorAll(`input:not([name="${prefix}:${item.id}"])`).forEach((x) => { x.disabled = !checkbox.checked; });
        if (note) note.required = checkbox.checked;
        if (checkbox.checked && note) note.focus();
      });
      container.append(row);
    }
  }

  function readOpticalChoices(form, prefix) {
    const items = {};
    for (const item of QUICK) {
      items[item.id] = { selected: form[`${prefix}:${item.id}`].checked };
      if (item.choices) items[item.id].choices = Object.fromEntries(item.choices.map((c) => [c.id, form[`${prefix}:${item.id}:${c.id}`].checked]));
      if (item.note) items[item.id].detail = form[`${prefix}:${item.id}:detail`].value;
    }
    return items;
  }

  /** Untick everything and grey out the sub-boxes / notes again. */
  function resetOpticalChoices(form, prefix) {
    form.reset();
    for (const item of QUICK) form[`${prefix}:${item.id}`].dispatchEvent(new Event('change'));
  }

  function readQuickForm() {
    const form = $('quick-form');
    return { firstName: form.firstName.value, lastName: form.lastName.value, doctor: form.doctor.value };
  }

  function openQuick() {
    const form = $('quick-form');
    form.reset();
    $('quick-error').textContent = '';
    $('quick-dialog').showModal();
    form.firstName.focus();
  }

  $('quick-open').addEventListener('click', openQuick);
  $('quick-cancel').addEventListener('click', () => $('quick-dialog').close());
  $('quick-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = readQuickForm();
    $('quick-error').textContent = '';
    try {
      const { id, name, doctor } = await MEC.api('POST', '/api/new-patients', body);
      $('quick-dialog').close();
      done(`${name} added to the list${doctor ? ` (for ${doctor})` : ''}.`);
      showInRoster(id);
    } catch (err) {
      $('quick-error').textContent = err.message;
    }
  });
  /** Fills "Seeing doctor" from the doctor accounts (alphabetical; keeps the current choice). */
  let doctorKey = '';
  function updateDoctorList(doctors) {
    const list = MEC.byName(doctors || []);
    const key = JSON.stringify(list);
    if (key === doctorKey) return;
    doctorKey = key;
    const select = $('quick-doctor');
    const current = select.value;
    select.replaceChildren(el('option', { value: '', textContent: 'Not seeing a doctor' }),
      ...list.map((d) => el('option', { value: d.username, textContent: d.name })));
    select.value = list.some((d) => d.username === current) ? current : '';
  }


  // -------------------------------------------------------------------------
  // All patients: co-op can send anyone to dispensary, or leave a message for
  // the checkout desk (insurance). Same order as eVisionCare.
  // -------------------------------------------------------------------------
  const STEP_TEXT = {
    imaging: { pending: 'Imaging: next', queued: 'Imaging: waiting', 'in-progress': 'In imaging' },
    optical: { pending: 'Optical: later in ticket', queued: 'Optical: waiting', 'in-progress': 'With optician' },
    checkout: { pending: 'Checkout: later in ticket', queued: 'Checkout: waiting', 'in-progress': 'At checkout' },
  };
  const DESK = CATALOGUE.desk;
  const deskText = (d) => [d.option ? DESK.options.find((o) => o.id === d.option).label : '', d.note].filter(Boolean).join(' · ');
  const orderKey = (p) => {
    if (typeof p.sortKey === 'number') return p.sortKey;
    const t = new Date(p.addedAt);
    return (t.getHours() * 60 + t.getMinutes()) * 1000 + 999;
  };
  let current = null; // patient a dialog is open for

  function renderRoster() {
    const q = $('roster-search').value.trim().toLowerCase();
    const listed = patients.filter((p) => p.listed).sort((a, b) => orderKey(a) - orderKey(b) || a.addedAt - b.addedAt);
    $('roster-count').textContent = `${listed.length} patient${listed.length === 1 ? '' : 's'}`;
    const shown = listed.filter((p) => !q || p.name.toLowerCase().includes(q));
    $('roster-list').replaceChildren(...shown.map((p) => {
      const badges = Object.entries(p.steps || {}).filter(([, st]) => st)
        .map(([k, st]) => el('span', { class: `badge badge-${k === 'imaging' ? st : k}`, textContent: STEP_TEXT[k][st] }));
      if (p.desk) badges.push(el('span', { class: 'badge badge-desk', textContent: 'Desk message', title: deskText(p.desk) }));
      const disp = el('button', { type: 'button', class: 'small', textContent: 'Send to dispensary' });
      if (p.steps && p.steps.optical) { disp.disabled = true; disp.title = 'Already has an optical request'; }
      disp.addEventListener('click', () => openDispensary(p));
      const desk = el('button', { type: 'button', class: 'small secondary', textContent: p.desk ? 'Edit desk message' : 'Checkout desk' });
      desk.addEventListener('click', () => openDesk(p));
      return el('li', { class: 'roster-row', dataset: { id: p.id } },
        el('div', { class: 'roster-who' },
          el('strong', { textContent: p.name }),
          el('span', { class: 'roster-meta' }, p.doctorName || (p.manual ? 'No doctor' : ''),
            p.manual ? el('span', { class: 'unassigned manual-tag', textContent: 'Added manually' }) : null,
            p.location ? el('span', { class: `loc-chip loc-${p.location}`, textContent: MEC.locationLabel[p.location] }) : null)),
        el('div', { class: 'badges' }, ...badges),
        el('div', { class: 'roster-actions' }, disp, desk));
    }));
    if (!shown.length) {
      $('roster-list').append(el('li', { class: 'empty', textContent: listed.length ? 'No patients match your search.' : 'No patients yet today.' }));
    }
  }
  $('roster-search').addEventListener('input', renderRoster);

  // ---- Send to dispensary
  buildOpticalChoices($('disp-items'), 'd');
  function openDispensary(p) {
    current = p;
    resetOpticalChoices($('disp-form'), 'd');
    $('disp-title').textContent = `Send ${p.name} to dispensary`;
    const busy = p.steps && (p.steps.imaging || p.steps.checkout === 'in-progress');
    $('disp-hint').textContent = busy && p.steps.imaging
      ? 'They\'re still in the imaging queue, so they\'ll go to dispensary after imaging.'
      : 'Puts them in the optical queue now.';
    $('disp-error').textContent = '';
    $('disp-dialog').showModal();
  }
  $('disp-cancel').addEventListener('click', () => $('disp-dialog').close());
  $('disp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const items = readOpticalChoices($('disp-form'), 'd');
    if (!Object.values(items).some((i) => i.selected)) {
      $('disp-error').textContent = 'Tick what they need from dispensary.';
      return;
    }
    try {
      const r = await MEC.api('POST', `/api/patients/${current.id}/send-optical`, { items });
      $('disp-dialog').close();
      done(`${current.name} ${r.waiting ? 'will go to dispensary after their current step' : 'sent to dispensary'}.`);
    } catch (err) {
      $('disp-error').textContent = err.message;
    }
  });

  // ---- Checkout desk message
  for (const o of DESK.options) {
    $('desk-options').append(el('label', { class: 'pill' },
      el('input', { type: 'radio', name: 'option', value: o.id }), el('span', { textContent: o.label })));
  }
  // A chosen option can be clicked again to clear it (just a note, then).
  $('desk-options').addEventListener('click', (e) => {
    const radio = e.target.closest('label')?.querySelector('input');
    if (!radio) return;
    if (radio.dataset.was === 'on') { e.preventDefault(); radio.checked = false; }
    $('desk-options').querySelectorAll('input').forEach((r) => { r.dataset.was = r === radio && radio.checked ? 'on' : ''; });
  });
  function openDesk(p) {
    current = p;
    const form = $('desk-form');
    form.reset();
    form.querySelectorAll('input[name="option"]').forEach((r) => { r.checked = !!p.desk && r.value === p.desk.option; r.dataset.was = r.checked ? 'on' : ''; });
    form.note.value = p.desk ? p.desk.note : '';
    $('desk-title').textContent = `Checkout desk: ${p.name}`;
    $('desk-submit').textContent = p.desk ? 'Update message' : 'Send to checkout desk';
    $('desk-remove').hidden = !p.desk;
    $('desk-error').textContent = '';
    $('desk-dialog').showModal();
  }
  $('desk-cancel').addEventListener('click', () => $('desk-dialog').close());
  $('desk-form').addEventListener('input', () => { $('desk-error').textContent = ''; });
  $('desk-options').addEventListener('change', () => { $('desk-error').textContent = ''; });
  $('disp-form').addEventListener('change', () => { $('disp-error').textContent = ''; });
  $('desk-remove').addEventListener('click', async () => {
    try {
      await MEC.api('POST', `/api/patients/${current.id}/desk/done`);
      $('desk-dialog').close();
      done(`Checkout-desk message for ${current.name} removed.`);
    } catch (err) { $('desk-error').textContent = err.message; }
  });
  $('desk-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = $('desk-form');
    const option = form.querySelector('input[name="option"]:checked')?.value || null;
    const note = form.note.value.trim();
    if (!option && !note) { $('desk-error').textContent = 'Choose an insurance option or write a note.'; return; }
    try {
      await MEC.api('PUT', `/api/patients/${current.id}/desk`, { option, note });
      $('desk-dialog').close();
      done(`Message for ${current.name} sent to the checkout desk.`);
    } catch (err) {
      $('desk-error').textContent = err.message;
    }
  });

  /** Scrolls to a patient in All patients and flashes their row (e.g. just added). */
  function showInRoster(id) {
    $('roster-search').value = '';
    renderRoster();
    let tries = 0;
    const find = () => {
      const row = document.querySelector(`.roster-row[data-id="${id}"]`);
      if (!row) { if (tries++ < 20) setTimeout(find, 100); return; } // wait for the live update
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      row.classList.add('flash');
      setTimeout(() => row.classList.remove('flash'), 2500);
    };
    find();
  }

  /** Short confirmation next to "+ New patient". */
  function done(text) {
    $('quick-done').textContent = text;
    setTimeout(() => { if ($('quick-done').textContent === text) $('quick-done').textContent = ''; }, 6000);
  }

  render();
  MEC.initHeader().then(() => {
    MEC.connect((data) => {
      patients = data.patients;
      render();
      renderRoster();
      MEC.renderOpticians($('opticians'), data.opticians);
      updateDoctorList(data.doctors);
      checkNewRequests();
      checkDueTimes();
    });
  }).catch(() => { /* api() redirects to login */ });
})();
