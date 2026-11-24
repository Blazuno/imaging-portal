/* global MEC */
// Imaging room page: the technicians see the queue, acknowledge the next
// patient (they're now in imaging) and mark them complete.
(function () {
  'use strict';

  const { $, destinationLabel } = MEC;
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

  render();
  MEC.initHeader().then(() => {
    MEC.connect((data) => { patients = data.patients; render(); });
  }).catch(() => { /* api() redirects to login */ });
})();
