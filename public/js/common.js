/* global CATALOGUE */
// Shared by the doctor page (app.js) and the imaging-room page (tech.js):
// small DOM/API helpers, live updates, and the imaging queue component.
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

  function minutesSince(ts) {
    const m = Math.floor((Date.now() - ts) / 60000);
    return m < 1 ? 'just now' : `${m} min`;
  }

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      localStorage.setItem(key, value);
    } catch { /* storage unavailable */ }
    return null;
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.loginRequired) { location.href = '/login'; throw new Error(data.error); }
    if (res.status === 403 && data.mustChangePassword) { location.href = '/settings'; throw new Error(data.error); }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  /**
   * Loads the logged-in user and fills the header: their name, plus the
   * Settings and Log out controls. Elements are optional.
   */
  async function initHeader() {
    const { user } = await api('GET', '/api/me');
    const name = $('user-name');
    if (name) name.textContent = user.displayName;
    const logout = $('logout');
    if (logout) {
      logout.addEventListener('click', async () => {
        try { await api('POST', '/api/logout'); } finally { location.href = '/login'; }
      });
    }
    document.querySelectorAll('[data-role]').forEach((n) => { n.hidden = n.dataset.role !== user.role; });
    return user;
  }

  /** Opens the live update stream and calls onSnapshot with every new state. */
  function connect(onSnapshot) {
    const conn = $('connection');
    const source = new EventSource('/api/events');
    source.onopen = () => { conn.textContent = 'Live'; conn.className = 'conn conn-on'; };
    source.onmessage = (e) => onSnapshot(JSON.parse(e.data));
    source.onerror = () => {
      conn.textContent = 'Reconnecting…';
      conn.className = 'conn conn-off';
      // If the session ended (logged out elsewhere, password changed, server
      // restarted), api() sends the user to the login page.
      api('GET', '/api/me').catch(() => {});
    };
  }

  // Two kinds of request: imaging (patient.order) and optical (patient.optical).
  const opticalLabel = Object.fromEntries(CATALOGUE.optical.items.map((i) => [i.id, i.label]));
  const KIND = {
    order: { path: 'order', complete: 'complete', name: 'Imaging' },
    optical: { path: 'optical', complete: 'optical/complete', name: 'Optical' },
  };

  /** Patients with a request of this kind: in progress first, then waiting in queue order. */
  function queueOrder(patients, field = 'order') {
    return patients
      .filter((p) => p[field])
      .sort((a, b) =>
        (a[field].status === 'in-progress' ? 0 : 1) - (b[field].status === 'in-progress' ? 0 : 1) ||
        a[field].position - b[field].position);
  }

  function queueCounts(patients, field = 'order') {
    const q = patients.filter((p) => p[field]);
    const inProgress = q.filter((p) => p[field].status === 'in-progress').length;
    return { waiting: q.length - inProgress, inImaging: inProgress, inProgress };
  }

  // -----------------------------------------------------------------------
  // Chime: a short two-note sound for alerts, made by the browser (no file).
  // On/off is remembered per computer. Browsers only allow sound after the
  // page has been clicked once, so the first click anywhere unlocks it.
  // -----------------------------------------------------------------------
  const chime = (() => {
    const KEY = 'mec-chime';
    let ctx = null;
    const unlock = () => {
      try {
        ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
        if (ctx.state === 'suspended') ctx.resume();
      } catch { /* no audio */ }
    };
    ['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, unlock, { passive: true }));
    return {
      enabled: () => store(KEY) !== 'off',
      set: (on) => store(KEY, on ? 'on' : 'off'),
      ready: () => !!ctx && ctx.state === 'running',
      play() {
        if (store(KEY) === 'off') return;
        unlock();
        if (!ctx || ctx.state !== 'running') return;
        const t0 = ctx.currentTime;
        [[880, 0], [1318.5, 0.18]].forEach(([freq, at]) => { // A5 then E6
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.0001, t0 + at);
          gain.gain.exponentialRampToValueAtTime(0.35, t0 + at + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.6);
          osc.connect(gain).connect(ctx.destination);
          osc.start(t0 + at);
          osc.stop(t0 + at + 0.65);
        });
      },
    };
  })();

  /** Wires a "Chime on/off" button. */
  function setupChimeButton(btn) {
    const update = () => {
      const on = chime.enabled();
      btn.textContent = on ? '🔊 Chime on' : '🔇 Chime off';
      btn.className = `notify-btn ${on ? 'notify-granted' : 'notify-off'}`;
      btn.title = on ? 'Click to turn the alert sound off.' : 'Click to turn the alert sound on.';
    };
    btn.addEventListener('click', () => {
      chime.set(!chime.enabled());
      update();
      if (chime.enabled()) setTimeout(() => chime.play(), 50); // let them hear it
    });
    update();
  }

  // -----------------------------------------------------------------------
  // Alerts: Windows notification (if allowed) + chime (if on)
  // -----------------------------------------------------------------------
  const notifySupported = 'Notification' in window && window.isSecureContext;

  function alertUser(title, body, { onClick, tag, sticky } = {}) {
    chime.play();
    if (!notifySupported || Notification.permission !== 'granted') return;
    const n = new Notification(title, {
      body, tag, icon: '/img/mec-logo.png', requireInteraction: !!sticky, renotify: true,
    });
    n.onclick = () => {
      window.focus();
      if (onClick) onClick();
      n.close();
    };
  }

  /** Wires an "Enable notifications" button. */
  function setupNotifyButton(btn, testText) {
    const update = () => {
      if (!notifySupported) {
        btn.textContent = '🔕 Notifications unavailable';
        btn.title = 'Open the portal with https:// and install the clinic certificate to use notifications.';
        btn.disabled = true;
        return;
      }
      const state = Notification.permission;
      btn.disabled = false;
      btn.className = `notify-btn notify-${state}`;
      if (state === 'granted') {
        btn.textContent = '🔔 Notifications on';
        btn.title = 'Click to send a test notification.';
      } else if (state === 'denied') {
        btn.textContent = '🔕 Notifications blocked';
        btn.title = 'Click the padlock left of the address, then Site settings → Notifications → Allow, and reload.';
      } else {
        btn.textContent = '🔔 Enable notifications';
        btn.title = 'Get a Windows notification for new patients and requested times.';
      }
    };
    btn.addEventListener('click', async () => {
      if (!notifySupported) return;
      if (Notification.permission === 'default') await Notification.requestPermission();
      else if (Notification.permission === 'granted') alertUser('Notifications are on', testText, { tag: 'test' });
      update();
    });
    update();
  }

  function actionButton(text, onClick, variant = '') {
    const b = el('button', { type: 'button', class: `small ${variant}`, textContent: text });
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    b.addEventListener('mousedown', (e) => e.stopPropagation());
    return b;
  }

  async function setStatus(p, status, field = 'order') {
    try { await api('PATCH', `/api/patients/${p.id}/${KIND[field].path}`, { status }); } catch (err) { alert(err.message); }
  }

  async function completePatient(p, field = 'order') {
    const question = field === 'order'
      ? `Imaging done for ${p.name}? Send them to: ${destinationLabel[p.order.destination]}.`
      : `Optical done for ${p.name}? They'll be removed from the optical queue.`;
    if (!confirm(question)) return;
    try { await api('POST', `/api/patients/${p.id}/${KIND[field].complete}`); } catch (err) { alert(err.message); }
  }

  /** Card contents for an imaging request (tests, times, notes, destination). */
  function imagingBody(p, machine) {
    const tests = el('ul', { class: 'patient-tests' });
    const sections = [...p.order.sections].sort((a, b) => (b.id === machine) - (a.id === machine));
    for (const sec of sections) {
      const other = machine !== 'all' && sec.id !== machine ? 'other-machine' : '';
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
    return [tests, el('div', { class: 'patient-meta',
      textContent: `Then → ${destinationLabel[p.order.destination]}${p.order.doctor ? ` · ${p.order.doctor}` : ''}` })];
  }

  // ---- Prescriptions (SPH / CYL / AXIS / ADD per eye)
  const RX = CATALOGUE.optical;

  /** One eye in the usual written form: "-2.50 -0.75 × 180 add +2.00". */
  function rxEyeText(e) {
    if (!e) return '';
    const parts = [];
    if (e.sph) parts.push(e.sph);
    if (e.cyl) parts.push(`${e.cyl}${e.axis ? ` × ${e.axis}` : ''}`);
    else if (e.axis) parts.push(`× ${e.axis}`);
    if (e.add) parts.push(`add ${e.add}`);
    return parts.join(' ');
  }

  /** "No Rx change" or "OD -2.50 -0.75 × 180 add +2.00; OS -2.25 add +2.00". */
  function rxText(item) {
    const grid = item.noChange ? 'No Rx change' : RX.rxEyes.map((eye) => {
      const t = rxEyeText(item.rx && item.rx[eye.id]);
      return t ? `${eye.label} ${t}` : '';
    }).filter(Boolean).join('; ');
    return [grid, item.detail ? `“${item.detail}”` : ''].filter(Boolean).join(' · ');
  }

  /** Small OD/OS table for a card. */
  function rxTable(item) {
    const note = item.detail ? el('div', { class: 'rx-note-text', textContent: `“${item.detail}”` }) : null;
    if (item.noChange || !item.rx) {
      return el('div', {}, item.noChange ? el('span', { class: 'rx-nochange', textContent: 'No Rx change' }) : null, note);
    }
    const table = el('table', { class: 'rx-table' },
      el('thead', {}, el('tr', {}, el('th'), ...RX.rxFields.map((f) => el('th', { textContent: f.label })))));
    const body = el('tbody');
    for (const eye of RX.rxEyes) {
      const e = (item.rx && item.rx[eye.id]) || {};
      body.append(el('tr', {}, el('th', { textContent: eye.label }), ...RX.rxFields.map((f) => el('td', { textContent: e[f.id] || '–' }))));
    }
    table.append(body);
    return el('div', {}, table, note);
  }

  /** Card contents for an optical request (items with details, notes). */
  function opticalBody(p) {
    const o = p.optical;
    const list = el('ul', { class: 'patient-tests' });
    if (o.fromImaging) list.append(el('li', {}, el('span', { class: 'tag tag-handoff', textContent: 'From imaging' })));
    for (const item of o.items) {
      const tag = el('span', { class: 'tag tag-optical', textContent: opticalLabel[item.id] });
      if (item.noChange !== undefined) list.append(el('li', { class: 'rx-item' }, tag, rxTable(item)));
      else list.append(el('li', {}, tag, item.detail ? ` ${item.detail}` : ''));
    }
    if (o.notes) list.append(el('li', { class: 'note' }, el('span', { class: 'tag tag-optical', textContent: 'Note' }), ` “${o.notes}”`));
    if (!o.items.length && !o.notes) list.append(el('li', { class: 'note' }, 'No specific request yet; ask the doctor.'));
    const parts = [list];
    // Optician: is the patient still busy with imaging?
    if (p.imaging) {
      parts.push(el('div', { class: 'busy-note', textContent: p.imaging.status === 'in-progress' ? '⏳ In imaging now' : '⏳ Waiting for imaging first' }));
    }
    parts.push(el('div', { class: 'patient-meta', textContent: o.doctor || '' }));
    return parts;
  }

  // -----------------------------------------------------------------------
  // Imaging queue component
  // -----------------------------------------------------------------------
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.root      element containing the tabs, list, empty message and arrows
   * @param {'row'|'grid'} opts.layout   'row' scrolls sideways (with arrows), 'grid' wraps
   * @param {() => object[]} opts.getPatients
   * @param {() => string|null} [opts.getSelectedId]
   * @param {(id:string) => void} [opts.onSelect]
   * @param {object} opts.labels         { start, back, complete(p) }
   * @param {string} opts.storageKey     where the chosen machine tab is remembered
   */
  function createQueue(opts) {
    const field = opts.field || 'order'; // 'order' (imaging) or 'optical'
    const machineTabs = field === 'order';
    const tabsEl = opts.root.querySelector('.queue-tabs');
    const listEl = opts.root.querySelector('.queue');
    const emptyEl = opts.root.querySelector('.queue-empty');
    const prevBtn = opts.root.querySelector('.queue-arrow.prev');
    const nextBtn = opts.root.querySelector('.queue-arrow.next');
    const isRow = opts.layout === 'row';
    let machine = 'all';
    let dragId = null;
    const seen = new Set();
    let firstRender = true;

    const saved = store(opts.storageKey);
    if (saved && (saved === 'all' || sectionById[saved])) machine = saved;

    // ---- Tabs (imaging only: one per machine)
    for (const m of machineTabs ? [{ id: 'all', title: 'All' }, ...CATALOGUE.sections] : []) {
      const tab = el('button', { type: 'button', class: 'queue-tab', role: 'tab', dataset: { machine: m.id } },
        el('span', { textContent: m.title }), el('span', { class: 'tab-count', textContent: '0' }));
      tab.addEventListener('click', () => {
        machine = m.id;
        store(opts.storageKey, m.id);
        render();
        listEl.scrollTo({ left: 0, top: 0 });
      });
      tabsEl.append(tab);
    }

    const hasMachine = (p, id) => !machineTabs || id === 'all' || p.order.sections.some((s) => s.id === id);

    // ---- Scroll arrows (row layout only)
    function updateArrows() {
      if (!isRow || !prevBtn) return;
      const max = listEl.scrollWidth - listEl.clientWidth;
      prevBtn.hidden = listEl.scrollLeft <= 4;
      nextBtn.hidden = listEl.scrollLeft >= max - 4;
      const hiddenRight = [...listEl.children].filter(
        (c) => c.offsetLeft + c.offsetWidth / 2 > listEl.scrollLeft + listEl.clientWidth).length;
      nextBtn.querySelector('.more').textContent = hiddenRight ? `+${hiddenRight}` : '';
    }
    if (isRow && prevBtn) {
      const step = () => Math.max(listEl.clientWidth * 0.8, 280);
      prevBtn.addEventListener('click', () => listEl.scrollBy({ left: -step(), behavior: 'smooth' }));
      nextBtn.addEventListener('click', () => listEl.scrollBy({ left: step(), behavior: 'smooth' }));
      listEl.addEventListener('scroll', updateArrows, { passive: true });
      window.addEventListener('resize', updateArrows);
    }

    // ---- Reordering
    function waitingIds() {
      return [...listEl.querySelectorAll('.queue-card.status-queued')].map((c) => c.dataset.id);
    }

    async function saveOrder(ids) {
      try { await api('PUT', '/api/queue', { ids, kind: field }); } catch (err) { alert(err.message); }
    }

    function move(id, delta) {
      const ids = waitingIds();
      const i = ids.indexOf(id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      saveOrder(ids);
    }

    listEl.addEventListener('dragover', (e) => {
      if (!dragId) return;
      e.preventDefault();
      const dragging = listEl.querySelector('.queue-card.dragging');
      const target = e.target.closest('.queue-card.status-queued');
      if (!dragging || !target || target === dragging) return;
      const rect = target.getBoundingClientRect();
      const after = isRow
        ? e.clientX > rect.left + rect.width / 2
        : e.clientY > rect.top + rect.height / 2 || e.clientX > rect.left + rect.width / 2;
      target[after ? 'after' : 'before'](dragging);
    });
    listEl.addEventListener('drop', (e) => {
      if (!dragId) return;
      e.preventDefault();
      saveOrder(waitingIds());
    });

    // ---- Render
    function render() {
      if (dragId) return; // redrawn on dragend
      const patients = opts.getPatients();
      const fullQueue = queueOrder(patients, field);

      for (const tab of tabsEl ? tabsEl.children : []) {
        const id = tab.dataset.machine;
        tab.classList.toggle('active', id === machine);
        tab.setAttribute('aria-selected', String(id === machine));
        tab.querySelector('.tab-count').textContent = fullQueue.filter((p) => hasMachine(p, id)).length;
      }

      const queue = fullQueue.filter((p) => hasMachine(p, machine));
      const waiting = queue.filter((p) => p[field].status === 'queued');
      const pos = new Map(waiting.map((p, i) => [p.id, i + 1]));

      listEl.replaceChildren();
      emptyEl.hidden = queue.length > 0;
      emptyEl.textContent = opts.emptyText || (machine === 'all'
        ? 'No one is waiting for imaging.'
        : `No one is waiting for ${sectionById[machine].title}.`);

      const selectedId = opts.getSelectedId ? opts.getSelectedId() : null;
      for (const p of queue) {
        const status = p[field].status;
        const card = el('li', {
          class: `queue-card status-${status}${p.id === selectedId ? ' active' : ''}`,
          dataset: { id: p.id },
        });
        if (!firstRender && !seen.has(p.id)) card.classList.add('is-new');
        seen.add(p.id);
        if (opts.onSelect) card.addEventListener('click', () => opts.onSelect(p.id));

        // Waiting patients can be dragged, or nudged with the arrow buttons.
        let mover = null;
        if (status === 'queued') {
          card.draggable = true;
          card.addEventListener('dragstart', (e) => {
            dragId = p.id;
            card.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', p.id);
          });
          // Redraw after every drag: restores the order if dropped outside the queue,
          // and applies any live updates that arrived during the drag.
          card.addEventListener('dragend', () => { dragId = null; render(); });

          const n = pos.get(p.id);
          const back = actionButton(isRow ? '◀' : '▲', () => move(p.id, -1), 'icon');
          const fwd = actionButton(isRow ? '▶' : '▼', () => move(p.id, 1), 'icon');
          back.title = 'Move up the queue';
          fwd.title = 'Move down the queue';
          back.disabled = n === 1;
          fwd.disabled = n === waiting.length;
          mover = el('span', { class: 'mover', title: 'Drag to reorder' }, back, fwd);
        }

        card.append(el('div', { class: 'queue-head' },
          el('span', { class: 'queue-pos', textContent: status === 'in-progress' ? 'NOW' : `#${pos.get(p.id)}` }),
          el('strong', { textContent: p.name }),
          el('span', { class: 'queue-wait', title: 'Time since requested',
            textContent: status === 'in-progress' ? (opts.labels.inProgress || 'In imaging') : minutesSince(p[field].requestedAt) }),
          mover));

        card.append(...(field === 'order' ? imagingBody(p, machine) : opticalBody(p)));

        const actions = el('div', { class: 'patient-actions' });
        if (status === 'queued') actions.append(actionButton(opts.labels.start, () => setStatus(p, 'in-progress', field)));
        if (status === 'in-progress') actions.append(actionButton(opts.labels.back, () => setStatus(p, 'queued', field), 'secondary'));
        actions.append(actionButton(opts.labels.complete(p), () => completePatient(p, field), 'done'));
        card.append(actions);
        listEl.append(card);
      }

      firstRender = false;
      requestAnimationFrame(updateArrows);
    }

    // Keep "waiting X min" fresh.
    setInterval(render, 30000);

    /** Scrolls to a patient's card and makes it flash briefly. */
    function highlight(id) {
      const card = listEl.querySelector(`.queue-card[data-id="${CSS.escape(id)}"]`);
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      card.classList.remove('flash');
      void card.offsetWidth; // restart the animation
      card.classList.add('flash');
    }

    return { render, highlight, machine: () => machine, hasMachine };
  }

  window.MEC = {
    $, el, api, store, initHeader, connect, sectionById, destinationLabel, opticalLabel, rxText,
    testLabel, formatTime, minutesSince, queueOrder, createQueue, queueCounts,
    chime, alertUser, setupNotifyButton, setupChimeButton,
  };
})();
