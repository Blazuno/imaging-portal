/* global MEC, CATALOGUE */
// Imaging room page: the technicians see the queue, acknowledge the next
// patient (they're now in imaging) and mark them complete.
(function () {
  'use strict';

  const { $, destinationLabel, sectionById, testLabel, formatTime } = MEC;
  let patients = [];

  const queueView = MEC.createQueue({
    root: $('queue-bar'),
    layout: 'grid',
    storageKey: 'mec-imaging-room-machine',
    getPatients: () => patients,
    labels: {
      start: 'Acknowledge',
      back: 'Return to queue',
      complete: (p) => `Complete → ${destinationLabel[p.order.destination]}`,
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
        `${where(p)}${testsText(p)} · then ${destinationLabel[p.order.destination]}`,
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
  MEC.setupChimeButton($('chime-toggle'));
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
  // need from optical. Only first name + last initial are kept.
  // -------------------------------------------------------------------------
  const { el } = MEC;
  const QUICK = CATALOGUE.optical.quickItems;

  function buildQuickForm() {
    $('quick-locations').append(...CATALOGUE.locations.map((l) => el('label', { class: 'pill' },
      el('input', { type: 'radio', name: 'quick-location', value: l.id }), el('span', { textContent: l.label }))));
    for (const item of QUICK) {
      const checkbox = el('input', { type: 'checkbox', name: `q:${item.id}` });
      const extras = [];
      for (const c of item.choices || []) {
        extras.push(el('label', { class: 'pill' }, el('input', { type: 'checkbox', name: `q:${item.id}:${c.id}`, disabled: true }),
          el('span', { textContent: c.label })));
      }
      const note = item.note
        ? el('input', { type: 'text', class: 'optical-detail', name: `q:${item.id}:detail`, maxLength: 300, placeholder: 'Additional notes here', disabled: true })
        : null;
      const row = el('div', { class: 'test-row optical-row' },
        el('label', { class: 'test-check' }, checkbox, el('span', { textContent: item.label })),
        extras.length ? el('div', { class: 'pill-row small' }, ...extras) : null, note);
      checkbox.addEventListener('change', () => {
        row.classList.toggle('selected', checkbox.checked);
        row.querySelectorAll('input:not([name="q:' + item.id + '"])').forEach((x) => { x.disabled = !checkbox.checked; });
        if (note) note.required = checkbox.checked;
        if (checkbox.checked && note) note.focus();
      });
      $('quick-items').append(row);
    }
  }

  function readQuickForm() {
    const form = $('quick-form');
    const items = {};
    for (const item of QUICK) {
      items[item.id] = { selected: form[`q:${item.id}`].checked };
      if (item.choices) items[item.id].choices = Object.fromEntries(item.choices.map((c) => [c.id, form[`q:${item.id}:${c.id}`].checked]));
      if (item.note) items[item.id].detail = form[`q:${item.id}:detail`].value;
    }
    const loc = form.querySelector('input[name="quick-location"]:checked');
    return {
      firstName: form.firstName.value, lastName: form.lastName.value, doctor: form.doctor.value,
      location: loc ? loc.value : '', items,
    };
  }

  function openQuick() {
    const form = $('quick-form');
    form.reset();
    // Untick everything and grey out the sub-boxes / notes again.
    for (const item of QUICK) form[`q:${item.id}`].dispatchEvent(new Event('change'));
    $('quick-error').textContent = '';
    $('quick-location').classList.remove('missing');
    $('quick-dialog').showModal();
    form.firstName.focus();
  }

  $('quick-open').addEventListener('click', openQuick);
  $('quick-cancel').addEventListener('click', () => $('quick-dialog').close());
  $('quick-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = readQuickForm();
    $('quick-error').textContent = '';
    $('quick-location').classList.remove('missing');
    const toOptical = Object.values(body.items).some((i) => i.selected);
    if (!body.doctor && !toOptical) {
      $('quick-error').textContent = 'Choose the doctor they\'re seeing, and/or what they need from optical.';
      return;
    }
    if (toOptical && !body.location) {
      $('quick-location').classList.add('missing');
      $('quick-error').textContent = 'Choose whether the patient is in the exam room or the waiting room.';
      return;
    }
    try {
      const { name, doctor } = await MEC.api('POST', '/api/new-patients', body);
      $('quick-dialog').close();
      const parts = [doctor ? `added for ${doctor}` : '', toOptical ? 'sent to optical' : ''].filter(Boolean);
      $('quick-done').textContent = `${name} ${parts.join(' and ')}.`;
      setTimeout(() => { $('quick-done').textContent = ''; }, 6000);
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

  buildQuickForm();

  render();
  MEC.initHeader().then(() => {
    MEC.connect((data) => {
      patients = data.patients;
      render();
      MEC.renderOpticians($('opticians'), data.opticians);
      updateDoctorList(data.doctors);
      checkNewRequests();
      checkDueTimes();
    });
  }).catch(() => { /* api() redirects to login */ });
})();
