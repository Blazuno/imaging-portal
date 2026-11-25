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

  /** Patients with a request: in imaging first, then waiting in queue order. */
  function queueOrder(patients) {
    return patients
      .filter((p) => p.order)
      .sort((a, b) =>
        (a.order.status === 'in-progress' ? 0 : 1) - (b.order.status === 'in-progress' ? 0 : 1) ||
        a.order.position - b.order.position);
  }

  function queueCounts(patients) {
    const q = patients.filter((p) => p.order);
    const inImaging = q.filter((p) => p.order.status === 'in-progress').length;
    return { waiting: q.length - inImaging, inImaging };
  }

  function actionButton(text, onClick, variant = '') {
    const b = el('button', { type: 'button', class: `small ${variant}`, textContent: text });
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    b.addEventListener('mousedown', (e) => e.stopPropagation());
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

    // ---- Tabs
    for (const m of [{ id: 'all', title: 'All' }, ...CATALOGUE.sections]) {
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

    const hasMachine = (p, id) => id === 'all' || p.order.sections.some((s) => s.id === id);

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
      try { await api('PUT', '/api/queue', { ids }); } catch (err) { alert(err.message); }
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
      const fullQueue = queueOrder(patients);

      for (const tab of tabsEl.children) {
        const id = tab.dataset.machine;
        tab.classList.toggle('active', id === machine);
        tab.setAttribute('aria-selected', String(id === machine));
        tab.querySelector('.tab-count').textContent = fullQueue.filter((p) => hasMachine(p, id)).length;
      }

      const queue = fullQueue.filter((p) => hasMachine(p, machine));
      const waiting = queue.filter((p) => p.order.status === 'queued');
      const pos = new Map(waiting.map((p, i) => [p.id, i + 1]));

      listEl.replaceChildren();
      emptyEl.hidden = queue.length > 0;
      emptyEl.textContent = machine === 'all'
        ? 'No one is waiting for imaging.'
        : `No one is waiting for ${sectionById[machine].title}.`;

      const selectedId = opts.getSelectedId ? opts.getSelectedId() : null;
      for (const p of queue) {
        const status = p.order.status;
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
            textContent: status === 'in-progress' ? 'In imaging' : minutesSince(p.order.requestedAt) }),
          mover));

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
        card.append(tests);
        card.append(el('div', { class: 'patient-meta',
          textContent: `Then → ${destinationLabel[p.order.destination]}${p.order.doctor ? ` · ${p.order.doctor}` : ''}` }));

        const actions = el('div', { class: 'patient-actions' });
        if (status === 'queued') actions.append(actionButton(opts.labels.start, () => setStatus(p, 'in-progress')));
        if (status === 'in-progress') actions.append(actionButton(opts.labels.back, () => setStatus(p, 'queued'), 'secondary'));
        actions.append(actionButton(opts.labels.complete(p), () => completePatient(p), 'done'));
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
    $, el, api, store, initHeader, connect, sectionById, destinationLabel,
    testLabel, formatTime, minutesSince, queueOrder, createQueue, queueCounts,
  };
})();
