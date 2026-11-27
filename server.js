// Milton Eye Care Portal - local web server
// Plain Node.js (no external dependencies). Serves the static site from /public,
// exposes a small JSON API, and pushes live updates to every open browser via
// Server-Sent Events (SSE).
//
// PHIPA note: all patient data lives in memory only. Nothing is written to disk,
// and a patient is discarded as soon as their imaging is marked complete.
// The only file written is data/users.json (accounts with hashed passwords).

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const auth = require('./auth');
const certs = require('./tls');
const audit = require('./audit');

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
 * The two kinds of request. Each has its own queue, and the staff role that
 * works it (doctors can act on both).
 *   imaging: patient.order    worked by 'tech'     (co-op, /tech)
 *   optical: patient.optical  worked by 'optician' (/optical)
 */
const KINDS = {
  order: { field: 'order', staff: 'tech', audit: 'imaging', none: 'No imaging requested for this patient.' },
  optical: { field: 'optical', staff: 'optician', audit: 'optical', none: 'No optical request for this patient.' },
};

const hasRequest = (p) => !!(p.order || p.optical);

/** May this user request/change imaging or optical for this patient? */
function canEdit(user, patient) {
  return user.role === 'doctor' && (!patient.doctorUsername || patient.doctorUsername === user.username);
}

/** May this user acknowledge / complete / reorder this kind of request? */
const canWork = (user, kind) => user.role === 'doctor' || user.role === KINDS[kind].staff;

/**
 * What a given user is allowed to see (each role gets only what it needs):
 * - doctors:   their own patients, unassigned patients, and both queues
 * - co-op:     the imaging queue only (no optical details)
 * - optician:  the optical queue, plus patients in imaging who are coming to
 *              the optician next (no imaging test details)
 */
/**
 * The opticians, and for each: online (has the optical page open) and the
 * patients they've acknowledged (= busy).
 */
function opticianStatus() {
  const online = new Set();
  for (const token of clients.values()) {
    const u = auth.userForToken(token);
    if (u && u.role === 'optician') online.add(u.username);
  }
  return auth.accountsWithRole('optician').map((o) => ({
    name: o.firstName,
    online: online.has(o.username),
    with: [...patients.values()]
      .filter((p) => p.optical && p.optical.status === 'in-progress' && p.optical.ackBy === o.username)
      .map((p) => p.name),
  }));
}

function snapshotFor(user) {
  const all = [...patients.values()];
  if (user.role === 'tech') {
    return {
      patients: all.filter((p) => p.order).map((p) => ({ id: p.id, name: p.name, location: p.location, order: p.order })),
    };
  }
  if (user.role === 'optician') {
    // `imaging` tells the optician whether the patient is still busy with
    // imaging (and whether they'll be sent over afterwards) - no test details.
    const comingAfterImaging = (p) => p.order && p.order.destination === 'optician';
    return {
      opticians: opticianStatus(),
      patients: all.filter((p) => p.optical || comingAfterImaging(p)).map((p) => ({
        id: p.id,
        name: p.name,
        location: p.location,
        optical: p.optical,
        imaging: p.order
          ? { status: p.order.status, toOptician: p.order.destination === 'optician', doctor: p.order.doctor }
          : null,
      })),
    };
  }
  return {
    opticians: opticianStatus(),
    patients: all.filter((p) => hasRequest(p) || canEdit(user, p)).map((p) => ({
      id: p.id,
      name: p.name,
      location: p.location,
      addedAt: p.addedAt,
      order: p.order,
      optical: p.optical,
      pendingRemoval: p.pendingRemoval,
      editable: canEdit(user, p),
      unassigned: !p.doctorUsername,
    })),
  };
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
  }
  return { tests, destination: order.destination };
}

/** Turns an untrusted optical request into a clean one (catalogue items only). */
function sanitizeOptical(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Optical request is missing.');
  const items = [];
  for (const item of CATALOGUE.optical.items) {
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
    items.push({ id: item.id, detail: cleanText(r.detail, 300) });
  }
  const notes = cleanText(raw.notes, 500);
  if (!items.length && !notes) throw new Error('Tick at least one optical option or add a note.');
  return { items, notes };
}

/** For the audit log: which optical items, never the typed details (health info). */
function opticalSummary(optical) {
  if (!optical) return null;
  const def = (id) => CATALOGUE.optical.items.find((i) => i.id === id);
  const name = (i) => {
    const d = def(i.id);
    if (!i.choices) return d.label;
    return `${d.label} (${i.choices.map((c) => d.choices.find((x) => x.id === c).label).join(', ')})`;
  };
  return { items: optical.items.map(name), notes: !!optical.notes, fromImaging: !!optical.fromImaging };
}

const clientIp = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');

function syncFromExtension(list) {
  if (!Array.isArray(list)) throw Object.assign(new Error('Expected { patients: [...] }.'), { status: 400 });
  if (list.length > 500) throw Object.assign(new Error('Too many patients.'), { status: 413 });

  const byRef = new Map([...patients.values()].map((p) => [p.ref, p]));
  const seen = new Set();
  let changed = false;
  const added = [];
  const removed = [];

  for (const raw of list) {
    const name = cleanText(raw && raw.name, 40);
    if (!name) continue;
    const ref = cleanText(raw.ref, 100) || `name:${name.toLowerCase()}`;
    if (seen.has(ref)) continue;
    seen.add(ref);

    // Match eVisionCare's "Dr Name" column (e.g. "Dr. Keren") to an account.
    const doctorUsername = auth.doctorFor(cleanText(raw.doctor, 60));

    const existing = byRef.get(ref);
    if (existing) {
      if (existing.name !== name || existing.doctorUsername !== doctorUsername) {
        existing.name = name;
        existing.doctorUsername = doctorUsername;
        changed = true;
      }
    } else {
      const patient = {
        id: newId(), ref, name, doctorUsername, addedAt: Date.now(),
        order: null, optical: null, pendingRemoval: false,
      };
      patients.set(patient.id, patient);
      added.push(patient.id);
      changed = true;
    }
  }

  for (const p of patients.values()) {
    const gone = !seen.has(p.ref);
    if (gone && !hasRequest(p)) {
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

function tokenMatches(value) {
  const a = Buffer.from(String(value || ''));
  const b = Buffer.from(EXTENSION_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Live updates (SSE)
// ---------------------------------------------------------------------------
const clients = new Map(); // response -> session token

/** Sends each open browser the state that its user is allowed to see. */
function broadcast() {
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
 * Turns an untrusted order from the browser into a clean order that only
 * contains tests/options present in the catalogue.
 */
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
    if (tests.length || notes) sections.push({ id: section.id, tests, notes });
  }

  if (!sections.length) throw new Error('Select at least one imaging test or add an instruction.');

  const destination = DESTINATIONS.includes(raw.destination) ? raw.destination : null;
  if (!destination) throw new Error('Choose where to send the patient afterwards.');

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
  // Co-op and the optician each have one page (plus Settings).
  const home = { tech: '/tech', optician: '/optical' }[user.role];
  if (isPage && home && page !== home && page !== '/settings') return redirect(res, home);
  return serveStatic(req, res, pathname);
}

function serveStatic(req, res, pathname) {
  const aliases = {
    '/': 'index.html', '/tech': 'tech.html', '/optical': 'optical.html', '/login': 'login.html', '/settings': 'settings.html',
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

  // POST /api/extension/patients  { patients: [{ name, doctor, ref }] }
  // Called by the EVisionCare extension with the full current patient list.
  if (parts[1] === 'extension' && parts[2] === 'patients') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Extension-Token');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' });
    if (!tokenMatches(req.headers['x-extension-token'])) return sendJson(res, 401, { error: 'Bad extension token.' });
    const body = await readJson(req);
    if (syncFromExtension(body.patients)) broadcast();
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
  if (req.method === 'GET' && parts[1] === 'me') return sendJson(res, 200, { user: auth.publicUser(user) });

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
    req.on('close', () => {
      clients.delete(res);
      if (user.role === 'optician') broadcast(); // someone went offline
    });
    if (user.role === 'optician') broadcast(); // someone came online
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

  if (parts[1] !== 'patients') return sendJson(res, 404, { error: 'Not found.' });

  const patient = patients.get(parts[2]);
  if (!patient) return sendJson(res, 404, { error: 'Patient not found.' });

  // Which request this is about: /api/patients/:id/order... or /optical...
  // (imaging's "complete" is /api/patients/:id/complete for compatibility)
  const kind = parts[3] === 'optical' ? 'optical' : 'order';
  const { field, audit: what, none } = KINDS[kind];
  const ip = clientIp(req);

  // POST /api/patients/:id/complete  or  /api/patients/:id/optical/complete
  const isComplete = req.method === 'POST'
    && ((parts[3] === 'complete' && parts.length === 4) || (parts[3] === 'optical' && parts[4] === 'complete'));
  if (isComplete) {
    if (!canWork(user, kind)) return sendJson(res, 403, { error: 'Not allowed.' });
    const request = patient[field];
    if (!request) return sendJson(res, 400, { error: none });
    audit.log(`${what}.completed`, {
      user: user.username, ip, patient: patient.id, details: request.destination ? { destination: request.destination } : null,
    });
    patient[field] = null;
    // Imaging -> optician handoff: the patient joins the optician's queue.
    if (kind === 'order' && request.destination === 'optician' && !patient.optical) {
      patient.optical = {
        items: [], notes: '', fromImaging: true, doctor: request.doctor,
        status: 'queued', position: nextPosition++, requestedAt: Date.now(), updatedAt: Date.now(),
      };
      audit.log('optical.handoff-from-imaging', { user: user.username, ip, patient: patient.id });
    }
    // If EVisionCare no longer lists them, they can go now.
    if (patient.pendingRemoval && !hasRequest(patient)) patients.delete(patient.id);
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // PATCH /api/patients/:id/location { location }  -> exam room / waiting room
  if (req.method === 'PATCH' && parts[3] === 'location' && parts.length === 4) {
    if (!canEdit(user, patient)) return sendJson(res, 403, { error: 'Only the patient\'s doctor can change this.' });
    const body = await readJson(req);
    if (!LOCATIONS.includes(body.location)) return sendJson(res, 400, { error: 'Choose exam room or waiting room.' });
    if (patient.location !== body.location) {
      patient.location = body.location;
      audit.log('patient.location-changed', { user: user.username, ip, patient: patient.id, details: { location: body.location } });
      broadcast();
    }
    return sendJson(res, 200, { ok: true });
  }

  if (!['order', 'optical'].includes(parts[3]) || parts.length !== 4) return sendJson(res, 404, { error: 'Not found.' });

  // Requesting or cancelling is for the patient's doctor only.
  const doctorOnly = req.method === 'PUT' || req.method === 'DELETE';
  if (doctorOnly && user.role !== 'doctor') return sendJson(res, 403, { error: 'Only doctors can make requests.' });
  if (doctorOnly && !canEdit(user, patient)) return sendJson(res, 403, { error: 'This is another doctor\'s patient.' });

  // PUT -> create or replace the request
  if (req.method === 'PUT') {
    const body = await readJson(req);
    let clean;
    try {
      clean = kind === 'order' ? sanitizeOrder(body) : sanitizeOptical(body);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
    // Required: is the patient in the exam room or the waiting room?
    if (!LOCATIONS.includes(body.location)) {
      return sendJson(res, 400, { error: 'Choose whether the patient is in the exam room or the waiting room.' });
    }
    if (patient.location !== body.location) {
      audit.log('patient.location-changed', { user: user.username, ip, patient: patient.id, details: { location: body.location } });
    }
    patient.location = body.location;
    const previous = patient[field];
    patient[field] = {
      ...clean,
      doctor: user.displayName,
      status: previous ? previous.status : 'queued',
      ...(previous && previous.ackBy ? { ackBy: previous.ackBy, ackName: previous.ackName } : {}),
      position: previous ? previous.position : nextPosition++,
      requestedAt: previous ? previous.requestedAt : Date.now(),
      updatedAt: Date.now(),
    };
    audit.log(previous ? `${what}.request-changed` : `${what}.requested`, {
      user: user.username, ip, patient: patient.id,
      details: kind === 'order' ? orderSummary(patient.order) : opticalSummary(patient.optical),
    });
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // DELETE -> cancel the request
  if (req.method === 'DELETE') {
    if (patient[field]) audit.log(`${what}.request-cancelled`, { user: user.username, ip, patient: patient.id });
    patient[field] = null;
    if (patient.pendingRemoval && !hasRequest(patient)) patients.delete(patient.id);
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // PATCH { status } -> acknowledge (in-progress) or back to the queue
  if (req.method === 'PATCH') {
    if (!canWork(user, kind)) return sendJson(res, 403, { error: 'Not allowed.' });
    if (!patient[field]) return sendJson(res, 400, { error: none });
    const body = await readJson(req);
    if (!STATUSES.includes(body.status)) return sendJson(res, 400, { error: 'Unknown status.' });
    if (patient[field].status !== body.status) {
      audit.log(body.status === 'in-progress' ? `${what}.started` : `${what}.returned-to-queue`, {
        user: user.username, ip, patient: patient.id,
      });
    }
    patient[field].status = body.status;
    patient[field].updatedAt = Date.now();
    // Remember who took the patient (shows doctors which optician is busy).
    if (body.status === 'in-progress') {
      patient[field].ackBy = user.username;
      patient[field].ackName = user.displayName;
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

const accountChanges = auth.loadUsers();
audit.log('server.start', { user: 'system', details: { accountsCreated: accountChanges.created, accountsRemoved: accountChanges.removed } });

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

server.listen(PORT, HOST, () => {
  const scheme = USE_HTTPS ? 'https' : 'http';
  const line = '='.repeat(64);
  const shared = HOST === '0.0.0.0' || HOST === '::';
  const lan = shared ? lanAddresses() : [];
  console.log('');
  console.log(line);
  console.log('  Milton Eye Care Portal is RUNNING');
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
  if (accountChanges.created.length) {
    console.log(`New accounts: ${accountChanges.created.join(', ')}`);
    console.log(`Their first password is "${auth.DEFAULT_PASSWORD}"; each must change it on first login.`);
  }
});
