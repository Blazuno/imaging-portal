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
  const SETTING_KEYS = ['nameOrder', 'excludedStatuses', 'excludedDoctors', 'refSecret', 'showAddPatient'];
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
    const hidden = settings && settings.showAddPatient === false; // turned off in Options
    const heading = !hidden && document.querySelector('.patient-detail-info .px-name');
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

  // ---- Doctor's "Ready For Checkout" window: offer to fill Checkout Notes (and the recall)
  // from the patient's portal ticket in the checkout queue. eVisionCare shows this window
  // when the doctor sends a patient to Checkout: name at the top (".heading-patname"),
  // "Checkout Notes:" box, and quick recall buttons (1 Year / 18 Months / 2 Years) that add
  // a "Routine Exam" recall. Nothing is saved until the doctor presses Ready For Checkout.
  // eVisionCare's recall choices ("Add New" window), as set up at the clinic.
  const RECALL_TYPES = ['Routine Exam', 'Follow Up', 'IOP Check', 'RX Check', 'Missed Appointment', 'CL Recheck', 'Cyclo Exam',
    'CL Fitting', 'Full CL Wearer', 'VF and IOP and OCT', '6 month follow up', 'Myopia Follow Up', '9 month follow up'];
  const RECALL_IN = ['1 Days', '2 Days', '3 Days', '4 Days', '5 Days', '1 Weeks', '2 Weeks', '3 Weeks', '4 Weeks', '5 Weeks', '6 Weeks',
    '1 Months', '2 Months', '3 Months', '4 Months', '6 Months', '9 Months', '12 Months', '18 Months', '24 Months'];
  const CUSTOM = 'Custom reason…'; // type the reason into eVisionCare's own box instead of a preset type
  // Portal follow-up "when" -> eVisionCare "Recall In".
  const WHEN_TO_RECALL = { '1w': '1 Weeks', '3m': '3 Months', '6m': '6 Months', '1y': '12 Months', '18m': '18 Months', '2y': '24 Months' };
  /** A time in the doctor's own words ("2 weeks", "10 days", "1.5 years") -> eVisionCare's "Recall In", if it has it. */
  function recallInFrom(text) {
    const m = String(text || '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*(d|day|days|w|wk|wks|week|weeks|m|mo|mos|month|months|y|yr|yrs|year|years)\b/);
    if (!m) return '';
    let n = parseFloat(m[1]); let unit = { d: 'Days', w: 'Weeks', m: 'Months', y: 'Months' }[m[2][0]];
    if (m[2][0] === 'y') n *= 12;
    const v = `${n} ${unit}`;
    return RECALL_IN.includes(v) ? v : '';
  }
  // Quick buttons in the Ready For Checkout window (they add a Routine Exam recall).
  const QUICK = { '12 Months': '1 Year', '18 Months': '18 Months', '24 Months': '2 Years' };
  /**
   * Recall type from the portal's follow-up reasons, only where it's a direct match.
   * CL visits and anything custom ("Other") aren't matched to a preset: the card
   * uses a custom reason instead (typed into eVisionCare's reason box).
   */
  function recallTypeFor(reasons) {
    const r = new Set(reasons || []);
    if (['cl1', 'cl2', 'cl3', 'other'].some((x) => r.has(x))) return '';
    if (r.has('myopia-management')) return 'Myopia Follow Up';
    if (r.has('cyclo')) return 'Cyclo Exam';
    if (r.has('full-exam') || !r.size) return 'Routine Exam';
    return '';
  }
  const offeredNotes = new Set(); // patients already offered while this page is open
  let lastLookup = null; // the portal's last answer, for the popup's check
  let notesCard = null;
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  /** The open window's "Checkout Notes:" box, its patient's name and the window itself. */
  function doctorCheckout() {
    const label = [...document.querySelectorAll('label')].find((l) => /^checkout notes:?$/i.test(clean(l.textContent))
      && l.parentElement && l.parentElement.querySelector('textarea'));
    if (!label) return null;
    const modal = label.closest('.modal, .modal-dialog, clr-modal') || document;
    const box = label.parentElement.querySelector('textarea');
    const head = modal.querySelector('.heading-patname');
    const name = clean(head && (head.getAttribute('title') || head.textContent));
    return name && box && box.getClientRects().length ? { modal, box, name } : null;
  }
  const buttonIn = (root, text) => [...root.querySelectorAll('button, .btn')].find((b) => clean(b.textContent) === text) || null;
  /** eVisionCare's "Select Values" (Add New recall) window, once it's open. */
  function selectValuesWindow() {
    const t = [...document.querySelectorAll('h4.modal-title, .modal-title h4')].find((h) => clean(h.textContent) === 'Select Values');
    const w = t && t.closest('.modal, .modal-dialog, clr-modal');
    return w && w.getClientRects().length ? w : null;
  }
  /**
   * Adds the recall: a quick button for a Routine Exam at 1 year / 18 months / 2 years, else Add New -> type -> time -> Ok.
   * A custom reason (CL2, CL3, the doctor's own words) is typed into the box under the preset types, exactly as the portal
   * has it. With no time eVisionCare has (next available, an unusual time), the window is left open to pick the time.
   */
  async function addRecall(modal, type, recallIn, custom = '', whenLabel = '') {
    const quick = !custom && type === 'Routine Exam' && QUICK[recallIn] && buttonIn(modal.querySelector('.recall') || modal, QUICK[recallIn]);
    if (quick) {
      if (quick.disabled) return `the ${type} (${recallIn}) recall was already added`;
      quick.click();
      return `recall added: ${type} in ${recallIn}`;
    }
    const addNew = buttonIn(modal.querySelector('.recall') || modal, 'Add New');
    if (!addNew) return 'couldn\'t find "Add New" for the recall; add it yourself';
    addNew.click();
    let w = null;
    for (let i = 0; i < 30 && !w; i++) { await sleep(100); w = selectValuesWindow(); }
    if (!w) return 'the recall window didn\'t open; add the recall yourself';
    // Custom reason: typed into the "Type of Recall" text box (eVisionCare uses it as the recall's name).
    const nameBox = () => w.querySelector('input.input-tag');
    let typeBtn = null; let inBtn = null;
    const ready = () => (custom ? nameBox() : typeBtn) && (inBtn || !recallIn);
    for (let i = 0; i < 30 && !ready(); i++) { // the choices load from eVisionCare's server
      const choices = [...w.querySelectorAll('.recall-grid .btn, .recall-grid clr-dg-row, clr-dg-row')];
      if (!custom) typeBtn = choices.find((b) => clean(b.textContent) === type);
      if (recallIn) inBtn = choices.find((b) => clean(b.textContent) === recallIn);
      if (!ready()) await sleep(100);
    }
    if (custom && !nameBox()) return 'couldn\'t find the recall reason box; the recall window is open for you to fill in';
    if (!custom && !typeBtn) return `couldn't find "${type}" in eVisionCare's recall choices; the recall window is open for you to pick`;
    if (custom) {
      const box = nameBox();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, custom);
      box.dispatchEvent(new Event('input', { bubbles: true })); // eVisionCare (Angular) picks it up
      box.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      typeBtn.click();
    }
    await sleep(50);
    const name = custom || type;
    if (!recallIn) return `${name} typed in the recall window; pick the time${whenLabel ? ` (${whenLabel})` : ''} there and press Ok`;
    if (!inBtn) return `${name} typed in the recall window, but "${recallIn}" isn't in eVisionCare's times; pick the time there and press Ok`;
    inBtn.click(); await sleep(50);
    const ok = buttonIn(w, 'Ok');
    if (!ok) return 'the recall window is open with your choices; press Ok';
    ok.click();
    return `recall added: ${custom || type} in ${recallIn}`;
  }
  async function fillCheckout(r, opts) {
    const cur = doctorCheckout();
    if (!cur) { toast('The Ready For Checkout window was closed. Open it again to fill it in.', false); return; }
    const done = [];
    if (opts.notes) {
      const before = (cur.box.value || '').trim();
      const next = before ? `${before}\n${r.text}` : r.text;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(cur.box, next);
      cur.box.dispatchEvent(new Event('input', { bubbles: true })); // eVisionCare (Angular) picks it up
      cur.box.dispatchEvent(new Event('change', { bubbles: true }));
      done.push('Checkout Notes filled in');
    }
    // Recalls one at a time: each Add New window has to close before the next opens.
    for (const rc of opts.recalls || []) {
      const res = await addRecall(cur.modal, rc.type, rc.in, rc.custom, rc.whenLabel);
      done.push(res);
      if (/couldn't|didn't|yourself|press Ok|open for you/.test(res)) break; // a window is left open for the doctor
      for (let i = 0; i < 30 && selectValuesWindow(); i++) await sleep(100);
      await sleep(150);
    }
    const ok = !done.some((d) => /couldn't|didn't|yourself|press Ok|open for you/.test(d));
    toast(`${done.join('; ')}. Check it, then press Ready For Checkout.`, ok);
  }
  function showNotesCard(r, key) {
    if (notesCard) notesCard.remove();
    notesCardKey = key;
    const card = document.createElement('div');
    card.dataset.mecOffer = '1';
    card.style.cssText = `position:fixed;z-index:2147483647;right:16px;top:16px;width:340px;padding:10px 12px;border-radius:10px;
      font:13px system-ui,sans-serif;color:#22244a;background:#fff;border:1px solid #d9dbe3;border-top:4px solid #2e7d5b;box-shadow:0 8px 28px rgba(0,0,0,.3)`;
    const h = document.createElement('div'); h.style.cssText = 'font-weight:700;margin-bottom:6px'; h.textContent = `Portal checkout ticket: ${r.name}`;
    const pre = document.createElement('div'); pre.style.cssText = 'white-space:pre-wrap;background:#f2f4f8;border-radius:6px;padding:6px 8px;margin-bottom:8px'; pre.textContent = r.text;
    const tick = (text, on) => {
      const l = document.createElement('label'); l.style.cssText = 'display:flex;gap:6px;align-items:center;margin:3px 0;cursor:pointer';
      const c = document.createElement('input'); c.type = 'checkbox'; c.checked = on;
      l.append(c, document.createTextNode(text)); return { l, c };
    };
    const notes = tick('Add to Checkout Notes', true);
    // Recall: type + "Recall In", pre-chosen from the ticket's follow-up (both can be changed).
    const sel = (opts, value, label) => {
      const x = document.createElement('select'); x.setAttribute('aria-label', label);
      x.style.cssText = 'font:12px system-ui,sans-serif;padding:2px;border:1px solid #c7cad6;border-radius:5px;max-width:140px';
      for (const o of ['', ...opts]) { const op = document.createElement('option'); op.value = o; op.textContent = o || (label === 'Recall in' ? 'Pick in eVisionCare' : 'Type?'); x.append(op); }
      x.value = value || ''; return x;
    };
    // One row per recall on the ticket (the doctor can add several); older portals send only `recall`.
    const fus = (Array.isArray(r.recalls) ? r.recalls : r.recall ? [r.recall] : []).filter((x) => x && x.when !== 'none');
    const recalls = fus.map((fu, i) => {
      const inValue = WHEN_TO_RECALL[fu.when] || recallInFrom(fu.whenLabel);
      const typeValue = recallTypeFor(fu.reasons);
      // No direct match (CL, Other, ...): the reason goes in eVisionCare's own reason box instead.
      const customValue = typeValue ? '' : (fu.reasonLabels || []).join(', ').slice(0, 60);
      // Ticked once there's a type or reason; without a time eVisionCare has, its window is left open to pick one.
      const recall = tick(fus.length > 1 ? `Add recall ${i + 1}:` : 'Add recall:', !!(typeValue || customValue));
      recall.whenLabel = fu.whenLabel || '';
      recall.type = sel([...RECALL_TYPES, CUSTOM], customValue ? CUSTOM : typeValue, 'Recall type');
      recall.custom = document.createElement('input');
      recall.custom.type = 'text'; recall.custom.maxLength = 60; recall.custom.placeholder = 'Reason';
      recall.custom.setAttribute('aria-label', 'Recall reason');
      recall.custom.value = customValue;
      recall.custom.style.cssText = 'font:12px system-ui,sans-serif;padding:2px 4px;border:1px solid #c7cad6;border-radius:5px;width:120px';
      recall.in = sel(RECALL_IN, inValue, 'Recall in');
      const tickOn = () => {
        recall.custom.hidden = recall.type.value !== CUSTOM;
        recall.c.checked = !!(recall.type.value === CUSTOM ? recall.custom.value.trim() : recall.type.value);
      };
      recall.type.addEventListener('change', tickOn); recall.in.addEventListener('change', tickOn); recall.custom.addEventListener('input', tickOn);
      recall.custom.hidden = recall.type.value !== CUSTOM;
      const row = document.createElement('div'); row.dataset.mecRecall = '1';
      row.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin:3px 0';
      recall.l.style.margin = '0';
      row.append(recall.l, recall.type, recall.custom, document.createTextNode('in'), recall.in);
      recall.row = row;
      return recall;
    });
    const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:6px;justify-content:flex-end;margin-top:8px';
    const mk = (label, primary) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      b.style.cssText = `font:600 13px system-ui,sans-serif;padding:6px 10px;border-radius:6px;cursor:pointer;border:1px solid #2e7d5b;${primary ? 'background:#2e7d5b;color:#fff' : 'background:#fff;color:#2e7d5b'}`; return b; };
    const no = mk('Dismiss', false); const yes = mk('Fill in', true);
    const close = () => { card.remove(); offeredNotes.add(key); if (notesCard === card) { notesCard = null; notesCardKey = ''; } };
    no.addEventListener('click', close);
    yes.addEventListener('click', () => {
      const chosen = recalls.map((recall) => {
        const custom = recall.type.value === CUSTOM ? recall.custom.value.trim() : '';
        return recall.c.checked && (custom || (recall.type.value && recall.type.value !== CUSTOM))
          ? { type: custom ? '' : recall.type.value, in: recall.in.value, custom, whenLabel: recall.in.value ? '' : recall.whenLabel } : null;
      }).filter(Boolean);
      close(); fillCheckout(r, { notes: notes.c.checked, recalls: chosen });
    });
    row.append(no, yes);
    card.append(h, pre, notes.l, ...recalls.map((x) => x.row), row);
    document.body.appendChild(card);
    notesCard = card;
  }
  // Keeps checking while the window is open: eVisionCare redraws it as it opens and between
  // steps, and the portal ticket may be sent after the window was opened. A patient is only
  // left alone once the doctor has pressed Fill in or Dismiss.
  const RECHECK_MS = 8000;
  const nameKey = (n) => n.toLowerCase().replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
  const lookups = new Map(); // name key -> { at, busy, result }
  let notesCardKey = '';
  function watchDoctorCheckout() {
    if (!alive()) return;
    const cur = doctorCheckout();
    if (!cur) { if (notesCard) { notesCard.remove(); notesCard = null; notesCardKey = ''; } return; }
    const key = nameKey(cur.name);
    if (offeredNotes.has(key)) return; // filled in or dismissed
    if (notesCard && notesCardKey === key && notesCard.isConnected) return;
    const entry = lookups.get(key);
    if (entry && entry.busy) return;
    if (entry && entry.result && entry.result.found) { showNotesCard(entry.result, key); return; } // shown again after a redraw
    if (entry && Date.now() - entry.at < RECHECK_MS) return;
    const e = { at: Date.now(), busy: true, result: null };
    lookups.set(key, e);
    chrome.runtime.sendMessage({ type: 'checkout-notes', name: cur.name }, (r) => {
      void chrome.runtime.lastError;
      e.busy = false;
      e.at = Date.now();
      e.result = r || { found: false, reason: 'no-answer' };
      lastLookup = { name: cur.name, ...e.result };
      const now = doctorCheckout();
      if (e.result.found && now && nameKey(now.name) === key && !offeredNotes.has(key)) showNotesCard(e.result, key);
    });
  }
  setInterval(watchDoctorCheckout, 1200);

  // ---- RKT (Nidek ARK-1) extras. eVisionCare's own XML import fills the Keratometry,
  // Auto 1 and PD boxes but leaves out the individual AR / KM runs and the pupil sizes.
  // The RKT Helper app (on this computer) serves the 5 newest RKT files; the file whose
  // values match what eVisionCare shows is the one that was imported. A card then offers
  // to add the runs to the note next to Keratometry, and the pupil sizes to the note next to PD.
  const RKT_CHECK_MS = 2500;
  const rktOffered = new Set(); // file names filled in or dismissed on this page
  let rktCard = null; let rktBusy = false; let rktLastAt = 0; let rktLast = null; // rktLast: for the popup's check
  /** '+1.25' -> 1.25, '020' -> 20, 'Pl' -> 0, '' -> null */
  function num(v) {
    const t = String(v || '').trim();
    if (!t) return null;
    if (/^pl(ano)?$/i.test(t)) return 0;
    const m = t.replace(',', '.').match(/[-+]?\d*\.?\d+/);
    return m ? parseFloat(m[0]) : null;
  }
  const inputIn = (root, sel) => { const x = root && root.querySelector(`${sel} input`); return x ? x.value : ''; };
  /** The values on the exam screen that eVisionCare's import fills in (only those with something in them). */
  function examValues() {
    const kera = document.querySelector('app-keratometry');
    const pd = document.querySelector('app-pupillary-distance');
    if (!kera || !kera.querySelector('input')) return null;
    const rowFor = (root, re) => [...root.querySelectorAll('.form-group')].find((g) => re.test(clean(g.querySelector('label')?.textContent)));
    const v = { OD: {}, OS: {}, pd: [] };
    for (const eye of ['OD', 'OS']) {
      const k = rowFor(kera.querySelector('.pull-left') || kera, new RegExp(`^${eye}\\s*/?$`));
      if (k) Object.assign(v[eye], { k1: num(inputIn(k, 'app-k1-input')), k2: num(inputIn(k, 'app-k2-input')), kAxis: num(inputIn(k, 'app-axis-input')) });
      const a = rowFor(kera.querySelector('.div-auto1') || document.createElement('div'), new RegExp(`^${eye}$`));
      if (a) Object.assign(v[eye], { sph: num(inputIn(a, 'app-sphere-input')), cyl: num(inputIn(a, 'app-cylinder-input')), axis: num(inputIn(a, 'app-axis-input')) });
    }
    if (pd) v.pd = [...pd.querySelectorAll('input')].map((x) => num(x.value)).filter((x) => x != null);
    return v;
  }
  /** How well one RKT file matches the screen: { hits, misses } (each filled box is one check). */
  function rktScore(v, m) {
    let hits = 0; let misses = 0;
    const same = (a, b) => a != null && b != null && Math.abs(a - b) < 0.011;
    const check = (val, options) => { if (val == null) return; if (options.some((o) => same(val, o))) hits++; else misses++; };
    for (const eye of ['OD', 'OS']) {
      const s = v[eye]; const f = m[eye] || {};
      check(s.sph, [f.arSphere]); check(s.cyl, [f.arCylinder]); check(s.axis, [f.arAxis]);
      // K boxes may hold the power or the radius; the one axis box either K's axis.
      check(s.k1, [f.k1Power, f.k1Radius, f.k2Power, f.k2Radius]); check(s.k2, [f.k2Power, f.k2Radius, f.k1Power, f.k1Radius]);
      check(s.kAxis, [f.k1Axis, f.k2Axis]);
    }
    // PD boxes: the binocular PD, or half of it in the OD / OS boxes.
    for (const x of v.pd) check(x, [m.farPD, m.nearPD, m.farPD / 2, m.nearPD / 2]);
    return { hits, misses };
  }
  /** The file that agrees best with the filled boxes: at least 3 matching, and at most 1 in 4 not
   *  (eVisionCare may round or leave a box its own way). Ties go to the newest. Or null. */
  function rktPick(v, files) {
    let best = null; let bestHits = 0;
    for (const f of files) { // newest first
      const { hits, misses } = rktScore(v, f.match || {});
      if (hits >= 3 && misses * 3 <= hits && hits > bestHits) { best = f; bestHits = hits; }
    }
    return best;
  }
  /** For the popup: what was read, and how each file compared. */
  function rktDetail(v, files) {
    const short = (e) => Object.entries(v[e]).filter(([, x]) => x != null).map(([k, x]) => `${k} ${x}`).join(', ') || 'nothing';
    return { read: `OD: ${short('OD')}; OS: ${short('OS')}; PD: ${v.pd.join(', ') || 'nothing'}`,
      scores: files.map((f) => ({ file: f.file, time: `${f.date || ''} ${f.time || ''}`.trim(), ...rktScore(v, f.match || {}) })) };
  }
  function setBox(box, text) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true })); // eVisionCare (Angular) picks it up
    box.dispatchEvent(new Event('change', { bubbles: true }));
  }
  /** Adds text to a note box on its own line(s); not again if it's already there. */
  function addToBox(box, text) {
    if (!box || !text) return false;
    const before = (box.value || '').trim();
    if (before.includes(text.split('\n')[0])) return false;
    setBox(box, before ? `${before}\n${text}` : text);
    return true;
  }
  function showRktCard(f) {
    if (rktCard) rktCard.remove();
    const card = document.createElement('div');
    card.dataset.mecRkt = f.file;
    card.style.cssText = `position:fixed;z-index:2147483647;right:16px;bottom:16px;width:460px;padding:10px 12px;border-radius:10px;
      font:13px system-ui,sans-serif;color:#22244a;background:#fff;border:1px solid #d9dbe3;border-top:4px solid #3387c5;box-shadow:0 8px 28px rgba(0,0,0,.3)`;
    const h = document.createElement('div'); h.style.cssText = 'font-weight:700;margin-bottom:6px';
    h.textContent = `RKT runs not imported by eVisionCare (${f.date || ''} ${f.time || ''})`.replace(/\s+\)/, ')');
    const part = (label, text) => {
      const l = document.createElement('label'); l.style.cssText = 'display:flex;gap:6px;align-items:flex-start;margin:4px 0;cursor:pointer';
      const c = document.createElement('input'); c.type = 'checkbox'; c.checked = !!text; c.disabled = !text; c.style.marginTop = '3px';
      const body = document.createElement('div');
      const t = document.createElement('div'); t.style.fontWeight = '600'; t.textContent = label;
      const pre = document.createElement('div'); pre.style.cssText = 'white-space:pre-wrap;font:11px ui-monospace,Consolas,monospace;background:#f2f4f8;border-radius:6px;padding:4px 6px;margin-top:2px';
      pre.textContent = text || '(nothing in this file)';
      body.append(t, pre); l.append(c, body); return { l, c };
    };
    const km = part('Add to the note next to Keratometry', f.kmNote);
    const pd = part('Add to the note next to Pupillary Distance', f.pdNote);
    const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:6px;justify-content:flex-end;margin-top:8px';
    const mk = (label, primary) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      b.style.cssText = `font:600 13px system-ui,sans-serif;padding:6px 10px;border-radius:6px;cursor:pointer;border:1px solid #3387c5;${primary ? 'background:#3387c5;color:#fff' : 'background:#fff;color:#3387c5'}`; return b; };
    const no = mk('Dismiss', false); const yes = mk('Fill in', true);
    const close = () => { rktOffered.add(f.file); card.remove(); if (rktCard === card) rktCard = null; };
    no.addEventListener('click', close);
    yes.addEventListener('click', () => {
      const done = [];
      if (km.c.checked && addToBox(document.querySelector('app-keratometry textarea.keratometry-text'), f.kmNote)) done.push('Keratometry note');
      if (pd.c.checked && addToBox(document.querySelector('app-pupillary-distance textarea.pupillary-text'), f.pdNote)) done.push('PD note');
      close();
      toast(done.length ? `RKT runs added: ${done.join(', ')}. Check them before saving.` : 'Nothing added (already there, or the note boxes weren\'t found).', !!done.length);
    });
    row.append(no, yes);
    card.append(h, km.l, pd.l, row);
    document.body.appendChild(card);
    rktCard = card;
  }
  function watchRkt() {
    if (!alive() || rktBusy) return;
    const v = examValues();
    const filled = v && ['OD', 'OS'].some((e) => Object.values(v[e]).some((x) => x != null));
    if (!filled) { if (rktCard) { rktCard.remove(); rktCard = null; } rktLast = v ? { exam: true, filled: false } : null; return; }
    if (Date.now() - rktLastAt < RKT_CHECK_MS) return;
    rktLastAt = Date.now(); rktBusy = true;
    chrome.runtime.sendMessage({ type: 'rkt-recent' }, (r) => {
      void chrome.runtime.lastError;
      rktBusy = false;
      if (!r || !r.ok) { const now = examValues(); rktLast = { exam: true, filled: true, helper: false, error: r && r.error, ...(now ? { read: rktDetail(now, []).read } : {}) }; return; }
      const now = examValues();
      const f = now && rktPick(now, r.data || []);
      rktLast = { exam: true, filled: true, helper: true, helperVersion: r.version || 1, files: (r.data || []).length, match: f ? f.file : null, ...(now ? rktDetail(now, r.data || []) : {}) };
      if (!f || rktOffered.has(f.file)) { if (rktCard && (!f || rktCard.dataset.mecRkt !== f.file)) { rktCard.remove(); rktCard = null; } return; }
      if (rktCard && rktCard.isConnected && rktCard.dataset.mecRkt === f.file) return;
      // Already in the note (e.g. filled in before a page reload): don't offer again.
      const box = document.querySelector('app-keratometry textarea.keratometry-text');
      if (box && f.kmNote && box.value.includes(f.kmNote.split('\n')[0])) { rktOffered.add(f.file); return; }
      showRktCard(f);
    });
  }
  setInterval(watchRkt, 1000);

  // -----------------------------------------------------------------------
  // eVisionCare's own API (what its screens use), for the portal integration.
  // Same login as the page: the browser sends eVisionCare's cookie. Calls go to
  // https://<clinic>.api.2on-myevc.com/ws/..., like eVisionCare's screens.
  // -----------------------------------------------------------------------
  const EVC_API = (() => {
    const parts = location.hostname.split('.');
    let clinic = parts.shift();
    if (clinic === 'www') clinic = parts.shift();
    return `https://${clinic}.api.2on-myevc.com/ws`;
  })();
  /** Calls eVisionCare's API. Resolves to its reply ({ status_code, data, ... }); throws on HTTP / login errors. */
  async function evcApi(path, { method = 'GET', body } = {}) {
    const res = await fetch(EVC_API + path, {
      method, credentials: 'include', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401) throw Object.assign(new Error('Not logged in to eVisionCare'), { code: 'login' });
    if (!res.ok) throw Object.assign(new Error(`eVisionCare said HTTP ${res.status}`), { code: 'http', status: res.status });
    const reply = await res.json();
    if (reply && reply.status_code != null && Number(reply.status_code) !== 200) {
      throw Object.assign(new Error(`eVisionCare refused it (${reply.status_code})`), { code: 'refused', status: reply.status_code });
    }
    return reply;
  }
  const evcDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  /** Today's dashboard appointments, as eVisionCare's Dashboard loads them (open ones only). */
  async function evcDashboard(day = evcDay()) {
    const filter = { page_size: 500, case_date: day, doc_id: '', patient_name: '', hide_no_show: 1, hide_closed: 1, hide_cancel: 1, hide_optical_adj_pu: 1, from: 0, sortfield: '', sortorder: '', needPagination: 1 };
    const r = await evcApi(`/appointment/dashboardappointmentsbetween/${day}/and/${day}`, { method: 'POST', body: filter });
    const d = r && r.data;
    return Array.isArray(d) ? d : (d && Array.isArray(d.data) ? d.data : []);
  }
  /** Field names and value types only (no values), for the setup check. */
  function typesOf(row) {
    return Object.fromEntries(Object.keys(row || {}).slice(0, 150).map((k) => {
      const v = row[k];
      const t = v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v === 'string'
        ? (/^\d{4}-\d{2}-\d{2}/.test(v) ? 'date-string' : /^\d{1,2}:\d{2}/.test(v) ? 'time-string' : /^-?\d+(\.\d+)?$/.test(v) ? 'number-string' : 'string')
        : typeof v;
      return [k, t];
    }));
  }

  // Setup recorder (evc-recorder.js, in the page): shapes of eVisionCare's own
  // calls, kept only while "Record" is on in the popup.
  let evcRecording = false;
  chrome.storage.local.get({ evcRecord: false }, (s) => { evcRecording = !!s.evcRecord; });
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.evcRecord) evcRecording = !!ch.evcRecord.newValue; });
  let shapeBuffer = [];
  let shapeTimer = null;
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || !e.data.__mecEvcShape || !evcRecording || !alive()) return;
    shapeBuffer.push(e.data.__mecEvcShape);
    if (shapeTimer) return;
    shapeTimer = setTimeout(() => {
      shapeTimer = null;
      const batch = shapeBuffer; shapeBuffer = [];
      chrome.storage.local.get({ evcApiMap: {} }, ({ evcApiMap }) => {
        for (const s of batch) {
          const key = `${s.method} ${s.path}`;
          const old = evcApiMap[key];
          if (!old && Object.keys(evcApiMap).length >= 400) continue;
          const bigger = (a, b) => (JSON.stringify(a || '').length >= JSON.stringify(b || '').length ? a : b);
          evcApiMap[key] = { count: (old ? old.count : 0) + 1, status: s.status, req: bigger(s.req, old && old.req), res: bigger(s.res, old && old.res), page: location.pathname.replace(/\d+/g, ':n').slice(0, 80) };
        }
        chrome.storage.local.set({ evcApiMap });
      });
    }, 1500);
  });

  // -----------------------------------------------------------------------
  // Recall notes. On eVisionCare's Recall Reminder page: goes through everyone
  // the Recall app (on this computer) has texted and, one click each, adds
  // "Recall sent: <date>" to their eVisionCare notes (row -> profile -> Notes).
  // The list comes from the app on 127.0.0.1 through the background script;
  // nothing from the page is sent anywhere except the app's own patient name
  // back to it ("note added").
  // -----------------------------------------------------------------------
  const RECALL_POLL_MS = 15000;
  const recall = { list: null, error: '', at: 0, busy: false, idx: 0, skipped: new Set(), status: '', ok: true, panel: null, hidden: false };
  try { recall.hidden = sessionStorage.getItem('mecRecallHidden') === '1'; } catch { /* storage off */ }
  const recallPage = () => document.querySelector('app-recall-reminder');
  const visible = (el) => !!(el && el.getClientRects().length);
  const isoDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const nameWords = (s) => clean(String(s || '').replace(/[,.]/g, ' ')).toLowerCase().split(' ').filter(Boolean);
  /** Same person: every word of the shorter name is in the longer one ("Doe, Jane" = "Jane Mary Doe"); at least first + last. */
  function sameName(a, b) {
    const A = nameWords(a); const B = nameWords(b);
    const [s, l] = A.length <= B.length ? [A, B] : [B, A];
    return s.length >= 2 && s.every((w) => l.includes(w));
  }
  async function waitFor(fn, ms) {
    for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); }
    return fn() || null;
  }
  function recallGrid() { const p = recallPage(); return p && (p.querySelector('.recallRemindarDatagrid') || p.querySelector('clr-datagrid')); }
  /** Grid rows as { row, name }: "First Last" from the First Name / Last Name columns. */
  function recallRows() {
    const grid = recallGrid(); if (!grid) return [];
    const heads = [...grid.querySelectorAll('clr-dg-column')].map((c) => clean(c.textContent).toLowerCase());
    let fi = heads.indexOf('first name'); let li = heads.indexOf('last name');
    if (fi < 0 || li < 0) { fi = 0; li = 1; }
    return [...grid.querySelectorAll('clr-dg-row')].map((row) => {
      const cells = row.querySelectorAll('clr-dg-cell');
      return { row, name: clean(`${cells[fi] ? cells[fi].textContent : ''} ${cells[li] ? cells[li].textContent : ''}`) };
    }).filter((r) => r.name);
  }
  const rowFor = (name) => { const r = recallRows().find((x) => sameName(x.name, name)); return r ? r.row : null; };
  /** Shows the patient's row, using the page's Search box if it isn't on screen. */
  async function findRecallRow(name) {
    let row = rowFor(name); if (row) return row;
    const page = recallPage(); const box = page && page.querySelector('input.pat-name, input[placeholder="Search"]');
    if (!box) return null;
    const words = [...new Set(nameWords(name))].sort((a, b) => b.length - a.length).slice(0, 3); // last name is usually the longest
    for (const w of words) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, w);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
      row = await waitFor(() => rowFor(name), 1500); if (row) return row;
      const go = buttonIn(page, 'GO'); if (go) go.click();
      row = await waitFor(() => rowFor(name), 4000); if (row) return row;
    }
    return null;
  }
  function profileModal() {
    return [...document.querySelectorAll('app-patient-profile-modal clr-modal')].find((m) => !m.closest('app-note-modal')
      && !m.classList.contains('confirm-dialog') && visible(m.querySelector('.modal-dialog'))) || null;
  }
  function noteModal() {
    return [...document.querySelectorAll('app-note-modal clr-modal')].find((m) => !m.classList.contains('confirm-dialog')
      && visible(m.querySelector('.modal-dialog')) && m.querySelector('textarea')) || null;
  }
  const closeModal = (m) => { const x = m && m.querySelector('.modal-dialog button.close'); if (x) x.click(); };
  async function closeRecallWindows() {
    for (let i = 0; i < 2; i++) { closeModal(noteModal()); await sleep(150); closeModal(profileModal()); await sleep(150); }
  }
  /** Adds the note for one patient. Returns { ok, already, msg }. */
  async function addRecallNote(p, text) {
    await closeRecallWindows(); // never write into a window that's open for someone else
    const row = await findRecallRow(p.name);
    if (!row) return { ok: false, msg: `Couldn't find ${p.name} in the Recall Reminder list (check the Month / Year / Status filters), or skip them.` };
    row.scrollIntoView({ block: 'center' });
    const prof = [...row.querySelectorAll('button')].find((b) => b.querySelector('[shape="user"]'));
    if (!prof) return { ok: false, msg: 'Couldn\'t find the profile button on their row.' };
    prof.click();
    const pm = await waitFor(profileModal, 8000);
    if (!pm) return { ok: false, msg: 'Their profile didn\'t open; try again.' };
    const notesBtn = await waitFor(() => [...pm.querySelectorAll('button')].find((b) => clean(b.textContent) === 'Notes'), 5000);
    if (!notesBtn) return { ok: false, msg: 'Couldn\'t find the Notes button in their profile.' };
    notesBtn.click();
    const nm = await waitFor(noteModal, 8000);
    if (!nm) return { ok: false, msg: 'The notes window didn\'t open; try again.' };
    await sleep(400); // let the saved notes load
    const hasIt = () => [...nm.querySelectorAll('.note-text')].some((n) => clean(n.textContent).includes(text));
    if (hasIt()) { await closeRecallWindows(); return { ok: true, already: true }; }
    const box = nm.querySelector('textarea[placeholder="Note"]') || nm.querySelector('textarea');
    const add = buttonIn(nm, 'Add Note');
    if (!add) return { ok: false, msg: 'Couldn\'t find "Add Note" in the notes window; add it yourself.' };
    setBox(box, text); await sleep(100);
    add.click();
    if (!await waitFor(hasIt, 8000)) return { ok: false, msg: 'The note didn\'t show up in their notes; check the notes window (it\'s left open).' };
    await closeRecallWindows();
    return { ok: true };
  }
  const recallQueue = () => {
    const all = recall.list || [];
    return [...all.filter((p) => !recall.skipped.has(p.name)), ...all.filter((p) => recall.skipped.has(p.name))];
  };
  function fetchRecallList(force) {
    if (recall.busy || (!force && Date.now() - recall.at < (recall.list ? RECALL_POLL_MS : 5000))) return;
    recall.at = Date.now();
    chrome.runtime.sendMessage({ type: 'recall-pending' }, (r) => {
      void chrome.runtime.lastError;
      const before = JSON.stringify([recall.list, recall.error]);
      if (r && r.ok) { recall.list = r.patients || []; recall.error = ''; } else { recall.list = null; recall.error = (r && r.error) || 'no answer'; }
      if (!recall.busy && (force || JSON.stringify([recall.list, recall.error]) !== before)) drawRecallPanel(); // don't redraw under the user's typing
    });
  }
  function drawRecallPanel() {
    if (!recallPage() || !alive()) { if (recall.panel) { recall.panel.remove(); recall.panel = null; } return; }
    if (!recall.panel || !recall.panel.isConnected) {
      recall.panel = document.createElement('div');
      recall.panel.dataset.mecRecall = '1';
      recall.panel.style.cssText = `position:fixed;z-index:2147483646;left:16px;bottom:16px;width:320px;padding:12px 14px;border-radius:10px;
        font:13px system-ui,sans-serif;color:#1d2140;background:#fff;border:2px solid #3387c5;box-shadow:0 6px 20px rgba(0,0,0,.25)`;
      document.body.appendChild(recall.panel);
    }
    const panel = recall.panel; panel.textContent = '';
    const mk = (tag, css, text) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };
    const btn = (label, primary, fn) => { const b = mk('button', `font:600 13px system-ui,sans-serif;padding:6px 10px;border-radius:6px;cursor:pointer;border:1px solid #3387c5;${primary ? 'background:#3387c5;color:#fff' : 'background:#fff;color:#3387c5'}`, label); b.type = 'button'; b.disabled = recall.busy; b.addEventListener('click', fn); return b; };
    const head = mk('div', 'display:flex;justify-content:space-between;align-items:center;font-weight:700;color:#393c7f;margin-bottom:6px');
    const queue = recallQueue();
    const x = mk('button', 'border:0;background:none;font-size:18px;line-height:1;cursor:pointer;color:#6b6f9e', recall.hidden ? '+' : '–');
    x.type = 'button'; x.title = recall.hidden ? 'Show' : 'Hide';
    x.addEventListener('click', () => { recall.hidden = !recall.hidden; try { sessionStorage.setItem('mecRecallHidden', recall.hidden ? '1' : '0'); } catch { /* */ } drawRecallPanel(); });
    head.append(mk('span', '', recall.list ? `Recall notes – ${queue.length} to do` : 'Recall notes'), x);
    panel.append(head);
    if (recall.hidden) return;
    if (!recall.list) {
      panel.append(mk('div', 'color:#1d2140;margin-bottom:4px', 'Can\'t reach the Recall app.'));
      panel.append(mk('div', 'color:#c62828;font-size:12px;margin-bottom:6px', recall.error ? `Why: ${recall.error}.` : 'Checking\u2026'));
      panel.append(mk('div', 'color:#6b6f9e;font-size:12px;margin-bottom:8px;line-height:1.4',
        'The Recall app must be open on this same computer, and be the new version: its window shows "Chrome extension link: ready" under the totals. '
        + 'If you run it as an .exe, rebuild the .exe from the new recall_app.py.'));
      const row = mk('div', 'display:flex;justify-content:flex-end');
      row.append(btn('Check again', true, () => { recall.error = ''; drawRecallPanel(); fetchRecallList(true); }));
      panel.append(row);
      return;
    }
    if (!queue.length) {
      panel.append(mk('div', 'color:#2e7d5b;font-weight:600', 'Every texted patient has their "Recall sent" note ✓'));
    } else {
      const p = queue[0];
      panel.append(mk('div', 'font-size:16px;font-weight:700;margin:2px 0', p.name));
      panel.append(mk('div', 'color:#6b6f9e;margin-bottom:6px', p.sent ? `Texted ${p.sent}${recall.skipped.has(p.name) ? ' · skipped before' : ''}` : 'Text date not saved by the app; check the date'));
      const line = mk('label', 'display:flex;align-items:center;gap:6px;margin-bottom:8px');
      const date = mk('input', 'font:13px system-ui,sans-serif;padding:2px 4px'); date.type = 'date'; date.value = p.sent || isoDay();
      line.append(mk('span', '', 'Recall sent:'), date);
      panel.append(line);
      const row = mk('div', 'display:flex;gap:6px;justify-content:flex-end');
      row.append(btn('Skip', false, () => { recall.skipped.add(p.name); recall.status = `Skipped ${p.name}.`; recall.ok = true; drawRecallPanel(); }));
      row.append(btn(recall.busy ? 'Adding…' : 'Add note', true, async () => {
        if (recall.busy) return;
        const day = /^\d{4}-\d{2}-\d{2}$/.test(date.value) ? date.value : (p.sent || isoDay());
        recall.busy = true; recall.status = `Adding the note for ${p.name}…`; recall.ok = true; drawRecallPanel();
        let r;
        try { r = await addRecallNote(p, `Recall sent: ${day}`); } catch (e) { r = { ok: false, msg: String(e && e.message || e) }; }
        if (r.ok) {
          await new Promise((res) => chrome.runtime.sendMessage({ type: 'recall-noted', name: p.name, date: day }, (a) => { void chrome.runtime.lastError; if (!a || !a.ok) r.msg = 'Note added, but the Recall app didn\'t save that (is it still open?).'; res(); }));
          recall.list = (recall.list || []).filter((q) => q !== p); recall.skipped.delete(p.name);
          recall.status = r.msg || `${r.already ? 'Already had' : 'Added'} "Recall sent: ${day}" for ${p.name}.`; recall.ok = !r.msg;
        } else { recall.status = r.msg; recall.ok = false; }
        recall.busy = false; recall.at = Date.now(); drawRecallPanel();
        const next = recallQueue()[0];
        if (r.ok && next) findRecallRow(next.name).then((nr) => { if (nr) nr.scrollIntoView({ block: 'center' }); });
      }));
      panel.append(row);
    }
    if (recall.status) panel.append(mk('div', `margin-top:8px;font-size:12px;color:${recall.ok ? '#2e7d5b' : '#c62828'}`, recall.status));
  }
  setInterval(() => {
    if (!alive()) return;
    if (!recallPage()) { if (recall.panel) { recall.panel.remove(); recall.panel = null; } return; }
    if (!recall.panel || !recall.panel.isConnected) drawRecallPanel();
    fetchRecallList(false);
  }, 1000);

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!alive()) return false;
    if (msg && msg.type === 'get-selected') {
      const p = selectedPatient();
      if (p) { reply(p); return false; }
      if (window === window.top) setTimeout(() => reply(null), 150); // let a frame with a selection answer first
      return true;
    }
    if (msg && msg.type === 'tidy-name') { reply({ name: fullName(String(msg.text || '')) }); return false; }
    if (msg && msg.type === 'toast') { toast(msg.text, msg.ok !== false); return false; }
    if (msg && msg.type === 'rkt-check') {
      if (msg.retry) { rktOffered.clear(); rktLastAt = 0; }
      if (rktLast && rktLast.exam) { reply(rktLast); return false; }
      if (window !== window.top) return false;
      setTimeout(() => reply({ exam: false }), 200);
      return true;
    }
    // Popup's "eVisionCare API" check: can this tab call eVisionCare's API? (field names only)
    if (msg && msg.type === 'evc-api-test') {
      if (window !== window.top) return false;
      evcDashboard().then((rows) => reply({ ok: true, api: EVC_API, rows: rows.length, fields: typesOf(rows[0]) }),
        (e) => reply({ ok: false, api: EVC_API, error: e.message, code: e.code || '' }));
      return true;
    }
    if (msg && msg.type === 'checkout-name') { const c = doctorCheckout(); reply({ name: c ? c.name : '' }); return false; }
    // Popup's "Checkout Notes" check: is the Ready For Checkout window open here, and what did the portal say?
    if (msg && msg.type === 'checkout-check') {
      const c = doctorCheckout();
      if (msg.retry) { offeredNotes.clear(); lookups.clear(); lastLookup = null; }
      if (c) { reply({ window: true, name: c.name, lookup: lastLookup && lastLookup.name === c.name ? lastLookup : null }); return false; }
      if (window !== window.top) return false; // let the frame with the window answer
      setTimeout(() => reply({ window: false, notesLabel: [...document.querySelectorAll('label')].some((l) => /checkout notes/i.test(l.textContent)) }), 200);
      return true;
    }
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
