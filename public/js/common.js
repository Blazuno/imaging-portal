/* global CATALOGUE */
// Shared by the doctor page (app.js) and the imaging-room page (tech.js):
// small DOM/API helpers, live updates, and the imaging queue component.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  // ---- Colour themes: three colours (main, accent, highlight) replace the
  // Milton Eye Care ones everywhere. Saved with the account; a copy is kept on
  // this computer so the page doesn't flash the default colours first.
  const THEME_PRESETS = [
    { id: 'milton', name: 'Milton Eye Care', navy: '#393c7f', blue: '#3387c5', sky: '#a6cdee' },
    { id: 'forest', name: 'Forest', navy: '#1f4d3a', blue: '#2e8b57', sky: '#a8d5ba' },
    { id: 'plum', name: 'Plum', navy: '#4a2c5e', blue: '#8e4dbf', sky: '#d4bde6' },
    { id: 'slate', name: 'Slate', navy: '#2f3b4c', blue: '#4f7cac', sky: '#b8c9dc' },
    { id: 'ocean', name: 'Ocean', navy: '#0e4a5c', blue: '#1a8fa8', sky: '#9fd8e3' },
    { id: 'berry', name: 'Berry', navy: '#5c1f3a', blue: '#c2416b', sky: '#f0b7c9' },
  ];
  /** Applies a theme ({ navy, blue, sky } or null = default) to this page. */
  function applyTheme(theme) {
    const root = document.documentElement.style;
    for (const k of ['navy', 'blue', 'sky']) {
      if (theme && theme[k]) root.setProperty(`--mec-${k}`, theme[k]); else root.removeProperty(`--mec-${k}`);
    }
  }
  try { applyTheme(JSON.parse(localStorage.getItem('mec-theme') || 'null')); } catch { /* ignore */ }
  function rememberTheme(theme) {
    applyTheme(theme);
    try { localStorage.setItem('mec-theme', JSON.stringify(theme || null)); } catch { /* ignore */ }
  }
  /** Dark text on light colours, white on dark ones. */
  function textOn(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? '#1d1f3a' : '#ffffff';
  }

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
  let currentUser = null;
  // Which queue page belongs to which job, and which queues each account can see (and so be alerted about).
  const OWN_QUEUE = { order: 'tech', optical: 'optician', checkout: 'checkout' };
  /** The queues this account can choose alerts for (the ones its pages show). */
  function alertKinds(user = currentUser) {
    if (!user) return [];
    const r = user.roles || [];
    if (r.includes('doctor')) return ['order', 'optical', 'checkout']; // the doctor page shows every queue
    return ['order', 'optical', 'checkout'].filter((k) => r.includes(OWN_QUEUE[k]) || (k === 'optical' && r.includes('tech'))); // co-op views optical
  }
  /** Default when the person hasn't chosen: on for their own job's queue, off for others. */
  const alertDefault = (kind, user = currentUser) => !!user && (user.roles || []).includes(OWN_QUEUE[kind]);
  /** Does this person want alerts (notification + chime) for this queue? ('order', 'optical', 'checkout') */
  const alertsOn = (kind, user = currentUser) => {
    const v = user && user.alerts && user.alerts[kind];
    return typeof v === 'boolean' ? v : alertDefault(kind, user);
  };

  /** Turns one queue's alerts on/off for this account (saved, follows them to any computer). */
  async function setAlertsFor(kind, on) {
    const { user } = await api('PUT', '/api/me/alerts', { [kind]: on });
    currentUser = user;
    updateBells();
    return user;
  }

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
    // Elements marked data-role="doctor owner" show for accounts with any of those flags.
    document.querySelectorAll('[data-role]').forEach((n) => {
      n.hidden = !n.dataset.role.split(' ').some((r) => user.roles.includes(r));
    });
    currentUser = user;
    rememberTheme(user.theme);
    setupQueueSwitch(user);
    // Remember this page (per browser tab) for the Owner page's "← Back".
    if (!/^\/(admin|settings|login)/.test(location.pathname)) {
      try { sessionStorage.setItem('mec-last-page', location.pathname); } catch { /* ignore */ }
    }
    return user;
  }

  // ---- Queue switcher: for staff with more than one queue page (e.g. Optician
  // + Checkout). Big buttons at the top with live "waiting" counts; a new
  // patient in the other queue lights its button up and alerts (click = go there).
  const QUEUE_PAGES = [
    { role: 'tech', path: '/tech', label: 'Imaging', field: 'order' },
    { role: 'optician', path: '/optical', label: 'Optical', field: 'optical' },
    { role: 'checkout', path: '/checkout', label: 'Checkout', field: 'checkout' },
  ];
  let queueSwitch = null; // { pages, buttons, seen: { field: Set }, first }

  function setupQueueSwitch(user) {
    if (user.roles.includes('doctor')) return; // doctors already have links to every page
    const pages = QUEUE_PAGES.filter((q) => user.roles.includes(q.role));
    if (pages.length < 2) return;
    const here = pages.find((q) => q.path === location.pathname);
    if (!here) return;
    const buttons = {};
    const nav = el('nav', { class: 'queue-switch', 'aria-label': 'Switch queue' }, ...pages.map((q) => {
      const count = el('span', { class: 'qs-count', textContent: '0' });
      const a = el('a', { href: q.path, class: `qs-item${q === here ? ' active' : ''}`, title: `${q.label} queue` },
        el('span', { textContent: q.label }), count);
      if (q === here) a.setAttribute('aria-current', 'page');
      // 🔔 / 🔕: notification + chime for this queue (saved with the account)
      const bell = el('button', { type: 'button', class: 'qs-bell', dataset: { kind: q.field } });
      bell.addEventListener('click', async () => {
        bell.disabled = true;
        try { await setAlertsFor(q.field, !alertsOn(q.field)); } catch (err) { alert(err.message); }
        bell.disabled = false;
      });
      buttons[q.field] = { a, count, page: q };
      return el('span', { class: `qs-wrap${q === here ? ' active' : ''}` }, a, bell);
    }));
    // In place of the page title, so it's the first thing seen.
    const title = document.querySelector('.brand h1');
    if (title) title.replaceWith(nav); else document.querySelector('.topbar').prepend(nav);
    queueSwitch = { here, pages, buttons, seen: {}, first: true };
    updateBells();
  }

  function updateBells() {
    document.querySelectorAll('.qs-bell').forEach((b) => {
      const on = alertsOn(b.dataset.kind);
      const label = { order: 'Imaging', optical: 'Optical', checkout: 'Checkout' }[b.dataset.kind];
      b.textContent = on ? '🔔' : '🔕';
      b.classList.toggle('off', !on);
      b.title = `${label} alerts are ${on ? 'on' : 'off'} (notification + chime). Click to turn them ${on ? 'off' : 'on'}.`;
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', `${label} alerts`);
    });
  }

  /** Live counts on the switcher; alerts for a new patient in the *other* queue(s). */
  function updateQueueSwitch(data) {
    if (!queueSwitch) return;
    const patients = data.patients || [];
    for (const q of queueSwitch.pages) {
      const b = queueSwitch.buttons[q.field];
      const waiting = patients.filter((p) => p[q.field] && p[q.field].status === 'queued');
      const desk = q.field === 'checkout' ? patients.filter((p) => p.desk).length : 0;
      const n = waiting.length + desk;
      b.count.textContent = String(n);
      b.a.classList.toggle('has-waiting', n > 0);
      b.a.title = `${q.label}: ${waiting.length} waiting${desk ? `, ${desk} desk message${desk === 1 ? '' : 's'}` : ''}`;
      // Alerts only for the other queue(s); this page already alerts for its own.
      const ids = new Set([...waiting.map((p) => `${p.id}:${p[q.field].requestedAt}`), ...patients.filter((p) => q.field === 'checkout' && p.desk).map((p) => `desk:${p.id}:${p.desk.updatedAt}`)]);
      const before = queueSwitch.seen[q.field] || new Set();
      queueSwitch.seen[q.field] = ids;
      if (queueSwitch.first || q === queueSwitch.here) continue;
      for (const key of ids) {
        if (before.has(key)) continue;
        const p = patients.find((x) => key.includes(x.id));
        if (!p) continue;
        b.a.classList.remove('qs-new'); void b.a.offsetWidth; b.a.classList.add('qs-new'); // the alert itself: watchAlerts
      }
    }
    queueSwitch.first = false;
  }

  // ---- Alerts for queues other than this page's own (a doctor, co-op watching
  // optical, someone with two queue pages...). The page of a queue alerts for
  // it itself (new patients, requested times); this covers the rest, on any page.
  const PAGE_OWN = { '/tech': 'order', '/optical': 'optical', '/checkout': 'checkout' };
  const QUEUE_LABEL = { order: 'Imaging', optical: 'Optical', checkout: 'Checkout' };
  let alertSeen = null; // kind -> Set of keys, null until the first snapshot
  function watchAlerts(data) {
    if (!currentUser) return;
    const patients = data.patients || [];
    const own = PAGE_OWN[location.pathname];
    const first = !alertSeen;
    if (first) alertSeen = {};
    for (const kind of alertKinds()) {
      const waiting = patients.filter((p) => p[kind] && p[kind].status === 'queued');
      const keys = new Map(waiting.map((p) => [`${p.id}:${p[kind].requestedAt}`, { p, desk: false }]));
      if (kind === 'checkout') for (const p of patients.filter((x) => x.desk)) keys.set(`desk:${p.id}:${p.desk.updatedAt}`, { p, desk: true });
      const before = alertSeen[kind] || new Set();
      alertSeen[kind] = new Set(keys.keys());
      if (first || kind === own || !alertsOn(kind)) continue;
      const page = QUEUE_PAGES.find((q) => q.field === kind);
      const canOpen = currentUser.roles.includes('doctor') || currentUser.roles.includes(page.role);
      for (const [key, { p, desk }] of keys) {
        if (before.has(key)) continue;
        const where = p.location && locationLabel[p.location] ? ` (${locationLabel[p.location]})` : '';
        alertUser(`${desk ? 'Checkout desk message' : `New patient for ${QUEUE_LABEL[kind].toLowerCase()}`}: ${p.name}`,
          `${p.doctorName ? `${p.doctorName}${where}. ` : where ? `${where.trim()}. ` : ''}${canOpen ? `Click to open the ${QUEUE_LABEL[kind]} page.` : ''}`, {
            tag: `watch-${kind}-${key}`, kind, onClick: canOpen ? () => { location.href = page.path; } : null,
          });
      }
    }
  }

  /** Opens the live update stream and calls onSnapshot with every new state. */
  /** Banner when an out-of-date eVisionCare extension is sending the patient list. */
  function showExtensionWarning(w) {
    let bar = document.getElementById('ext-warning');
    if (!w) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = el('div', { id: 'ext-warning', class: 'ext-warning', role: 'alert' });
      document.querySelector('.topbar').after(bar);
    }
    const local = w.computer === '127.0.0.1' || w.computer === '::1';
    const where = !w.computer ? 'a computer' : local ? 'the computer running the portal' : `the computer at ${w.computer}`;
    bar.textContent = `The eVisionCare extension on ${where} is out of date (${w.version}; it needs ${w.need} or newer), `
      + 'so some patient details may be missing. On that computer: go to chrome://extensions (or edge://extensions), '
      + 'click the reload arrow on "Milton Eye Care Portal Connector", then refresh the eVisionCare tab. '
      + 'If it already shows the new version there, check for a second copy of the extension in that list and remove the old one.';
  }

  let lastData = {};

  function connect(onSnapshot) {
    const conn = $('connection');
    const source = new EventSource('/api/events');
    source.onopen = () => { conn.textContent = 'Live'; conn.className = 'conn conn-on'; };
    source.onmessage = (e) => {
      const data = JSON.parse(e.data);
      lastData = data; // queues read the doctor list and "sent today" from here
      showExtensionWarning(data.extensionWarning);
      onSnapshot(data);
      updateQueueSwitch(data);
      watchAlerts(data);
    };
    source.onerror = () => {
      conn.textContent = 'Reconnecting…';
      conn.className = 'conn conn-off';
      // If the session ended (logged out elsewhere, password changed, server
      // restarted), api() sends the user to the login page.
      api('GET', '/api/me').catch(() => {});
    };
  }

  // Two kinds of request: imaging (patient.order) and optical (patient.optical).
  // Optical options: the doctor's list plus the technicians' quick-patient list.
  const OPTICAL_DEFS = [...CATALOGUE.optical.items, ...CATALOGUE.optical.quickItems];
  const opticalLabel = Object.fromEntries(OPTICAL_DEFS.map((i) => [i.id, i.label]));
  const KIND = {
    order: { path: 'order', complete: 'complete', name: 'Imaging' },
    optical: { path: 'optical', complete: 'optical/complete', name: 'Optical' },
    checkout: { path: 'checkout', complete: 'checkout/complete', name: 'Checkout' },
  };

  /** Patients with a request of this kind: in progress first, then waiting in queue order. */
  // A step that's waiting for an earlier step of the ticket ('pending') isn't in its queue yet.
  const inQueue = (p, field) => p[field] && p[field].status !== 'pending';

  /**
   * Imaging booked for later today: when every test on the ticket (for this
   * machine tab, or all) has a requested time and the earliest hasn't come
   * yet, that time as minutes after midnight; otherwise null. For a patient
   * who's "Not here yet", tests without a time don't count: the earliest
   * time given is when they're expected.
   */
  function bookedLater(p, machine = 'all', now = new Date()) {
    if (!p.order || p.order.status !== 'queued') return null;
    const tests = p.order.sections.filter((sec) => machine === 'all' || sec.id === machine).flatMap((sec) => sec.tests);
    const timed = tests.filter((t) => t.time);
    if (!timed.length || (timed.length < tests.length && p.location !== 'not-here')) return null;
    const first = Math.min(...timed.map((t) => { const [h, m] = t.time.split(':').map(Number); return h * 60 + m; }));
    return first > now.getHours() * 60 + now.getMinutes() ? first : null;
  }

  /**
   * Leave out of repeat reminders: imaging booked for later, or a patient who's
   * "Not here yet" with no time to go by (they're reminded about once they're
   * marked as here, or when a requested time comes).
   */
  const nowMinutes = (now = new Date()) => now.getHours() * 60 + now.getMinutes();

  /**
   * Optician / checkout pages (they don't see imaging times): the server's
   * `laterAt` is when the ticket is booked for (minutes after midnight). Not
   * due yet before then, or while "Not here yet" with no time.
   */
  function laterTicket(p) {
    if (p.laterAt != null) return p.laterAt > nowMinutes();
    return p.location === 'not-here';
  }

  function notDueYet(p, machine = 'all') {
    if (bookedLater(p, machine) != null) return true;
    if (p.location !== 'not-here') return false;
    const tests = p.order ? p.order.sections.flatMap((sec) => sec.tests) : [];
    return !tests.some((t) => t.time); // with a time that has passed, they're due like anyone else
  }

  /**
   * Queue order: in progress first, then everyone who can be seen now (in the
   * order staff arranged), then imaging booked for later, by time. A booked
   * patient moves up on their own when their time comes.
   */
  function queueOrder(patients, field = 'order', machine = 'all') {
    const now = new Date();
    const later = new Map();
    const q = patients.filter((p) => inQueue(p, field));
    if (field === 'order') for (const p of q) later.set(p.id, bookedLater(p, machine, now));
    const rank = (p) => (p[field].status === 'in-progress' ? 0 : later.get(p.id) != null ? 2 : 1);
    return q.sort((a, b) => rank(a) - rank(b)
      || (later.get(a.id) ?? 0) - (later.get(b.id) ?? 0)
      || a[field].position - b[field].position);
  }

  function queueCounts(patients, field = 'order') {
    const q = patients.filter((p) => inQueue(p, field));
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
    const VOLUME_KEY = 'mec-chime-volume';
    const DEFAULT_VOLUME = 80; // percent
    let ctx = null;
    const volume = () => {
      const v = Number(store(VOLUME_KEY));
      return Number.isFinite(v) && store(VOLUME_KEY) !== null ? Math.min(100, Math.max(0, v)) : DEFAULT_VOLUME;
    };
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
      volume,
      setVolume: (v) => store(VOLUME_KEY, String(Math.min(100, Math.max(0, Math.round(Number(v) || 0))))),
      /** Plays the chime. `force` plays it even when the chime is switched off (Test button). */
      play({ force = false } = {}) {
        if (!force && store(KEY) === 'off') return;
        const level = volume() / 100;
        if (level <= 0) return;
        unlock();
        if (!ctx || ctx.state !== 'running') return;
        const t0 = ctx.currentTime;
        // A limiter keeps loud chimes clean (no crackle when notes overlap).
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -6;
        limiter.ratio.value = 12;
        limiter.connect(ctx.destination);
        [[880, 0], [1318.5, 0.18]].forEach(([freq, at]) => { // A5 then E6
          // Each note: a clear sine plus a brighter triangle layer, so it carries.
          for (const [type, mix] of [['sine', 0.75], ['triangle', 0.45]]) {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = type;
            osc.frequency.value = freq;
            const peak = Math.max(0.0002, level * mix);
            gain.gain.setValueAtTime(0.0001, t0 + at);
            gain.gain.exponentialRampToValueAtTime(peak, t0 + at + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.9);
            osc.connect(gain).connect(limiter);
            osc.start(t0 + at);
            osc.stop(t0 + at + 0.95);
          }
        });
      },
    };
  })();

  /** Wires a "Chime on/off" button, plus the volume slider and Test button next to it (if present). */
  function setupChimeButton(btn, slider, testBtn) {
    if (testBtn) {
      testBtn.addEventListener('click', () => {
        if (chime.volume() === 0) {
          testBtn.title = 'The volume is at 0%: move the slider up to hear it.';
          return;
        }
        chime.play({ force: true });
      });
    }
    if (slider) {
      slider.value = chime.volume();
      const show = () => { slider.title = `Chime volume: ${slider.value}%`; };
      show();
      slider.addEventListener('input', () => { chime.setVolume(slider.value); show(); });
      // Play a sample when the slider is let go, so they hear the new level.
      slider.addEventListener('change', () => { chime.setVolume(slider.value); if (chime.enabled()) chime.play(); });
    }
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

  function alertUser(title, body, { onClick, tag, sticky, kind } = {}) {
    if (kind && !alertsOn(kind)) return; // this person turned that queue's alerts off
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

  // -----------------------------------------------------------------------
  // Repeat reminders: while patients are still waiting (not started),
  // send one reminder listing them every N minutes. On/off and N are
  // remembered per computer.
  // -----------------------------------------------------------------------
  /**
   * @param {object} o
   * @param {HTMLInputElement} o.checkbox     "Repeat" on/off
   * @param {HTMLInputElement} o.minutes      number of minutes
   * @param {string} o.storageKey
   * @param {() => {name:string, since:number}[]} o.getWaiting   patients still waiting
   * @param {string} o.what                   e.g. 'imaging' or 'optical'
   */
  function setupRepeat(o) {
    const saved = JSON.parse(store(o.storageKey) || '{"on":false,"minutes":5}');
    o.checkbox.checked = !!saved.on;
    o.minutes.value = saved.minutes || 5;
    o.minutes.disabled = !o.checkbox.checked;
    let lastReminder = Date.now();
    const save = () => {
      const minutes = Math.min(120, Math.max(1, Math.round(Number(o.minutes.value) || 5)));
      o.minutes.value = minutes;
      o.minutes.disabled = !o.checkbox.checked;
      store(o.storageKey, JSON.stringify({ on: o.checkbox.checked, minutes }));
      lastReminder = Date.now(); // count from now after a change
    };
    o.checkbox.addEventListener('change', save);
    o.minutes.addEventListener('change', save);

    setInterval(() => {
      if (!o.checkbox.checked) return;
      const every = Number(o.minutes.value) * 60000;
      if (Date.now() - lastReminder < every) return;
      lastReminder = Date.now();
      const waiting = o.getWaiting();
      if (!waiting.length) return;
      const list = waiting.map((w) => `${w.name} (${minutesSince(w.since)})`).join(', ');
      alertUser(`Still waiting for ${o.what}: ${waiting.length} patient${waiting.length === 1 ? '' : 's'}`, list,
        { tag: `repeat-${o.what}`, kind: { imaging: 'order', optical: 'optical', checkout: 'checkout' }[o.what] });
    }, 15000);
  }

  /** "Kennedy free · Charlotte with Amy A. · Maureen offline" (with a coloured dot) */
  // Latest optician list from the server (for the "who's starting?" picker).
  let lastOpticians = [];
  const opticianState = (o) => {
    const busy = o.with && o.with.length;
    const state = !o.online && !busy ? 'offline' : busy ? 'busy' : 'free';
    return { state, text: state === 'busy' ? `with ${o.with.join(', ')}` : state };
  };

  /** Status chips: free / with [patient] / offline (not ticked as working). */
  function renderOpticians(container, opticians) {
    lastOpticians = opticians || [];
    if (!container) return;
    container.replaceChildren(...lastOpticians.map((o) => {
      const { state, text } = opticianState(o);
      return el('span', { class: `optician-chip optician-${state}`, title: o.online ? 'Ticked as working on the optical page' : 'Not ticked as working' },
        el('span', { class: 'dot' }), el('strong', { textContent: o.name }), ` ${text}`);
    }));
  }

  /** Optical page: one tick box per optician. Unticked = offline. */
  function renderOpticianDuty(container, opticians) {
    lastOpticians = opticians || [];
    if (!lastOpticians.length) {
      container.replaceChildren(el('span', { class: 'duty-empty', textContent: 'No optician names yet (the owner adds them on the Owner page).' }));
      return;
    }
    // Keep the boxes (and focus) when only the status text changes.
    const key = lastOpticians.map((o) => o.id).join();
    if (container.dataset.key !== key) {
      container.dataset.key = key;
      container.replaceChildren(el('span', { class: 'duty-title', textContent: 'Working today:' }), ...lastOpticians.map((o) => {
        const box = el('input', { type: 'checkbox', dataset: { id: o.id } });
        box.addEventListener('change', async () => {
          box.disabled = true;
          try { await api('PUT', `/api/opticians/${o.id}/on-duty`, { on: box.checked }); } catch (err) { box.checked = !box.checked; alert(err.message); }
          box.disabled = false;
        });
        return el('label', { class: 'duty-box', dataset: { id: o.id } }, box,
          el('span', { class: 'dot' }), el('strong', { textContent: o.name }), el('span', { class: 'duty-state' }));
      }));
    }
    for (const o of lastOpticians) {
      const label = container.querySelector(`label[data-id="${o.id}"]`);
      const { state, text } = opticianState(o);
      label.className = `duty-box optician-${state}`;
      label.querySelector('input').checked = o.online;
      label.querySelector('.duty-state').textContent = ` ${text}`;
    }
  }

  /**
   * "Who is handling this patient?": the opticians ticked as working.
   * Resolves to the chosen optician's id, or null if cancelled.
   */
  function pickOptician(p) {
    return new Promise((resolve) => {
      const working = lastOpticians.filter((o) => o.online);
      const dialog = el('dialog', { class: 'quick-dialog pick-dialog' });
      const done = (id) => { dialog.close(); dialog.remove(); resolve(id); };
      const cancel = el('button', { type: 'button', class: 'secondary', textContent: 'Cancel' });
      cancel.addEventListener('click', () => done(null));
      dialog.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
      const choices = working.map((o) => {
        const b = el('button', { type: 'button', class: 'pick-name' }, el('strong', { textContent: o.name }),
          o.with.length ? el('span', { class: 'pick-busy', textContent: `also with ${o.with.join(', ')}` }) : el('span', { class: 'pick-busy', textContent: 'free' }));
        b.addEventListener('click', () => done(o.id));
        return b;
      });
      dialog.append(
        el('h2', { textContent: `Who is handling ${p.name}?` }),
        working.some((o) => o.with.length) ? el('p', { class: 'pick-hint', textContent: 'An optician who is already with someone can take more patients at once.' }) : null,
        working.length
          ? el('div', { class: 'pick-names' }, ...choices)
          : el('p', { class: 'pick-none', textContent: 'No one is ticked as working. Tick your name at the top of the optical page first.' }),
        el('div', { class: 'actions' }, cancel));
      document.body.append(dialog);
      dialog.showModal();
      (choices[0] || cancel).focus();
    });
  }

  const locationLabel = Object.fromEntries(CATALOGUE.locations.map((l) => [l.id, l.label]));
  const locationChip = (p) => (p.location
    ? el('span', { class: `loc-chip loc-${p.location}`, textContent: locationLabel[p.location] })
    : null);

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
    const body = { status };
    // Optical: one shared login, so ask which optician is starting.
    if (field === 'optical' && status === 'in-progress') {
      body.by = await pickOptician(p);
      if (!body.by) return;
    }
    try { await api('PATCH', `/api/patients/${p.id}/${KIND[field].path}`, body); } catch (err) { alert(err.message); }
  }

  /** Takes a patient out of one queue (a mistake); asks first. */
  async function removeFromQueue(p, field) {
    const name = KIND[field].name.toLowerCase();
    if (!confirm(`Remove ${p.name} from the ${name} queue?\n\nUse this if they were sent there by mistake. Anything else on their ticket carries on.`)) return;
    try { await api('DELETE', `/api/patients/${p.id}/${KIND[field].path}`); } catch (err) { alert(err.message); }
  }

  /** Undo a Complete: the doctor, or the staff who work that queue (not view-only, e.g. co-op on optical). */
  const STAFF = { order: 'tech', optical: 'optician', checkout: 'checkout' };
  const canUndo = (field) => !!currentUser && ['doctor', STAFF[field]].some((r) => (currentUser.roles || []).includes(r));

  async function completePatient(p, field = 'order') {
    const step = p[field];
    const question = step.next
      ? `${KIND[field].name} done for ${p.name}? Next: ${step.next}.`
      : `${KIND[field].name} done for ${p.name}? They'll be removed from the ${KIND[field].name.toLowerCase()} queue.`;
    if (!confirm(question)) return;
    try { await api('POST', `/api/patients/${p.id}/${KIND[field].complete}`); } catch (err) { alert(err.message); }
  }

  /** "Then → Optician · Dr. Khan": the next step of the ticket and who sent it. */
  /** What the doctor chose for after imaging ("See after" / "Waiting room"), for the next step's staff. */
  function afterImagingTag(step) {
    const label = (CATALOGUE.destinations.find((d) => d.id === step.afterImaging) || {}).label || '';
    return el('li', {}, el('span', {
      class: 'tag tag-after', textContent: `Doctor: ${label}`,
      title: `After imaging the doctor chose "${label}"`,
    }));
  }

  /** A checkout-desk message's choices as labels: ["Insurance is still the same", "Ready for drops"]. */
  function deskLabels(d) {
    const D = CATALOGUE.desk;
    return [
      ...(d.option ? [(D.options.find((o) => o.id === d.option) || { label: d.option }).label] : []),
      ...(d.flags || []).map((id) => (D.flags.find((f) => f.id === id) || { label: id }).label),
    ];
  }

  /** "Dr. Khan" as a bubble in that doctor's chosen colour (neutral if none). */
  function doctorChip(name) {
    if (!name) return null;
    const d = (lastData.doctors || []).find((x) => x.name === name);
    if (!d) return el('span', { class: 'meta-sender', textContent: name }); // e.g. "Sent by Co-op (Imaging)"
    const chip = el('span', { class: 'dr-chip', textContent: name });
    if (d.color) { chip.style.background = d.color; chip.style.color = textOn(d.color); chip.style.borderColor = d.color; }
    return chip;
  }

  function metaLine(step) {
    return el('div', { class: 'patient-meta' },
      step.next ? el('span', { textContent: `Then → ${step.next}` }) : null,
      doctorChip(step.doctor));
  }

  /** Card contents for an imaging request (tests, times, notes, destination). */
  /**
   * Every part of a ticket is in its queue at once, so a department may take
   * a patient who isn't finished elsewhere. This note says so (it doesn't
   * stop anyone): "Not finished yet: in imaging now · waiting for checkout".
   */
  const ELSEWHERE_TEXT = {
    order: { queued: 'waiting for imaging', 'in-progress': 'in imaging now' },
    optical: { queued: 'waiting for the optician', 'in-progress': 'with the optician' },
    checkout: { queued: 'waiting for checkout', 'in-progress': 'at checkout' },
  };
  function elsewhereNote(p, field) {
    // Staff get p.elsewhere (status only); doctors have every step.
    const where = p.elsewhere || {
      order: p.order && { status: p.order.status, by: p.order.ackName },
      optical: p.optical && { status: p.optical.status, by: p.optical.ackName },
      checkout: p.checkout && { status: p.checkout.status, by: p.checkout.ackName },
    };
    const bits = [];
    let busy = false;
    for (const k of ['order', 'optical', 'checkout']) {
      const st = where[k];
      if (k === field || !st || !ELSEWHERE_TEXT[k][st.status]) continue;
      if (st.status === 'in-progress') busy = true;
      bits.push(k === 'optical' && st.status === 'in-progress' && st.by ? `with ${st.by}` : ELSEWHERE_TEXT[k][st.status]);
    }
    if (!bits.length) return null;
    return el('div', {
      class: `elsewhere-note${busy ? ' busy' : ''}`,
      title: 'They can still be seen here; this is just so you know.',
    }, el('span', { class: 'elsewhere-label', textContent: busy ? 'Busy elsewhere: ' : 'Not finished yet: ' }), bits.join(' · '));
  }

  /** "OD -2.25 -0.50 × 90 · OS Plano" for a VF trial lens. */
  function trialLensText(t) {
    return ['od', 'os'].filter((e) => t[e]).map((e) => {
      const { sph, cyl, axis } = t[e];
      const bits = [sph === '0.00' ? 'Plano' : sph || 'Plano'];
      if (cyl && cyl !== '0.00') bits.push(`${cyl} × ${axis}`);
      return `${e.toUpperCase()} ${bits.join(' ')}`;
    }).join(' · ');
  }

  function imagingBody(p, machine) {
    // Each test on its own boxed, numbered line ("1/3", "2/3"...) so a long ticket's later tests aren't missed.
    const tests = el('ul', { class: 'patient-tests imaging-tests' });
    const sections = [...p.order.sections].sort((a, b) => (b.id === machine) - (a.id === machine));
    const total = sections.reduce((n, sec) => n + sec.tests.length, 0);
    let n = 0;
    for (const sec of sections) {
      const other = machine !== 'all' && sec.id !== machine ? 'other-machine' : '';
      for (const t of sec.tests) {
        n += 1;
        tests.append(el('li', { class: `test-line ${other}` },
          total > 1 ? el('span', { class: 'test-num', textContent: `${n}/${total}` }) : null,
          el('span', { class: 'tag', textContent: sectionById[sec.id].title }),
          el('span', { class: 'test-name', textContent: testLabel(sec.id, t) }),
          t.time ? el('span', { class: 'time-tag', textContent: `@ ${formatTime(t.time)}` }) : null));
      }
      if (sec.trialLens) {
        tests.append(el('li', { class: `trial ${other}` },
          el('span', { class: 'tag', textContent: sectionById[sec.id].title }), ' Trial lens ',
          el('strong', { textContent: trialLensText(sec.trialLens) })));
      }
      if (sec.notes) {
        tests.append(el('li', { class: `note ${other}` },
          el('span', { class: 'tag', textContent: sectionById[sec.id].title }), ` “${sec.notes}”`));
      }
    }
    return [locationChip(p), tests, elsewhereNote(p, 'order'), metaLine(p.order)];
  }

  /** "Warranties: Lenses, Frames" style text for one optical item (with its notes). */
  function opticalItemText(item) {
    const def = OPTICAL_DEFS.find((i) => i.id === item.id);
    const label = def ? def.label : item.id;
    const choices = (item.choices || []).map((c) => def.choices.find((x) => x.id === c)?.label || c).join(', ');
    return [label + (choices ? `: ${choices}` : ''), item.detail].filter(Boolean).join(' · ');
  }

  /** Card contents for an optical request (items with details, notes). */
  function opticalBody(p) {
    const o = p.optical;
    const list = el('ul', { class: 'patient-tests' });
    if (o.fromPrevious || o.fromImaging) list.append(el('li', {}, el('span', { class: 'tag tag-handoff', textContent: `From ${(o.fromPrevious || 'imaging').toLowerCase()}` })));
    // What the doctor chose for after imaging (from the ticket; older steps carry it themselves).
    if (o.afterImaging || p.afterImaging) list.append(afterImagingTag({ afterImaging: o.afterImaging || p.afterImaging }));
    if (o.newPatient) list.append(el('li', {}, el('span', { class: 'tag tag-handoff', textContent: 'New patient' })));
    for (const item of o.items) {
      const def = OPTICAL_DEFS.find((i) => i.id === item.id);
      const choices = (item.choices || []).map((c) => def.choices.find((x) => x.id === c)?.label || c).join(' + ');
      list.append(el('li', {}, el('span', { class: 'tag tag-optical', textContent: opticalLabel[item.id] || item.id }),
        choices ? el('strong', { textContent: ` ${choices}` }) : null,
        item.detail ? ` ${item.detail}` : ''));
    }
    if (o.notes) list.append(el('li', { class: 'note' }, el('span', { class: 'tag tag-optical', textContent: 'Note' }), ` “${o.notes}”`));
    if (!o.items.length && !o.notes) list.append(el('li', { class: 'note' }, 'No specific request yet; ask the doctor.'));
    const parts = [locationChip(p), list, elsewhereNote(p, 'optical')];
    parts.push(metaLine(o));
    return parts;
  }

  /** A copy sorted alphabetically by name, ignoring upper/lower case. */
  const byName = (arr) => [...(arr || [])].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }));

  /** "Retail product: Blue-light drops · note" for one checkout item. */
  /** Follow-up as text: "6 months · Full exam, Dilation · Paperwork: Release Rx". */
  function followupText(item) {
    const F = CATALOGUE.checkout.followup;
    // "Other" shows the custom text the doctor typed (each recall has its own).
    const name = (opts, id, key, other) => {
      if (id === 'other' && other && other[key]) return other[key];
      const o = opts.find((x) => x.id === id) || { label: id };
      return o.text || o.label;
    };
    const names = (opts, ids, key, other) => (ids || []).map((id) => name(opts, id, key, other));
    // Each recall: "6 months · Full exam, Dilation"; several are joined with "; ".
    const recall = (r) => [r.when ? name(F.when, r.when, 'when', r.other) : '', names(F.reasons, r.reasons, 'reasons', r.other).join(', ')]
      .filter(Boolean).join(' · ');
    const recalls = [item, ...(item.more || [])].map(recall).filter(Boolean).join('; ');
    const paperwork = names(F.paperwork, item.paperwork, 'paperwork', item.other).join(', ');
    return [recalls, paperwork ? `Paperwork: ${paperwork}` : ''].filter(Boolean).join(' · ');
  }

  /** "Artificial tears, Omega-3 capsules" (older requests had one productName). */
  const productNames = (item) => (item.products ? item.products.map((x) => x.name).join(', ') : item.productName || '');

  function checkoutItemText(item) {
    const def = CATALOGUE.checkout.items.find((i) => i.id === item.id);
    const label = def ? def.label : item.id;
    const main = item.id === 'followup' ? `${label}: ${followupText(item)}` : `${label}${productNames(item) ? `: ${productNames(item)}` : ''}`;
    return [main, item.detail].filter(Boolean).join(' · ');
  }

  /**
   * The retail product / samples part of a checkout request as plain text,
   * one line each: "Retail: Artificial tears, Omega-3 - 2 bottles". '' if none.
   */
  function retailText(c) {
    return ((c && c.items) || []).filter((it) => it.id === 'retail' || it.id === 'samples')
      .map((it) => {
        const text = [productNames(it), it.detail].filter(Boolean).join(' - ');
        return text ? `${it.id === 'retail' ? 'Retail' : 'Samples'}: ${text}` : '';
      }).filter(Boolean).join('\n');
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
    const area = el('textarea', { value: text, style: 'position:fixed;opacity:0' });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }

  /** "Copy retail" button for a checkout ticket, or null when it has no retail / samples. */
  function copyRetailButton(c) {
    if (!retailText(c)) return null;
    const b = el('button', { type: 'button', class: 'small secondary copy-retail', textContent: 'Copy retail', title: 'Copy the retail products and samples to paste elsewhere' });
    b.addEventListener('mousedown', (e) => e.stopPropagation());
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await copyText(retailText(c));
      b.textContent = ok ? 'Copied ✓' : 'Copy failed';
      clearTimeout(b.resetTimer);
      b.resetTimer = setTimeout(() => { b.textContent = 'Copy retail'; }, 1500);
    });
    return b;
  }

  /** Card contents for a checkout request (retail product / samples with notes). */
  function checkoutBody(p) {
    const c = p.checkout;
    const list = el('ul', { class: 'patient-tests' });
    if (c.fromPrevious || c.fromImaging) list.append(el('li', {}, el('span', { class: 'tag tag-handoff', textContent: `From ${(c.fromPrevious || 'imaging').toLowerCase()}` })));
    if (c.afterImaging || p.afterImaging) list.append(afterImagingTag({ afterImaging: c.afterImaging || p.afterImaging }));
    for (const item of c.items) {
      const def = CATALOGUE.checkout.items.find((i) => i.id === item.id);
      const main = item.id === 'followup' ? followupText(item) : productNames(item);
      list.append(el('li', {}, el('span', { class: 'tag tag-checkout', textContent: def ? def.label : item.id }),
        main ? el('strong', { textContent: ` ${main}` }) : null,
        item.detail ? ` ${item.detail}` : ''));
    }
    if (!c.items.length) list.append(el('li', { class: 'note' }, 'No specific request yet; ask the doctor.'));
    const parts = [locationChip(p), list, elsewhereNote(p, 'checkout')];
    parts.push(metaLine(c));
    return parts;
  }

  /** A finished ticket part from "Sent today", read-only: what was written, who finished it and when. */
  const STEP_TITLE = { order: 'Imaging', optical: 'Optical', checkout: 'Checkout' };
  function showClosedTicket(d, field) {
    const t = d.ticket;
    const at = new Date(d.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const p = { id: d.id, name: d.name, location: t.location || d.location || null, afterImaging: t.afterImaging, [field]: t };
    const body = { order: () => imagingBody(p, 'all'), optical: () => opticalBody(p), checkout: () => checkoutBody(p) }[field]();
    const dialog = el('dialog', { class: 'quick-dialog closed-ticket' });
    const close = el('button', { type: 'button', textContent: 'Close' });
    const done = () => { dialog.close(); dialog.remove(); };
    close.addEventListener('click', done);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('click', (e) => { if (e.target === dialog) done(); });
    dialog.append(
      el('h2', { textContent: `${d.name}: ${STEP_TITLE[field]} ticket` }),
      el('p', { class: 'closed-status', textContent: `Finished ${at}${d.by ? ` by ${d.by}` : ''} · went to ${d.next}` }),
      el('div', { class: 'queue-card closed-card' }, ...body.filter(Boolean)),
      el('div', { class: 'actions' }, field === 'checkout' ? copyRetailButton(t) : null, close));
    document.body.append(dialog);
    dialog.showModal();
    close.focus();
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
  // ---- Imaging request form (doctor's Imaging tab, and co-op's on the Imaging Room page)
  /** One card per machine: tests (with options and a time), trial lens, notes. Inputs are named "section:test[:...]". */
  function buildImagingSections(container) {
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

      if (section.trialLens) {
        // Trial lens: OD / OS rows of Sph / Cyl / Axis (all optional).
        const grid = el('div', { class: 'trial-grid' },
          el('span'), ...['Sph', 'Cyl', 'Axis'].map((h) => el('span', { class: 'trial-head', textContent: h })));
        for (const eye of ['od', 'os']) {
          grid.append(el('span', { class: 'trial-eye', textContent: eye.toUpperCase() }));
          for (const f of ['sph', 'cyl', 'axis']) {
            grid.append(el('input', {
              type: 'text', name: `${section.id}:trial:${eye}:${f}`, class: 'trial-input',
              inputMode: f === 'axis' ? 'numeric' : 'decimal', maxLength: f === 'axis' ? 3 : 6, autocomplete: 'off',
              placeholder: f === 'axis' ? '1-180' : '0.00', 'aria-label': `${eye.toUpperCase()} ${f}`,
            }));
          }
        }
        card.append(el('div', { class: 'trial-lens' },
          el('div', { class: 'trial-title' }, el('strong', { textContent: 'Trial lens' }), el('span', { class: 'muted', textContent: ' (optional)' })), grid));
      }

      if (section.notes) {
        card.append(el('textarea', {
          name: `${section.id}:notes`, class: 'notes', rows: 2, maxLength: 500,
          placeholder: 'Additional notes here',
        }));
      }
      container.append(card);
    }

  }

  /** The imaging form in the shape the server expects: { sections: { id: { tests, notes?, trialLens? } } }. */
  function readImagingSections(form) {
    const order = { sections: {} };
    for (const section of CATALOGUE.sections) {
      const s = { tests: {} };
      for (const test of section.tests) {
        const selected = form[`${section.id}:${test.id}`].checked;
        const options = {};
        for (const g of test.groups || []) options[g.id] = form[`${section.id}:${test.id}:${g.id}`].value;
        s.tests[test.id] = { selected, options, time: form[`${section.id}:${test.id}:time`].value };
      }
      if (section.notes) s.notes = form[`${section.id}:notes`].value;
      if (section.trialLens) {
        s.trialLens = Object.fromEntries(['od', 'os'].map((eye) => [eye,
          Object.fromEntries(['sph', 'cyl', 'axis'].map((f) => [f, form[`${section.id}:trial:${eye}:${f}`].value]))]));
      }
      order.sections[section.id] = s;
    }
    return order;
  }

  /** Clears the imaging form (nothing ticked, no times, notes or trial lens). */
  function resetImagingSections(form) {
    for (const section of CATALOGUE.sections) {
      for (const test of section.tests) {
        const cb = form[`${section.id}:${test.id}`];
        cb.checked = false;
        cb.dispatchEvent(new Event('change'));
        form[`${section.id}:${test.id}:time`].value = '';
      }
    }
    form.querySelectorAll('textarea.notes, input.trial-input').forEach((x) => { x.value = ''; });
  }

  /** Ticked tests with no time get `time` ("HH:MM"). */
  function fillImagingTimes(form, time) {
    if (!time) return;
    for (const section of CATALOGUE.sections) {
      for (const test of section.tests) {
        const box = form[`${section.id}:${test.id}:time`];
        if (form[`${section.id}:${test.id}`].checked && !box.value) box.value = time;
      }
    }
  }

  /** The patient's eVisionCare appointment time ("HH:MM", from the extension's sort key), or ''. */
  function apptTime(p) {
    if (!p || typeof p.sortKey !== 'number') return '';
    const min = Math.floor(p.sortKey / 1000);
    return min >= 0 && min < 24 * 60 ? `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}` : '';
  }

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

    // ---- Doctor filter (every queue): All doctors / one doctor / No doctor. Remembered per computer.
    const NO_DOC = '__none__';
    let doctor = store(`${opts.storageKey}-doctor`) || 'all';
    const doctorSelect = el('select', { class: 'queue-doctor', 'aria-label': 'Show patients of' });
    doctorSelect.addEventListener('change', () => {
      doctor = doctorSelect.value;
      store(`${opts.storageKey}-doctor`, doctor);
      render();
      listEl.scrollTo({ left: 0, top: 0 });
    });
    const topEl = opts.root.querySelector('.queue-top');
    const hintEl = topEl && topEl.querySelector('.queue-hint');
    const filterEl = el('label', { class: 'queue-filter' }, el('span', { textContent: 'Doctor' }), doctorSelect);
    if (topEl) (hintEl ? hintEl.before(filterEl) : topEl.append(filterEl));
    const hasDoctor = (p) => doctor === 'all' || (doctor === NO_DOC ? !p.doctorName : p.doctorName === doctor);
    let doctorKey = '';
    function updateDoctorOptions(patients) {
      const names = new Set((lastData.doctors || []).map((d) => d.name));
      for (const p of patients) if (p.doctorName) names.add(p.doctorName);
      const list = [...names].sort((a, b) => a.localeCompare(b));
      const key = list.join('|');
      if (key === doctorKey) { doctorSelect.value = doctor; return; }
      doctorKey = key;
      doctorSelect.replaceChildren(el('option', { value: 'all', textContent: 'All doctors' }),
        ...list.map((n) => el('option', { value: n, textContent: n })),
        el('option', { value: NO_DOC, textContent: 'No doctor' }));
      doctorSelect.value = doctor;
      if (doctorSelect.value !== doctor) { // that doctor isn't on the list any more
        doctor = 'all';
        doctorSelect.value = 'all';
      }
    }

    // ---- Imaging only: hide tickets booked for later (each comes back as a regular ticket when its time comes).
    const laterKey = `${opts.storageKey}-hide-later`;
    const laterToggle = el('input', { type: 'checkbox' });
    laterToggle.checked = store(laterKey) === 'on';
    const laterLabel = el('span', { textContent: 'Hide booked for later' });
    if (field === 'order' && topEl) {
      const wrap = el('label', { class: 'queue-filter later-toggle', title: 'Tickets with a requested time that hasn\'t come yet are hidden; each shows up as a regular ticket at its time' }, laterToggle, laterLabel);
      (hintEl ? hintEl.before(wrap) : topEl.append(wrap));
    }
    laterToggle.addEventListener('change', () => { store(laterKey, laterToggle.checked ? 'on' : 'off'); render(); });

    // ---- Sent today: who has finished this step, when, and where they went next.
    const sentKey = `${opts.storageKey}-sent`;
    const sentToggle = el('input', { type: 'checkbox' });
    sentToggle.checked = store(sentKey) === 'on';
    const sentLabel = el('span', { textContent: 'Show sent' });
    const sentList = el('ul', { class: 'sent-strip' });
    const sentWrap = el('div', { class: 'queue-sent' },
      el('label', { class: 'sent-toggle queue-sent-toggle' }, sentToggle, sentLabel), sentList);
    sentToggle.addEventListener('change', () => { store(sentKey, sentToggle.checked ? 'on' : 'off'); renderSent(); });
    (opts.root.querySelector('.queue-empty') || listEl).after(sentWrap);
    const timeText = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    function renderSent() {
      const all = ((lastData.sent || {})[field] || [])
        .filter((d) => (doctor === 'all' || (doctor === NO_DOC ? !d.doctorName : d.doctorName === doctor))
          && (!machineTabs || machine === 'all' || (d.machines || []).includes(machine)));
      sentLabel.textContent = `Show sent today (${all.length})`;
      sentList.hidden = !sentToggle.checked;
      sentList.replaceChildren(...all.map((d) => {
        const li = el('li', { class: `sent-item${d.ticket ? ' can-open' : ''}` },
          el('span', { class: 'sent-time', textContent: timeText(d.at) }),
          el('strong', { textContent: d.name }),
          el('span', { class: 'sent-next', textContent: `→ ${d.next}` }),
          el('span', { class: 'sent-meta', textContent: [d.by ? `by ${d.by}` : '', d.doctorName].filter(Boolean).join(' · ') }));
        if (d.ticket) {
          const open = el('button', { type: 'button', class: 'sent-open secondary', textContent: 'View ticket' });
          open.addEventListener('click', () => showClosedTicket(d, field));
          li.append(open);
        }
        if (d.ticket && canUndo(field)) {
          const undo = el('button', { type: 'button', class: 'sent-undo secondary', textContent: 'Undo', title: `Bring ${d.name} back to the ${KIND[field].name.toLowerCase()} queue` });
          undo.addEventListener('click', async () => {
            if (!confirm(`Bring ${d.name} back to the ${KIND[field].name.toLowerCase()} queue?`)) return;
            undo.disabled = true;
            try { await api('POST', '/api/sent/undo', { kind: field, id: d.id, at: d.at }); } catch (err) { alert(err.message); undo.disabled = false; }
          });
          li.append(undo);
        }
        return li;
      }));
      if (sentToggle.checked && !all.length) sentList.append(el('li', { class: 'sent-none', textContent: 'No one yet today.' }));
    }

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
      return [...listEl.querySelectorAll('.queue-card.status-queued:not(.booked-later)')].map((c) => c.dataset.id);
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
      updateDoctorOptions(patients);
      const fullQueue = queueOrder(patients, field).filter(hasDoctor);

      for (const tab of tabsEl ? tabsEl.children : []) {
        const id = tab.dataset.machine;
        tab.classList.toggle('active', id === machine);
        tab.setAttribute('aria-selected', String(id === machine));
        tab.querySelector('.tab-count').textContent = fullQueue.filter((p) => hasMachine(p, id)
          && !(field === 'order' && laterToggle.checked && bookedLater(p, id) != null)).length;
      }

      // re-sorted for this machine tab: a patient booked later for this machine waits at the back here
      const queue = queueOrder(fullQueue.filter((p) => hasMachine(p, machine)), field, machine);
      const waiting = queue.filter((p) => p[field].status === 'queued');
      const pos = new Map(waiting.map((p, i) => [p.id, i + 1]));
      const later = new Map(field === 'order' ? queue.map((p) => [p.id, bookedLater(p, machine)]) : []);
      const nowCount = waiting.filter((p) => later.get(p.id) == null).length;
      const hideLater = field === 'order' && laterToggle.checked;
      const hiddenCount = hideLater ? [...later.values()].filter((v) => v != null).length : 0;
      laterLabel.textContent = hiddenCount ? `Hide booked for later (${hiddenCount} hidden)` : 'Hide booked for later';
      const shown = hideLater ? queue.filter((p) => later.get(p.id) == null) : queue;

      listEl.replaceChildren();
      emptyEl.hidden = shown.length > 0;
      emptyEl.textContent = opts.emptyText || (machine === 'all'
        ? 'No one is waiting for imaging.'
        : `No one is waiting for ${sectionById[machine].title}.`);
      if (doctor !== 'all') {
        emptyEl.textContent = emptyEl.textContent.replace(/\.$/, '') + (doctor === NO_DOC ? ' (patients with no doctor).' : ` from ${doctor}.`);
      }
      if (hiddenCount) emptyEl.textContent = `${emptyEl.textContent.replace(/\.$/, '')} right now (${hiddenCount} booked for later, hidden).`;
      renderSent();

      const selectedId = opts.getSelectedId ? opts.getSelectedId() : null;
      for (const p of shown) {
        const status = p[field].status;
        const bookedAt = later.get(p.id);
        const isLater = bookedAt != null;
        const card = el('li', {
          class: `queue-card status-${status}${p.id === selectedId ? ' active' : ''}${isLater ? ' booked-later' : ''}`,
          dataset: { id: p.id },
        });
        if (!firstRender && !seen.has(p.id)) card.classList.add('is-new');
        seen.add(p.id);
        if (opts.onSelect) card.addEventListener('click', () => opts.onSelect(p.id));

        // Waiting patients can be dragged, or nudged with the arrow buttons.
        let mover = null;
        // Booked for later: kept in time order at the back, so no moving them by hand.
        if (status === 'queued' && !opts.readOnly && !opts.startOnly && !isLater) {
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
          fwd.disabled = n === nowCount;
          mover = el('span', { class: 'mover', title: 'Drag to reorder' }, back, fwd);
        }

        card.append(el('div', { class: 'queue-head' },
          el('span', { class: 'queue-pos', textContent: status === 'in-progress' ? 'NOW' : `#${pos.get(p.id)}` }),
          el('strong', { textContent: p.name },
            opts.isMine && opts.isMine(p) ? el('span', { class: 'mine-badge', textContent: 'Yours' }) : null),
          isLater
            ? el('span', { class: 'queue-wait booked-at', title: 'Booked for this time: moves up the queue when it comes',
              textContent: `at ${formatTime(`${String(Math.floor(bookedAt / 60)).padStart(2, '0')}:${String(bookedAt % 60).padStart(2, '0')}`)}` })
            : el('span', { class: 'queue-wait', title: 'Time since requested',
              textContent: status === 'in-progress'
                ? (typeof opts.labels.inProgress === 'function' ? opts.labels.inProgress(p) : opts.labels.inProgress || 'In imaging')
                : minutesSince(p[field].requestedAt) }),
          mover));

        const body = { order: () => imagingBody(p, machine), optical: () => opticalBody(p), checkout: () => checkoutBody(p) }[field]();
        card.append(...body.filter(Boolean));
        // Compact cards (doctor page): the request as one short summary (at most
        // two lines; the full text on hover), so every queue's cards are the same size.
        if (opts.compact) {
          card.classList.add('compact');
          const list = card.querySelector('.patient-tests');
          if (list && list.children.length) {
            // Each part of a line with a space between (imaging lines are separate pieces); no "1/3" numbering here.
            const lineText = (li) => [...li.childNodes].filter((x) => !(x.classList && x.classList.contains('test-num')))
              .map((x) => x.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ');
            const text = [...list.children].map(lineText).filter(Boolean).join(' · ');
            list.replaceChildren(el('li', { class: 'summary', textContent: text, title: text }));
          }
          const note = card.querySelector('.elsewhere-note');
          if (note) note.title = note.textContent;
        }

        // "Remove": anyone who can see a queue can take someone out of it
        // (e.g. sent by mistake). Their other steps carry on.
        const removeBtn = el('button', { type: 'button', class: 'queue-remove', textContent: 'Remove', title: `Take ${p.name} out of this queue` });
        removeBtn.addEventListener('click', (e) => { e.stopPropagation(); removeFromQueue(p, field); });
        if (opts.readOnly) { // view only (e.g. co-op looking at the optical queue)
          card.append(el('div', { class: 'patient-actions' }, removeBtn));
          listEl.append(card);
          continue;
        }
        const actions = el('div', { class: 'patient-actions' }, removeBtn, field === 'checkout' && !opts.compact ? copyRetailButton(p.checkout) : null);
        // labels.start: null = no Start step (checkout: just Complete)
        if (status === 'queued' && opts.labels.start) actions.append(actionButton(opts.labels.start, () => setStatus(p, 'in-progress', field)));
        if (status === 'in-progress') actions.append(actionButton(opts.labels.back, () => setStatus(p, 'queued', field), 'secondary'));
        // startOnly: start for someone else (co-op on the optical queue), no Complete
        if (!opts.startOnly) actions.append(actionButton(opts.labels.complete(p), () => completePatient(p, field), 'done'));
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
    $, el, api, store, initHeader, connect, sectionById, destinationLabel, opticalLabel, opticalItemText, checkoutItemText, retailText, byName,
    testLabel, formatTime, minutesSince, queueOrder, bookedLater, notDueYet, laterTicket, createQueue, queueCounts,
    buildImagingSections, readImagingSections, resetImagingSections, fillImagingTimes, apptTime,
    chime, alertUser, setupNotifyButton, setupChimeButton, setupRepeat, deskLabels, alertsOn, alertKinds, setAlertsFor, QUEUE_PAGES,
    THEME_PRESETS, applyTheme, rememberTheme, textOn, doctorChip, renderOpticians, renderOpticianDuty, pickOptician, locationLabel,
  };
})();
