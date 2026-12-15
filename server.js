// Milton Eye Care Portal - local web server
// Plain Node.js (no external dependencies). Serves the static site from /public,
// exposes a small JSON API, and pushes live updates to every open browser via
// Server-Sent Events (SSE).
//
// PHIPA note: the day's patient list (full names and their
// requests) is kept in memory and, so it survives a crash or restart, in an
// encrypted file (data/patients.enc, see patient-store.js) until the owner's
// scheduled wipe. Other files: data/users.json (accounts with hashed
// passwords), products, settings and the audit log (no patient names).

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const auth = require('./auth');
const certs = require('./tls');
const audit = require('./audit');
const store = require('./patient-store');

const HOST = process.env.HOST || 'localhost';
// HTTPS is on unless HTTPS=0. HTTP_PORT (optional) redirects plain http:// visits.
const USE_HTTPS = process.env.HTTPS !== '0';
const HTTP_PORT = Number(process.env.HTTP_PORT) || 0;
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 64 * 1024;

// Shared secret the EVisionCare extension must send in the X-Extension-Token
// header. Uses EXTENSION_TOKEN if set; otherwise one is created on first start
// and kept in data/extension-token.txt, so it stays the same across restarts.
const TOKEN_FILE = path.join(__dirname, 'data', 'extension-token.txt');
function loadExtensionToken() {
  if (process.env.EXTENSION_TOKEN) return process.env.EXTENSION_TOKEN;
  try {
    const saved = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (saved) return saved;
  } catch { /* first start */ }
  const token = crypto.randomBytes(18).toString('base64url');
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(TOKEN_FILE, `${token}\n`, { mode: 0o600 });
  return token;
}
const EXTENSION_TOKEN = loadExtensionToken();

// ---------------------------------------------------------------------------
// Imaging catalogue (the single source of truth for what can be ordered)
// ---------------------------------------------------------------------------
const CATALOGUE = require('./public/js/catalogue.js');

const DESTINATIONS = CATALOGUE.destinations.map((d) => d.id);
const LOCATIONS = CATALOGUE.locations.map((l) => l.id);
const STATUSES = ['queued', 'in-progress'];

// ---------------------------------------------------------------------------
// In-memory state
// ---------------------------------------------------------------------------
/**
 * Patients come from the EVisionCare extension (see syncFromExtension).
 * @type {Map<string, {id:string, ref:string, name:string,
 *   addedAt:number, order:object|null, pendingRemoval:boolean}>}
 */
const patients = new Map();

// Queue order: every request gets an increasing position; reordering swaps them.
let nextPosition = 1;

function newId() {
  return crypto.randomBytes(8).toString('hex');
}

/**
 * The three kinds of request. Each has its own queue, and the staff flag
 * that works it (doctors can act on all of them).
 *   imaging:  patient.order     worked by 'tech'      (co-op, /tech)
 *   optical:  patient.optical   worked by 'optician'  (/optical)
 *   checkout: patient.checkout  worked by 'checkout'  (/checkout)
 */
const KINDS = {
  order: { field: 'order', staff: 'tech', audit: 'imaging', none: 'No imaging requested for this patient.' },
  optical: { field: 'optical', staff: 'optician', audit: 'optical', none: 'No optical request for this patient.' },
  checkout: { field: 'checkout', staff: 'checkout', audit: 'checkout', none: 'No checkout request for this patient.' },
};
// The parts of a ticket, in the order they're listed (each is in its own
// queue at the same time; see normalizeFlow).
const FLOW = ['order', 'optical', 'checkout'];
const STEP_LABEL = { order: 'Imaging', optical: 'Optician', checkout: 'Checkout' };
const destinationName = (id) => (CATALOGUE.destinations.find((d) => d.id === id) || {}).label || '';

/** A new or updated step: keeps its place, status and who started it if it already existed. */
function makeStep(clean, previous, user) {
  return {
    ...clean,
    doctor: user.displayName,
    status: previous ? previous.status : 'pending',
    ...(previous && previous.ackBy ? { ackBy: previous.ackBy, ackName: previous.ackName } : {}),
    ...(previous && previous.fromPrevious ? { fromPrevious: previous.fromPrevious } : {}),
    ...(previous && previous.afterImaging ? { afterImaging: previous.afterImaging } : {}),
    position: previous ? previous.position : null,
    requestedAt: previous ? previous.requestedAt : null,
    updatedAt: Date.now(),
  };
}

/** Puts a waiting step into its queue (end of the line, timed from now). */
function activate(step) {
  step.status = 'queued';
  step.position = nextPosition++;
  step.requestedAt = Date.now();
  step.updatedAt = Date.now();
}

/**
 * Keeps a patient's steps in flow order: the first step present is in its
 * queue; later steps that haven't started wait as 'pending'.
 * Returns the step that was just put into a queue, if any.
 */
function normalizeFlow(p) {
  // Every part of a ticket goes to its own queue straight away (no waiting
  // for an earlier step), so departments can take the patient in any order.
  // Steps saved by an older version as "pending" join their queue now.
  const activated = [];
  for (const field of FLOW) {
    const step = p[field];
    if (step && step.status === 'pending') { activate(step); activated.push(field); }
  }
  if (activated.length) p.hold = null;
  return activated;
}

/**
 * Where the patient goes after this step: the ticket's next step
 * ("Optician", "Checkout"); after imaging with nothing else on the ticket,
 * "See after" / "Waiting room" (back to the doctor, ticket stays open).
 */
function flowNext(p, field) {
  // Only imaging has a "next": the doctor's choice (See after / Waiting room).
  return field === 'order' ? destinationName(p.after) : '';
}
const withNext = (p, field) => (p[field] ? { ...p[field], next: flowNext(p, field) } : p[field]);

const hasRequest = (p) => !!(p.order || p.optical || p.checkout);
// Patients added by hand ("New patient", e.g. when the extension is down)
// have `manual: true`. One sent only to optical (no doctor chosen) belongs to
// no doctor: it appears in the queues but not in any doctor's own list.
const NO_DOCTOR = '__none__';
const { hasRole } = auth;

/** A hand-added patient's name from { firstName, lastName }, tidied like eVisionCare names ("jane doe" -> "Jane Doe"; "McDonald" kept). */
function manualName(body) {
  const first = cleanText(body.firstName, 40).replace(/[^\p{L}\p{M}' -]/gu, '').trim();
  const last = cleanText(body.lastName, 40).replace(/[^\p{L}\p{M}' -]/gu, '').trim();
  if (!first || !last) return { error: 'Enter the patient\'s first and last name.' };
  const tidy = (w) => (w !== w.toLowerCase() && w !== w.toUpperCase()
    ? w : w.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase()));
  return { first: tidy(first), last: tidy(last), name: `${tidy(first)} ${tidy(last)}`.replace(/\s+/g, ' ') };
}

/** Done with: no open requests, and either gone from eVisionCare or an optical-only new patient. */
const removable = (p) => !hasRequest(p) && !p.desk && (p.pendingRemoval || (p.manual && p.doctorUsername === NO_DOCTOR));

// ---------------------------------------------------------------------------
// Saved patient list and the scheduled wipe (owner sets the time)
// ---------------------------------------------------------------------------
let settings = store.loadSettings();
// eVisionCare rows wiped recently (one-way fingerprints -> until when). An
// eVisionCare page left open would otherwise send them straight back.
let blockedRefs = {};
const BLOCK_AFTER_WIPE_MS = 12 * 3600 * 1000;

function persistNow() {
  saveTimer = null;
  try {
    store.save({ v: 1, savedAt: Date.now(), nextPosition, blockedRefs, patients: [...patients.values()], doneLog, closedRefs: [...closedRefs] });
  } catch (err) {
    console.error('Could not save the patient list:', err.message);
  }
}
let saveTimer = null;
/** Saves soon (changes often come in bursts). */
function persistSoon() {
  if (!saveTimer) saveTimer = setTimeout(persistNow, 200);
}

/** Clears every patient (and their requests). `reason`: scheduled, missed (server was off) or manual. */
function wipePatients(reason, username = 'system') {
  const count = patients.size;
  const until = Date.now() + BLOCK_AFTER_WIPE_MS;
  for (const p of patients.values()) if (!p.manual) for (const r of (Array.isArray(p.refs) && p.refs.length ? p.refs : [p.ref])) blockedRefs[store.refHash(r)] = until;
  patients.clear();
  doneLog = [];
  closedRefs.clear();
  // End of the day: everyone shows as offline until they tick their name again.
  if (onDuty.size) { onDuty.clear(); saveOnDuty(); }
  settings.nextWipeAt = store.nextDaily(settings.wipeTime);
  store.saveSettings(settings);
  audit.log('patients.wiped', { user: username, details: { reason, patients: count } });
  persistNow();
  broadcast();
}

function isBlocked(ref) {
  const until = blockedRefs[store.refHash(ref)];
  return !!until && until > Date.now();
}

/** On start: bring back the saved list, unless a wipe was due while the server was off. */
function restorePatients() {
  const saved = store.load();
  if (saved) {
    nextPosition = Math.max(nextPosition, saved.nextPosition || 1);
    blockedRefs = Object.fromEntries(Object.entries(saved.blockedRefs || {}).filter(([, t]) => t > Date.now()));
    for (const p of saved.patients || []) { normalizeFlow(p); patients.set(p.id, p); }
    doneLog = Array.isArray(saved.doneLog) ? saved.doneLog : [];
    for (const [r, src] of Array.isArray(saved.closedRefs) ? saved.closedRefs : []) closedRefs.set(r, src);
  }
  if (Date.now() >= settings.nextWipeAt) {
    wipePatients('missed');
  } else if (patients.size) {
    audit.log('patients.restored', { user: 'system', details: { patients: patients.size } });
  }
}

setInterval(() => {
  if (Date.now() >= settings.nextWipeAt) wipePatients('scheduled');
  // forget old wipe fingerprints
  for (const [h, t] of Object.entries(blockedRefs)) if (t <= Date.now()) delete blockedRefs[h];
}, 20 * 1000).unref();

/** May this user make requests for this patient? (their doctor, or anyone for unassigned) */
function canEdit(user, patient) {
  // Rep appointments are for co-op, not any doctor's list.
  return hasRole(user, 'doctor') && !patient.rep && (!patient.doctorUsername || patient.doctorUsername === user.username);
}

/** Who can see a queue can also take someone out of it (e.g. sent there by mistake). */
const canSeeQueue = (user, kind) => hasRole(user, 'doctor') || hasRole(user, KINDS[kind].staff) || (hasRole(user, 'tech') && kind === 'optical');

/** May this user acknowledge / complete / reorder this kind of request? */
const canWork = (user, kind) => hasRole(user, 'doctor') || hasRole(user, KINDS[kind].staff);

/**
 * The opticians (names from the Owner page), and for each: online (ticked as
 * working on the optical page) and the patients they've started (= busy).
 */
// ---- eVisionCare extension version (pages warn if an old one is sending)
const MIN_EXTENSION_VERSION = '0.9.1'; // 0.9.0: same ids on every computer; 0.9.1: Rep also from App Type
// Every computer running the extension ("source"): its latest list and version.
// { [sourceId]: { refs: Set, version, outdated, at } }. Memory only.
const extSources = new Map();
const SOURCE_TTL_MS = Number(process.env.EXT_SOURCE_TTL_MS) || 10 * 60 * 1000; // a computer that hasn't sent for this long no longer counts
const activeSources = () => [...extSources.values()].filter((x) => Date.now() - x.at < SOURCE_TTL_MS);
const versionBelow = (v, min) => {
  const a = String(v).split('.').map(Number);
  const b = min.split('.').map(Number);
  if (a.some(Number.isNaN)) return true; // no version sent = an old one
  for (let i = 0; i < b.length; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) < b[i];
  return false;
};
// Outdated = an old version sent a list in the last 10 minutes.
// Outdated = any computer with an old version has sent a list in the last 10 minutes.
const outdatedSource = () => activeSources().find((x) => x.outdated) || null;
const extensionOutdated = () => !!outdatedSource();

function opticianStatus() {
  return productDb.opticians.map((o) => ({
    id: o.id,
    name: o.name,
    online: onDuty.has(o.id),
    with: [...patients.values()]
      .filter((p) => p.optical && p.optical.status === 'in-progress' && p.optical.ackBy === o.id)
      .map((p) => p.name),
  }));
}

// Who is working today: ticked on the optical page. Kept in data/on-duty.json
// (staff first names' ids only) and cleared at the daily wipe.
const ON_DUTY_FILE = path.join(__dirname, 'data', 'on-duty.json');
let onDuty = new Set();
try { onDuty = new Set(JSON.parse(fs.readFileSync(ON_DUTY_FILE, 'utf8')).onDuty || []); } catch { /* none yet */ }
function saveOnDuty() {
  fs.mkdirSync(path.dirname(ON_DUTY_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${ON_DUTY_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ onDuty: [...onDuty] }), { mode: 0o600 });
  fs.renameSync(tmp, ON_DUTY_FILE);
}

/**
 * What a given user is allowed to see (each flag gets only what it needs;
 * someone with several flags gets the combination):
 * - doctors:   their own patients, unassigned patients, and every queue
 * - co-op:     the imaging queue, the optical queue (to view), and every patient with where they are in their ticket
 * - optician:  the optical queue, plus patients still in imaging who are
 *              coming to the optician next (no imaging test details)
 * - checkout:  the checkout queue, plus patients still in imaging who are
 *              coming to checkout next
 */
// ---- Sent today: every completed queue step (imaging, optical, checkout),
// newest first, so each queue can show who has already been through it.
// Saved with the patient list and cleared at the daily wipe.
let doneLog = [];
const DONE_MAX = 400;

/** The patient's doctor as shown in the portal ("Dr. Khan"), or '' if none. */
function doctorNameOf(p) {
  const d = p.doctorUsername && p.doctorUsername !== NO_DOCTOR ? auth.accountsWithRole('doctor').find((x) => x.username === p.doctorUsername) : null;
  return d ? d.displayName : '';
}

/** Where a patient is in each queue (status only, no details), for every department's cards. */
function elsewhereOf(p) {
  const st = (step) => (step ? { status: step.status, by: step.status === 'in-progress' ? step.ackName || null : null } : null);
  return { order: st(p.order), optical: st(p.optical), checkout: st(p.checkout), hold: p.hold ? p.hold.to : null };
}

/** The "sent today" entries this user may see, by queue. */
function sentFor(user) {
  const kinds = hasRole(user, 'doctor') ? FLOW
    : FLOW.filter((f) => hasRole(user, KINDS[f].staff) || (f === 'optical' && hasRole(user, 'tech'))); // co-op views optical too
  // (`removed` is the server's own copy for Undo; pages don't need it.)
  return Object.fromEntries(kinds.map((k) => [k, doneLog.filter((d) => d.kind === k).map(({ removed, ...d }) => d)]));
}

function snapshotFor(user) {
  const all = [...patients.values()];
  const extras = {
    sent: sentFor(user),
    opticians: opticianStatus(),
    products: productDb.products,
    samples: productDb.samples,
    doctors: auth.accountsWithRole('doctor').map((d) => ({ username: d.username, name: d.displayName, color: d.color })),
    extensionWarning: extensionOutdated() ? { version: outdatedSource().version, need: MIN_EXTENSION_VERSION, computer: outdatedSource().ip || '' } : null,
  };
  if (hasRole(user, 'doctor')) {
    return {
      ...extras,
      patients: all.filter((p) => hasRequest(p) || canEdit(user, p)).map((p) => ({
        id: p.id,
        name: p.name,
        location: p.location,
        doctorName: doctorNameOf(p),
        addedAt: p.addedAt,
        order: withNext(p, 'order'),
        optical: withNext(p, 'optical'),
        checkout: withNext(p, 'checkout'),
        after: p.after || null,
        hold: p.hold || null,
        pendingRemoval: p.pendingRemoval,
        manual: !!p.manual,
        sortKey: p.sortKey,
        editable: canEdit(user, p),
        unassigned: !p.doctorUsername,
      })),
    };
  }
  // Staff: build each patient from the parts this account's flags allow.
  const seen = new Map();
  const add = (p, part) => {
    const row = seen.get(p.id) || { id: p.id, name: p.name, location: p.location, doctorName: doctorNameOf(p), elsewhere: elsewhereOf(p) };
    Object.assign(row, part);
    seen.set(p.id, row);
  };
  // Where a waiting patient is right now (status only, no details).
  const statusOf = (step) => (step ? { status: step.status, doctor: step.doctor } : null);
  // When the ticket is booked for (minutes after midnight): the earliest imaging time, if every
  // test has one (or the patient is "Not here yet"); else null. For the optician / checkout
  // pages' repeat reminders, which don't see imaging times.
  const laterAtOf = (p) => {
    const tests = p.order && p.order.status === 'queued' ? p.order.sections.flatMap((s) => s.tests) : [];
    const timed = tests.filter((t) => t.time);
    if (!timed.length || (timed.length < tests.length && p.location !== 'not-here')) return null;
    return Math.min(...timed.map((t) => { const [h, m] = t.time.split(':').map(Number); return h * 60 + m; }));
  };
  const doctorNames = Object.fromEntries(auth.accountsWithRole('doctor').map((d) => [d.username, d.displayName]));
  for (const p of all) {
    if (hasRole(user, 'tech')) {
      // Co-op sees every patient (to send them to dispensary or the checkout
      // desk), with where they are in their ticket but not the details.
      add(p, {
        listed: true,
        rep: !!p.rep,
        // to edit a hand-added patient
        ...(p.manual ? {
          firstName: p.firstName || p.name.split(' ')[0], lastName: p.lastName || p.name.split(' ').slice(1).join(' '),
          doctorUser: p.doctorUsername !== NO_DOCTOR ? p.doctorUsername : '',
        } : {}),
        doctorName: doctorNames[p.doctorUsername] || p.evcDoctor || '',
        manual: !!p.manual,
        sortKey: p.sortKey,
        addedAt: p.addedAt,
        steps: { imaging: p.order ? p.order.status : null, optical: p.optical ? p.optical.status : null, checkout: p.checkout ? p.checkout.status : null },
        desk: p.desk || null,
      });
      if (p.order) add(p, { order: withNext(p, 'order') });
      // ...and the optical queue (to view, like the doctor page)
      if (p.optical) add(p, { optical: withNext(p, 'optical') });
    }
    if (hasRole(user, 'checkout') && p.desk) add(p, { desk: p.desk });
    if (hasRole(user, 'optician') && p.optical) {
      add(p, { optical: withNext(p, 'optical'), imaging: statusOf(p.order), held: !!p.hold, afterImaging: p.after || null, laterAt: laterAtOf(p) });
    }
    if (hasRole(user, 'checkout') && p.checkout) {
      add(p, { checkout: withNext(p, 'checkout'), imaging: statusOf(p.order), opticalStep: statusOf(p.optical), held: !!p.hold, afterImaging: p.after || null, laterAt: laterAtOf(p) });
    }
  }
  return { ...extras, patients: [...seen.values()] };
}

// ---------------------------------------------------------------------------
// Products and samples (Checkout / Retail dropdowns), managed by the owner.
// Kept in data/products.json (names only, no patient data).
// ---------------------------------------------------------------------------
const PRODUCTS_FILE = path.join(__dirname, 'data', 'products.json');
// `opticians`: the optician first names (one shared optician login; each
// person picks their name when they start a patient).
const DEFAULT_OPTICIANS = ['Charlotte', 'Kennedy', 'Maureen', 'Shelonda'];
let productDb = { products: [], samples: [] };
try {
  productDb = { products: [], samples: [], ...JSON.parse(fs.readFileSync(PRODUCTS_FILE, 'utf8')) };
} catch { /* first start */ }
if (!Array.isArray(productDb.opticians)) {
  productDb.opticians = DEFAULT_OPTICIANS.map((name) => ({ id: crypto.randomBytes(8).toString('hex'), name }));
}
const LIST_MAX = { products: 80, samples: 80, opticians: 30 };
/** Alphabetical, ignoring upper/lower case ("apple" before "Banana"). */
const sortByName = (arr) => arr.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }));
sortByName(productDb.products);
sortByName(productDb.samples);
sortByName(productDb.opticians);

function saveProducts() {
  fs.mkdirSync(path.dirname(PRODUCTS_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${PRODUCTS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(productDb, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, PRODUCTS_FILE);
}

/**
 * Applies a full patient list sent by the extension.
 * - New patients are added, existing ones get their name/case status refreshed.
 * - Patients no longer in the list are dropped, unless they still have an
 *   imaging request waiting or in progress (they stay until it is completed).
 * Returns true if anything changed.
 */
/**
 * What was requested, for the audit log: test types, times and destination.
 * Free-text instructions are not copied (they could contain health details);
 * the log only notes that there were some.
 */
function orderSummary(order) {
  if (!order) return null;
  const tests = [];
  for (const sec of order.sections) {
    const def = CATALOGUE.sections.find((s) => s.id === sec.id);
    for (const t of sec.tests) {
      const tdef = def.tests.find((x) => x.id === t.id);
      const opts = (tdef.groups || []).map((g) => g.choices.find((c) => c.id === t.options[g.id]).label);
      tests.push(`${def.title} ${[tdef.label, ...opts].join(' ')}${t.time ? ` @ ${t.time}` : ''}`);
    }
    if (sec.notes) tests.push(`${def.title} written instructions`);
    if (sec.trialLens) tests.push(`${def.title} trial lens`);
  }
  return { tests, destination: order.destination };
}

/** Turns an untrusted optical request into a clean one (catalogue items only). */
function sanitizeOptical(raw, list = CATALOGUE.optical.items) {
  if (!raw || typeof raw !== 'object') throw new Error('Optical request is missing.');
  const items = [];
  for (const item of list) {
    const r = (raw.items || {})[item.id];
    if (!r || r.selected !== true) continue;
    if (item.choices) {
      const chosen = item.choices.filter((c) => r.choices && r.choices[c.id] === true).map((c) => c.id);
      if (!chosen.length) {
        throw new Error(`For ${item.label}, tick ${item.choices.map((c) => c.label.toLowerCase()).join(' and/or ')}.`);
      }
      items.push({ id: item.id, choices: chosen, detail: cleanText(r.detail, 300) });
      continue;
    }
    const detail = cleanText(r.detail, 300);
    if (item.note && !detail) throw new Error(`For ${item.label}, add a note.`);
    items.push({ id: item.id, detail });
  }
  const notes = cleanText(raw.notes, 500);
  if (!items.length && !notes) throw new Error('Tick at least one optical option or add a note.');
  return { items, notes };
}

/** For the audit log: which optical items, never the typed details (health info). */
function opticalSummary(optical) {
  if (!optical) return null;
  const def = (id) => [...CATALOGUE.optical.items, ...CATALOGUE.optical.quickItems].find((i) => i.id === id);
  const name = (i) => {
    const d = def(i.id);
    if (!i.choices) return d.label;
    return `${d.label} (${i.choices.map((c) => d.choices.find((x) => x.id === c).label).join(', ')})`;
  };
  return { items: optical.items.map(name), notes: !!optical.notes, fromPrevious: optical.fromPrevious || null, newPatient: !!optical.newPatient };
}

/** Turns an untrusted checkout request into a clean one (products from the owner's lists). */
function sanitizeCheckout(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Checkout request is missing.');
  const items = [];
  for (const item of CATALOGUE.checkout.items) {
    const r = (raw.items || {})[item.id];
    if (!r || r.selected !== true) continue;
    const detail = cleanText(r.detail, 300);
    if (item.type === 'followup') {
      const F = CATALOGUE.checkout.followup;
      const when = F.when.some((w) => w.id === r.when) ? r.when : '';
      const pick = (opts, chosen) => opts.filter((o) => Array.isArray(chosen) && chosen.includes(o.id)).map((o) => o.id);
      const reasons = pick(F.reasons, r.reasons);
      const paperwork = pick(F.paperwork, r.paperwork);
      if (!when && !reasons.length && !paperwork.length && !detail) {
        throw new Error('For Follow-up, choose when, a reason, paperwork, or add a note.');
      }
      // "Other" in a group needs its custom text.
      const other = {};
      for (const [key, title, chosen] of [['when', 'When', when === 'other'], ['reasons', 'Reason', reasons.includes('other')], ['paperwork', 'Paperwork', paperwork.includes('other')]]) {
        if (!chosen) continue;
        other[key] = cleanText(r.other && r.other[key], F.otherMax);
        if (!other[key]) throw new Error(`For Follow-up, describe the "Other" ${title.toLowerCase()}.`);
      }
      // More recalls (when + reasons each), after the first. Not with "None (no follow-up)".
      const more = [];
      const noneChosen = F.when.some((w) => w.button && w.id === when);
      for (const [n, m] of (noneChosen || !Array.isArray(r.more) ? [] : r.more.slice(0, F.moreMax)).entries()) {
        if (!m || typeof m !== 'object') continue;
        const mWhen = F.when.some((w) => w.id === m.when && !w.button) ? m.when : '';
        const mReasons = pick(F.reasons, m.reasons);
        if (!mWhen && !mReasons.length) continue; // left empty: ignored
        const mOther = {};
        for (const [key, title, chosen] of [['when', 'when', mWhen === 'other'], ['reasons', 'reason', mReasons.includes('other')]]) {
          if (!chosen) continue;
          mOther[key] = cleanText(m.other && m.other[key], F.otherMax);
          if (!mOther[key]) throw new Error(`For Follow-up recall ${n + 2}, describe the "Other" ${title}.`);
        }
        more.push({ when: mWhen, reasons: mReasons, other: mOther });
      }
      items.push({ id: item.id, when, reasons, paperwork, other, ...(more.length ? { more } : {}), detail });
      continue;
    }
    // Several products / samples per item (each once), from the owner's list.
    const ids = Array.isArray(r.productIds) ? r.productIds : [r.productId];
    const products = [];
    for (const id of ids.slice(0, 50)) {
      const found = productDb[item.list].find((x) => x.id === id);
      if (found && !products.some((x) => x.id === found.id)) products.push({ id: found.id, name: found.name });
    }
    if (!products.length && !detail) throw new Error(`For ${item.label}, choose one from the list or add a note.`);
    items.push({ id: item.id, products, detail });
  }
  if (!items.length) throw new Error('Tick Retail product, Samples and/or Follow-up.');
  return { items };
}

function checkoutSummary(c) {
  if (!c) return null;
  const label = (id) => CATALOGUE.checkout.items.find((i) => i.id === id).label;
  const F = CATALOGUE.checkout.followup;
  const names = (opts, ids) => (ids || []).map((id) => opts.find((o) => o.id === id).label);
  // Option names only (from the lists); typed notes are never copied.
  const text = (i) => {
    if (i.id === 'followup') {
      const recall = (x) => [x.when ? F.when.find((w) => w.id === x.when).label : '', ...names(F.reasons, x.reasons)];
      return `Follow-up: ${[...recall(i), ...(i.more || []).flatMap(recall), ...names(F.paperwork, i.paperwork)].filter(Boolean).join(', ')}`;
    }
    const productList = (i.products || []).map((x) => x.name).join(', ');
    return `${label(i.id)}${productList ? `: ${productList}` : ''}`;
  };
  return { items: c.items.map(text), fromPrevious: c.fromPrevious || null };
}

const clientIp = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');

/**
 * Several computers can run the extension. Each sends the patients it knows
 * about; the portal keeps each computer's latest list and uses them all:
 * - a patient is on the list while any computer has listed them in the last
 *   10 minutes (SOURCE_TTL_MS);
 * - "closed" (e.g. Closed in eVisionCare, from any computer) takes them off,
 *   and other computers' older lists can't bring them back. If the computer
 *   that saw them closed later lists them again, they're back (reopened).
 * Right after the portal starts, nobody is removed for a couple of minutes,
 * so every computer has time to send its list.
 */
const closedRefs = new Map(); // ref -> source that saw it closed (today; cleared at the wipe)
const SERVER_STARTED = Date.now();
const START_GRACE_MS = process.env.EXT_START_GRACE_MS !== undefined ? Number(process.env.EXT_START_GRACE_MS) : 150 * 1000;

/**
 * One eVisionCare visit can reach the portal under more than one id (e.g. an
 * older copy of the extension still running, which makes its own ids). The
 * same full name + doctor + appointment time is the same visit: those ids
 * become aliases of one patient (p.refs) instead of a second copy.
 */
const refsOf = (p) => (Array.isArray(p.refs) && p.refs.length ? p.refs : [p.ref]);
const visitKey = (name, evcDoctor, sortKey) => (typeof sortKey === 'number'
  ? `${String(name).toLowerCase()}|${String(evcDoctor || '').toLowerCase()}|${Math.floor(sortKey / 1000)}` : null);

/** Merges copies of the same visit already on the list (keeps the one with tickets). */
function mergeDuplicateVisits() {
  const groups = new Map();
  for (const p of patients.values()) {
    if (p.manual) continue;
    const k = visitKey(p.name, p.evcDoctor, p.sortKey);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const merged = [];
  for (const copies of groups.values()) {
    if (copies.length < 2) continue;
    const busy = (p) => hasRequest(p) || !!p.desk || !!p.hold;
    copies.sort((a, b) => busy(b) - busy(a) || a.addedAt - b.addedAt);
    const keep = copies[0];
    for (const dup of copies.slice(1)) {
      if (busy(dup)) continue; // both have something open: leave them for a person to sort out
      keep.refs = [...new Set([...refsOf(keep), ...refsOf(dup)])];
      patients.delete(dup.id);
      merged.push(dup.id);
    }
  }
  if (merged.length) audit.log('patients.merged-duplicates', { user: 'system', details: { patients: merged } });
  return merged.length > 0;
}

function syncFromExtension(list, { source = 'default', version = '', closed = [], ip = '' } = {}) {
  if (!Array.isArray(list)) throw Object.assign(new Error('Expected { patients: [...] }.'), { status: 400 });
  if (list.length > 500) throw Object.assign(new Error('Too many patients.'), { status: 413 });

  const byRef = new Map();
  for (const p of patients.values()) for (const r of refsOf(p)) byRef.set(r, p);
  const seen = new Set();
  let changed = false;
  const added = [];
  const removed = [];

  // Closed rows this computer saw (refs only).
  for (const ref of (Array.isArray(closed) ? closed : []).slice(0, 1000)) {
    const r = cleanText(ref, 100);
    if (r) closedRefs.set(r, source);
  }

  for (const raw of list) {
    const name = cleanText(raw && raw.name, 80);
    if (!name) continue;
    const ref = cleanText(raw.ref, 100) || `name:${name.toLowerCase()}`;
    if (seen.has(ref)) continue;
    if (closedRefs.has(ref)) {
      // Reopened, seen by the same computer that saw it closed: back on the list.
      if (closedRefs.get(ref) === source) closedRefs.delete(ref);
      else continue; // another computer's older list: still closed
    }
    seen.add(ref);
    if (isBlocked(ref)) continue; // wiped recently: don't bring it back

    // Match eVisionCare's "Dr Name" column (e.g. "Dr. Keren") to an account.
    const evcDoctor = cleanText(raw.doctor, 60);
    const doctorUsername = auth.doctorFor(evcDoctor);

    // Position in eVisionCare's list (appointment time), so the portal shows the same order.
    const sortKey = Number.isFinite(Number(raw.sortKey)) && raw.sortKey !== null ? Number(raw.sortKey) : null;
    const rep = raw.rep === true; // Rep appointment: co-op only

    let existing = byRef.get(ref);
    if (!existing) {
      // Added earlier with the extension's "Add to portal", now on eVisionCare's
      // list too: the same patient (keeps any tickets), not a second copy.
      const added = [...patients.values()].find((p) => p.manual && p.addedFrom === 'extension' && p.name.toLowerCase() === name.toLowerCase());
      if (added) {
        byRef.delete(added.ref);
        added.ref = ref;
        added.refs = [ref];
        added.manual = false;
        byRef.set(ref, added);
        existing = added;
        changed = true;
      }
    }
    if (!existing) {
      // The same visit under another id (e.g. from an older extension): an alias, not a copy.
      const key = visitKey(name, evcDoctor, sortKey);
      const same = key && [...patients.values()].find((p) => !p.manual && visitKey(p.name, p.evcDoctor, p.sortKey) === key);
      if (same) {
        same.refs = [...new Set([...refsOf(same), ref])];
        byRef.set(ref, same);
        existing = same;
      }
    }
    if (existing) {
      existing.evcDoctor = evcDoctor;
      if (existing.name !== name || existing.doctorUsername !== doctorUsername || existing.sortKey !== sortKey || !!existing.rep !== rep) {
        existing.name = name;
        existing.doctorUsername = doctorUsername;
        existing.sortKey = sortKey;
        existing.rep = rep;
        changed = true;
      }
    } else {
      const patient = {
        id: newId(), ref, name, evcDoctor, doctorUsername, sortKey, rep, addedAt: Date.now(),
        order: null, optical: null, checkout: null, pendingRemoval: false,
      };
      patients.set(patient.id, patient);
      added.push(patient.id);
      changed = true;
    }
  }

  // This computer's list replaces only its own earlier list.
  extSources.set(source, { refs: seen, version, ip, outdated: versionBelow(version || 'old', MIN_EXTENSION_VERSION), at: Date.now() });
  const present = new Set();
  for (const src of activeSources()) for (const r of src.refs) present.add(r);
  const settling = Date.now() - SERVER_STARTED < START_GRACE_MS;
  if (mergeDuplicateVisits()) changed = true;

  for (const p of patients.values()) {
    if (p.manual) continue; // added by hand: not in eVisionCare, kept for the day
    const ids = refsOf(p);
    const isClosed = ids.some((r) => closedRefs.has(r));
    if (!isClosed && settling) continue; // just started: wait for every computer to report
    const gone = isClosed || !ids.some((r) => present.has(r));
    if (gone && !hasRequest(p) && !p.desk) { // (a checkout-desk message also keeps them)
      patients.delete(p.id);
      removed.push(p.id);
      changed = true;
    } else if (p.pendingRemoval !== gone) {
      p.pendingRemoval = gone; // left EVisionCare but a request is still open
      changed = true;
    }
  }
  if (added.length) audit.log('patients.received', { user: 'evisioncare-extension', details: { patients: added } });
  if (removed.length) audit.log('patients.discarded', { user: 'evisioncare-extension', details: { patients: removed } });
  return changed;
}

/**
 * After the owner changes accounts: re-match patients to doctors (names or
 * eVisionCare names may have changed) and follow any username change.
 */
function accountsChanged(oldUsername, newUsername) {
  const doctors = auth.accountsWithRole('doctor').map((d) => d.username);
  for (const p of patients.values()) {
    if (oldUsername && p.doctorUsername === oldUsername) p.doctorUsername = newUsername;
    for (const field of ['order', 'optical', 'checkout']) {
      if (oldUsername && p[field] && p[field].ackBy === oldUsername) p[field].ackBy = newUsername;
    }
    if (p.manual) {
      // Added by hand: keep their doctor unless that account is no longer a doctor.
      if (p.doctorUsername !== NO_DOCTOR && !doctors.includes(p.doctorUsername)) p.doctorUsername = null;
    } else {
      p.doctorUsername = auth.doctorFor(p.evcDoctor) || (p.evcDoctor ? null : p.doctorUsername);
    }
  }
  broadcast();
}

function tokenMatches(value) {
  const a = Buffer.from(String(value || ''));
  const b = Buffer.from(EXTENSION_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Live updates (SSE)
// ---------------------------------------------------------------------------
const clients = new Map(); // response -> session token

/** Sends each open browser the state that its user is allowed to see (and saves the list). */
function broadcast() {
  persistSoon();
  for (const [res, token] of clients) {
    const user = auth.userForToken(token);
    if (!user) {
      res.end();
      clients.delete(res);
      continue;
    }
    res.write(`data: ${JSON.stringify(snapshotFor(user))}\n\n`);
  }
}

/** Closes the live streams belonging to the given (ended) sessions. */
function closeStreams(tokens) {
  const ended = new Set(tokens);
  for (const [res, token] of clients) {
    if (ended.has(token)) {
      res.end();
      clients.delete(res);
    }
  }
}

// Keep idle connections alive through proxies.
setInterval(() => {
  for (const res of clients.keys()) res.write(': ping\n\n');
}, 25000).unref();

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function cleanTime(value) {
  return typeof value === 'string' && TIME_RE.test(value) ? value : '';
}

/**
 * A checkout request as lines for eVisionCare's "Checkout Notes":
 * "Retail: Artificial tears, Omega-3 capsules - 2 bottles", "Samples: ...",
 * "Follow-up: 1 year - Full exam, Dilation - Paperwork: Release Rx".
 * `recall` is the follow-up's when + reasons (ids), for the extension to add an eVisionCare recall.
 */
function checkoutNoteLines(checkout) {
  const F = CATALOGUE.checkout.followup;
  const lines = [];
  let recall = null;
  let recalls = [];
  for (const it of checkout.items || []) {
    if (it.id === 'retail' || it.id === 'samples') {
      const names = (it.products || []).map((x) => x.name).concat(it.productName ? [it.productName] : []);
      const text = [names.join(', '), it.detail].filter(Boolean).join(' - ');
      if (text) lines.push(`${it.id === 'retail' ? 'Retail' : 'Samples'}: ${text}`);
    } else if (it.id === 'followup') {
      const other = it.other || {};
      const label = (opts, id, k) => (id === 'other' && other[k] ? other[k] : ((opts.find((o) => o.id === id) || { label: id }).text || (opts.find((o) => o.id === id) || { label: id }).label));
      // Each recall: "1 year - Full exam, Dilation" ("Other" shows that recall's own words).
      const recallText = (x) => {
        const o = x.other || {};
        const lab = (opts, id, k) => (id === 'other' && o[k] ? o[k] : label(opts, id, k));
        return [x.when ? lab(F.when, x.when, 'when') : '', (x.reasons || []).map((id) => lab(F.reasons, id, 'reasons')).join(', ')].filter(Boolean).join(' - ');
      };
      const recallsText = [it, ...(it.more || [])].map(recallText).filter(Boolean).join('; ');
      const paperwork = (it.paperwork || []).map((id) => label(F.paperwork, id, 'paperwork')).join(', ');
      const text = [recallsText, paperwork ? `Paperwork: ${paperwork}` : '', it.detail].filter(Boolean).join(' - ');
      if (text) lines.push(`Follow-up: ${text}`);
      // For the extension: when + reasons of each recall. whenLabel: "1 year", or the doctor's own words
      // for an "Other" time ("2 weeks"). reasonLabels: "CL2", or the doctor's
      // own words for "Other" (for a custom recall name). `recall` is the first (older extensions).
      const forExt = (x) => {
        const o = x.other || {};
        const whenLabel = !x.when ? '' : x.when === 'other' ? (o.when || '') : label(F.when, x.when, 'when');
        return { when: x.when || '', whenLabel, reasons: x.reasons || [], reasonLabels: (x.reasons || []).map((id) => (id === 'other' && o.reasons ? o.reasons : label(F.reasons, id, 'reasons'))) };
      };
      recalls = [it, ...(it.more || [])].map(forExt);
      recall = recalls[0];
    }
  }
  return { lines, recall, recalls };
}

/**
 * VF trial lens: { od: {sph, cyl, axis}, os: {...} } with each value checked
 * and written the usual way ("+1.25", "-0.50", "90"); "pl"/"plano" = 0.
 * Returns null when nothing was filled in. Throws a readable error otherwise.
 */
function cleanTrialLens(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const power = (v, what) => {
    let t = typeof v === 'string' ? v.trim().replace(/\s+/g, '').replace(/[\u2212\u2013]/g, '-') : (typeof v === 'number' ? String(v) : '');
    if (!t) return '';
    if (/^(pl|plano)$/i.test(t)) t = '0';
    if (!/^[+-]?(\d{1,2}(\.\d{0,2})?|\.\d{1,2})$/.test(t)) throw new Error(`${what}: enter a number like -2.25 or +1.50.`);
    const n = Number(t);
    if (Math.abs(n) > 30 || Math.round(n * 4) !== n * 4) throw new Error(`${what}: use quarter steps between -30 and +30 (e.g. -2.25).`);
    return n === 0 ? '0.00' : `${n > 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}`;
  };
  const out = {};
  for (const [eye, EYE] of [['od', 'OD'], ['os', 'OS']]) {
    const r = raw[eye] && typeof raw[eye] === 'object' ? raw[eye] : {};
    const sph = power(r.sph, `${EYE} Sph`);
    const cyl = power(r.cyl, `${EYE} Cyl`);
    const a = typeof r.axis === 'string' || typeof r.axis === 'number' ? String(r.axis).trim() : '';
    if (a && (!/^\d{1,3}$/.test(a) || Number(a) < 1 || Number(a) > 180)) throw new Error(`${EYE} Axis: enter a whole number from 1 to 180.`);
    const axis = a ? String(Number(a)) : '';
    if (cyl && cyl !== '0.00' && !axis) throw new Error(`${EYE}: add the axis for the cylinder.`);
    if (axis && (!cyl || cyl === '0.00')) throw new Error(`${EYE}: an axis needs a cylinder.`);
    if (sph || cyl || axis) out[eye] = { sph, cyl, axis };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Turns an untrusted order from the browser into a clean order that only
 * contains tests/options present in the catalogue.
 */
/**
 * The eVisionCare appointment time as "HH:MM", from the extension's sort key
 * (minutes after midnight x 1000 + row), or '' (added by hand, or no time).
 */
function apptTimeOf(patient) {
  if (typeof patient.sortKey !== 'number') return '';
  const min = Math.floor(patient.sortKey / 1000);
  if (min < 0 || min >= 24 * 60) return '';
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

/**
 * "Not here yet": imaging tests without a time get the appointment time, so the
 * ticket waits as booked for later and becomes a regular ticket at that time.
 * Only while the imaging hasn't started. `order` defaults to the patient's.
 */
function apptTimes(patient, order = patient.order) {
  const time = patient.location === 'not-here' ? apptTimeOf(patient) : '';
  if (!time || !order || (order.status && order.status !== 'queued')) return;
  for (const sec of order.sections || []) for (const t of sec.tests || []) if (!t.time) t.time = time;
}

function sanitizeOrder(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Order is missing.');

  const sections = [];
  for (const section of CATALOGUE.sections) {
    const rawSection = (raw.sections || {})[section.id] || {};
    const tests = [];

    for (const test of section.tests) {
      const rawTest = (rawSection.tests || {})[test.id];
      if (!rawTest || rawTest.selected !== true) continue;

      const options = {};
      for (const group of test.groups || []) {
        const chosen = (rawTest.options || {})[group.id];
        const valid = group.choices.find((c) => c.id === chosen);
        options[group.id] = (valid || group.choices[0]).id;
      }
      tests.push({ id: test.id, options, time: cleanTime(rawTest.time) });
    }

    const notes = section.notes ? cleanText(rawSection.notes, 500) : '';
    const trialLens = section.trialLens ? cleanTrialLens(rawSection.trialLens) : null;
    if (tests.length || notes || trialLens) sections.push({ id: section.id, tests, notes, ...(trialLens ? { trialLens } : {}) });
  }

  if (!sections.length) throw new Error('Select at least one imaging test or add an instruction.');

  // "Where to send after" is chosen once per ticket (see the ticket route).
  const destination = DESTINATIONS.includes(raw.destination) ? raw.destination : null;

  return { sections, destination };
}

// ---------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------
function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// Files anyone can load without logging in (the login page and what it needs).
const PUBLIC_PATHS = new Set(['/login', '/login.html', '/js/login.js', '/css/styles.css', '/img/mec-logo.png']);

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' }).end();
}

/** Decides whether a page request may be served, or where to send the user instead. */
function servePage(req, res, pathname) {
  // The clinic CA certificate, so each computer can download and trust it.
  // (It's a public certificate; the private key never leaves data/tls.)
  if (pathname === '/ca.crt' && USE_HTTPS) {
    return fs.readFile(certs.FILES.caCert, (err, data) => {
      if (err) return res.writeHead(404).end('Not found');
      res.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': 'attachment; filename="MEC-Imaging-Portal-CA.crt"',
      });
      res.end(data);
    });
  }
  if (PUBLIC_PATHS.has(pathname)) {
    // Already logged in? Skip the login page.
    if ((pathname === '/login' || pathname === '/login.html') && auth.sessionFromRequest(req)) return redirect(res, '/');
    return serveStatic(req, res, pathname);
  }
  const session = auth.sessionFromRequest(req);
  const isPage = pathname === '/' || pathname.endsWith('.html') || !path.extname(pathname);
  if (!session) {
    if (isPage) return redirect(res, '/login');
    return res.writeHead(401, { 'Content-Type': 'text/plain' }).end('Login required');
  }
  const { user } = session;
  const page = pathname.replace(/\.html$/, '').replace(/^\/index$/, '/');
  if (isPage && user.mustChangePassword && page !== '/settings') return redirect(res, '/settings');
  // Each flag opens certain pages; anything else goes to the account's home page.
  if (isPage && page !== '/settings' && !auth.pagesFor(user).includes(page)) return redirect(res, auth.homeFor(user));
  return serveStatic(req, res, pathname);
}

function serveStatic(req, res, pathname) {
  const aliases = {
    '/': 'index.html', '/tech': 'tech.html', '/optical': 'optical.html', '/checkout': 'checkout.html',
    '/admin': 'admin.html', '/login': 'login.html', '/settings': 'settings.html',
  };
  const rel = aliases[pathname] || decodeURIComponent(pathname).replace(/^\/+/, '');
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
async function handleApi(req, res, pathname) {
  const parts = pathname.split('/').filter(Boolean); // ['api', ...]

  // GET /api/extension/checkout-notes?name=...  -> for the doctor's "Ready For Checkout"
  // window in eVisionCare: if that patient has an open ticket in the checkout queue,
  // its checkout items as text for "Checkout Notes" (retail, samples, follow-up), plus
  // the follow-up's when + reasons so the extension can add the matching recall.
  if (parts[1] === 'extension' && parts[2] === 'checkout-notes' && req.method === 'GET') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (!tokenMatches(req.headers['x-extension-token'])) return sendJson(res, 401, { error: 'Bad extension token.' });
    const asked = new URL(req.url, 'http://localhost').searchParams.get('name') || '';
    // Same words in any order ("Jane Doe" / "Doe, Jane"), ignoring case and punctuation.
    const words = (n) => String(n).toLowerCase().normalize('NFKD').replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
    const key = words(cleanText(asked, 80));
    if (!key) return sendJson(res, 400, { error: 'No name.' });
    const named = [...patients.values()].filter((p) => words(p.name) === key);
    const matches = named.filter((p) => p.checkout);
    // Why nothing is offered, for the extension's popup: no-patient / no-checkout / ambiguous / empty.
    if (!named.length) return sendJson(res, 200, { found: false, reason: 'no-patient' });
    if (!matches.length) return sendJson(res, 200, { found: false, reason: 'no-checkout' });
    if (matches.length > 1) return sendJson(res, 200, { found: false, reason: 'ambiguous', ambiguous: true });
    const p = matches[0];
    const { lines, recall, recalls } = checkoutNoteLines(p.checkout);
    if (!lines.length) return sendJson(res, 200, { found: false, reason: 'empty' });
    audit.log('checkout.notes-offered', { user: 'evisioncare-extension', ip: clientIp(req), patient: p.id, details: { lines: lines.length, recall: !!recall, recalls: recalls.length } });
    return sendJson(res, 200, { found: true, name: p.name, text: lines.join('\n'), recall, recalls });
  }

  // GET /api/extension/doctors  -> doctor names for the extension's optional "Doctor" choice
  if (parts[1] === 'extension' && parts[2] === 'doctors' && req.method === 'GET') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (!tokenMatches(req.headers['x-extension-token'])) return sendJson(res, 401, { error: 'Bad extension token.' });
    const list = auth.accountsWithRole('doctor').map((d) => ({ username: d.username, name: d.displayName }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return sendJson(res, 200, { doctors: list });
  }

  // POST /api/extension/add-patient { name, doctorUsername?, rep }  -> the extension's "Add to portal"
  // (a patient selected or highlighted in eVisionCare, e.g. not on today's list). Only
  // the name comes from eVisionCare; the doctor is optional, chosen in the popup.
  if (parts[1] === 'extension' && parts[2] === 'add-patient') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Extension-Token, X-Extension-Version, X-Extension-Source');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' });
    if (!tokenMatches(req.headers['x-extension-token'])) return sendJson(res, 401, { error: 'Bad extension token.' });
    const body = await readJson(req);
    const name = cleanText(body.name, 80).replace(/[^\p{L}\p{M}' .,-]/gu, '').replace(/\s+/g, ' ').trim();
    if (!name || !/\s/.test(name)) return sendJson(res, 400, { error: 'Select a first and last name.' });
    // Already on today's list (from eVisionCare or added before)? Don't add twice.
    const existing = [...patients.values()].find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (existing) return sendJson(res, 200, { ok: true, existing: true, name: existing.name });
    const chosen = body.doctorUsername ? auth.accountsWithRole('doctor').find((d) => d.username === body.doctorUsername) : null;
    if (body.doctorUsername && !chosen) return sendJson(res, 400, { error: 'That doctor isn\'t on the portal.' });
    const doctorUsername = chosen ? chosen.username : null;
    const evcDoctor = '';
    const patient = {
      id: newId(), ref: `manual:${newId()}`, name, firstName: name.split(' ')[0], lastName: name.split(' ').slice(1).join(' '),
      evcDoctor, manual: true, addedFrom: 'extension', rep: body.rep === true,
      doctorUsername: doctorUsername || NO_DOCTOR,
      addedAt: Date.now(), order: null, optical: null, checkout: null, pendingRemoval: false,
    };
    patients.set(patient.id, patient);
    audit.log('patient.added-from-extension', { user: 'evisioncare-extension', ip: clientIp(req), patient: patient.id, details: { doctor: doctorUsername } });
    broadcast();
    const doctor = doctorUsername ? auth.accountsWithRole('doctor').find((d) => d.username === doctorUsername) : null;
    return sendJson(res, 200, { ok: true, name, doctor: doctor ? doctor.displayName : null });
  }

  // POST /api/extension/patients  { patients: [{ name, doctor, ref }] }
  // Called by the EVisionCare extension with the full current patient list.
  if (parts[1] === 'extension' && parts[2] === 'patients') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Extension-Token, X-Extension-Version, X-Extension-Source');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' });
    if (!tokenMatches(req.headers['x-extension-token'])) return sendJson(res, 401, { error: 'Bad extension token.' });
    const body = await readJson(req);
    // Which extension version is sending (older ones send no version and
    // shorten names to "Jane D."); pages warn when it's out of date.
    const version = cleanText(req.headers['x-extension-version'], 20) || 'an older version';
    // Which computer is sending (0.9.0+ send an id; older ones are told apart by address).
    const ip = clientIp(req);
    const sourceId = cleanText(req.headers['x-extension-source'], 64);
    const source = sourceId || `address:${ip}`;
    // An updated extension (with an id) on a computer that last sent with an
    // old one (no id, filed by address): forget the old entry right away.
    if (sourceId) extSources.delete(`address:${ip}`);
    const wasOutdated = extensionOutdated();
    const changed = syncFromExtension(body.patients, { source, version, closed: body.closed, ip });
    if (changed || wasOutdated !== extensionOutdated()) broadcast();
    return sendJson(res, 200, { ok: true, count: patients.size });
  }

  // ---- Everything below needs a logged-in user ----------------------------

  // Reject state-changing requests sent from other websites.
  if (req.method !== 'GET' && !sameOrigin(req)) return sendJson(res, 403, { error: 'Cross-site request blocked.' });

  // POST /api/login  { username, password }
  if (req.method === 'POST' && parts[1] === 'login') {
    const body = await readJson(req);
    const result = auth.login(body.username, body.password, req.socket.remoteAddress);
    if (result.error) {
      const attempted = String(body.username || '').trim().toLowerCase().slice(0, 40);
      audit.log(result.status === 429 ? 'login.locked' : 'login.failed', { user: attempted, ip: clientIp(req) });
      return sendJson(res, result.status, { error: result.error });
    }
    audit.log('login', { user: result.user.username, ip: clientIp(req) });
    const token = auth.createSession(result.user.username);
    res.setHeader('Set-Cookie', auth.sessionCookie(token, !!req.socket.encrypted));
    return sendJson(res, 200, { user: auth.publicUser(result.user) });
  }

  const session = auth.sessionFromRequest(req);
  if (!session) return sendJson(res, 401, { error: 'Please log in.', loginRequired: true });
  const { user } = session;

  // POST /api/logout
  if (req.method === 'POST' && parts[1] === 'logout') {
    auth.endSession(session.token);
    audit.log('logout', { user: user.username, ip: clientIp(req) });
    closeStreams([session.token]);
    res.setHeader('Set-Cookie', auth.clearCookie());
    return sendJson(res, 200, { ok: true });
  }

  // GET /api/me
  if (req.method === 'GET' && parts[1] === 'me' && parts.length === 2) return sendJson(res, 200, { user: auth.publicUser(user) });

  // PUT /api/me/look { theme?, color? }  -> my colour theme / my colour on queue cards (doctors)
  if (req.method === 'PUT' && parts[1] === 'me' && parts[2] === 'look' && parts.length === 3) {
    const body = await readJson(req);
    if (body.color !== undefined && !hasRole(user, 'doctor')) return sendJson(res, 403, { error: 'Only doctors have a colour on queue cards.' });
    const result = auth.setLook(user.username, { theme: body.theme, color: body.color });
    if (!result) return sendJson(res, 404, { error: 'Account not found.' });
    if (result.error) return sendJson(res, 400, { error: result.error });
    if (body.color !== undefined) broadcast(); // everyone's cards show the new colour
    return sendJson(res, 200, result);
  }

  // PUT /api/me/alerts { order?, optical?, checkout? }  -> which queues alert me (true/false)
  if (req.method === 'PUT' && parts[1] === 'me' && parts[2] === 'alerts' && parts.length === 3) {
    const updated = auth.setAlerts(user.username, await readJson(req));
    return updated ? sendJson(res, 200, { user: updated }) : sendJson(res, 404, { error: 'Account not found.' });
  }

  // POST /api/password  { current, next }
  if (req.method === 'POST' && parts[1] === 'password') {
    const body = await readJson(req);
    const error = auth.changePassword(user.username, body.current, body.next);
    if (error) {
      audit.log('password.change-failed', { user: user.username, ip: clientIp(req) });
      return sendJson(res, 400, { error });
    }
    audit.log('password.changed', { user: user.username, ip: clientIp(req) });
    // Log this account out on every other computer.
    closeStreams(auth.endUserSessions(user.username, session.token));
    return sendJson(res, 200, { user: auth.publicUser(user) });
  }

  if (user.mustChangePassword) {
    return sendJson(res, 403, { error: 'Please change your password first.', mustChangePassword: true });
  }

  // GET /api/events  -> live stream
  if (req.method === 'GET' && parts[1] === 'events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(snapshotFor(user))}\n\n`);
    clients.set(res, session.token);
    req.on('close', () => { clients.delete(res); });
    return;
  }

  // GET /api/state
  if (req.method === 'GET' && parts[1] === 'state') return sendJson(res, 200, snapshotFor(user));

  // PUT /api/queue  { ids: [...], kind: 'order' | 'optical' }  -> reorder waiting patients.
  // `ids` may be a subset (e.g. one machine's tab): those patients are
  // rearranged among the queue slots they already hold; others don't move.
  if (req.method === 'PUT' && parts[1] === 'queue' && parts.length === 2) {
    const body = await readJson(req);
    const kind = KINDS[body.kind] ? body.kind : 'order';
    if (!canWork(user, kind)) return sendJson(res, 403, { error: 'Not allowed.' });
    const { field } = KINDS[kind];
    if (!Array.isArray(body.ids) || body.ids.length > 500) return sendJson(res, 400, { error: 'Expected { ids: [...] }.' });
    const moving = [...new Set(body.ids)]
      .map((id) => patients.get(id))
      .filter((p) => p && p[field] && p[field].status === 'queued');
    const slots = moving.map((p) => p[field].position).sort((a, b) => a - b);
    moving.forEach((p, i) => { p[field].position = slots[i]; });
    if (moving.length) {
      audit.log(`${KINDS[kind].audit}.queue-reorder`, { user: user.username, ip: clientIp(req), details: { order: moving.map((p) => p.id) } });
    }
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // ---- Owner page: products, samples and accounts -------------------------
  // PUT /api/opticians/:id/on-duty { on }  -> tick / untick an optician as working
  if (parts[1] === 'opticians' && parts[3] === 'on-duty' && parts.length === 4 && req.method === 'PUT') {
    if (!hasRole(user, 'optician') && !hasRole(user, 'owner')) return sendJson(res, 403, { error: 'Not allowed.' });
    const o = productDb.opticians.find((x) => x.id === parts[2]);
    if (!o) return sendJson(res, 404, { error: 'That optician is no longer on the list.' });
    const on = (await readJson(req)).on === true;
    if (onDuty.has(o.id) !== on) {
      if (on) onDuty.add(o.id); else onDuty.delete(o.id);
      saveOnDuty();
      audit.log(on ? 'optician.on-duty' : 'optician.off-duty', { user: user.username, ip: clientIp(req), details: { optician: o.name } });
      broadcast();
    }
    return sendJson(res, 200, { ok: true });
  }

  // ---- Owner page: when the patient list is wiped ------------------------
  // GET /api/settings   PUT /api/settings { wipeTime, nextWipeAt }   POST /api/settings/wipe-now
  if (parts[1] === 'settings') {
    if (!hasRole(user, 'owner')) return sendJson(res, 403, { error: 'Only the owner can do this.' });
    const view = () => ({ ...settings, patients: patients.size, now: Date.now() });
    if (req.method === 'GET' && parts.length === 2) return sendJson(res, 200, view());
    if (req.method === 'POST' && parts[2] === 'wipe-now' && parts.length === 3) {
      wipePatients('manual', user.username);
      return sendJson(res, 200, view());
    }
    if (req.method === 'PUT' && parts.length === 2) {
      const body = await readJson(req);
      if (!store.TIME_RE.test(body.wipeTime)) return sendJson(res, 400, { error: 'Choose a time of day for the daily wipe.' });
      let next = store.nextDaily(body.wipeTime);
      if (body.nextWipeAt != null) {
        next = Number(body.nextWipeAt);
        if (!Number.isFinite(next) || next <= Date.now()) return sendJson(res, 400, { error: 'The next wipe must be in the future.' });
        if (next > Date.now() + 31 * 24 * 3600 * 1000) return sendJson(res, 400, { error: 'The next wipe must be within 31 days.' });
      }
      settings = { wipeTime: body.wipeTime, nextWipeAt: next };
      store.saveSettings(settings);
      audit.log('settings.wipe-changed', { user: user.username, ip: clientIp(req), details: { wipeTime: settings.wipeTime, nextWipeAt: new Date(next).toISOString() } });
      return sendJson(res, 200, view());
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  if (parts[1] === 'products' || parts[1] === 'accounts') {
    if (!hasRole(user, 'owner')) return sendJson(res, 403, { error: 'Only the owner can do this.' });

    // POST /api/products/:list { name }   DELETE /api/products/:list/:id
    if (parts[1] === 'products') {
      const list = parts[2];
      if (!LIST_MAX[list]) return sendJson(res, 404, { error: 'Not found.' });
      if (req.method === 'POST' && parts.length === 3) {
        const name = cleanText((await readJson(req)).name, LIST_MAX[list]);
        if (!name) return sendJson(res, 400, { error: 'Enter a name.' });
        if (productDb[list].some((x) => x.name.toLowerCase() === name.toLowerCase())) {
          return sendJson(res, 400, { error: `"${name}" is already on the list.` });
        }
        productDb[list].push({ id: newId(), name });
        sortByName(productDb[list]);
        saveProducts();
        audit.log(`${list}.added`, { user: user.username, ip: clientIp(req), details: { name } });
        broadcast();
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'DELETE' && parts.length === 4) {
        const item = productDb[list].find((x) => x.id === parts[3]);
        if (!item) return sendJson(res, 404, { error: 'Not found.' });
        productDb[list] = productDb[list].filter((x) => x.id !== parts[3]);
        saveProducts();
        if (list === 'opticians' && onDuty.delete(item.id)) saveOnDuty();
        audit.log(`${list}.removed`, { user: user.username, ip: clientIp(req), details: { name: item.name } });
        broadcast();
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 405, { error: 'Method not allowed.' });
    }

    // GET /api/accounts   POST /api/accounts   PUT|DELETE /api/accounts/:username
    if (req.method === 'GET' && parts.length === 2) {
      return sendJson(res, 200, { accounts: auth.listAccounts(), roles: auth.ROLES, version: versionText, usersFile: auth.USERS_FILE });
    }
    const target = parts[2] ? decodeURIComponent(parts[2]) : null;
    if ((req.method === 'POST' && parts.length === 2) || (req.method === 'PUT' && target)) {
      const body = await readJson(req);
      const result = auth.saveAccount(req.method === 'PUT' ? target : null, body, user.username);
      if (result.error) return sendJson(res, 400, { error: result.error });
      const a = result.account;
      audit.log(req.method === 'POST' ? 'account.created' : 'account.updated', {
        user: user.username, ip: clientIp(req),
        details: { account: a.username, renamedFrom: result.renamedFrom, roles: a.roles, passwordSet: !!body.password },
      });
      accountsChanged(result.renamedFrom, a.username);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'DELETE' && target) {
      const error = auth.removeAccount(target, user.username);
      if (error) return sendJson(res, 400, { error });
      audit.log('account.removed', { user: user.username, ip: clientIp(req), details: { account: target } });
      accountsChanged();
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  // POST /api/new-patients  { firstName, lastName, doctor, location, items }
  // Technicians (and doctors) add a patient by hand, e.g. when the extension
  // is down. Optional: the doctor they're seeing (puts them in that doctor's
  // list) and/or what they need from optical (puts them in the optical queue).
  if (req.method === 'POST' && parts[1] === 'new-patients' && parts.length === 2) {
    if (!hasRole(user, 'tech') && !hasRole(user, 'doctor')) return sendJson(res, 403, { error: 'Not allowed.' });
    const body = await readJson(req);
    const { first, last, name, error } = manualName(body);
    if (error) return sendJson(res, 400, { error });
    const doctor = body.doctor ? auth.accountsWithRole('doctor').find((d) => d.username === body.doctor) : null;
    if (body.doctor && !doctor) return sendJson(res, 400, { error: 'Choose a doctor from the list.' });
    // Added to the list; dispensary / checkout desk / a doctor's ticket follow from there.
    // (Older pages could also send optical items straight away; still accepted.)
    const wantsOptical = Object.values(body.items || {}).some((i) => i && i.selected === true);
    let optical = null;
    if (wantsOptical) {
      try {
        optical = sanitizeOptical(body, CATALOGUE.optical.quickItems);
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }
    const patient = {
      id: newId(), ref: `manual:${newId()}`, name, firstName: first, lastName: last, evcDoctor: '', manual: true,
      doctorUsername: doctor ? doctor.username : NO_DOCTOR,
      addedAt: Date.now(), order: null, checkout: null, pendingRemoval: false,
      optical: optical && {
        ...optical, newPatient: true, doctor: `Sent by ${user.displayName}`,
        status: 'queued', position: nextPosition++, requestedAt: Date.now(), updatedAt: Date.now(),
      },
    };
    patients.set(patient.id, patient);
    const ip = clientIp(req);
    audit.log('patient.added-manually', {
      user: user.username, ip, patient: patient.id, details: { doctor: doctor ? doctor.username : null },
    });
    if (optical) audit.log('optical.requested', { user: user.username, ip, patient: patient.id, details: opticalSummary(patient.optical) });
    broadcast();
    return sendJson(res, 200, { ok: true, id: patient.id, name, doctor: doctor ? doctor.displayName : null });
  }

  // POST /api/sent/undo { kind, id, at }  -> undo a "Complete": the ticket part goes back
  // to its queue, in its old place, and leaves "Sent today".
  if (parts[1] === 'sent' && parts[2] === 'undo' && parts.length === 3 && req.method === 'POST') {
    const body = await readJson(req);
    const i = doneLog.findIndex((d) => d.kind === body.kind && d.id === body.id && d.at === body.at);
    if (i < 0) return sendJson(res, 404, { error: 'That ticket isn\'t in "Sent today" any more.' });
    const d = doneLog[i];
    if (!canWork(user, d.kind)) return sendJson(res, 403, { error: 'Not allowed.' });
    if (!d.ticket) return sendJson(res, 400, { error: 'This one was finished before Undo existed, so it can\'t be brought back.' });
    const { field, audit: what } = KINDS[d.kind];
    const p = patients.get(d.id) || d.removed; // d.removed: they left the list when it was completed
    if (!p) return sendJson(res, 400, { error: `${d.name} is no longer on today's list, so the ticket can't be brought back.` });
    if (p[field]) return sendJson(res, 409, { error: `${p.name} already has a new ${STEP_LABEL[d.kind].toLowerCase()} request in the queue.` });
    patients.set(p.id, p);
    const { next, afterImaging, ...step } = d.ticket;
    delete step.ackBy; delete step.ackName;
    p[field] = { ...step, status: 'queued', updatedAt: Date.now() }; // same place and wait time as before
    if (d.kind === 'order') {
      if (afterImaging && !p.after) p.after = afterImaging;
      p.hold = null; // back in imaging, not back with the doctor
    }
    doneLog.splice(i, 1);
    audit.log(`${what}.reopened`, { user: user.username, ip: clientIp(req), patient: p.id });
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  if (parts[1] !== 'patients') return sendJson(res, 404, { error: 'Not found.' });

  const patient = patients.get(parts[2]);
  if (!patient) return sendJson(res, 404, { error: 'Patient not found.' });

  // Which request this is about: /api/patients/:id/order... or /optical...
  // (imaging's "complete" is /api/patients/:id/complete for compatibility)
  const kind = KINDS[parts[3]] ? parts[3] : 'order';
  const { field, audit: what, none } = KINDS[kind];
  const ip = clientIp(req);

  // POST /api/patients/:id/send-optical { items }  -> co-op sends a patient to
  // dispensary (same choices as a New patient). Joins their ticket in order.
  if (req.method === 'POST' && parts[3] === 'send-optical' && parts.length === 4) {
    if (!hasRole(user, 'tech') && !hasRole(user, 'doctor')) return sendJson(res, 403, { error: 'Not allowed.' });
    if (patient.optical) return sendJson(res, 400, { error: `${patient.name} already has an optical request.` });
    let clean;
    try {
      clean = sanitizeOptical(await readJson(req), CATALOGUE.optical.quickItems);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
    patient.optical = { ...makeStep(clean, null, user), doctor: `Sent by ${user.displayName}`, sentByStaff: true };
    patient.hold = null; // back with the doctor: dispensary takes them now
    normalizeFlow(patient);
    audit.log('optical.requested', { user: user.username, ip, patient: patient.id, details: opticalSummary(patient.optical) });
    broadcast();
    return sendJson(res, 200, { ok: true, waiting: patient.optical.status === 'pending' });
  }

  // POST /api/patients/:id/send-imaging { location, imaging }  -> co-op makes an imaging ticket
  // (same tests as the doctor's Imaging tab). Where the patient is is required; with
  // "Not here yet", tests with no time get the appointment time. The doctor's ticket
  // can still add optical / checkout later.
  if (req.method === 'POST' && parts[3] === 'send-imaging' && parts.length === 4) {
    if (!hasRole(user, 'tech') && !hasRole(user, 'doctor')) return sendJson(res, 403, { error: 'Not allowed.' });
    if (patient.rep) return sendJson(res, 400, { error: 'Rep appointments can\'t have imaging.' });
    if (patient.order) return sendJson(res, 400, { error: `${patient.name} already has an imaging request.` });
    const body = await readJson(req);
    let clean;
    try {
      clean = sanitizeOrder(body.imaging || {});
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
    if (!LOCATIONS.includes(body.location)) {
      return sendJson(res, 400, { error: 'Choose where the patient is: exam room, waiting room or not here yet.' });
    }
    if (patient.location !== body.location) {
      audit.log('patient.location-changed', { user: user.username, ip, patient: patient.id, details: { location: body.location } });
      patient.location = body.location;
    }
    patient.order = { ...makeStep(clean, null, user), doctor: `Sent by ${user.displayName}`, sentByStaff: true };
    patient.hold = null;
    normalizeFlow(patient);
    apptTimes(patient);
    audit.log('order.requested', { user: user.username, ip, patient: patient.id, details: orderSummary(patient.order) });
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // PUT /api/patients/:id/desk { option, note }  -> co-op's message for the checkout desk
  // POST /api/patients/:id/desk/done            -> the desk has dealt with it
  if (parts[3] === 'desk') {
    if (req.method === 'PUT' && parts.length === 4) {
      if (!hasRole(user, 'tech') && !hasRole(user, 'doctor')) return sendJson(res, 403, { error: 'Not allowed.' });
      const body = await readJson(req);
      const D = CATALOGUE.desk;
      const option = D.options.some((o) => o.id === body.option) ? body.option : null;
      const flags = D.flags.filter((f) => Array.isArray(body.flags) && body.flags.includes(f.id)).map((f) => f.id);
      const note = cleanText(body.note, D.noteMax);
      if (!option && !flags.length && !note) return sendJson(res, 400, { error: 'Choose an option or write a note.' });
      const isNew = !patient.desk;
      patient.desk = { option, flags, note, sentBy: user.displayName, sentAt: isNew ? Date.now() : patient.desk.sentAt, updatedAt: Date.now() };
      audit.log(isNew ? 'desk.sent' : 'desk.changed', {
        user: user.username, ip, patient: patient.id,
        details: {
          option: option ? D.options.find((o) => o.id === option).label : null,
          flags: flags.map((id) => D.flags.find((f) => f.id === id).label), note: !!note,
        },
      });
      broadcast();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && parts[4] === 'done' && parts.length === 5) {
      if (!hasRole(user, 'checkout') && !hasRole(user, 'tech') && !hasRole(user, 'doctor')) return sendJson(res, 403, { error: 'Not allowed.' });
      if (!patient.desk) return sendJson(res, 400, { error: 'No checkout-desk message for this patient.' });
      patient.desk = null;
      audit.log('desk.done', { user: user.username, ip, patient: patient.id });
      if (removable(patient)) patients.delete(patient.id);
      broadcast();
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  // POST /api/patients/:id/complete  or  /api/patients/:id/optical/complete
  const isComplete = req.method === 'POST'
    && ((parts[3] === 'complete' && parts.length === 4) || (KINDS[parts[3]] && parts[3] !== 'order' && parts[4] === 'complete'));
  if (isComplete) {
    if (!canWork(user, kind)) return sendJson(res, 403, { error: 'Not allowed.' });
    const request = patient[field];
    if (!request) return sendJson(res, 400, { error: none });
    audit.log(`${what}.completed`, {
      user: user.username, ip, patient: patient.id, details: request.destination ? { destination: request.destination } : null,
    });
    // "Sent today" for this queue: who, when, by whom, and where they went next.
    doneLog.unshift({
      kind, id: patient.id, name: patient.name, at: Date.now(),
      by: request.ackName || user.displayName, next: flowNext(patient, field) || 'Done',
      doctorName: doctorNameOf(patient), location: patient.location || null,
      machines: kind === 'order' ? request.sections.map((sec) => sec.id) : undefined,
      // What was written on this part of the ticket, so it can be reopened and read later today.
      ticket: { ...withNext(patient, field), afterImaging: patient.after || null },
    });
    if (doneLog.length > DONE_MAX) doneLog.length = DONE_MAX;
    patient[field] = null;
    const afterImaging = kind === 'order' && DESTINATIONS.includes(patient.after) ? patient.after : null;
    if (afterImaging === 'waiting-room') patient.location = 'waiting-room';
    // Nothing else on the ticket: back to the doctor ("See after" / "Waiting
    // room") with the ticket still open, so they can add more.
    if (afterImaging && !FLOW.some((f) => patient[f])) patient.hold = { to: afterImaging, since: Date.now() };
    // Next step of the ticket (imaging -> optician -> checkout) joins its queue.
    normalizeFlow(patient);
    // If EVisionCare no longer lists them (or it was an optical-only new patient), they can go now.
    // A copy is kept with the "sent today" entry so Undo can bring them back.
    if (removable(patient)) {
      doneLog[0].removed = JSON.parse(JSON.stringify(patient));
      patients.delete(patient.id);
    }
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // DELETE /api/patients/:id  -> take a patient off the list (their doctor, or co-op).
  // From eVisionCare: they stay off for the rest of the day (the extension doesn't
  // bring them back), like after the daily wipe. Co-op can also remove one who
  // still has something open (e.g. a no-show): ?force=1 clears it all.
  if (req.method === 'DELETE' && parts.length === 3) {
    const coop = hasRole(user, 'tech');
    if (!coop && !canEdit(user, patient)) return sendJson(res, 403, { error: 'Only the patient\'s doctor or co-op can remove them.' });
    const open = hasRequest(patient) || !!patient.desk;
    const force = new URL(req.url, 'http://localhost').searchParams.get('force') === '1';
    if (open && !(coop && force)) return sendJson(res, 400, { error: 'Cancel or complete their requests first.' });
    if (!patient.manual) {
      const until = Date.now() + BLOCK_AFTER_WIPE_MS;
      for (const r of refsOf(patient)) blockedRefs[store.refHash(r)] = until;
    }
    patients.delete(patient.id);
    audit.log(patient.manual ? 'patient.removed-manually' : 'patient.removed-from-list', {
      user: user.username, ip, patient: patient.id, details: open ? { clearedOpenRequests: true } : null,
    });
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // PATCH /api/patients/:id/details { firstName, lastName, doctor }  -> fix a hand-added patient
  if (req.method === 'PATCH' && parts[3] === 'details' && parts.length === 4) {
    if (!patient.manual) return sendJson(res, 400, { error: 'Only patients added by hand can be edited here.' });
    if (!hasRole(user, 'tech') && !hasRole(user, 'doctor')) return sendJson(res, 403, { error: 'Not allowed.' });
    const body = await readJson(req);
    const { first, last, name, error } = manualName(body);
    if (error) return sendJson(res, 400, { error });
    const doctor = body.doctor ? auth.accountsWithRole('doctor').find((d) => d.username === body.doctor) : null;
    if (body.doctor && !doctor) return sendJson(res, 400, { error: 'Choose a doctor from the list.' });
    const doctorUsername = doctor ? doctor.username : NO_DOCTOR;
    const changes = { name: name !== patient.name, doctor: doctorUsername !== patient.doctorUsername };
    Object.assign(patient, { name, firstName: first, lastName: last, doctorUsername });
    if (changes.name || changes.doctor) {
      audit.log('patient.edited-manually', { user: user.username, ip, patient: patient.id, details: { nameChanged: changes.name, doctorChanged: changes.doctor } });
      broadcast();
    }
    return sendJson(res, 200, { ok: true, name });
  }

  // PATCH /api/patients/:id/location { location }  -> exam room / waiting room
  if (req.method === 'PATCH' && parts[3] === 'location' && parts.length === 4) {
    if (!canEdit(user, patient)) return sendJson(res, 403, { error: 'Only the patient\'s doctor can change this.' });
    const body = await readJson(req);
    if (!LOCATIONS.includes(body.location)) return sendJson(res, 400, { error: 'Choose where the patient is: exam room, waiting room or not here yet.' });
    if (patient.location !== body.location) {
      patient.location = body.location;
      audit.log('patient.location-changed', { user: user.username, ip, patient: patient.id, details: { location: body.location } });
      apptTimes(patient);
      broadcast();
    }
    return sendJson(res, 200, { ok: true });
  }

  // PUT /api/patients/:id/ticket  { location, after, imaging, optical, checkout }
  // One ticket with any of the three parts; they run imaging -> optician ->
  // checkout. A part left out (null) is removed. DELETE cancels the whole ticket.
  if (parts[3] === 'ticket' && parts.length === 4) {
    if (!hasRole(user, 'doctor')) return sendJson(res, 403, { error: 'Only doctors can make requests.' });
    if (!canEdit(user, patient)) return sendJson(res, 403, { error: 'This is another doctor\'s patient.' });
    if (req.method === 'DELETE') {
      if (hasRequest(patient)) audit.log('ticket.cancelled', { user: user.username, ip, patient: patient.id });
      else if (patient.hold) audit.log('ticket.closed', { user: user.username, ip, patient: patient.id });
      for (const f of FLOW) patient[f] = null;
      patient.hold = null;
      if (removable(patient)) patients.delete(patient.id);
      broadcast();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method !== 'PUT') return sendJson(res, 405, { error: 'Method not allowed.' });
    const body = await readJson(req);
    const parts3 = {};
    try {
      if (body.imaging) parts3.order = sanitizeOrder(body.imaging);
      if (body.optical) parts3.optical = sanitizeOptical(body.optical);
      if (body.checkout) parts3.checkout = sanitizeCheckout(body.checkout);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
    if (!Object.keys(parts3).length) return sendJson(res, 400, { error: 'Choose something in Imaging, Optical / Dispensary or Checkout / Retail.' });
    // Where the patient is: required when the ticket has imaging (the imaging room needs it).
    const location = LOCATIONS.includes(body.location) ? body.location : null;
    if (parts3.order && !location) {
      return sendJson(res, 400, { error: 'Choose where the patient is: exam room, waiting room or not here yet.' });
    }
    // "After imaging": waiting room / see after. With an Optician / Checkout
    // step the patient goes on to it (and they're told); otherwise back to the doctor.
    const after = DESTINATIONS.includes(body.after) ? body.after : null;
    // (optional: with no choice, imaging is simply completed)
    if (location && patient.location !== location) {
      audit.log('patient.location-changed', { user: user.username, ip, patient: patient.id, details: { location } });
      patient.location = location;
    }
    patient.after = parts3.order ? after : null;
    if (parts3.order) apptTimes(patient, parts3.order);
    const isNew = !hasRequest(patient) && !patient.hold;
    const released = !!patient.hold;
    patient.hold = null; // sending the ticket (again) sends the patient on
    for (const f of FLOW) {
      if (parts3[f]) {
        if (f === 'order') parts3[f].destination = after;
        patient[f] = makeStep(parts3[f], patient[f], user);
      } else {
        patient[f] = null; // part left out of the ticket
      }
    }
    normalizeFlow(patient);
    audit.log(isNew ? 'ticket.sent' : released ? 'ticket.sent-on' : 'ticket.changed', {
      user: user.username, ip, patient: patient.id,
      details: {
        imaging: orderSummary(patient.order), optical: opticalSummary(patient.optical),
        checkout: checkoutSummary(patient.checkout), after,
      },
    });
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  if (!KINDS[parts[3]] || parts.length !== 4) return sendJson(res, 404, { error: 'Not found.' });

  // Requesting or cancelling is for the patient's doctor only.
  const doctorOnly = req.method === 'PUT';
  if (doctorOnly && !hasRole(user, 'doctor')) return sendJson(res, 403, { error: 'Only doctors can make requests.' });
  if (doctorOnly && !canEdit(user, patient)) return sendJson(res, 403, { error: 'This is another doctor\'s patient.' });
  // Removing someone from a queue: anyone who can see that queue.
  if (req.method === 'DELETE' && !canSeeQueue(user, kind)) return sendJson(res, 403, { error: 'Not allowed.' });

  // PUT -> create or replace the request
  if (req.method === 'PUT') {
    const body = await readJson(req);
    let clean;
    try {
      clean = { order: sanitizeOrder, optical: sanitizeOptical, checkout: sanitizeCheckout }[kind](body);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
    // Required: is the patient in the exam room or the waiting room?
    if (!LOCATIONS.includes(body.location)) {
      return sendJson(res, 400, { error: 'Choose where the patient is: exam room, waiting room or not here yet.' });
    }
    if (patient.location !== body.location) {
      audit.log('patient.location-changed', { user: user.username, ip, patient: patient.id, details: { location: body.location } });
    }
    patient.location = body.location;
    const previous = patient[field];
    patient[field] = makeStep(clean, previous, user);
    patient.hold = null;
    normalizeFlow(patient);
    if (field === 'order') apptTimes(patient);
    audit.log(previous ? `${what}.request-changed` : `${what}.requested`, {
      user: user.username, ip, patient: patient.id,
      details: { order: orderSummary, optical: opticalSummary, checkout: checkoutSummary }[kind](patient[field]),
    });
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // DELETE -> cancel the request
  if (req.method === 'DELETE') {
    if (patient[field]) {
      audit.log(`${what}.removed-from-queue`, {
        user: user.username, ip, patient: patient.id, details: { status: patient[field].status },
      });
    }
    patient[field] = null;
    normalizeFlow(patient);
    if (removable(patient)) patients.delete(patient.id);
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // PATCH { status } -> acknowledge (in-progress) or back to the queue
  // Co-op can start an optical patient for an optician (and put them back), not complete them.
  if (req.method === 'PATCH') {
    if (!canWork(user, kind) && !(kind === 'optical' && hasRole(user, 'tech'))) return sendJson(res, 403, { error: 'Not allowed.' });
    if (!patient[field]) return sendJson(res, 400, { error: none });
    if (patient[field].status === 'pending') return sendJson(res, 400, { error: 'This patient isn\'t at this step yet.' });
    const body = await readJson(req);
    if (!STATUSES.includes(body.status)) return sendJson(res, 400, { error: 'Unknown status.' });
    // Optical: the shared login says which optician (ticked as working) starts the patient.
    let starter = { id: user.username, name: user.displayName };
    if (kind === 'optical' && body.status === 'in-progress') {
      const o = productDb.opticians.find((x) => x.id === body.by);
      if (!o) return sendJson(res, 400, { error: 'Choose who is handling this patient.' });
      if (!onDuty.has(o.id)) return sendJson(res, 400, { error: `${o.name} isn't ticked as working. Tick their name at the top of the optical page first.` });
      starter = { id: o.id, name: o.name };
    }
    if (patient[field].status !== body.status) {
      audit.log(body.status === 'in-progress' ? `${what}.started` : `${what}.returned-to-queue`, {
        user: user.username, ip, patient: patient.id,
        details: kind === 'optical' && body.status === 'in-progress'
          ? { by: starter.name, ...(canWork(user, kind) ? {} : { startedFor: true }) } : null,
      });
    }
    patient[field].status = body.status;
    patient[field].updatedAt = Date.now();
    // Remember who took the patient (shows doctors which optician is busy).
    if (body.status === 'in-progress') {
      patient[field].ackBy = starter.id;
      patient[field].ackName = starter.name;
    } else {
      delete patient[field].ackBy;
      delete patient[field].ackName;
    }
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 405, { error: 'Method not allowed.' });
}

/** True if the request has no Origin header or it matches this server. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

async function handleRequest(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  // No Strict-Transport-Security (HSTS) header: browsers apply it to the
  // whole host name on every port, so on "localhost" or the computer's name it
  // would force other local programs (e.g. IMAGEnet on http://localhost:8080)
  // onto https:// and break them. The portal is https-only anyway.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' });
    servePage(req, res, pathname);
  } catch (err) {
    if (!res.headersSent) sendJson(res, err.status || 500, { error: err.status ? err.message : 'Server error.' });
    if (!err.status) console.error(err);
  }
}

/**
 * Which version of the portal this is, read from the git folder (no git
 * program needed): { commit, date, subject, branch }, or null if unknown.
 * Shown at start and on the Owner page, to check an update really arrived.
 */
function portalVersion() {
  try {
    const gitDir = path.join(__dirname, '.git');
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    let sha = head;
    let branch = null;
    if (head.startsWith('ref: ')) {
      const ref = head.slice(5);
      branch = ref.replace(/^refs\/heads\//, '');
      const loose = path.join(gitDir, ref);
      if (fs.existsSync(loose)) sha = fs.readFileSync(loose, 'utf8').trim();
      else {
        const packed = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`));
        sha = packed ? packed.split(' ')[0] : '';
      }
    }
    const out = { commit: sha.slice(0, 7), branch, date: null, subject: null };
    try { // commit date + title (loose object; packed ones just show the id)
      const raw = require('zlib').inflateSync(fs.readFileSync(path.join(gitDir, 'objects', sha.slice(0, 2), sha.slice(2)))).toString('utf8');
      const when = /\ncommitter .* (\d+) [+-]\d{4}\n/.exec(raw);
      if (when) out.date = new Date(Number(when[1]) * 1000).toISOString().slice(0, 10);
      out.subject = raw.split('\n\n')[1]?.split('\n')[0] || null;
    } catch { /* packed */ }
    return out;
  } catch {
    return null;
  }
}
const VERSION = portalVersion();
const versionText = VERSION
  ? `${VERSION.commit}${VERSION.date ? ` (${VERSION.date})` : ''}${VERSION.subject ? ` "${VERSION.subject}"` : ''}${VERSION.branch && VERSION.branch !== 'master' ? `  [branch ${VERSION.branch}, not master]` : ''}`
  : 'unknown (not a git copy)';

let accountChanges;
try {
  accountChanges = auth.loadUsers();
} catch (err) {
  if (!err.usersFile) throw err;
  console.error(`\n  PORTAL NOT STARTED: ${err.message}\n`);
  process.exit(1);
}
const repairedNames = Object.keys(accountChanges.repaired);
if (repairedNames.length) {
  console.log('\n  Fixed accounts in data/users.json (e.g. edited by hand):');
  for (const [name, fixes] of Object.entries(accountChanges.repaired)) console.log(`    ${name}: ${fixes.join('; ')}`);
  console.log('');
}
audit.log('server.start', {
  user: 'system',
  details: { accountsCreated: accountChanges.created, accountsRemoved: accountChanges.removed, accountsRepaired: repairedNames },
});

let tlsInfo = null;
let server;
if (USE_HTTPS) {
  tlsInfo = certs.ensureCertificates();
  server = https.createServer({ key: tlsInfo.key, cert: tlsInfo.cert, minVersion: 'TLSv1.2' }, handleRequest);
  // Check daily: renew before expiry, or if this computer's address changed.
  setInterval(() => {
    try {
      const next = certs.ensureCertificates();
      if (next.renewed) {
        server.setSecureContext({ key: next.key, cert: next.cert });
        console.log(`HTTPS certificate renewed (${next.renewed}).`);
      }
    } catch (err) {
      console.error('Certificate renewal failed:', err.message);
    }
  }, 24 * 3600 * 1000).unref();

  if (HTTP_PORT) {
    http.createServer((req, res) => {
      const host = String(req.headers.host || 'localhost').replace(/:\d+$/, '');
      res.writeHead(301, { Location: `https://${host}:${PORT}${req.url}` }).end();
    }).listen(HTTP_PORT, HOST);
  }
} else {
  server = http.createServer(handleRequest);
}

// Friendly messages for the people starting the portal.
server.on('error', (err) => {
  console.error('');
  if (err.code === 'EADDRINUSE') {
    console.error(`  Port ${PORT} is already in use on this computer, so the portal can't start.`);
    console.error('  Either the Milton Eye Care Portal is already running (look for its other window),');
    console.error(`  or another program uses port ${PORT} (for example IMAGEnet uses 8080).`);
    console.error('  In that case, change PORT in "Start Imaging Portal.bat" to a free port (normally 3000).');
    process.exit(2); // the launcher stops instead of retrying
  }
  if (err.code === 'EACCES') {
    console.error(`  Windows didn't allow the portal to use port ${PORT}. Ask IT to check the settings.`);
    process.exit(2);
  }
  console.error('  The Milton Eye Care Portal could not start:', err.message);
  process.exit(1);
});

function lanAddresses() {
  if (tlsInfo) return tlsInfo.hosts.ips.filter((ip) => !ip.startsWith('127.'));
  const out = [];
  for (const list of Object.values(require('os').networkInterfaces())) {
    for (const a of list || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push(a.address);
  }
  return out;
}

restorePatients();
// Save on a normal shutdown (Ctrl+C / window closed) too.
// (and on a crash: 'exit' still runs, so the last change isn't lost).
process.on('exit', () => { if (saveTimer) { clearTimeout(saveTimer); persistNow(); } });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => process.exit(0));

server.listen(PORT, HOST, () => {
  const scheme = USE_HTTPS ? 'https' : 'http';
  const line = '='.repeat(64);
  const shared = HOST === '0.0.0.0' || HOST === '::';
  const lan = shared ? lanAddresses() : [];
  console.log('');
  console.log(line);
  console.log('  Milton Eye Care Portal is RUNNING');
  console.log(`  Version: ${versionText}`);
  console.log('  Keep this window open (you can minimize it).');
  console.log('  Closing this window stops the portal for everyone.');
  console.log('');
  console.log(`  On this computer:     ${scheme}://localhost:${PORT}`);
  for (const ip of lan) console.log(`  On other computers:   ${scheme}://${ip}:${PORT}`);
  // The same, by computer name: keeps working if the number address changes.
  const byName = tlsInfo
    ? tlsInfo.hosts.names.filter((n) => n !== 'localhost' && !n.endsWith('.local') && !tlsInfo.skipped.includes(n))
    : [require('os').hostname().toLowerCase()];
  if (shared) for (const n of byName.slice(0, 1)) console.log(`  Or by computer name:  ${scheme}://${n}:${PORT}   (stays the same if the number changes)`);
  if (!shared) console.log('  Other computers can\'t connect (HOST is set to this computer only).');
  console.log(line);
  console.log('');

  if (tlsInfo) {
    if (tlsInfo.created) console.log('Created the clinic HTTPS certificate authority. Install it on each computer (see README).');
    if (tlsInfo.renewed) console.log(`HTTPS certificate issued (${tlsInfo.renewed}).`);
    console.log(`  Certificate covers: ${[...tlsInfo.hosts.names, ...tlsInfo.hosts.ips].join(', ')}`);
    if (tlsInfo.skipped.length) console.log(`  Not covered (computer was renamed after the CA was made): ${tlsInfo.skipped.join(', ')}`);
    console.log(`  CA certificate: ${tlsInfo.caCertPath}  (or download from ${scheme}://<this computer>:${PORT}/ca.crt)`);
    console.log(`  Clinic certificate thumbprint: ${tlsInfo.caThumbprint}`);
    console.log('    (when installing it, Windows shows this same thumbprint; it must match)');
    console.log(`  CA fingerprint (SHA-256): ${tlsInfo.caFingerprint}`);
  } else {
    console.log('HTTPS is OFF (HTTPS=0). Passwords and patient names are not encrypted on the network.');
  }
  if (!process.env.EXTENSION_TOKEN) console.log(`  Extension token (for the extension's Options): see ${TOKEN_FILE}`);
  if (accountChanges.removed.length) console.log(`Removed accounts: ${accountChanges.removed.join(', ')}`);
  if (accountChanges.created.length) console.log(`Added accounts: ${accountChanges.created.join(', ')}`);
  const names = auth.listUsernames().sort();
  console.log(`  Accounts (${names.length}): ${names.join(', ')}`);
  console.log(`  Accounts file: ${auth.USERS_FILE}`);
  if (accountChanges.created.length) {
    console.log(`New accounts: ${accountChanges.created.join(', ')}`);
    console.log(`Their first password is "${auth.DEFAULT_PASSWORD}"; each must change it on first login.`);
  }
});
