/* global MEC */
// Checkout / retail page: the checkout queue. Works like the optical page:
// start the next patient, mark them complete, reorder, and get alerts.
// Also shows patients still in imaging who'll be sent to checkout next.
(function () {
  'use strict';

  const { $, el } = MEC;
  let patients = [];

  const queueView = MEC.createQueue({
    root: $('queue-bar'),
    layout: 'grid',
    field: 'checkout',
    storageKey: 'mec-checkout-unused',
    getPatients: () => patients,
    emptyText: 'No one is waiting for checkout.',
    labels: {
      start: null, // checkout doesn't need a Start step: patients are just completed
      back: 'Return to queue',
      inProgress: (p) => (p.checkout.ackName ? `With ${p.checkout.ackName}` : 'At checkout'),
      complete: () => 'Complete',
    },
  });

  /** Where a patient on the way is right now (an earlier step of their ticket). */
  function whereNow(p) {
    if (p.held) return 'With the doctor first';
    if (p.imaging) return p.imaging.status === 'in-progress' ? 'In imaging now' : 'Waiting for imaging';
    if (p.opticalStep) return p.opticalStep.status === 'in-progress' ? 'With the optician now' : 'Waiting for the optician';
    return 'On the way';
  }

  /** Patients whose ticket includes checkout, still at an earlier step (not in the checkout queue yet). */
  function renderIncoming() {
    const coming = patients.filter((p) => p.checkout && p.checkout.status === 'pending');
    $('incoming').hidden = coming.length === 0;
    $('incoming-list').replaceChildren(...coming.map((p) => el('li', { class: 'incoming-card' },
      el('strong', { textContent: p.name }),
      el('span', { class: 'busy-note', textContent: whereNow(p) }),
      p.afterImaging ? el('span', { class: 'tag tag-after', textContent: `Doctor: ${MEC.destinationLabel[p.afterImaging]}` }) : null,
      el('span', { class: 'patient-meta', textContent: p.checkout.doctor || '' }))));
  }

  /** Messages for the checkout desk (e.g. insurance), from co-op. Not a queue step. */
  const DESK = window.CATALOGUE.desk;
  const sinceText = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function renderDesk() {
    const msgs = patients.filter((p) => p.desk).sort((a, b) => a.desk.sentAt - b.desk.sentAt);
    $('desk').hidden = !msgs.length;
    $('desk-list').replaceChildren(...msgs.map((p) => {
      const d = p.desk;
      const doneBtn = el('button', { type: 'button', class: 'small', textContent: 'Done' });
      doneBtn.addEventListener('click', async () => {
        if (!confirm(`Done with the desk message for ${p.name}?`)) return;
        try { await MEC.api('POST', `/api/patients/${p.id}/desk/done`); } catch (err) { alert(err.message); }
      });
      return el('li', { class: 'desk-card', dataset: { id: p.id } },
        el('div', { class: 'desk-top' }, el('strong', { textContent: p.name }),
          p.location ? el('span', { class: `loc-chip loc-${p.location}`, textContent: MEC.locationLabel[p.location] }) : null),
        d.option ? el('div', { class: 'desk-option', textContent: DESK.options.find((o) => o.id === d.option).label }) : null,
        d.note ? el('div', { class: 'desk-note', textContent: d.note }) : null,
        el('div', { class: 'desk-foot' }, el('span', { class: 'patient-meta', textContent: `${d.sentBy} · ${sinceText(d.sentAt)}` }), doneBtn));
    }));
  }

  // Alert for a new (or changed) desk message.
  const seenDesk = new Map();
  let firstDesk = true;
  function checkDesk() {
    for (const p of patients) {
      if (!p.desk) continue;
      const known = seenDesk.get(p.id);
      seenDesk.set(p.id, p.desk.updatedAt);
      if (firstDesk || known === p.desk.updatedAt) continue;
      const d = p.desk;
      MEC.alertUser(`Checkout desk: ${p.name}`, [d.option ? DESK.options.find((o) => o.id === d.option).label : '', d.note].filter(Boolean).join(' · '), {
        tag: `desk-${p.id}`, onClick: () => document.querySelector(`.desk-card[data-id="${p.id}"]`)?.scrollIntoView({ block: 'center' }),
      });
    }
    for (const id of [...seenDesk.keys()]) if (!patients.some((p) => p.id === id && p.desk)) seenDesk.delete(id);
    firstDesk = false;
  }

  function render() {
    queueView.render();
    renderIncoming();
    renderDesk();
    const { waiting, inProgress } = MEC.queueCounts(patients, 'checkout');
    $('stat-queued').textContent = `${waiting} waiting`;
    $('stat-progress').hidden = !inProgress; // only for anyone started before Start was removed
    $('stat-progress').textContent = `${inProgress} at checkout`;
    document.title = waiting ? `(${waiting}) Checkout – Milton Eye Care Portal` : 'Checkout – Milton Eye Care Portal';
  }

  // ---- Alerts: a patient joins the checkout queue (from a doctor, or handed
  // off after imaging). Windows notification if allowed, plus the chime.
  const seenRequests = new Map(); // patient id -> requestedAt
  let firstSnapshot = true;

  function describe(p) {
    const c = p.checkout;
    const what = c.items.map((i) => MEC.checkoutItemText(i)).join(', ') || 'no specific request yet';
    const where = p.location ? `${MEC.locationLabel[p.location]} · ` : '';
    return `${where}${c.fromImaging ? 'From imaging · ' : ''}${what}`;
  }

  function checkNewRequests() {
    for (const p of patients) {
      if (!p.checkout) continue;
      const known = seenRequests.get(p.id);
      seenRequests.set(p.id, p.checkout.requestedAt);
      if (firstSnapshot || known === p.checkout.requestedAt || p.checkout.status !== 'queued') continue;
      const busy = p.imaging ? ' (still in imaging)' : '';
      MEC.alertUser(`New patient for checkout: ${p.name}${busy}`, describe(p), {
        tag: `checkout-${p.id}`, onClick: () => queueView.highlight(p.id),
      });
    }
    for (const id of [...seenRequests.keys()]) {
      if (!patients.some((p) => p.id === id && p.checkout)) seenRequests.delete(id);
    }
    firstSnapshot = false;
  }

  MEC.setupNotifyButton($('notify-toggle'), 'You\'ll be alerted when a patient joins the checkout queue.');
  MEC.setupChimeButton($('chime-toggle'), $('chime-volume'), $('chime-test'));
  MEC.setupRepeat({
    checkbox: $('repeat-on'),
    minutes: $('repeat-min'),
    storageKey: 'mec-repeat-checkout',
    what: 'checkout',
    getWaiting: () => patients
      .filter((p) => p.checkout && p.checkout.status === 'queued')
      .map((p) => ({ name: p.name, since: p.checkout.requestedAt })),
  });

  render();
  MEC.initHeader().then(() => {
    MEC.connect((data) => {
      patients = data.patients;
      render();
      checkNewRequests();
      checkDesk();
    });
  }).catch(() => { /* api() redirects to login */ });
})();
