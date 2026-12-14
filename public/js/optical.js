/* global MEC */
// Optician page: the optical / dispensary queue. Works like the imaging room:
// start the next patient, mark them complete, reorder, and get alerts.
// Also shows patients still in imaging who'll be sent to the optician next.
(function () {
  'use strict';

  const { $, el } = MEC;
  let patients = [];

  const queueView = MEC.createQueue({
    root: $('queue-bar'),
    layout: 'grid',
    field: 'optical',
    storageKey: 'mec-optical-unused',
    getPatients: () => patients,
    emptyText: 'No one is waiting for the optician.',
    labels: {
      start: 'Start',
      back: 'Return to queue',
      inProgress: (p) => (p.optical.ackName ? `With ${p.optical.ackName}` : 'With optician'),
      complete: () => 'Complete',
    },
  });

  /** Patients whose ticket includes optical, still in imaging first (not in the optical queue yet). */
  function renderIncoming() {
    const coming = patients.filter((p) => p.optical && p.optical.status === 'pending');
    $('incoming').hidden = coming.length === 0;
    $('incoming-list').replaceChildren(...coming.map((p) => el('li', { class: 'incoming-card' },
      el('strong', { textContent: p.name }),
      el('span', { class: 'busy-note', textContent: p.held ? 'With the doctor first' : p.imaging && p.imaging.status === 'in-progress' ? 'In imaging now' : 'Waiting for imaging' }),
      p.afterImaging ? el('span', { class: 'tag tag-after', textContent: `Doctor: ${MEC.destinationLabel[p.afterImaging]}` }) : null,
      el('span', { class: 'patient-meta', textContent: p.optical.doctor || '' }))));
  }

  function render() {
    queueView.render();
    renderIncoming();
    const { waiting, inProgress } = MEC.queueCounts(patients, 'optical');
    $('stat-queued').textContent = `${waiting} waiting`;
    $('stat-progress').textContent = `${inProgress} with optician`;
    document.title = waiting ? `(${waiting}) Optical – Milton Eye Care Portal` : 'Optical – Milton Eye Care Portal';
  }

  // ---- Alerts: a patient joins the optical queue (from a doctor, or handed
  // off after imaging). Windows notification if allowed, plus the chime.
  const seenRequests = new Map(); // patient id -> requestedAt
  let firstSnapshot = true;

  function describe(p) {
    const o = p.optical;
    const items = o.items.map((i) => MEC.opticalItemText(i));
    if (o.notes) items.push(`Note: ${o.notes}`);
    const what = items.join(', ') || 'no specific request yet';
    const where = p.location ? `${MEC.locationLabel[p.location]} · ` : '';
    return `${where}${o.fromImaging ? 'From imaging · ' : ''}${what}`;
  }

  function checkNewRequests() {
    for (const p of patients) {
      if (!p.optical) continue;
      const known = seenRequests.get(p.id);
      seenRequests.set(p.id, p.optical.requestedAt);
      if (firstSnapshot || known === p.optical.requestedAt || p.optical.status !== 'queued') continue;
      const busy = p.imaging ? ' (still in imaging)' : '';
      MEC.alertUser(`New patient for optical: ${p.name}${busy}`, describe(p), {
        kind: 'optical',
        tag: `optical-${p.id}`, onClick: () => queueView.highlight(p.id),
      });
    }
    for (const id of [...seenRequests.keys()]) {
      if (!patients.some((p) => p.id === id && p.optical)) seenRequests.delete(id);
    }
    firstSnapshot = false;
  }

  MEC.setupNotifyButton($('notify-toggle'), 'You\'ll be alerted when a patient joins the optical queue.');
  MEC.setupChimeButton($('chime-toggle'), $('chime-volume'), $('chime-test'));
  MEC.setupRepeat({
    checkbox: $('repeat-on'),
    minutes: $('repeat-min'),
    storageKey: 'mec-repeat-optical',
    what: 'optical',
    getWaiting: () => patients
      .filter((p) => p.optical && p.optical.status === 'queued' && !MEC.laterTicket(p))
      .map((p) => ({ name: p.name, since: p.optical.requestedAt })),
  });

  render();
  MEC.initHeader().then(() => {
    MEC.connect((data) => {
      patients = data.patients;
      render();
      MEC.renderOpticianDuty($('opticians'), data.opticians);
      checkNewRequests();
    });
  }).catch(() => { /* api() redirects to login */ });
})();
