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
