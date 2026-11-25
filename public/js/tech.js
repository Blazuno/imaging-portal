/* global MEC */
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
    document.title = waiting ? `(${waiting}) MEC Imaging Room` : 'MEC Imaging Room';
  }

  // -------------------------------------------------------------------------
  // Windows notifications (shown by Chrome/Edge through Windows itself)
  //   - a new patient is added to the queue
  //   - a requested time is reached for a patient still waiting
  // Only for the machine tab this computer is showing ("All" = everything).
  // -------------------------------------------------------------------------
  const notifyBtn = $('notify-toggle');
  const supported = 'Notification' in window && window.isSecureContext;
  const seenRequests = new Map(); // patient id -> requestedAt, to spot new requests
  let firstSnapshot = true;

  // Due-time alerts already shown today (kept across page reloads).
  const DUE_KEY = `mec-due-${new Date().toDateString()}`;
  const dueShown = new Set(JSON.parse(sessionStorage.getItem(DUE_KEY) || '[]'));
  const rememberDue = (key) => {
    dueShown.add(key);
    try { sessionStorage.setItem(DUE_KEY, JSON.stringify([...dueShown])); } catch { /* ignore */ }
  };

  function updateNotifyButton() {
    if (!supported) {
      notifyBtn.textContent = '🔕 Notifications unavailable';
      notifyBtn.title = 'Open the portal with https:// and install the clinic certificate to use notifications.';
      notifyBtn.disabled = true;
      return;
    }
    const state = Notification.permission;
    notifyBtn.disabled = false;
    notifyBtn.className = `notify-btn notify-${state}`;
    if (state === 'granted') {
      notifyBtn.textContent = '🔔 Notifications on';
      notifyBtn.title = 'Click to send a test notification.';
    } else if (state === 'denied') {
      notifyBtn.textContent = '🔕 Notifications blocked';
      notifyBtn.title = 'Click the padlock left of the address, then Site settings → Notifications → Allow, and reload.';
    } else {
      notifyBtn.textContent = '🔔 Enable notifications';
      notifyBtn.title = 'Get a Windows notification for new patients and requested times.';
    }
  }

  function notify(title, body, { patientId, tag, sticky } = {}) {
    if (!supported || Notification.permission !== 'granted') return;
    const n = new Notification(title, {
      body, tag, icon: '/img/mec-logo.png', requireInteraction: !!sticky, renotify: true,
    });
    n.onclick = () => {
      window.focus();
      if (patientId) queueView.highlight(patientId);
      n.close();
    };
  }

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
        `${testsText(p)} · then ${destinationLabel[p.order.destination]}`,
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
            `${sectionById[sec.id].title} ${testLabel(sec.id, t)} was requested for ${formatTime(t.time)}.`,
            { patientId: p.id, tag: `due-${key}`, sticky: true });
        }
      }
    }
  }

  notifyBtn.addEventListener('click', async () => {
    if (!supported) return;
    if (Notification.permission === 'default') await Notification.requestPermission();
    else if (Notification.permission === 'granted') {
      notify('Notifications are on', 'You\'ll be alerted about new patients and requested times.', { tag: 'test' });
    }
    updateNotifyButton();
  });
  updateNotifyButton();
  setInterval(checkDueTimes, 15000);

  render();
  MEC.initHeader().then(() => {
    MEC.connect((data) => {
      patients = data.patients;
      render();
      checkNewRequests();
      checkDueTimes();
    });
  }).catch(() => { /* api() redirects to login */ });
})();
