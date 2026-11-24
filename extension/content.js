// Runs inside the eVisionCare dashboard. Reads the patient grid and hands a
// minimal list to the background script, which sends it to the portal.
//
// Only these leave the page, per the PHIPA plan:
//   - first name + last initial ("Jane D.")
//   - the doctor column (e.g. "Dr. Keren"), so each doctor sees their own patients
//   - a one-way hash of (full name + appointment time), so the portal can tell
//     patients with the same short name apart without ever seeing the full name
//
// The dashboard shows 25 rows per page by default, so each page's rows are
// remembered and the combined list is sent. The page on screen refreshes every
// few seconds; other pages refresh whenever someone looks at them. Patients
// who show up as Closed (or another excluded status) are dropped from every
// page, and patients pushed off the visible page are kept on the next one.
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

  function loadSettings() {
    chrome.storage.local.get(['nameOrder', 'excludedStatuses', 'excludedDoctors', 'salt'], (data) => {
      settings = { ...DEFAULTS, ...data };
      salt = data.salt;
      if (!salt) {
        // Random per-computer secret so the hashes can't be reversed by guessing names.
        salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
        chrome.storage.local.set({ salt });
      }
      lastPayload = ''; // settings changed: resend
    });
  }
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && !changes.lastSync) loadSettings(); });
  loadSettings();

  /** "Jane Mary Doe" -> "Jane D." (or from "Doe Jane" when the order is last-first). */
  function shortName(full) {
    const parts = clean(full).replace(/,/g, ' ').split(' ').filter(Boolean);
    if (!parts.length) return '';
    let first;
    let last;
    if (settings.nameOrder === 'last-first') {
      [last, first] = [parts[0], parts[1] || ''];
    } else {
      [first, last] = [parts[0], parts.length > 1 ? parts[parts.length - 1] : ''];
    }
    const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    return last ? `${cap(first)} ${last.charAt(0).toUpperCase()}.` : cap(first);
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

  // ---- Pages seen so far today: { day, pageSize, pages: { [firstRow]: rows[] } }
  const today = () => new Date().toDateString();
  let cache = { day: today(), pageSize: 0, pages: {} };

  /** Which rows the grid is showing, from "1 - 25 of 34 Records". */
  function pageInfo(grid) {
    const footer = grid.querySelector('.datagrid-footer-description') || grid;
    const m = footer.textContent.match(/(\d+)\s*-\s*(\d+)\s*of\s*(\d+)/);
    if (!m) return { first: 1, total: Infinity, pageSize: 0 };
    const select = footer.querySelector('select');
    return { first: Number(m[1]), total: Number(m[3]), pageSize: Number(select && select.value) || 0 };
  }

  /** Reads the visible page. Returns { rows, removedRefs } or null if no grid. */
  async function readPage(grid) {
    const excludedStatuses = toSet(settings.excludedStatuses);
    const excludedDoctors = toSet(settings.excludedDoctors);
    const rows = [];
    const removedRefs = new Set();
    for (const row of grid.querySelectorAll('clr-dg-row')) {
      const nameEl = row.querySelector('.column-name span') || row.querySelector('.column-name');
      const full = clean(nameEl && nameEl.textContent);
      if (!full) continue;
      const appTime = ownText(row.querySelector('.column-app'));
      const ref = await hash(`${full}|${appTime}`);
      const status = clean(row.querySelector('.column-case-status .casestatus')?.textContent).toLowerCase();
      const doctor = clean(row.querySelector('.column-drname')?.textContent);
      if (excludedStatuses.has(status) || excludedDoctors.has(doctor.toLowerCase())) {
        removedRefs.add(ref);
        continue;
      }
      rows.push({ name: shortName(full), doctor, ref });
    }
    return { rows, removedRefs };
  }

  /** Updates the cache with the visible page and returns the combined list. */
  /** The dashboard's patient grid, or null if this page doesn't show it. */
  function findGrid() {
    const grid = document.querySelector('.patient-datagrid');
    if (grid) return grid;
    // Fallback in case the class name changes: a datagrid with name + doctor columns.
    return [...document.querySelectorAll('clr-datagrid, .datagrid-host')]
      .find((g) => g.querySelector('.column-name') && g.querySelector('.column-drname')) || null;
  }

  async function readGrid() {
    const grid = findGrid();
    if (!grid) return null; // not on the dashboard (or not loaded): send nothing

    const info = pageInfo(grid);
    if (cache.day !== today() || (info.pageSize && info.pageSize !== cache.pageSize)) {
      cache = { day: today(), pageSize: info.pageSize, pages: {} }; // new day or page size: start over
    }
    const { rows, removedRefs } = await readPage(grid);

    // Rows that left this page without being closed were pushed to a
    // neighbouring page (e.g. a new booking shifted the list). Keep them there
    // until that page is viewed, rather than losing them.
    const shown = new Set(rows.map((r) => r.ref));
    const vanished = (cache.pages[info.first] || []).filter((r) => !shown.has(r.ref) && !removedRefs.has(r.ref));
    const size = info.pageSize || rows.length || 25;
    const neighbour = info.first + size <= info.total ? info.first + size : info.first > 1 ? info.first - size : null;
    if (vanished.length && neighbour) {
      const target = cache.pages[neighbour] || [];
      const have = new Set(target.map((r) => r.ref));
      cache.pages[neighbour] = target.concat(vanished.filter((r) => !have.has(r.ref)));
    }
    cache.pages[info.first] = rows;

    // Forget pages beyond the end of the list, and anyone now Closed/excluded.
    for (const first of Object.keys(cache.pages)) {
      if (Number(first) > info.total) delete cache.pages[first];
      else cache.pages[first] = cache.pages[first].filter((r) => !removedRefs.has(r.ref));
    }
    saveCache();

    const seen = new Set();
    const patients = [];
    for (const first of Object.keys(cache.pages).sort((a, b) => a - b)) {
      for (const r of cache.pages[first]) {
        if (seen.has(r.ref)) continue; // moved between pages
        seen.add(r.ref);
        patients.push(r);
      }
    }
    return patients;
  }

  // Keep the page cache across reloads of the eVisionCare tab (cleared when the browser closes).
  function saveCache() {
    try { chrome.storage.session.set({ pageCache: cache }); } catch { /* ignore */ }
  }
  try {
    chrome.storage.session.get('pageCache', (data) => {
      if (data && data.pageCache && data.pageCache.day === today()) cache = data.pageCache;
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
      const patients = await readGrid();
      report(!!patients, patients ? patients.length : 0);
      if (!patients) return;
      const payload = JSON.stringify(patients);
      if (payload === lastPayload && Date.now() - lastSentAt < HEARTBEAT_MS) return;
      lastPayload = payload;
      lastSentAt = Date.now();
      chrome.runtime.sendMessage({ type: 'sync', patients }, () => void chrome.runtime.lastError);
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
  scan();
})();
