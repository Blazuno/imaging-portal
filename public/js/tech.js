/* global MEC, CATALOGUE */
// Imaging room page: the technicians see the queue, start the next
// patient (they're now in imaging) and mark them complete.
(function () {
  'use strict';

  const { $, sectionById, testLabel, formatTime } = MEC;
  let patients = [];

  const queueView = MEC.createQueue({
    root: $('queue-bar'),
    layout: 'row',
    storageKey: 'mec-imaging-room-machine',
    getPatients: () => patients,
    getSelectedId: () => selectedId,
    onSelect: (id) => selectPatient(id),
    labels: {
      start: 'Start',
      back: 'Return to queue',
      complete: (p) => (p.order.next ? `Complete → ${p.order.next}` : 'Complete'),
    },
  });

  // Optical queue (next to the imaging queue, like the doctor page): to view.
  // Clicking a card opens that patient's Dispensary tab.
  const opticalView = MEC.createQueue({
    root: $('optical-bar'),
    layout: 'row',
    field: 'optical',
    startOnly: true, // co-op can Start for an optician (asks who), not Complete
    storageKey: 'mec-coop-optical',
    getPatients: () => patients,
    getSelectedId: () => selectedId,
    emptyText: 'No one is waiting for the optician.',
    onSelect: (id) => { selectPatient(id); showFormTab('disp-form'); },
    labels: {
      start: 'Start for optician',
      back: 'Return to queue',
      inProgress: (p) => (p.optical.ackName ? `With ${p.optical.ackName}` : 'With optician'),
    },
  });

  function render() {
    queueView.render();
    opticalView.render();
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
    MEC.alertUser(title, body, { tag, sticky, kind: 'order', onClick: () => patientId && queueView.highlight(patientId) });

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
    // not patients booked for later: they're reminded about when their time comes.
    // None at all while someone's imaging is in progress (co-op is busy; new tickets still alert once).
    getWaiting: () => (patients.some((p) => p.order && p.order.status === 'in-progress' && relevant(p)) ? [] : patients
      .filter((p) => p.order && p.order.status === 'queued' && relevant(p) && !MEC.notDueYet(p, queueView.machine()))
      .map((p) => ({ name: p.name, since: p.order.requestedAt }))),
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

  // The same form adds a patient, or edits a hand-added one (editingId).
  let editingId = null;
  function openQuick(p = null) {
    const form = $('quick-form');
    form.reset();
    editingId = p ? p.id : null;
    $('quick-title').textContent = p ? `Edit ${p.name}` : 'New patient';
    $('quick-submit').textContent = p ? 'Save changes' : 'Add patient';
    form.querySelector('.quick-hint').hidden = !!p;
    if (p) {
      form.firstName.value = p.firstName || '';
      form.lastName.value = p.lastName || '';
      form.doctor.value = p.doctorUser || '';
    }
    $('quick-error').textContent = '';
    $('quick-dialog').showModal();
    form.firstName.focus();
  }

  $('quick-open').addEventListener('click', () => openQuick());
  $('quick-cancel').addEventListener('click', () => $('quick-dialog').close());
  $('quick-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = readQuickForm();
    $('quick-error').textContent = '';
    try {
      if (editingId) {
        const { name } = await MEC.api('PATCH', `/api/patients/${editingId}/details`, body);
        $('quick-dialog').close();
        done(`Saved: ${name}.`);
        return;
      }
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
  // All patients (left, like the doctor page): co-op can send anyone to
  // dispensary, or leave a message for the checkout desk (right panel).
  // Same order as eVisionCare.
  // -------------------------------------------------------------------------
  const STEP_TEXT = {
    imaging: { pending: 'Imaging: next', queued: 'Imaging: waiting', 'in-progress': 'In imaging' },
    optical: { pending: 'Optical: later in ticket', queued: 'Optical: waiting', 'in-progress': 'With optician' },
    checkout: { pending: 'Checkout: later in ticket', queued: 'Checkout: waiting', 'in-progress': 'At checkout' },
  };
  const DESK = CATALOGUE.desk;
  const orderKey = (p) => {
    if (typeof p.sortKey === 'number') return p.sortKey;
    const t = new Date(p.addedAt);
    return (t.getHours() * 60 + t.getMinutes()) * 1000 + 999;
  };
  let selectedId = null;
  const selected = () => patients.find((p) => p.id === selectedId && p.listed) || null;

  function stepBadges(p) {
    const badges = Object.entries(p.steps || {}).filter(([, st]) => st)
      .map(([k, st]) => el('span', { class: `badge badge-${k === 'imaging' ? st : k}`, textContent: STEP_TEXT[k][st] }));
    if (p.desk) badges.push(el('span', { class: 'badge badge-desk', textContent: 'Desk message' }));
    return badges;
  }

  // Like the doctor's list: patients with something open (a queue step or a
  // desk message) move to "Sent", shown with the toggle (or when searching).
  const isSent = (p) => Object.values(p.steps || {}).some(Boolean) || !!p.desk;
  $('show-sent').checked = MEC.store('mec-coop-show-sent') === 'on';
  $('show-sent').addEventListener('change', () => { MEC.store('mec-coop-show-sent', $('show-sent').checked ? 'on' : 'off'); renderRoster(); });

  function renderRoster() {
    const q = $('roster-search').value.trim().toLowerCase();
    const listed = patients.filter((p) => p.listed).sort((a, b) => orderKey(a) - orderKey(b) || a.addedAt - b.addedAt);
    $('roster-count').textContent = `(${listed.length})`;
    const sent = listed.filter(isSent);
    $('show-sent-label').textContent = `Show sent patients (${sent.length})`;
    const showSent = $('show-sent').checked || !!q;
    const matches = listed.filter((p) => !q || p.name.toLowerCase().includes(q));
    const shown = matches.filter((p) => !isSent(p));
    const shownSent = showSent ? matches.filter(isSent) : [];
    const item = (p) => {
      const li = el('li', { class: `patient ${p.id === selectedId ? 'active' : ''}`, dataset: { id: p.id } },
        el('div', { class: 'patient-head' },
          el('strong', { textContent: p.name },
            p.manual ? el('span', { class: 'unassigned manual-tag', textContent: 'Added manually' }) : null,
            p.rep ? el('span', { class: 'unassigned rep-tag', textContent: 'Rep', title: 'Rep appointment (not in any doctor\'s list)' }) : null),
          el('span', { class: 'badges' }, ...stepBadges(p))),
        el('div', { class: 'roster-meta' }, p.doctorName || (p.manual ? 'No doctor' : ''),
          p.location ? el('span', { class: `loc-chip loc-${p.location}`, textContent: MEC.locationLabel[p.location] }) : null));
      li.addEventListener('click', () => selectPatient(p.id));
      return li;
    };
    $('roster-list').replaceChildren(...shown.map(item));
    $('sent-list').replaceChildren(...shownSent.map(item));
    $('sent-section').hidden = !shownSent.length;
    if (!shown.length) {
      const text = !listed.length ? 'No patients yet today.'
        : q ? (shownSent.length ? 'Only sent patients match (below).' : 'No patients match your search.')
          : 'Everyone has been sent somewhere.';
      $('roster-list').append(el('li', { class: 'empty', textContent: text }));
    }
  }
  $('roster-search').addEventListener('input', renderRoster);

  // ---- Right panel for the selected patient
  function showFormTab(formId) {
    document.querySelectorAll('.form-tab').forEach((t) => t.classList.toggle('active', t.dataset.form === formId));
    for (const id of ['img-form', 'disp-form', 'desk-form']) $(id).hidden = formId !== id;
  }
  document.querySelectorAll('.form-tab').forEach((t) => t.addEventListener('click', () => showFormTab(t.dataset.form)));

  function selectPatient(id) {
    const changed = id !== selectedId;
    selectedId = id;
    renderRoster();
    const p = selected();
    $('no-selection').hidden = !!p;
    $('patient-panel').hidden = !p;
    if (!p) return;
    if (changed) {
      resetImaging(p);
      resetOpticalChoices($('disp-form'), 'd');
      $('disp-error').textContent = '';
      fillDesk(p);
    }
    updatePanel(p);
  }

  /** Name, doctor, status, and what each tab allows right now. */
  function updatePanel(p) {
    $('sel-name').textContent = p.name;
    $('sel-doctor').textContent = p.doctorName ? `Seeing ${p.doctorName}` : (p.manual ? 'Not seeing a doctor' : '');
    // Remove from list: anyone; Edit details: hand-added patients only.
    $('manual-tools').hidden = false;
    $('manual-note').hidden = !p.manual;
    $('manual-edit').hidden = !p.manual;
    $('sel-status').replaceChildren(
      ...(p.location ? [el('span', { class: `loc-chip loc-${p.location}`, textContent: MEC.locationLabel[p.location] })] : []),
      ...stepBadges(p));
    const optical = p.steps && p.steps.optical;
    $('tab-status-disp').textContent = optical ? `· ${STEP_TEXT.optical[optical].replace('Optical: ', '').toLowerCase()}` : '';
    $('tab-status-desk').textContent = p.desk ? '· message sent' : '';
    const imaging = p.steps && p.steps.imaging;
    $('tab-status-img').textContent = imaging ? `· ${imaging === 'in-progress' ? 'in imaging' : 'waiting'}` : '';
    $('img-submit').disabled = !!imaging || !!p.rep;
    $('img-sections').classList.toggle('locked', !!imaging);
    $('img-sections').querySelectorAll('.test-check input').forEach((x) => { x.disabled = !!imaging || !!p.rep; });
    $('img-hint').textContent = p.rep ? 'Rep appointments can\'t have imaging.'
      : imaging ? 'Already has an imaging request (it\'s in the queue; ask the doctor to change it).'
        : 'Puts them in the imaging queue. The doctor can still add Optical or Checkout to their ticket.';
    $('disp-submit').disabled = !!optical;
    $('disp-items').classList.toggle('locked', !!optical);
    if (optical) $('disp-items').querySelectorAll('input').forEach((x) => { x.disabled = true; });
    else $('disp-items').querySelectorAll('.test-check input').forEach((x) => { x.disabled = false; });
    $('disp-hint').textContent = optical
      ? 'Already has an optical request (ask the doctor or optician to change it).'
      : p.steps && p.steps.imaging
        ? 'Still in the imaging queue: they\'ll go to dispensary after imaging.'
        : 'Puts them in the optical queue now.';
  }

  // ---- Send to imaging (same tests as the doctor's Imaging tab)
  MEC.buildImagingSections($('img-sections'));
  for (const l of CATALOGUE.locations) {
    const radio = el('input', { type: 'radio', name: 'img-location', value: l.id });
    $('img-locations').append(el('label', { class: 'pill' }, radio, el('span', { textContent: l.label })));
  }
  const imgLocation = () => ($('img-form').querySelector('input[name="img-location"]:checked') || {}).value || '';
  /** "Not here yet": ticked tests with no time get the appointment time. */
  function imgApptTimes() {
    const notHere = imgLocation() === 'not-here';
    const time = MEC.apptTime(selected());
    $('img-appt-note').hidden = !notHere;
    if (!notHere) return;
    $('img-appt-note').textContent = time
      ? `Imaging times are set to their appointment (${MEC.formatTime(time)}); the ticket waits until then.`
      : 'No eVisionCare appointment time for this patient: set the imaging times yourself.';
    MEC.fillImagingTimes($('img-form'), time);
  }
  function resetImaging(p) {
    MEC.resetImagingSections($('img-form'));
    $('img-form').querySelectorAll('input[name="img-location"]').forEach((r) => { r.checked = !!p && r.value === p.location; });
    $('img-location-pick').classList.remove('missing');
    $('img-error').textContent = '';
    imgApptTimes();
  }
  $('img-form').addEventListener('change', (e) => {
    $('img-error').textContent = '';
    if (e.target.name === 'img-location') $('img-location-pick').classList.remove('missing');
    if (e.target.name === 'img-location' || e.target.type === 'checkbox') imgApptTimes();
  });
  $('img-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = selected();
    if (!p) return;
    const imaging = MEC.readImagingSections($('img-form'));
    if (!Object.values(imaging.sections).some((sec) => Object.values(sec.tests).some((t) => t.selected))) {
      $('img-error').textContent = 'Tick at least one test.';
      return;
    }
    if (!imgLocation()) {
      $('img-location-pick').classList.add('missing');
      $('img-error').textContent = 'Choose where the patient is: exam room, waiting room or not here yet.';
      return;
    }
    try {
      await MEC.api('POST', `/api/patients/${p.id}/send-imaging`, { location: imgLocation(), imaging });
      resetImaging(null);
      done(`${p.name} sent to imaging.`);
    } catch (err) {
      $('img-error').textContent = err.message;
    }
  });

  // ---- Send to dispensary
  buildOpticalChoices($('disp-items'), 'd');
  $('disp-form').addEventListener('change', () => { $('disp-error').textContent = ''; });
  $('disp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = selected();
    if (!p) return;
    const items = readOpticalChoices($('disp-form'), 'd');
    if (!Object.values(items).some((i) => i.selected)) {
      $('disp-error').textContent = 'Tick what they need from dispensary.';
      return;
    }
    try {
      const r = await MEC.api('POST', `/api/patients/${p.id}/send-optical`, { items });
      resetOpticalChoices($('disp-form'), 'd');
      done(`${p.name} ${r.waiting ? 'will go to dispensary after imaging' : 'sent to dispensary'}.`);
    } catch (err) {
      $('disp-error').textContent = err.message;
    }
  });

  // ---- Checkout desk message
  for (const o of DESK.options) {
    $('desk-options').append(el('label', { class: 'pill' },
      el('input', { type: 'radio', name: 'option', value: o.id }), el('span', { textContent: o.label })));
  }
  // Tick boxes that go with any choice (e.g. Ready for drops).
  const flagsWrap = el('div', { class: 'desk-flags' }, ...DESK.flags.map((f) => el('label', { class: 'pill' },
    el('input', { type: 'checkbox', name: 'flag', value: f.id }), el('span', { textContent: f.label }))));
  $('desk-options').after(flagsWrap);
  flagsWrap.addEventListener('change', () => { $('desk-error').textContent = ''; });
  // A chosen option can be clicked again to clear it (just a note, then).
  $('desk-options').addEventListener('click', (e) => {
    const radio = e.target.closest('label')?.querySelector('input');
    if (!radio) return;
    if (radio.dataset.was === 'on') { e.preventDefault(); radio.checked = false; }
    $('desk-options').querySelectorAll('input').forEach((r) => { r.dataset.was = r === radio && radio.checked ? 'on' : ''; });
    $('desk-error').textContent = '';
  });
  $('desk-form').addEventListener('input', () => { $('desk-error').textContent = ''; });

  function fillDesk(p) {
    const form = $('desk-form');
    form.querySelectorAll('input[name="option"]').forEach((r) => { r.checked = !!p.desk && r.value === p.desk.option; r.dataset.was = r.checked ? 'on' : ''; });
    form.querySelectorAll('input[name="flag"]').forEach((b) => { b.checked = !!p.desk && (p.desk.flags || []).includes(b.value); });
    form.note.value = p.desk ? p.desk.note : '';
    $('desk-submit').textContent = p.desk ? 'Update message' : 'Send to checkout desk';
    $('desk-remove').hidden = !p.desk;
    $('desk-error').textContent = '';
  }
  $('desk-remove').addEventListener('click', async () => {
    const p = selected();
    if (!p || !confirm(`Remove the checkout-desk message for ${p.name}?`)) return;
    try {
      await MEC.api('POST', `/api/patients/${p.id}/desk/done`);
      done(`Checkout-desk message for ${p.name} removed.`);
    } catch (err) { $('desk-error').textContent = err.message; }
  });
  $('desk-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = selected();
    if (!p) return;
    const form = $('desk-form');
    const option = form.querySelector('input[name="option"]:checked')?.value || null;
    const flags = [...form.querySelectorAll('input[name="flag"]:checked')].map((b) => b.value);
    const note = form.note.value.trim();
    if (!option && !flags.length && !note) { $('desk-error').textContent = 'Choose an option or write a note.'; return; }
    try {
      await MEC.api('PUT', `/api/patients/${p.id}/desk`, { option, flags, note });
      done(`Message for ${p.name} sent to the checkout desk.`);
    } catch (err) {
      $('desk-error').textContent = err.message;
    }
  });

  // ---- Hand-added patients: co-op can fix the details or delete them.
  $('manual-edit').addEventListener('click', () => { const p = selected(); if (p) openQuick(p); });
  $('manual-delete').addEventListener('click', async () => {
    const p = selected();
    if (!p) return;
    const open = Object.entries(p.steps || {}).filter(([, st]) => st).map(([k]) => ({ imaging: 'imaging', optical: 'optical', checkout: 'checkout' }[k]));
    if (p.desk) open.push('a checkout-desk message');
    const warn = open.length ? `\n\nThey still have ${open.join(', ')} open; that will be cleared too.` : '';
    const evc = p.manual ? '' : '\n\nThey won\'t come back from eVisionCare today (use the extension\'s "Add to portal" if you need them again).';
    if (!confirm(`Remove ${p.name} from the list?${warn}${evc}`)) return;
    try {
      await MEC.api('DELETE', `/api/patients/${p.id}${open.length ? '?force=1' : ''}`);
      done(`${p.name} removed from the list.`);
    } catch (err) { alert(err.message); }
  });

  /** After New patient: select them once the live update brings them in. */
  function showInRoster(id) {
    $('roster-search').value = '';
    let tries = 0;
    const find = () => {
      if (!patients.some((p) => p.id === id)) { if (tries++ < 20) setTimeout(find, 100); return; }
      selectPatient(id);
      const row = document.querySelector(`.left-side .patient[data-id="${id}"]`);
      if (row) {
        row.scrollIntoView({ block: 'center', behavior: 'smooth' });
        row.classList.add('flash');
        setTimeout(() => row.classList.remove('flash'), 2500);
      }
    };
    find();
  }

  /** Short confirmation under the search box. */
  function done(text) {
    $('quick-done').textContent = text;
    setTimeout(() => { if ($('quick-done').textContent === text) $('quick-done').textContent = ''; }, 6000);
  }

  /** Live update: refresh the list and the panel (refill the desk form only if its message changed). */
  let lastDesk = '';
  function refreshSelection() {
    const p = selected();
    if (!p) { if (selectedId) selectPatient(null); return; }
    const desk = JSON.stringify(p.desk);
    if (desk !== lastDesk) fillDesk(p);
    lastDesk = desk;
    updatePanel(p);
  }

  render();
  MEC.initHeader().then(() => {
    MEC.connect((data) => {
      patients = data.patients;
      render();
      renderRoster();
      refreshSelection();
      MEC.renderOpticians($('opticians'), data.opticians);
      updateDoctorList(data.doctors);
      checkNewRequests();
      checkDueTimes();
    });
  }).catch(() => { /* api() redirects to login */ });
})();
