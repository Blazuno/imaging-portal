// Runs inside the eVisionCare dashboard. Reads the patient grid and hands a
// minimal list to the background script, which sends it to the portal.
//
// Only these leave the page, per the PHIPA plan:
//   - the patient's name, first name first ("Jane Mary Doe")
//   - the doctor column (e.g. "Dr. Keren"), so each doctor sees their own patients
//   - a one-way hash of (name + appointment time), so the portal can tell
//     visits apart (the same id for the same visit all day)
//
// The list is HELD for the day: every patient seen on today's dashboard is
// kept until eVisionCare shows them as Closed (or another excluded status /
// a Rep appointment), or the day ends. So other pages of the grid, a search
// filter, the grid reloading, or the tab not being in view never make
// patients disappear from the portal. New patients are added as soon as
// they're seen.
(function () {
  'use strict';

  // Don't run twice in the same page (the background script also adds this
  // script to eVisionCare tabs that were already open when it was installed).
  if (window.__mecConnectorAlive && window.__mecConnectorAlive()) return;
  const alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  window.__mecConnectorAlive = alive;

  const SCAN_MS = 5000; // check the grid every 5 s
  const HEARTBEAT_MS = 30000; // resend even if unchanged (e.g. after a portal restart)

  const DEFAULTS = { nameOrder: 'first-last', excludedStatuses: 'Closed', excludedDoctors: 'Rep' };
  let settings = { ...DEFAULTS };
  let salt = null;
  let lastPayload = '';
  let lastSentAt = 0;

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // The patient id is a one-way hash of (name + appointment time) with a
  // secret. Every computer uses the same secret (made by the extension from
  // the clinic's extension token), so a patient has the same id on every
  // computer and the portal can merge their lists. Without a token: no id yet.
  const SETTING_KEYS = ['nameOrder', 'excludedStatuses', 'excludedDoctors', 'refSecret'];
  function loadSettings() {
    chrome.storage.local.get(SETTING_KEYS, (data) => {
      settings = { ...DEFAULTS, ...data };
      salt = data.refSecret || null;
      lastPayload = ''; // settings changed: resend
    });
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && SETTING_KEYS.some((k) => k in changes)) loadSettings();
  });
  loadSettings();

  /** Names typed all in capitals (or all lower case) -> "Jane Doe"; mixed case (e.g. "McDonald") is kept. */
  function tidyCase(name) {
    if (name !== name.toUpperCase() && name !== name.toLowerCase()) return name;
    return name.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase());
  }

  /** Full name, first name first: "Doe, Jane Mary" -> "Jane Mary Doe" when eVisionCare shows last-first. */
  function fullName(full) {
    let text = clean(full);
    if (settings.nameOrder === 'last-first') {
      const [last, ...rest] = text.includes(',') ? text.split(',') : text.split(' ');
      text = `${rest.join(' ')} ${last}`;
    }
    return tidyCase(clean(text.replace(/,/g, ' ')));
  }

  async function hash(text) {
    const bytes = new TextEncoder().encode(`${salt}|${text}`);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /** Text directly inside an element, ignoring child elements (icons, arrival time). */
  function ownText(el) {
    if (!el) return '';
    return clean([...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join(' '));
  }

  const toSet = (csv) => new Set(String(csv || '').split(',').map((x) => clean(x).toLowerCase()).filter(Boolean));

  // ---- Patients held for today: { day, rows: { [ref]: { name, doctor, ref } } }
  const today = () => new Date().toDateString();
  // rows: patients seen today; closed: refs seen as Closed today (sent so the
  // portal takes them off for every computer).
  let held = { day: today(), rows: {}, closed: {} };

  /** False only when the appointment text clearly shows another date (e.g. "Nov 25 ..."). */
  function isToday(appTime) {
    const m = appTime.match(/\b([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2})\b/);
    if (!m) return true;
    const now = new Date();
    const month = now.toLocaleString('en-US', { month: 'short' });
    return m[1] === month && Number(m[2]) === now.getDate();
  }

  /** "Nov 24 03:10 PM" -> minutes after midnight (15:10 -> 910). Unknown -> end of day. */
  function minutesOf(appTime) {
    const m = String(appTime).match(/(\d{1,2}):(\d{2})\s*([AP]M)?/i);
    if (!m) return 24 * 60;
    let h = Number(m[1]) % 12;
    if (m[3] && m[3].toUpperCase() === 'PM') h += 12;
    if (!m[3]) h = Number(m[1]); // 24-hour clock
    return h * 60 + Number(m[2]);
  }

  /** "Rep", "REP", "Rep visit", "REP-F/U"... (the Options value as a whole word; not "Repta"). */
  function isRep(text) {
    const t = String(text || '').toLowerCase();
    if (!t) return false;
    return [...toSet(settings.excludedDoctors)].some((v) => v && (t === v
      || new RegExp(`(^|[^a-z0-9])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(t)));
  }

  /** Reads the visible rows: { rows, removedRefs }. */
  async function readPage(grid) {
    const excludedStatuses = toSet(settings.excludedStatuses);
    const excludedDoctors = toSet(settings.excludedDoctors);
    const rows = [];
    const removedRefs = new Set();
    let position = 0;
    for (const row of grid.querySelectorAll('clr-dg-row')) {
      position += 1;
      const nameEl = row.querySelector('.column-name span') || row.querySelector('.column-name');
      const full = clean(nameEl && nameEl.textContent);
      if (!full) continue;
      const appTime = ownText(row.querySelector('.column-app'));
      if (!isToday(appTime)) continue; // someone viewing another day's schedule
      const ref = await hash(`${full}|${appTime}`);
      const status = clean(row.querySelector('.column-case-status .casestatus')?.textContent).toLowerCase();
      const doctor = clean(row.querySelector('.column-drname')?.textContent);
      const appType = clean(row.querySelector('.column-type')?.textContent);
      if (excludedStatuses.has(status)) { // e.g. Closed: done, remove
        removedRefs.add(ref);
        continue;
      }
      // Rep (and other "Dr Name" values in Options) is sent marked `rep`: the
      // portal shows these to co-op only, not in any doctor's list.
      // (checked in both "Dr Name" and "App Type", wherever eVisionCare shows it)
      const rep = isRep(doctor) || isRep(appType);
      // eVisionCare lists patients by appointment time; send it so the portal
      // can show them in the same order (ties keep the dashboard's order).
      rows.push({ name: fullName(full), doctor, ref, sortKey: minutesOf(appTime) * 1000 + position, ...(rep ? { rep: true } : {}) });
    }
    return { rows, removedRefs };
  }

  /** The dashboard's patient grid, or null if this page doesn't show it. */
  function findGrid() {
    const grid = document.querySelector('.patient-datagrid');
    if (grid) return grid;
    // Fallback in case the class name changes: a datagrid with name + doctor columns.
    return [...document.querySelectorAll('clr-datagrid, .datagrid-host')]
      .find((g) => g.querySelector('.column-name') && g.querySelector('.column-drname')) || null;
  }

  /** Updates the held list from what's on the dashboard and returns it (null if no grid). */
  async function readGrid() {
    const grid = findGrid();
    if (!grid) return null; // not on the dashboard: keep the held list as it is
    if (held.day !== today()) held = { day: today(), rows: {}, closed: {} }; // new day: start fresh

    const { rows, removedRefs } = await readPage(grid);
    for (const ref of removedRefs) { delete held.rows[ref]; held.closed[ref] = true; } // Closed: remove
    for (const r of rows) { held.rows[r.ref] = r; delete held.closed[r.ref]; } // new, updated or reopened
    saveHeld();
    return { patients: Object.values(held.rows), closed: Object.keys(held.closed), visible: rows.length };
  }

  // Keep the held list across reloads of the eVisionCare tab (session storage:
  // memory only, cleared when the browser closes).
  function saveHeld() {
    try { chrome.storage.session.set({ heldList: held }); } catch { /* ignore */ }
  }
  try {
    chrome.storage.session.get('heldList', (data) => {
      if (data && data.heldList && data.heldList.day === today()) {
        held = { day: today(), rows: { ...data.heldList.rows, ...held.rows }, closed: { ...(data.heldList.closed || {}), ...held.closed } };
      }
    });
  } catch { /* ignore */ }

  // Tell the extension what this page shows, so its popup can explain problems.
  let lastReport = '';
  let lastReportAt = 0;
  function report(found, rows) {
    // Frames inside the page only report when they hold the patient list.
    if (!found && window !== window.top) return;
    const key = `${found}|${rows}`;
    if (key === lastReport && Date.now() - lastReportAt < HEARTBEAT_MS) return;
    lastReport = key;
    lastReportAt = Date.now();
    chrome.runtime.sendMessage({ type: 'seen', found, rows, page: location.pathname }, () => void chrome.runtime.lastError);
  }

  let busy = false;
  let timer = null;
  let observer = null;
  async function scan() {
    if (!alive()) {
      // The extension was reloaded or removed: this copy stops.
      clearInterval(timer);
      if (observer) observer.disconnect();
      return;
    }
    if (busy || !salt) return;
    busy = true;
    try {
      const result = await readGrid();
      report(!!result, result ? result.patients.length : 0);
      if (!result) return;
      const { patients, closed } = result;
      const payload = JSON.stringify([patients, closed]);
      if (payload === lastPayload && Date.now() - lastSentAt < HEARTBEAT_MS) return;
      lastPayload = payload;
      lastSentAt = Date.now();
      chrome.runtime.sendMessage({ type: 'sync', patients, closed }, () => void chrome.runtime.lastError);
    } finally {
      busy = false;
    }
  }

  // ---- "Add to portal": the patient selected (or highlighted) on this page.
  const NAME_RE = /^[\p{L}\p{M}' .,-]{3,80}$/u;
  /**
   * The patient profile eVisionCare opens on the right when a patient is
   * selected: only its name heading ("Mr. Jane Doe") is read, nothing else.
   * (The doctor is chosen, optionally, in the extension's popup.)
   */
  function readProfile() {
    const profile = document.querySelector('.patient-detail-info');
    const heading = profile && profile.querySelector('.px-name');
    if (!heading) return null;
    const raw = clean([...heading.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ') || heading.textContent);
    const name = tidyCase(raw.replace(/^(mr|mrs|ms|miss|mx|dr|master)\.?\s+/i, ''));
    if (!name || !NAME_RE.test(name)) return null;
    return { name, rep: false, from: 'open patient profile' };
  }

  /** The selected/highlighted patient here: { name, rep, from } or null (only the name is read). */
  function selectedPatient() {
    // 1. Highlighted text that looks like a name (works on any eVisionCare page).
    const text = clean(String(window.getSelection ? window.getSelection() : ''));
    if (text && NAME_RE.test(text) && /\s|,/.test(text)) return { name: fullName(text), rep: false, from: 'highlighted' };
    // 2. The patient profile eVisionCare opens on the right when a patient is selected.
    const fromProfile = readProfile();
    if (fromProfile) return fromProfile;
    // 3. A selected row on the dashboard grid.
    const grid = findGrid();
    if (grid) {
      const row = grid.querySelector('clr-dg-row.datagrid-selected, clr-dg-row[aria-selected="true"], clr-dg-row.selected, clr-dg-row.active')
        || [...grid.querySelectorAll('clr-dg-row')].find((r) => r.querySelector('input[type="checkbox"]:checked, input[type="radio"]:checked')
          || r.querySelector('.datagrid-row-master.datagrid-selected, [aria-selected="true"]'));
      if (row) {
        const nameEl = row.querySelector('.column-name span') || row.querySelector('.column-name');
        const full = clean(nameEl && nameEl.textContent);
        if (full) {
          const doctor = clean(row.querySelector('.column-drname')?.textContent);
          const appType = clean(row.querySelector('.column-type')?.textContent);
          return { name: fullName(full), rep: isRep(doctor) || isRep(appType), from: 'selected row' };
        }
      }
    }
    // 4. Another patient page's name heading (best guess).
    const head = document.querySelector('[class*="patient-name" i], [class*="patientname" i], [class*="patient-header" i] h1, [class*="patient-banner" i] h1');
    const hn = clean(head && head.textContent);
    if (hn && NAME_RE.test(hn) && /\s|,/.test(hn)) return { name: fullName(hn), rep: false, from: 'patient page' };
    return null;
  }

  function toast(text, ok = true) {
    if (window !== window.top) return;
    const t = document.createElement('div');
    t.textContent = text;
    t.style.cssText = `position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:360px;padding:10px 14px;border-radius:8px;
      font:600 14px system-ui,sans-serif;color:#fff;background:${ok ? '#2e7d5b' : '#c62828'};box-shadow:0 6px 20px rgba(0,0,0,.25)`;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 4500);
  }

  // Floating "Add … to the portal" button while a patient profile is open and
  // that patient isn't on today's list already (those are sent automatically).
  let addBtn = null;
  let addBtnFor = '';
  const addedHere = new Set(); // names added (or found already there) from this page
  function updateAddButton() {
    if (window !== window.top && !document.querySelector('.patient-detail-info')) return;
    const heading = document.querySelector('.patient-detail-info .px-name');
    const p = heading ? selectedPatientFromProfile() : null;
    const onList = p && (addedHere.has(p.name.toLowerCase()) || Object.values(held.rows).some((r) => r.name.toLowerCase() === p.name.toLowerCase()));
    if (!p || onList) { if (addBtn) { addBtn.remove(); addBtn = null; addBtnFor = ''; } return; }
    if (addBtn && addBtnFor === p.name) return;
    if (!addBtn) {
      addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.style.cssText = `position:fixed;z-index:2147483646;right:16px;bottom:16px;padding:9px 14px;border:0;border-radius:999px;
        font:700 13px system-ui,sans-serif;color:#fff;background:#393c7f;box-shadow:0 6px 18px rgba(0,0,0,.25);cursor:pointer`;
      addBtn.addEventListener('click', () => {
        const cur = selectedPatientFromProfile();
        if (!cur) return;
        addBtn.disabled = true;
        chrome.runtime.sendMessage({ type: 'add-patient', ...cur }, (r) => {
          void chrome.runtime.lastError;
          if (addBtn) addBtn.disabled = false;
          toast((r && r.text) || 'Not added.', !!(r && r.ok));
          if (r && r.ok) {
            addedHere.add(cur.name.toLowerCase());
            if (addBtn) { addBtn.remove(); addBtn = null; addBtnFor = ''; }
          }
        });
      });
      document.body.appendChild(addBtn);
    }
    addBtnFor = p.name;
    addBtn.textContent = `+ Add ${p.name} to the portal`;
  }
  const selectedPatientFromProfile = readProfile;
  setInterval(() => { if (alive()) updateAddButton(); }, 1500);

  // ---- Checkout Notes from the portal's checkout ticket (products / samples).
  // How eVisionCare works (from its own code): the Checkout window's notes card
  // only displays the notes. They're edited in a small "Checkout Notes" pop-up
  // (a 255-character text box, Cancel / Update), opened with the pencil next to
  // "Checkout Notes" in the patient panel. We fill that text box; the person
  // checks it and presses Update themselves.
  const NOTES_MAX = 255;
  const offered = new Set(); // names already offered (or dismissed) while this page is open
  let offerCard = null;
  const sameName = (a, b) => {
    const w = (n) => String(n).toLowerCase().replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
    return !!a && !!b && w(a) === w(b);
  };
  /** The name in the Checkout window's blue box ("Jane Doe"; the age is left out). */
  function checkoutName() {
    const title = [...document.querySelectorAll('.modal-title')].find((t) => clean(t.textContent) === 'Checkout');
    if (!title) return '';
    const modal = title.closest('.modal-content, .modal-dialog, .modal') || document;
    const box = modal.querySelector('h4.h-bold span') || modal.querySelector('h4.h-bold');
    return box ? clean(box.textContent).replace(/\(\s*\d+\s*\)\s*$/, '').trim() : '';
  }
  /** The patient panel showing this name (or any, if no name given). */
  function patientPanel(name) {
    return [...document.querySelectorAll('.patient-details-panel')].find((p) => {
      const h = p.querySelector('.patient-header h4');
      return h && (!name || sameName(clean(h.textContent), name));
    }) || null;
  }
  const panelName = (panel) => clean(panel?.querySelector('.patient-header h4')?.textContent || '');
  /** The open "Checkout Notes" pop-up's text box, if any. */
  function notesEditor() {
    const title = [...document.querySelectorAll('.modal-title, h4, h3')].find((t) => clean(t.textContent) === 'Checkout Notes' && t.closest('.modal, .modal-dialog, clr-modal'));
    const modal = title && title.closest('.modal, .modal-dialog, clr-modal');
    return modal ? modal.querySelector('textarea') : null;
  }
  /** The pencil next to "Checkout Notes" in a patient panel. */
  function notesPencil(panel) {
    if (!panel) return null;
    const head = [...panel.querySelectorAll('h5')].find((h) => /checkout notes/i.test(h.textContent));
    const block = head && (head.closest('.block, .block-extra') || head.parentElement);
    return block ? block.querySelector('clr-icon[shape="pencil"], cds-icon[shape="pencil"], .fa-pencil') : null;
  }
  /** Adds the text to the box (after anything there), within its 255 characters. Returns what was cut, if anything. */
  function putText(field, text) {
    const current = (field.value || '').trim();
    const limit = Number(field.getAttribute('maxlength')) || NOTES_MAX;
    const lines = text.split('\n');
    let next = current;
    const cut = [];
    for (const line of lines) {
      const tryNext = next ? `${next}\n${line}` : line;
      if (tryNext.length <= limit) next = tryNext; else cut.push(line);
    }
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, next);
    field.focus();
    field.dispatchEvent(new Event('input', { bubbles: true })); // Angular (ngModel) picks it up
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return cut;
  }
  function reportFill(cut) {
    toast(cut.length
      ? `Added to Checkout Notes, but it holds ${NOTES_MAX} characters, so this didn't fit: ${cut.join(' / ')}. Press Update to save.`
      : 'Added to Checkout Notes. Check it, then press Update to save.', !cut.length);
  }
  async function fillNotes(text, name) {
    let field = notesEditor();
    if (!field) {
      const pencil = notesPencil(patientPanel(name));
      if (pencil) {
        pencil.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        for (let i = 0; i < 20 && !field; i++) { await new Promise((r) => setTimeout(r, 100)); field = notesEditor(); }
      }
    }
    if (field) { reportFill(putText(field, text)); return true; }
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied. Open Checkout Notes with the pencil in the patient panel, press Ctrl+V, then Update.', true);
    } catch { toast('Couldn\'t fill or copy. Type it in from the portal.', false); }
    return false;
  }
  function closeOffer() { if (offerCard) { offerCard.remove(); offerCard = null; } }
  function makeCard(name, text, onFill, top = true) {
    const card = document.createElement('div');
    card.dataset.mecOffer = '1';
    card.style.cssText = `${top ? 'position:fixed;z-index:2147483647;right:16px;top:16px;width:320px;box-shadow:0 8px 28px rgba(0,0,0,.3);' : 'margin:6px 0;'}
      padding:10px 12px;border-radius:10px;font:13px system-ui,sans-serif;color:#22244a;background:#fff;border:1px solid #d9dbe3;border-top:4px solid #2e7d5b`;
    const h = document.createElement('div'); h.style.cssText = 'font-weight:700;margin-bottom:6px'; h.textContent = `Portal checkout ticket: ${name}`;
    const pre = document.createElement('div'); pre.style.cssText = 'white-space:pre-wrap;background:#f2f4f8;border-radius:6px;padding:6px 8px;margin-bottom:8px'; pre.textContent = text;
    const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:6px;justify-content:flex-end';
    const mk = (label, primary) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      b.style.cssText = `font:600 13px system-ui,sans-serif;padding:6px 10px;border-radius:6px;cursor:pointer;border:1px solid #2e7d5b;${primary ? 'background:#2e7d5b;color:#fff' : 'background:#fff;color:#2e7d5b'}`; return b; };
    const no = mk('Dismiss', false); const yes = mk(top ? 'Fill Checkout Notes' : 'Add to notes', true);
    no.addEventListener('click', () => card.remove());
    yes.addEventListener('click', () => { card.remove(); onFill(); });
    row.append(no, yes);
    card.append(h, pre, row);
    return card;
  }
  // Ticket lookups by name (one request per name while the page is open).
  const lookups = new Map(); // key -> Promise<{found, name, text}>
  function lookup(name) {
    const key = name.toLowerCase();
    if (!lookups.has(key)) {
      lookups.set(key, new Promise((resolve) => chrome.runtime.sendMessage({ type: 'checkout-notes', name }, (r) => { void chrome.runtime.lastError; resolve(r || { found: false }); })));
    }
    return lookups.get(key);
  }
  function watchCheckout() {
    if (!alive() || (window !== window.top && !document.querySelector('.modal-title, .patient-details-panel'))) return;
    // 1. The "Checkout Notes" pop-up is open: offer the portal items right above its text box.
    const editor = notesEditor();
    if (editor && !editor.parentElement.querySelector('[data-mec-offer]')) {
      const who = checkoutName() || panelName(patientPanel());
      if (who) {
        lookup(who).then((r) => {
          if (!r.found || notesEditor() !== editor || editor.parentElement.querySelector('[data-mec-offer]')) return;
          editor.before(makeCard(r.name, r.text, () => reportFill(putText(editor, r.text)), false));
        });
      }
    }
    // 2. The Checkout window (name in the blue box) or a patient panel is showing: offer once per patient.
    const name = checkoutName() || panelName(patientPanel());
    if (!name) { closeOffer(); return; }
    const key = name.toLowerCase();
    if (offered.has(key) || editor) return;
    offered.add(key);
    lookup(name).then((r) => {
      const now = checkoutName() || panelName(patientPanel());
      if (!r.found || !sameName(now, name) || notesEditor()) return;
      closeOffer();
      offerCard = makeCard(r.name, r.text, () => fillNotes(r.text, name));
      document.body.appendChild(offerCard);
    });
  }
  setInterval(watchCheckout, 1200);

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!alive()) return false;
    if (msg && msg.type === 'get-selected') {
      const p = selectedPatient();
      if (p) { reply(p); return false; }
      if (window === window.top) setTimeout(() => reply(null), 150); // let a frame with a selection answer first
      return true;
    }
    if (msg && msg.type === 'checkout-name') { const n = checkoutName(); if (n || window === window.top) reply({ name: n }); return false; }
    if (msg && msg.type === 'tidy-name') { reply({ name: fullName(String(msg.text || '')) }); return false; }
    if (msg && msg.type === 'toast') { toast(msg.text, msg.ok !== false); return false; }
    return false;
  });

  // Scan on a timer, and soon after the grid changes.
  timer = setInterval(scan, SCAN_MS);
  let debounce = null;
  observer = new MutationObserver(() => {
    clearTimeout(debounce);
    debounce = setTimeout(scan, 800);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  // Update right away when the user comes back to this tab.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scan(); });
  scan();
})();
